// 画面の日本語を、言語に依らないコード（＋パラメータ）に置き換える表。
// フェーズ 1a では tiers.json に日本語と並べてコードも出すだけ（画面はまだ日本語の欄を使う）。
// 逆引き（日本語 → コード）は ja.ts のカタログから作るので、カタログと食い違わない。逆引きできなければ undefined。
import { JA } from './ja';

/** コード。パラメータがあるときだけ [コード, パラメータ] */
export type Code = string | [string, Record<string, number>];

export { KIND_CODES, KIND_BY_CODE, kindCode, GENRE_ALIASES, GENRE_IDS, GENRE_NAMES, genreId } from './keys';
import { genreId } from './keys';

// ───────── 日本語 → コードの逆引き（カタログの文から正規表現を作る） ─────────
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
type Rule = { code: string; re: RegExp; keys: string[] };
function rules(prefix: string): Rule[] {
  return Object.entries(JA)
    .filter(([k]) => k.startsWith(prefix + '.'))
    .map(([k, s]) => {
      const keys: string[] = [];
      const re = new RegExp('^' + esc(s).replace(/\\\{(\w+)\\\}/g, (_, n: string) => { keys.push(n); return '(\\d+)'; }) + '$');
      return { code: k.slice(prefix.length + 1), re, keys };
    });
}
const RULES = { reason: rules('reason'), short: rules('short'), trend: rules('trend'), rec: rules('rec') };
function back(list: Rule[], text: string | null | undefined): Code | undefined {
  if (!text) return undefined;
  for (const r of list) {
    const m = r.re.exec(text);
    if (!m) continue;
    return r.keys.length ? [r.code, Object.fromEntries(r.keys.map((k, i) => [k, Number(m[i + 1])]))] : r.code;
  }
  return undefined;
}

/** 理由（why）→ コード */
export const reasonCode = (s: string | null | undefined) => back(RULES.reason, s);
/** 短い理由（w）→ コード */
export const shortCode = (s: string | null | undefined) => back(RULES.short, s);
/** 値動き（tr）→ コード */
export const trendCode = (s: string | null | undefined) => back(RULES.trend, s);
/** 最安の記録（rec）→ コード */
export const recCode = (s: string | null | undefined) => back(RULES.rec, s);
/** 順位（rk「家電 12位」）→ [楽天の大ジャンル ID, 順位]。ジャンルが楽天に無ければ undefined */
export function rankCode(s: string | null | undefined): [string, number] | undefined {
  const m = s ? /^(.+) (\d+)位$/.exec(s) : null;
  const gid = m ? genreId(m[1]) : undefined;
  return m && gid ? [gid, Number(m[2])] : undefined;
}
