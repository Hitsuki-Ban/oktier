// 画面（public/）が使う多言語の部品。scripts/build-i18n.ts がこれを public/i18n.js にまとめる（カタログは __CATALOGS__ に埋める）
export { LOCALES, DEFAULT_LOCALE, resolve } from './locale';
export { yen, num, date } from './format';
import { DEFAULT_LOCALE } from './locale';

declare const __CATALOGS__: Record<string, Record<string, string>>;
/** 言語ごとの画面の言葉（ja・en・zh-Hans。en・zh-Hans はデータの言葉も持つ） */
export const CATALOGS: Record<string, Record<string, string>> = __CATALOGS__;

let cur: Record<string, string> = CATALOGS[DEFAULT_LOCALE];
let curLocale: string = DEFAULT_LOCALE;
/** 使う言語を決める（カタログが無い言語なら日本語） */
export function setLocale(locale: string) {
  curLocale = CATALOGS[locale] ? locale : DEFAULT_LOCALE;
  cur = CATALOGS[curLocale];
}
export const locale = () => curLocale;

/** カタログの言葉を、{名前} をパラメータで埋めて返す。今の言語に無ければ日本語、それも無ければキーそのもの */
export function t(key: string, params: Record<string, string | number> = {}): string {
  const s = cur[key] ?? CATALOGS[DEFAULT_LOCALE][key] ?? key;
  return s.replace(/\{(\w+)\}/g, (_, k: string) => (k in params ? String(params[k]) : `{${k}}`));
}

/** 今の言語のカタログにあれば、その言葉（パラメータを埋めて）。無ければ undefined（データの言葉を訳すときに、訳せない物を日本語のまま残すため） */
export function tx(key: string, params: Record<string, string | number> = {}): string | undefined {
  const s = cur[key];
  return s === undefined ? undefined : s.replace(/\{(\w+)\}/g, (_, k: string) => (k in params ? String(params[k]) : `{${k}}`));
}

/** 保存した選択：localStorage（oktier.lang、JSON の文字列）→ cookie の lang= */
export function savedLang(stored: string | null, cookie: string): string | null {
  if (stored) { try { const v = JSON.parse(stored); if (typeof v === 'string' && v) return v; } catch { return stored; } }
  const m = /(?:^|;\s*)lang=([^;]*)/.exec(cookie);
  return m ? decodeURIComponent(m[1]) : null;
}

let jaIndex: Map<string, string> | null = null;
/** 日本語のカタログで text と一字一句同じ言葉のキー（prefix で始まる物だけ）。データの日本語（ゲームの理由・評価の言葉）を今の言語に訳すため */
export function keyOfJa(prefix: string, text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  if (!jaIndex) {
    jaIndex = new Map();
    for (const [k, v] of Object.entries(CATALOGS[DEFAULT_LOCALE])) if (!jaIndex.has(`${k.split('.').slice(0, -1).join('.')}|${v}`)) jaIndex.set(`${k.split('.').slice(0, -1).join('.')}|${v}`, k);
  }
  return jaIndex.get(`${prefix}|${text}`);
}
