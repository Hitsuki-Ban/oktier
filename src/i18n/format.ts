// 数・お金・日付の書式。お金は「¥1,234」のまま（Intl の通貨書式は日本語で全角の「￥」になるので使わない）。
// 日付はいつも日本時間（セールの区切りが日本時間のため）。

const nf = new Map<string, Intl.NumberFormat>();
const numFmt = (locale: string, digits: number) => {
  const k = `${locale}:${digits}`;
  let f = nf.get(k);
  if (!f) { f = new Intl.NumberFormat(locale, { maximumFractionDigits: digits }); nf.set(k, f); }
  return f;
};

/** 3 桁区切りの数。digits = 小数の最大の桁数（既定 0 = 整数に丸める） */
export const num = (n: number, locale = 'ja', digits = 0): string => numFmt(locale, digits).format(digits ? n : Math.round(n));

/** 円。半角の「¥」と 3 桁区切り（例 ¥1,234）。言語が変わっても同じ */
export const yen = (n: number): string => `¥${num(n, 'en')}`;

/** 日付（日本時間）。t は Date かミリ秒（tiers の updatedAt などの秒は ×1000 して渡す）。opts は Intl.DateTimeFormat のもの（timeZone は常に Asia/Tokyo） */
export function date(t: Date | number, locale = 'ja', opts: Intl.DateTimeFormatOptions = { month: 'numeric', day: 'numeric' }): string {
  return new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'Asia/Tokyo' }).format(typeof t === 'number' ? new Date(t) : t);
}
