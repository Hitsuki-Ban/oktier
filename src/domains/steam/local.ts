// ゲーム版：英語・中国語（簡体字）の画面に出す作品名・短い説明・その言語の対応。
// Steam の appdetails（l=english / l=schinese）から、画面に出ている品だけ取り、KV の gloc に 1 つにまとめて置く（書き込みは 1 回に 1 度まで）。
// D1 には書かない。公式の訳が無いゲームは、Steam が英語の名前・説明を返す（そのまま使う）。
import { clip, dayOf, dueAppids, levelOf, plain, prune, shownAppids } from './details';

export const GLOC_KEY = 'gloc';
const STORE = 'https://store.steampowered.com';

/** 画面の言語 → Steam の言語名と、supported_languages の中でのその言語の書き方 */
export const LOCAL_LANGS = {
  en: { l: 'english', word: 'English' },
  'zh-Hans': { l: 'schinese', word: '简体中文' }
} as const;
export type LocalLang = keyof typeof LOCAL_LANGS;
export const isLocalLang = (x: string | null | undefined): x is LocalLang => !!x && Object.hasOwn(LOCAL_LANGS, x);

/** 1 言語分。n = 作品名、d = 短い説明、lv = その言語の対応（0 なし・1 字幕や画面・2 音声も） */
export interface LocalText { n?: string; d?: string; lv: 0 | 1 | 2 }
/** 1 本分。言語ごと＋取った日。x = Steam がデータを返さなかった */
export interface LocalEntry { en?: LocalText; 'zh-Hans'?: LocalText; at: number; x?: 1 }
export interface LocalStore { v: 1; items: Record<string, LocalEntry> }

export const localUrl = (appid: number, lang: LocalLang) =>
  `${STORE}/api/appdetails?${new URLSearchParams({ appids: String(appid), cc: 'JP', l: LOCAL_LANGS[lang].l, filters: 'basic' })}`;

/** appdetails の返事から 1 言語分。返らなければ undefined */
export function parseLocal(reply: unknown, appid: number, lang: LocalLang): LocalText | undefined {
  const e = (reply as Record<string, { success?: boolean; data?: { name?: string; short_description?: string; supported_languages?: string } | [] }> | undefined)?.[String(appid)];
  const d = e?.success && e.data && !Array.isArray(e.data) ? e.data : undefined;
  if (!d) return undefined;
  const out: LocalText = { lv: levelOf(d.supported_languages, LOCAL_LANGS[lang].word) };
  const n = plain(d.name ?? '').slice(0, 120);
  if (n) out.n = n;
  const desc = clip(plain(d.short_description ?? ''), lang === 'en' ? 300 : 160);
  if (desc) out.d = desc;
  return out;
}

/** 画面に返す 1 言語分（appid → n・d・lv）。返らなかった品は入れない */
export function pickLang(raw: string | null | undefined, lang: LocalLang): { v: 1; items: Record<string, LocalText> } {
  const items: Record<string, LocalText> = {};
  try {
    const s = raw ? JSON.parse(raw) as LocalStore : null;
    for (const [k, g] of Object.entries(s?.items ?? {})) { const x = !g.x && g[lang]; if (x) items[k] = x; }
  } catch { /* 壊れていれば空 */ }
  return { v: 1, items };
}

export interface LocalOpts {
  tiersJson: string | null | undefined;
  current: string | null | undefined;
  fetchJson: (url: string) => Promise<unknown>;
  put: (value: string) => Promise<void>;
  /** 1 回に取る本数（1 本で言語の数だけ呼ぶ） */
  perRun: number;
  gapMs: number;
  deadline: number;
  nowSec: number;
  sleep?: (ms: number) => Promise<void>;
}

/** 画面に出ている品のうち、まだ無い・古い物を perRun 本まで、全言語ぶん取って KV に置く。429 などが出たらこの回はやめる */
export async function refreshLocal(o: LocalOpts): Promise<{ shown: number; have: number; due: number; fetched: number; missing: number; failed: number; pruned: number; stopped?: string; bytes?: number }> {
  const wait = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const day = dayOf(o.nowSec);
  let store: LocalStore = { v: 1, items: {} };
  try { const p = o.current ? JSON.parse(o.current) as LocalStore : null; if (p?.items) store = p; } catch { /* 作り直す */ }
  const shown = shownAppids(o.tiersJson);
  const due = dueAppids(shown, store, day);
  let fetched = 0, missing = 0, failed = 0, calls = 0;
  let stopped: string | undefined;
  outer: for (const id of due.slice(0, o.perRun)) {
    const g: LocalEntry = { at: day };
    for (const lang of Object.keys(LOCAL_LANGS) as LocalLang[]) {
      if (Date.now() > o.deadline) { stopped = 'deadline'; break outer; }
      if (calls++) await wait(o.gapMs);
      try {
        const t = parseLocal(await o.fetchJson(localUrl(id, lang)), id, lang);
        if (!t) { g.x = 1; break; }
        g[lang] = t;
      } catch (e) {
        failed++;
        stopped = String((e as Error)?.message ?? e).slice(0, 80);
        break outer;
      }
    }
    if (g.x) { delete g.en; delete g['zh-Hans']; missing++; }
    store.items[id] = g;
    fetched++;
  }
  const pruned = prune(store, shown, day);
  const have = shown.filter((id) => store.items[id] && !store.items[id].x).length;
  const r = { shown: shown.length, have, due: due.length, fetched, missing, failed, pruned, ...(stopped ? { stopped } : {}) };
  if (!fetched && !pruned) return r;
  const v = JSON.stringify(store);
  if (v !== o.current) await o.put(v);
  return { ...r, bytes: v.length };
}
