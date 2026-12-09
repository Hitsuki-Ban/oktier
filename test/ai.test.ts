import { afterEach, describe, expect, it, vi } from 'vitest';
import { AI_SCHEMA, KINDS, PROMPT_VERSION, SYSTEM, brandForms, buildInput, enrich, normalizeKind, parseAi, softIssues, standardsOf, validate, width, type AiInfo, type Facts } from '../src/ai';

const base = { name: 'TP-Link Wi-Fi 6 ルーター', brand: 'TP-Link', kind: 'ルーター', virtual: false, accessory: false, tags: ['Wi-Fi 6'], desc: '家の回線を速くしたい人に', specs: [], ser: 'new', confidence: 'high' };
const facts: Facts = {
  title: '【送料無料】TP-Link WiFi ルーター Archer AX23 AX1800',
  detail: { brand: { v: 'TP-Link', src: 'amazon' }, model: { v: 'Archer AX23', src: 'amazon' }, category: { v: 'パソコン > ネットワーク > ルーター', src: 'yahoo' } },
  jan: '4897098687918',
  price: 6980
};

describe('AI の応答を読む', () => {
  it('構造化出力の仕様（{k, v}）も、前の形（[項目, 値]）も読む', () => {
    expect(parseAi(JSON.stringify({ ...base, specs: [{ k: '規格', v: 'Wi-Fi 6' }, { k: '', v: 'x' }] }))?.specs).toEqual([['規格', 'Wi-Fi 6']]);
    expect(parseAi(JSON.stringify({ ...base, specs: [['規格', 'Wi-Fi 6']] }))?.specs).toEqual([['規格', 'Wi-Fi 6']]);
    expect(parseAi('{"name":')).toBeNull();
  });

  it('スキーマは strict で、必須の項目がそろう。種類は enum にしない（一覧に無い語を頭の字の同じ語に押し込まないよう）', () => {
    expect(AI_SCHEMA.strict).toBe(true);
    expect([...AI_SCHEMA.schema.required].sort()).toEqual(Object.keys(AI_SCHEMA.schema.properties).sort());
    expect(AI_SCHEMA.schema.properties.kind).not.toHaveProperty('enum');
    expect(KINDS).toContain('その他');
    expect(SYSTEM).toContain('一字一句');
    expect(SYSTEM).toContain('"kind":"靴"');
    expect(KINDS.length).toBeGreaterThanOrEqual(55);
    expect(new Set(KINDS).size).toBe(KINDS.length);
  });

  it('指示は商品によらず同じ（キャッシュが効くよう、事実はユーザー側にだけ入る）', () => {
    expect(SYSTEM).not.toContain(facts.title);
    for (const k of KINDS) expect(SYSTEM).toContain(k);
  });
});

describe('入力', () => {
  it('見出しと出典つきの行にする', () => {
    const s = buildInput(facts);
    expect(s.split('\n')).toEqual([
      '商品名(元): 【送料無料】TP-Link WiFi ルーター Archer AX23 AX1800',
      'ブランド: TP-Link 〔Amazon〕',
      '型番: Archer AX23 〔Amazon〕',
      'カテゴリ: パソコン > ネットワーク > ルーター 〔Yahoo〕',
      'JAN: 4897098687918',
      '価格: 6980円'
    ]);
  });
  it('事実にカテゴリが無ければジャンル名を使う', () => {
    expect(buildInput({ title: 'x', genre: '家電 > 掃除機' })).toContain('カテゴリ: 家電 > 掃除機');
  });
});

describe('検査', () => {
  it('幅は全角 1、半角 0.5', () => {
    expect(width('TP-Link')).toBe(3.5);
    expect(width('電子レンジ')).toBe(5);
  });
  it('ブランドの表記ゆれ（括弧の英語表記）と、ブランドなしの扱い', () => {
    expect(brandForms('アイリスオーヤマ(IRIS OHYAMA)')).toEqual(expect.arrayContaining(['アイリスオーヤマ', 'irisohyama']));
    expect(brandForms('ノーブランド品')).toEqual([]);
    expect(validate({ ...base, brand: 'IRIS OHYAMA', name: 'IRIS OHYAMA 電子レンジ 17L' } as AiInfo, { title: 'x', detail: { brand: { v: 'アイリスオーヤマ(IRIS OHYAMA)', src: 'amazon' } } })).toEqual([]);
  });
  it('長すぎる名前・ブランドの無い名前・一覧に無い種類を見つける', () => {
    expect(validate(base as AiInfo, facts)).toEqual([]);
    expect(validate({ ...base, name: 'TP-Link 高速で安定したWi-Fi 6対応のデュアルバンドルーター' } as AiInfo, facts)[0]).toMatch(/長い/);
    expect(validate({ ...base, name: 'Wi-Fi 6 ルーター' } as AiInfo, facts)).toEqual(['名前にブランドが無い']);
    expect(validate({ ...base, kind: 'ネット機器' } as AiInfo, facts)[0]).toMatch(/一覧に無い/);
  });
  it('Yahoo! のブランド欄（互換品の対象名が入ることがある）は検査に使わない', () => {
    expect(validate({ ...base, brand: '', name: 'シリコン時計バンド 20mm' } as AiInfo, { title: 'x', detail: { brand: { v: 'GARMIN', src: 'Yahoo!' } } })).toEqual([]);
  });
  // v2.4：ブランド欄に会社名が入っていても、商品名(元)のブランド・シリーズ名を使えば合格
  const mamy: Facts = { title: 'マミーポコ おむつ パンツ L（9-15kg） ジャンボパック 62枚', detail: { brand: { v: 'unicharm', src: 'amazon' }, maker: { v: 'ユニ・チャーム', src: 'amazon' } } };
  it('Amazon のブランド欄が会社名でも、名前がシリーズ名（マミーポコ）なら合格', () => {
    expect(validate({ ...base, brand: 'マミーポコ', name: 'マミーポコ パンツおむつ L', kind: 'ベビー用品' } as AiInfo, mamy)).toEqual([]);
    // 会社名を使っても、入力にあるので合格（どちらを選ぶかはプロンプトの規則 2）
    expect(validate({ ...base, brand: 'unicharm', name: 'unicharm パンツおむつ L', kind: 'ベビー用品' } as AiInfo, mamy)).toEqual([]);
  });
  it('入力のどこにも無いブランドは不合格', () => {
    expect(validate({ ...base, brand: 'Pampers', name: 'Pampers パンツおむつ L', kind: 'ベビー用品' } as AiInfo, mamy)).toEqual(['ブランドが入力に無い']);
    // 訳した・書き直したブランドも入力に無い
    expect(validate({ ...base, brand: 'Mamypoko', name: 'Mamypoko パンツおむつ L', kind: 'ベビー用品' } as AiInfo, mamy)).toEqual(['ブランドが入力に無い']);
  });
  it('brand が空で、Amazon のブランド欄の語が商品名(元)にあるのに名前に無ければ「名前にブランドが無い」', () => {
    const f: Facts = { title: 'TP-Link WiFi ルーター AX1800', detail: { brand: { v: 'TP-Link', src: 'amazon' } } };
    expect(validate({ ...base, brand: '', name: 'Wi-Fi 6 ルーター' } as AiInfo, f)).toEqual(['名前にブランドが無い']);
    // 商品名(元)に無い会社名（unicharm）なら、brand が空でも落とさない
    expect(validate({ ...base, brand: '', name: 'パンツおむつ L', kind: 'ベビー用品' } as AiInfo, mamy)).toEqual([]);
  });
  it('互換品：対象の製品名は brand にしない（プロンプトの規則と例）', () => {
    expect(SYSTEM).toMatch(/対象の製品名（「ダイソン」「GARMIN」など）は brand にしない/);
    // 例の互換フィルターは、対象（ダイソン）でなく作った会社（GREENTECH）が brand
    expect(SYSTEM).toContain('"name":"GREENTECH ダイソン用互換フィルター 2個","brand":"GREENTECH"');
    expect(SYSTEM).not.toMatch(/"brand":"ダイソン"/);
    // 対象名を brand にしても、名前の中にあれば検査は通る。だから規則で止めている
    expect(SYSTEM).toContain('"brand":"メリット"');
  });
});

describe('作り方', () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (o: object) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(o) } }], usage: { prompt_tokens: 1200, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 1024 } } }));

  it('検査に通らなければ medium で 1 回だけやり直す', async () => {
    const bodies: { reasoning_effort: string; verbosity: string; prompt_cache_key: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return bodies.length === 1 ? reply({ ...base, name: 'Wi-Fi 6 ルーター' }) : reply(base);
    }));
    const a = await enrich('k', { model: 'gpt-6-luna', effort: 'low' }, facts);
    expect(bodies.map((b) => b.reasoning_effort)).toEqual(['low', 'medium']);
    expect(bodies[0].verbosity).toBe('low');
    expect(bodies[0].prompt_cache_key).toContain(PROMPT_VERSION);
    expect(a).toMatchObject({ name: 'TP-Link Wi-Fi 6 ルーター', confidence: 'high', effort: 'medium', pv: PROMPT_VERSION, model: 'gpt-6-luna' });
  });

  it('やり直しても通らなければ、名前は空（元の商品名のまま）にして confidence を low にする', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => reply({ ...base, name: 'Wi-Fi 6 ルーター' })));
    const a = await enrich('k', { model: 'gpt-6-luna', effort: 'low' }, facts);
    expect(a).toMatchObject({ name: '', confidence: 'low', issues: ['名前にブランドが無い'] });
  });

  const bulk = { model: 'gpt-5.6-luna', effort: 'low' as const };
  const hard = { model: 'gpt-6.1-sol', effort: 'low' as const };
  const models = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)).model);

  it('問題が無ければ bulk だけ。確信が低い物・性質の判定が揺れる物だけ hard で 1 回作り直す。TRAP・S/A というだけでは作り直さない', async () => {
    const f = vi.fn(async () => reply(base));
    vi.stubGlobal('fetch', f);
    expect(await enrich('k', bulk, facts, { hard })).toMatchObject({ model: 'gpt-5.6-luna' });
    expect(models(f)).toEqual(['gpt-5.6-luna']);
    f.mockClear();
    expect(await enrich('k', bulk, facts, { hard, important: true } as never)).toMatchObject({ model: 'gpt-5.6-luna' });
    expect(models(f)).toEqual(['gpt-5.6-luna']);
    f.mockClear();
    expect(await enrich('k', bulk, facts, { hard })).not.toHaveProperty('esc');
    f.mockClear();
    vi.stubGlobal('fetch', vi.fn(async () => reply({ ...base, confidence: 'low' })));
    expect(await enrich('k', bulk, facts, { hard })).toMatchObject({ esc: ['確信が低い'] });
    vi.stubGlobal('fetch', f);
    f.mockClear();
    expect((await enrich('k', bulk, facts, { hard, guess: { virtual: false, accessory: true } }))?.esc).toEqual(['性質の判定が揺れる']);
  });

  it('検査に通らないとき、hard が今日の上限なら bulk を medium でやり直す。bulk が上限なら作らない', async () => {
    const f = vi.fn(async () => reply({ ...base, name: 'Wi-Fi 6 ルーター' }));
    vi.stubGlobal('fetch', f);
    const used: Record<string, number> = {};
    const budget = {
      reserve: async (m: string, est: number) => (m === hard.model ? null : { day: 'd', pool: 'bulk' as const, est, m }),
      settle: async (t: { m?: string }, i: number, o: number) => { used[t.m!] = (used[t.m!] ?? 0) + i + o; }
    };
    const a = await enrich('k', bulk, facts, { hard, budget: budget as never });
    expect(models(f)).toEqual(['gpt-5.6-luna', 'gpt-5.6-luna']);
    expect(a).toMatchObject({ name: '', confidence: 'low' });
    expect(used).toEqual({ 'gpt-5.6-luna': 2 * 1280 });
    f.mockClear();
    // 作り直しも検査に通らなければ、bulk を medium でもう 1 回
    await enrich('k', bulk, facts, { hard });
    expect(models(f)).toEqual(['gpt-5.6-luna', 'gpt-6.1-sol', 'gpt-5.6-luna']);
    f.mockClear();
    expect(await enrich('k', bulk, facts, { hard, budget: { reserve: async () => null, settle: async () => {} } })).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });

  it('巡回ログの内訳：作り直しの理由と、1 回目の検査の問題の種類・元の名前に戻した件数を数える', async () => {
    const { aiUsage, resetAiUsage } = await import('../src/ai');
    resetAiUsage();
    const bulk = { model: 'gpt-5.6-luna', effort: 'low' as const };
    const hard = { model: 'gpt-6.1-sol', effort: 'low' as const };
    vi.stubGlobal('fetch', vi.fn(async () => reply({ ...base, name: 'Wi-Fi 6 ルーター' })));
    await enrich('k', bulk, facts, { hard });
    vi.stubGlobal('fetch', vi.fn(async () => reply({ ...base, confidence: 'low' })));
    await enrich('k', bulk, facts, { hard });
    expect(aiUsage.items).toBe(2);
    expect(aiUsage.escalations).toBe(2);
    expect(aiUsage.reasons).toEqual({ 検査: 1, 確信が低い: 1 });
    expect(aiUsage.issues).toEqual({ 名前にブランドが無い: 1 });
    expect(aiUsage.fallbacks).toBe(1);
    resetAiUsage();
    expect(aiUsage.reasons).toEqual({});
  });
});

describe('規格名の検査', () => {
  const f = (title: string) => ({ title });
  const ai = (name: string, tags: string[] = []) => ({ name, brand: '', kind: '日用品', virtual: false, accessory: false, tags, desc: '', specs: [], ser: 'unknown' as const, confidence: 'high' as const });
  it('商品名の KN95 が名前からもタグからも消えたら不合格', () => {
    const t = '話題沸騰 tkjp KN95 マスク 100枚 リーフ型 不織布 n95 kf94 爆買';
    expect(validate(ai('TKJP 不織布マスク リーフ型'), f(t))).toContain('規格名が抜けた（マスク規格）');
    expect(validate(ai('TKJP KN95マスク リーフ型'), f(t))).toEqual([]);
    expect(validate(ai('TKJP 立体マスク', ['KN95']), f(t))).toEqual([]);
  });
  it('USB-C・Wi-Fi・防水等級も見る。全角や区切りの違いは同じとみなす', () => {
    expect(standardsOf('Ｗｉ－Ｆｉ ６ ルーター USB Type-C 充電 IPX7 防水')).toEqual(['USB-C', 'Wi-Fi', 'IP']);
    expect(validate(ai('Anker 充電器 65W'), f('Anker 充電器 USB-C 65W'))).toContain('規格名が抜けた（USB-C）');
    expect(standardsOf('iPhone 15 ケース')).toEqual([]);
  });
});

describe('種類（v2.5）', () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (o: object) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(o) } }], usage: { prompt_tokens: 1200, completion_tokens: 80 } }));
  const shoe: Facts = { title: 'IFME キッズ サンダル 水陸両用', detail: { brand: { v: 'IFME', src: 'amazon' }, category: { v: 'シューズ > キッズ > サンダル', src: 'amazon' } } };
  const sandal = { ...base, name: 'IFME キッズサンダル', brand: 'IFME', tags: [], kind: '靴' };

  it('一覧の語はそのまま、別名は一覧の語に、どちらでもなければ undefined', () => {
    expect(normalizeKind('靴')).toBe('靴');
    expect(normalizeKind('サンダル')).toBe('靴');
    expect(normalizeKind('リュック')).toBe('バッグ');
    expect(normalizeKind('Blu-ray')).toBe('その他');
    expect(normalizeKind('blu-ray')).toBe('その他');
    expect(normalizeKind('ポータブル電源')).toBe('モバイルバッテリー');
    expect(normalizeKind('プロテイン')).toBe('サプリメント');
    expect(normalizeKind('メモリ')).toBe('PCパーツ');
    expect(normalizeKind('ノート用メモリ')).toBe('PCパーツ');
    expect(normalizeKind('メモリーカード')).toBe('メモリーカード');
    expect(normalizeKind('MIDIキーボード')).toBe('楽器');
    expect(normalizeKind('シンセサイザー')).toBe('楽器');
    expect(normalizeKind('ドローン')).toBeUndefined();
  });

  it('別名で返ってきたら一覧の語に直す（やり直さない）', async () => {
    const f = vi.fn(async () => reply({ ...sandal, kind: 'サンダル' }));
    vi.stubGlobal('fetch', f);
    expect(await enrich('k', { model: 'gpt-6-luna', effort: 'low' }, shoe)).toMatchObject({ kind: '靴', name: 'IFME キッズサンダル' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('一覧にも別名にも無ければ medium で 1 回やり直し、それでも無ければ「その他」。名前は消さない。hard では作り直さない', async () => {
    const f = vi.fn(async () => reply({ ...base, kind: 'ドローン' }));
    vi.stubGlobal('fetch', f);
    const a = await enrich('k', { model: 'gpt-5.6-luna', effort: 'low' }, facts, { hard: { model: 'gpt-6.1-sol', effort: 'low' } });
    expect(f.mock.calls.map((c) => JSON.parse(String(((c as unknown[])[1] as RequestInit).body))).map((b) => `${b.model}/${b.reasoning_effort}`)).toEqual(['gpt-5.6-luna/low', 'gpt-5.6-luna/medium']);
    expect(a).toMatchObject({ kind: 'その他', name: 'TP-Link Wi-Fi 6 ルーター', confidence: 'high' });
    expect(a?.issues?.[0]).toContain('種類が一覧に無い');
  });

  it('やわらかい検査：カテゴリが靴なのに種類が合わなければ medium で 1 回やり直し、結果はそのまま採用', async () => {
    expect(softIssues({ ...(sandal as AiInfo), kind: 'サプリメント' }, shoe)).toHaveLength(1);
    expect(softIssues({ ...(sandal as AiInfo), kind: 'スポーツ用品' }, shoe)).toEqual([]);
    expect(softIssues({ ...(sandal as AiInfo), kind: 'サービス' }, { title: 'リュック', detail: { category: { v: 'バッグ > リュック', src: 'yahoo' } } })).toHaveLength(1);
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => reply(n++ === 0 ? { ...sandal, kind: 'サプリメント' } : { ...sandal, kind: 'ファッション' })));
    const a = await enrich('k', { model: 'gpt-6-luna', effort: 'low' }, shoe);
    expect(n).toBe(2);
    expect(a).toMatchObject({ kind: 'ファッション', effort: 'medium' });
  });
});
