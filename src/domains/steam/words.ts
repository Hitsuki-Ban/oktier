// ゲーム版：カードの一言（遊んだ人の声）。Steam のレビュー（「参考になった」順の上位）を AI で 1 行にまとめ、KV gdetail の w に置く。
// 値段の話はしない（値段の理由は詳しい画面と注意の札に残す）。面白さと向き不向きだけを、レビューで多くの人が言っていることから。
// AI の枠は本体と同じ（本番 D1 の ai_budget に予約してから呼ぶ。src/aiBudget.ts）。D1 の商品の行には書かない。
import { getJson, redact } from '../../lib/http';
import { estimateTokens, type AiBudget } from '../../aiBudget';
import type { Route } from '../../ai';
import { dayOf, type DetailStore } from './details';

const API = 'https://api.steampowered.com';
/** プロンプトの版。上げると全部作り直す */
export const WV = 2;
/** 作り直す間（日）。作れなかった品（x）は早めにやり直す */
export const WORD_DAYS = 30;
const RETRY_DAYS = 2;
/** 一覧から外れてこれだけたった品は消す */
const KEEP_DAYS = 21;
/** 1 回の呼び出しに入れる本数 */
export const BATCH = 4;
export const MAX_OUT = 4000;

/** 1 本分。ja = 一言（面白さの核）、no = 向き不向き（詳しい画面）、en・zh = 一言の訳、at = 作った日（日本時間の日番号）、n = 読んだレビューの数、v = 版、x = 作れなかった（レビューが中身を語っていない・検査に通らない） */
export interface Word { ja?: string; no?: string; en?: string; zh?: string; at: number; n: number; v: number; x?: 1 }
export type WordStore = DetailStore & { w?: Record<string, Word> };

/** レビューの本文（「参考になった」順）。day_range 0＝期間で絞らない。言語ごとに取る */
export const reviewTextUrl = (appid: number, lang: 'japanese' | 'english') =>
  `${API}/IUserReviewsService/GetAppReviews/v1/?${new URLSearchParams({
    input_json: JSON.stringify({ appid, purchase_type: 1, num_per_page: 12, day_range: 0, languages: [lang], display_language: 'japanese' })
  })}`;

export interface Review { text: string; up: boolean; hours: number }
interface RawReview { review?: unknown; voted_up?: unknown; author?: { playtime_forever?: unknown; playtime_at_review?: unknown } }

/** 返事からレビューを読む。短すぎる物（中身の無い一言）は除き、長い物は切る */
export function parseReviews(j: unknown): Review[] {
  const r = (j as { response?: { reviews?: RawReview[] }; reviews?: RawReview[] } | null);
  const list = r?.response?.reviews ?? r?.reviews ?? [];
  const out: Review[] = [];
  for (const x of list) {
    const text = String(x.review ?? '').replace(/\[\/?[a-z0-9*]+(=[^\]]*)?\]/gi, ' ').replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
    if ([...text].length < 30) continue;
    const min = Number(x.author?.playtime_at_review ?? x.author?.playtime_forever ?? 0);
    out.push({ text: [...text].slice(0, 500).join(''), up: x.voted_up === true, hours: Number.isFinite(min) ? Math.round(min / 60) : 0 });
  }
  return out;
}

/** AI に渡す 1 本分の材料 */
export interface WordSrc { id: number; name: string; desc?: string; reviews: Review[] }

export const SYSTEM_W = `あなたは Steam のゲームのキャッチコピーを書く編集者です。遊んだ人のレビューを読み、「これ面白そう」と一目で思える一言を書きます。

ゲームごとに ja・no・en・zh を返します。
- ja：何をして遊ぶゲームで、なぜ面白いのかが一読でわかる一言を、12〜26 字で。形は「何をするか、＋面白さ」。前半に遊ぶ中身を具体的な動詞で、後半にその面白さの正体（〜の緊張感・〜する快感・〜が笑える・〜がクセになる・〜の手応え など、レビューが言っている気持ち）を置く（例：崩れそうな橋を組んで車を渡す、失敗まで笑える物理パズル／拾った物を組み合わせ、無人島で生き延びる工夫の楽しさ／倒すほど強くなる、あと一回が止まらない周回）。何をするかだけで終わらせない。
  - 声に出して自然に読める日本語で。助詞を省いて漢字を詰め込まない。
  - 体言止めでよい。句点（。）は付けない。読点は 1 つまで。
  - 「楽しい」「魅力」「爽快」「おすすめ」「〜できる」だけで済ませない。ジャンル名の言い換え（例：本格的な FPS）にしない。
  - 欠点・注意・向き不向きは書かない（no に書く）。
- no：向き不向きか注意を 1 つだけ、6〜20 字で（例：ソロだと忙しい／後半は作業の繰り返し／数時間で終わる）。日本語に対応しているかどうかは書かない（別に表示する）。レビューの多くが言うことがなければ空。
- どちらも、レビューの多くが言っていることだけ。1 人だけの意見や、あなたの知識・想像は入れない。
- 値段・セール・割引・お得さ・点数・「好評」などの評価の言葉、ネタバレ、誇張（神ゲー・必ずハマる など）、絵文字、かぎ括弧、ゲーム名は使わない。
- レビューがゲームの中身を語っていない（冗談・ネタ・一言だけ・不具合の話だけ）なら、全部を空にする。
- en：ja を自然な英語で 50 字以内。zh：ja を简体中文で 20 字以内。`;

export const W_SCHEMA = {
  name: 'game_words',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['items'],
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'ja', 'no', 'en', 'zh'],
          properties: { id: { type: 'integer' }, ja: { type: 'string' }, no: { type: 'string' }, en: { type: 'string' }, zh: { type: 'string' } }
        }
      }
    }
  }
} as const;

export function inputOfW(batch: WordSrc[]): string {
  return batch.map((g) => [
    `# id ${g.id}：${g.name}`,
    g.desc ? `ストアの説明：${g.desc}` : '',
    'レビュー（参考になった順。👍 おすすめ / 👎 おすすめしない、遊んだ時間）：',
    ...g.reviews.map((r) => `- ${r.up ? '👍' : '👎'} ${r.hours}時間：${r.text}`)
  ].filter(Boolean).join('\n')).join('\n\n');
}

const len = (s: string) => [...s].length;
/** 値段・評価の言葉（一言に入れない） */
const PRICEY = /(円|¥|￥|セール|割引|値引|安い|安く|お得|コスパ|\d+\s*%|好評|不評|高評価|低評価|神ゲー|ネタバレ|sale|discount|cheap|price|折扣|便宜|特价)/i;

export interface Got { ja: string; no: string; en: string; zh: string }

/** 英語・中国語・向き不向きは長すぎれば捨てる（今の画面は日本語だけ。日本語の一言は残す） */
export function trimWord(w: Got): Got {
  return { ja: w.ja.replace(/。$/, ''), no: len(w.no) <= 26 ? w.no.replace(/。$/, '') : '', en: len(w.en) <= 80 ? w.en : '', zh: len(w.zh) <= 30 ? w.zh : '' };
}

/** 検査。通らなければ理由 */
export function checkWord(w: Got, name: string): string[] {
  const out: string[] = [];
  if (len(w.ja) < 8 || len(w.ja) > 30) out.push(`ja の長さ（${len(w.ja)}）`);
  if (/(楽しい|魅力|爽快|おすすめ|できる)$/.test(w.ja)) out.push('決まり文句');
  if (PRICEY.test(w.ja) || PRICEY.test(w.no) || PRICEY.test(w.en) || PRICEY.test(w.zh)) out.push('値段・評価の言葉');
  if (/[「」『』"“”]/.test(w.ja + w.no)) out.push('括弧');
  if (/[\u{1F300}-\u{1FAFF}☀-➿]/u.test(w.ja + w.en + w.zh)) out.push('絵文字');
  if (name && len(name) >= 4 && (w.ja + w.no).includes(name)) out.push('ゲーム名');
  return out;
}

type ChatResponse = { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };

export async function askWords(apiKey: string, route: Route, batch: WordSrc[]): Promise<{ out: Map<number, Got>; input: number; output: number }> {
  const data = await getJson<ChatResponse>('OpenAI', 'https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: route.model,
      messages: [{ role: 'system', content: SYSTEM_W }, { role: 'user', content: inputOfW(batch) }],
      response_format: { type: 'json_schema', json_schema: W_SCHEMA },
      reasoning_effort: route.effort,
      verbosity: 'low',
      prompt_cache_key: `oktier-gword-${WV}`,
      max_completion_tokens: MAX_OUT
    })
  }, { timeoutMs: 90000 });
  const out = new Map<number, Got>();
  const text = data.choices?.[0]?.message?.content;
  if (text) {
    try {
      for (const x of (JSON.parse(text) as { items?: { id?: unknown; ja?: unknown; no?: unknown; en?: unknown; zh?: unknown }[] }).items ?? []) {
        const id = Number(x.id);
        if (!batch.some((g) => g.id === id)) continue;
        out.set(id, { ja: String(x.ja ?? '').trim(), no: String(x.no ?? '').trim(), en: String(x.en ?? '').trim(), zh: String(x.zh ?? '').trim() });
      }
    } catch { /* 読めなければ空（次の回にやり直す） */ }
  }
  return { out, input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 };
}

/** 一覧（KV tiers）から、画面に出ている品の appid と名前を Tier の上から */
export function shownGames(tiersJson: string | null | undefined): { id: number; name: string }[] {
  if (!tiersJson) return [];
  const order: Record<string, number> = { S: 0, A: 1, B: 2, T: 3, C: 4 };
  const its = (JSON.parse(tiersJson) as { items?: { t: string; c: { key?: string; n?: string } }[] }).items ?? [];
  const out: { id: number; name: string }[] = [];
  const seen = new Set<number>();
  for (const it of [...its].sort((a, b) => (order[a.t] ?? 9) - (order[b.t] ?? 9))) {
    const m = it.c.key?.match(/^steam:(\d+)$/);
    const id = m ? Number(m[1]) : 0;
    if (id && !seen.has(id)) { seen.add(id); out.push({ id, name: it.c.n ?? '' }); }
  }
  return out;
}

/** 作る順：まだ無い物・版が古い物（Tier の上から）→ 古い物（古い順） */
export function dueWords(shown: number[], w: Record<string, Word>, day: number): number[] {
  const missing = shown.filter((id) => !w[id] || w[id].v !== WV);
  const stale = shown
    .filter((id) => { const x = w[id]; return x && x.v === WV && day - x.at >= (x.x ? RETRY_DAYS : WORD_DAYS); })
    .sort((a, b) => w[a].at - w[b].at);
  return [...missing, ...stale];
}

export interface WordOpts {
  tiersJson: string | null | undefined;
  /** KV gdetail の今の値（説明もここから読む） */
  current: string | null | undefined;
  fetchJson: (url: string) => Promise<unknown>;
  put: (value: string) => Promise<void>;
  apiKey: string;
  route: Route;
  budget: Pick<AiBudget, 'reserve' | 'settle'>;
  perRun: number;
  gapMs: number;
  deadline: number;
  nowSec: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (s: string) => void;
}

export interface WordResult { shown: number; have: number; due: number; reviewed: number; calls: number; made: number; empty: number; bad: number; failed: number; pruned: number; input: number; output: number; issues: Record<string, number>; stop?: string; bytes?: number }

/** 画面に出ている品のうち、一言が無い・古い物を perRun 本まで作り、KV gdetail の w に置く */
export async function refreshWords(o: WordOpts): Promise<WordResult> {
  const wait = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const day = dayOf(o.nowSec);
  let store: WordStore = { v: 1, items: {} };
  try { const p = o.current ? JSON.parse(o.current) as WordStore : null; if (p?.items) store = p; } catch { /* 壊れていれば作り直す */ }
  const w = store.w ?? {};
  const games = shownGames(o.tiersJson);
  const nameOf = new Map(games.map((g) => [g.id, g.name]));
  const shown = games.map((g) => g.id);
  const due = dueWords(shown, w, day);
  const r: WordResult = { shown: shown.length, have: 0, due: due.length, reviewed: 0, calls: 0, made: 0, empty: 0, bad: 0, failed: 0, pruned: 0, input: 0, output: 0, issues: {} };
  let changed = false;
  const list = due.slice(0, o.perRun);
  for (let i = 0; i < list.length && !r.stop; i += BATCH) {
    // レビューを読む（日本語。少なければ英語も）。1 本 1〜2 回
    const batch: WordSrc[] = [];
    for (const id of list.slice(i, i + BATCH)) {
      if (Date.now() + 100_000 > o.deadline) { r.stop = '時間切れ'; break; }
      try {
        if (r.reviewed) await wait(o.gapMs);
        let reviews = parseReviews(await o.fetchJson(reviewTextUrl(id, 'japanese'))).slice(0, 8);
        if (reviews.length < 4) { await wait(o.gapMs); reviews = [...reviews, ...parseReviews(await o.fetchJson(reviewTextUrl(id, 'english'))).slice(0, 8 - reviews.length)]; }
        r.reviewed++;
        if (reviews.length < 2) { w[id] = { at: day, n: reviews.length, v: WV, x: 1 }; r.empty++; changed = true; continue; }
        batch.push({ id, name: nameOf.get(id) ?? '', desc: store.items[id]?.d, reviews });
      } catch (e) {
        r.failed++;
        r.stop = `レビュー：${String((e as Error)?.message ?? e).slice(0, 80)}`;
        break;
      }
    }
    if (!batch.length) continue;
    const input = inputOfW(batch);
    const t = await o.budget.reserve(o.route.model, estimateTokens(SYSTEM_W + input + JSON.stringify(W_SCHEMA)) + MAX_OUT);
    if (!t) { r.stop = '今日の枠'; break; }
    let a: Awaited<ReturnType<typeof askWords>>;
    try {
      a = await askWords(o.apiKey, o.route, batch);
    } catch (err) {
      await o.budget.settle(t, 0, 0);
      o.log?.(`一言：呼び出しに失敗（${redact(String(err)).slice(0, 160)}）`);
      r.failed += batch.length;
      continue;
    }
    await o.budget.settle(t, a.input, a.output);
    r.calls++; r.input += a.input; r.output += a.output;
    for (const g of batch) {
      const raw = a.out.get(g.id);
      if (!raw) { r.failed++; continue; }
      const got = trimWord(raw);   // 応答に無かった品は書かない（次の回にやり直す）
      changed = true;
      if (!got.ja) { w[g.id] = { at: day, n: g.reviews.length, v: WV, x: 1 }; r.empty++; continue; }
      const issues = checkWord(got, g.name);
      for (const k of issues) { const key = k.replace(/（.*$/, ''); r.issues[key] = (r.issues[key] ?? 0) + 1; }
      if (issues.length) { w[g.id] = { at: day, n: g.reviews.length, v: WV, x: 1 }; r.bad++; continue; }
      w[g.id] = { ja: got.ja, ...(got.no ? { no: got.no } : {}), ...(got.en ? { en: got.en } : {}), ...(got.zh ? { zh: got.zh } : {}), at: day, n: g.reviews.length, v: WV };
      r.made++;
    }
  }
  // 一覧に無く、KEEP_DAYS 日より前に作った物は消す
  const keep = new Set(shown.map(String));
  for (const [k, x] of Object.entries(w)) if (!keep.has(k) && day - x.at > KEEP_DAYS) { delete w[k]; r.pruned++; changed = true; }
  r.have = shown.filter((id) => w[id]?.ja).length;
  if (!changed) return r;
  store.w = w;
  const v = JSON.stringify(store);
  if (v !== o.current) await o.put(v);
  return { ...r, bytes: v.length };
}
