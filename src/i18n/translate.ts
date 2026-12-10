// 商品の訳（フェーズ 2）：一覧に出る品の名前・タグ・説明・仕様を、英語と中国語（簡体字）に訳して product_i18n に持ち、
// 画面が読む KV の i18n:<言語>（id → {n, t, d, s}）を作る。訳はクロールの回の終わり（組み立ての後）に、
// OpenAI の bulk の枠（src/aiBudget.ts の予約）から少しずつ進める。元（日本語の AI 補足・商品名）が変わった品だけ訳し直す。
import { getJson, redact } from '../lib/http';
import { estimateTokens, type AiBudget } from '../aiBudget';
import { standardsOf, type Route } from '../ai';

/** 訳す言語。画面の言語コード → 出力の欄の名前 */
export const I18N_LANGS = ['en', 'zh-Hans'] as const;
export type I18nLang = (typeof I18N_LANGS)[number];
const FIELD: Record<I18nLang, 'en' | 'zh'> = { en: 'en', 'zh-Hans': 'zh' };

/** 訳の版。プロンプト・検査を変えたら上げる（上げると全部訳し直す） */
export const TV = 1;
/** 画面が読む KV のキー */
export const i18nKey = (lang: string) => `i18n:${lang}`;
/** 1 回に訳す品の数（まとめて送ると指示の分が安い。多すぎると出力が切れる） */
export const BATCH = 8;
/** 出力の上限（推論の分も含む）。予約の見込みにも使う */
export const MAX_OUT = 6000;

/** 訳の元（日本語） */
export interface Src {
  id: number;
  name: string;
  brand: string;
  kind: string;
  tags: string[];
  desc: string;
  specs: [string, string][];
}
/** 1 言語分の訳 */
export interface Tr { n: string; t: string[]; d: string; s: [string, string][] }

/** tiers の 1 件から訳の元を作る。AI 補足の名前が無ければショップの商品名（長いので、短い名前にしてもらう） */
export function srcOf(it: { c: { id: number; n?: string }; ai?: { name?: string; brand?: string; kind?: string; tags?: string[]; desc?: string; specs?: [string, string][] } | null }): Src | null {
  const ai = it.ai ?? {};
  const name = (ai.name || it.c.n || '').trim();
  if (!name || !(it.c.id > 0)) return null;
  return { id: it.c.id, name, brand: ai.brand ?? '', kind: ai.kind ?? '', tags: ai.tags ?? [], desc: ai.desc ?? '', specs: ai.specs ?? [] };
}

/** 元の文のハッシュ（変わったら訳し直す目印）。FNV-1a 32 ビットを 2 本 */
export function srcHash(s: Src): string {
  const text = JSON.stringify([s.name, s.brand, s.tags, s.desc, s.specs]);
  let a = 0x811c9dc5, b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
  }
  return a.toString(36) + b.toString(36);
}

// 変わらない指示を先に置く（OpenAI のプロンプトキャッシュは先頭の一致で効く）
export const SYSTEM_TR = `You translate short product information from a Japanese shopping site into English (en) and Simplified Chinese (zh).
Input: JSON {"items":[{id, name, brand, kind, tags, desc, specs}]}. All text is Japanese.
Output: for every input id, one object {id, en, zh}; en and zh each have name, tags, desc, specs.
Rules:
- name: a short natural product name a shopper would search for: brand + product + the one key spec. en at most 60 characters, zh at most 24 characters. If the input name is a long shop listing title, shorten it the same way.
- Keep brand names, model numbers, sizes, quantities and standards (KN95, USB-C, Wi-Fi 6, IPX7, etc.) exactly. Use the brand's official English or Chinese name when it is well known, otherwise romanize (en) or keep the original (zh).
- en must contain no Japanese characters. zh must contain no kana.
- tags: same number as the input, each 1-3 words (en) or 2-6 characters (zh).
- desc: one sentence, en at most 120 characters, zh at most 50 characters. Empty if the input desc is empty.
- specs: same number and order as the input, each {k, v}. Translate the label; keep numbers and units.
- Translate faithfully. Do not add claims, prices or opinions that are not in the input.`;

export const TR_SCHEMA = (() => {
  const one = {
    type: 'object', additionalProperties: false, required: ['name', 'tags', 'desc', 'specs'],
    properties: {
      name: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      desc: { type: 'string' },
      specs: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['k', 'v'], properties: { k: { type: 'string' }, v: { type: 'string' } } } }
    }
  };
  return {
    name: 'product_translations',
    strict: true,
    schema: {
      type: 'object', additionalProperties: false, required: ['items'],
      properties: { items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'en', 'zh'], properties: { id: { type: 'integer' }, en: one, zh: one } } } }
    }
  };
})();

export function inputOf(batch: Src[]): string {
  return JSON.stringify({ items: batch.map((s) => ({ id: s.id, name: s.name, brand: s.brand, kind: s.kind, tags: s.tags, desc: s.desc, specs: s.specs })) });
}

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
/** 1 言語分を読む（形が崩れていれば null） */
export function parseTr(x: unknown): Tr | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const n = str(o.name, 80);
  if (!n) return null;
  const t = Array.isArray(o.tags) ? o.tags.map((v) => str(v, 24)).filter(Boolean).slice(0, 4) : [];
  const s = Array.isArray(o.specs)
    ? o.specs.map((v) => (v && typeof v === 'object' ? [str((v as { k?: unknown }).k, 24), str((v as { v?: unknown }).v, 40)] as [string, string] : null))
      .filter((v): v is [string, string] => !!v && !!v[0] && !!v[1]).slice(0, 3)
    : [];
  return { n, t, d: str(o.desc, 160), s };
}

const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/;
const CJK = /[㐀-鿿豈-﫿]/;
/** 訳の検査。問題があれば理由（空なら合格） */
export function checkTr(src: Src, tr: Tr, lang: I18nLang): string[] {
  const issues: string[] = [];
  const all = [tr.n, ...tr.t, tr.d, ...tr.s.flat()].join(' ');
  if (lang === 'en' && (KANA.test(all) || CJK.test(all))) issues.push('日本語が残った');
  if (lang === 'zh-Hans' && KANA.test(all)) issues.push('かなが残った');
  if (lang === 'en' && tr.n.length > 70) issues.push('名前が長い');
  if (lang === 'zh-Hans' && tr.n.length > 32) issues.push('名前が長い');
  // 規格名（KN95・USB-C など）は名前かタグに残す（ai.ts の validate と同じ考え）
  const kept = new Set(standardsOf([tr.n, ...tr.t].join(' ')));
  const lost = standardsOf([src.name, ...src.tags].join(' ')).filter((s) => !kept.has(s));
  if (lost.length) issues.push(`規格名が抜けた（${lost.join('・')}）`);
  return issues;
}

type ChatResponse = {
  choices?: { message?: { content?: string }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
};

/** 1 回呼ぶ。id → 言語 → 訳 */
async function ask(apiKey: string, route: Route, batch: Src[]): Promise<{ out: Map<number, Partial<Record<I18nLang, Tr>>>; input: number; output: number }> {
  const data = await getJson<ChatResponse>(
    'OpenAI',
    'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: route.model,
        messages: [{ role: 'system', content: SYSTEM_TR }, { role: 'user', content: inputOf(batch) }],
        response_format: { type: 'json_schema', json_schema: TR_SCHEMA },
        reasoning_effort: route.effort,
        verbosity: 'low',
        prompt_cache_key: `oktier-i18n-${TV}`,
        max_completion_tokens: MAX_OUT
      })
    },
    { timeoutMs: 60000 }
  );
  const out = new Map<number, Partial<Record<I18nLang, Tr>>>();
  const text = data.choices?.[0]?.message?.content;
  if (text) {
    try {
      const j = JSON.parse(text) as { items?: { id?: unknown; en?: unknown; zh?: unknown }[] };
      for (const x of j.items ?? []) {
        const id = Number(x.id);
        if (!batch.some((s) => s.id === id)) continue;
        const m: Partial<Record<I18nLang, Tr>> = {};
        for (const lang of I18N_LANGS) { const tr = parseTr((x as Record<string, unknown>)[FIELD[lang]]); if (tr) m[lang] = tr; }
        out.set(id, m);
      }
    } catch { /* 読めなければ空（この組は次の回にやり直す） */ }
  }
  return { out, input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 };
}

/** D1 の必要な形だけ（Worker の D1Database と、クロールの LocalD1 の両方） */
type Db = Pick<D1Database, 'prepare'>;

type Row = { product_id: number; lang: string; src_hash: string; name: string | null; tags: string | null; descr: string | null; specs: string | null; tv: number | null };

export interface StageResult { todo: number; calls: number; done: number; failed: number; skipped: number; issues: Record<string, number>; input: number; output: number; stop?: string }

/**
 * 訳の段。srcs（一覧の順＝訳す順）のうち、訳が無い・元が変わった・版が古い品を BATCH 件ずつ訳して product_i18n に書く。
 * 検査に通らなかった言語は名前を空（NULL）で書く（同じ元のあいだは訳し直さない。画面は日本語のまま出す）。
 * 予約が通らない（今日の枠の 90% を超える）・maxItems に達した・deadline を過ぎたら止める
 */
export async function translateStage(o: {
  db: Db; apiKey: string; route: Route; budget: Pick<AiBudget, 'reserve' | 'settle'>;
  srcs: Src[]; maxItems: number; deadline: number; now: number; log?: (s: string) => void;
}): Promise<StageResult> {
  const r: StageResult = { todo: 0, calls: 0, done: 0, failed: 0, skipped: 0, issues: {}, input: 0, output: 0 };
  const have = new Map<string, Row>();
  for (const x of (await o.db.prepare('SELECT product_id, lang, src_hash, name, tags, descr, specs, tv FROM product_i18n').all<Row>()).results) have.set(`${x.product_id}:${x.lang}`, x);
  const seen = new Set<number>();
  const todo = o.srcs.filter((s) => {
    if (seen.has(s.id)) return false;
    seen.add(s.id);
    const h = srcHash(s);
    return I18N_LANGS.some((l) => { const x = have.get(`${s.id}:${l}`); return !x || x.src_hash !== h || x.tv !== TV; });
  });
  r.todo = todo.length;
  const list = todo.slice(0, o.maxItems);
  r.skipped = todo.length - list.length;
  const put = o.db.prepare(
    `INSERT INTO product_i18n (product_id, lang, src_lang, src_hash, name, tags, descr, specs, model, tv, updated_at) VALUES (?, ?, 'ja', ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(product_id, lang) DO UPDATE SET src_hash = excluded.src_hash, name = excluded.name, tags = excluded.tags, descr = excluded.descr,
       specs = excluded.specs, model = excluded.model, tv = excluded.tv, updated_at = excluded.updated_at`
  );
  for (let i = 0; i < list.length; i += BATCH) {
    // 1 回の呼び出し（最長 60 秒）が締め切りに収まるときだけ呼ぶ
    if (Date.now() + 65_000 > o.deadline) { r.stop = '時間切れ'; r.skipped += list.length - i; break; }
    const batch = list.slice(i, i + BATCH);
    const input = inputOf(batch);
    const t = await o.budget.reserve(o.route.model, estimateTokens(SYSTEM_TR + input + JSON.stringify(TR_SCHEMA)) + MAX_OUT);
    if (!t) { r.stop = '今日の枠'; r.skipped += list.length - i; break; }
    let a: Awaited<ReturnType<typeof ask>>;
    try {
      a = await ask(o.apiKey, o.route, batch);
    } catch (err) {
      await o.budget.settle(t, 0, 0);
      o.log?.(`訳：呼び出しに失敗（${redact(String(err)).slice(0, 160)}）`);
      r.failed += batch.length;
      continue;
    }
    await o.budget.settle(t, a.input, a.output);
    r.calls++; r.input += a.input; r.output += a.output;
    for (const s of batch) {
      const got = a.out.get(s.id);
      // 応答に無かった品は書かない（次の回にやり直す）
      if (!got) { r.failed++; continue; }
      const h = srcHash(s);
      for (const lang of I18N_LANGS) {
        const tr = got[lang];
        const issues = tr ? checkTr(s, tr, lang) : ['応答なし'];
        for (const k of issues) { const key = k.replace(/（.*$/, ''); r.issues[key] = (r.issues[key] ?? 0) + 1; }
        const ok = tr && !issues.length ? tr : null;
        await put.bind(s.id, lang, h, ok?.n ?? null, ok ? JSON.stringify(ok.t) : null, ok?.d || null, ok ? JSON.stringify(ok.s) : null, o.route.model, TV, o.now).run();
      }
      r.done++;
    }
  }
  return r;
}

/** 画面が読む訳の表（ids の品だけ。訳が無い・検査に通らなかった品は入れない）。KV の i18n:<言語> の中身 */
export async function i18nMap(db: Db, lang: I18nLang, ids: Iterable<number>): Promise<string> {
  const want = new Set(ids);
  const items: Record<string, { n: string; t?: string[]; d?: string; s?: [string, string][] }> = {};
  const rows = (await db.prepare('SELECT product_id, name, tags, descr, specs FROM product_i18n WHERE lang = ? AND name IS NOT NULL AND tv = ?').bind(lang, TV).all<Row>()).results;
  for (const x of rows.sort((a, b) => a.product_id - b.product_id)) {
    if (!want.has(x.product_id) || !x.name) continue;
    const t = x.tags ? (JSON.parse(x.tags) as string[]) : [];
    const s = x.specs ? (JSON.parse(x.specs) as [string, string][]) : [];
    items[x.product_id] = { n: x.name, ...(t.length ? { t } : {}), ...(x.descr ? { d: x.descr } : {}), ...(s.length ? { s } : {}) };
  }
  return JSON.stringify({ lang, tv: TV, items });
}
