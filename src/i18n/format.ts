// 数・お金・日付の書式。お金は「¥1,234」のまま（Intl の通貨書式は日本語で全角の「￥」になるので使わない）。
// 日付はいつも日本時間（セールの区切りが日本時間のため）。

const nf = new Map<string, Intl.NumberFormat>();
const numFmt = (locale: string) => {
  let f = nf.get(locale);
  if (!f) { f = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }); nf.set(locale, f); }
  return f;
};

/** 3 桁区切りの整数 */
export const num = (n: number, locale = 'ja'): string => numFmt(locale).format(Math.round(n));

/** 円。半角の「¥」と 3 桁区切り（例 ¥1,234）。言語が変わっても同じ */
export const yen = (n: number): string => `¥${num(n, 'en')}`;

/** 日付（日本時間）。t は Date かミリ秒（tiers の updatedAt などの秒は ×1000 して渡す）。opts は Intl.DateTimeFormat のもの（timeZone は常に Asia/Tokyo） */
export function date(t: Date | number, locale = 'ja', opts: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric' }): string {
  return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'Asia/Tokyo' }).format(typeof t === 'number' ? new Date(t) : t);
}
