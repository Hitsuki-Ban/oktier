// tiers.json の各項目に、言語に依らないコードを足す（buildTiers の opts.codes に渡す）
import type { TierCodes } from '../engine/tiers';
import { reasonCode, shortCode, trendCode, recCode, rankCode, kindCode, genreId } from './codes';

const FIELD_RE: Record<string, RegExp> = Object.fromEntries(['tr', 'rec', 'rk', 'g'].map((k) => [k, new RegExp(`[,{]"${k}":("(?:[^"\\\\]|\\\\.)*")`)]));
function strField(json: string, key: string): string | undefined {
  // 「,"key":"」は文字列の中には現れない（中の " は必ず \" になる）ので、上の段の欄だけに当たる（ネストした欄に同じ名前は無い）
  const m = FIELD_RE[key].exec(json);
  return m ? (JSON.parse(m[1]) as string) : undefined;
}
/** 多言語の土台：日本語の欄（why・w・tr・rec・rk・g・ai.kind）と並べて、言語に依らないコードを足す。
 *  画面はまだ日本語の欄を使う。コードにできない言葉は欄ごと出さない */
function codesOf(x: { reason: string; short: string; ai: string | null }, card: string): { top: string; card: string } {
  // カードは parse しない（CPU の節約。BuildRow.card の説明どおり）
  const c = { tr: strField(card, 'tr'), rec: strField(card, 'rec'), rk: strField(card, 'rk'), g: strField(card, 'g') };
  const kind = x.ai ? (JSON.parse(x.ai) as { kind?: string }).kind : undefined; // ai は小さく、中の specs に同じ名前があり得るので parse
  const add = (o: Record<string, unknown>) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `,"${k}":${JSON.stringify(v)}`).join('');
  const top = add({ wc: reasonCode(x.reason), wsc: shortCode(x.short) });
  const extra = add({ tc: trendCode(c.tr), rcd: recCode(c.rec), kc: kindCode(kind), gid: genreId(c.g), rk2: rankCode(c.rk) });
  return { top, card: extra ? card.slice(0, -1) + extra + '}' : card };
}

let failed = 0;
/** buildTiers の opts.codes に渡す。失敗してもコードなしで出す（セール中に組み立てを止めない）。ログは最初の 1 回だけ */
export const addCodes: TierCodes = (x, card) => {
  try {
    return codesOf(x, card);
  } catch (err) {
    if (failed++ === 0) console.log(`多言語コード：付けられない品があったので、コードなしで出します（${String(err).slice(0, 120)}）`);
    return { top: '', card };
  }
};
