// AI の短い名前がまだ無い品（ショップの長い商品名のまま）の、カードに出す仮の名前と、サイズ・色違いを見分ける鍵
//（組み立てのときだけ。D1 の行は変えない）

/** 型番・品番らしい語（英大文字・数字・記号だけで、数字 2 つ以上と英字を含む 5 文字以上。「U1GA210040275」「HA-M02W」「QL1XJC04NW_F_27.0」） */
const CODE = /^(?=(?:[^0-9]*[0-9]){2})(?=.*[A-Z])[A-Z0-9][A-Z0-9\-_/.]{4,}$/;
/** サイズの語（「27.0」「24.0cm」「cm」「M」「2E」「O/S」「(57-58cm)」） */
const SIZE = /^(?:\d{2}(?:\.\d)?(?:cm|㎝)?|cm|㎝|[SML]|XS|XL|XXL|\dXL|\dE|O\/S|F|FREE|フリー)$/i;
/** 長すぎる名前はこの長さ（文字数）までで、語の切れ目で切る */
export const NAME_MAX = 30;

/** ブランドの表記から、括弧の読み（「EDWIN(エドウィン)」の「(エドウィン)」）を外す */
export function brandShort(brand: string | null | undefined): string {
  return (brand ?? '').replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * 仮の名前：宣伝の括弧・読みの括弧・型番・サイズの語を外し、NAME_MAX 字までに。
 * 何も残らない（型番だけの名前）ときは、ブランドと最初の型番。ブランドが名前に無ければ前に付ける
 */
export function tidyName(name: string, brand?: string | null): string {
  const b = brandShort(brand);
  const raw = name.replace(/【[^】]*】|\[[^\]]*\]|［[^］]*］|《[^》]*》/g, ' ').replace(/\s+/g, ' ').trim();
  const noParen = raw.replace(/[（(][^）)]{1,24}[）)]/g, ' ');
  const toks = noParen.split(/\s+/).filter(Boolean);
  // 寸法・色の組み合わせ（「173×61×0.4cm」「ホワイト×ピンク」「幅×縦×全長」）も外す
  const kept = toks.filter((w) => !CODE.test(w) && !SIZE.test(w) && !/[×ｘ]/.test(w));
  let out = '';
  for (const w of kept) {
    const next = out ? `${out} ${w}` : w;
    if ([...next].length > NAME_MAX && out) break;
    out = next;
  }
  if ([...out].length > NAME_MAX) out = [...out].slice(0, NAME_MAX).join('');
  if (!out) {
    const code = toks.find((w) => CODE.test(w)) ?? toks[0] ?? name;
    return b ? `${b} ${code}` : code;
  }
  if (b && !out.toLowerCase().includes(b.toLowerCase()) && [...b].length <= 16) out = `${b} ${out}`;
  return out;
}

/** サイズ・色違いを見分ける鍵：数字を含む語・サイズの語・括弧を外し、小文字・空白なしに（「…_27.0」と「…_22.5」が同じになる） */
export function variantKey(name: string): string {
  return name.normalize('NFKC').replace(/[（(][^）)]*[）)]/g, ' ').split(/\s+/)
    .filter((w) => w && !/\d/.test(w) && !SIZE.test(w)).join('').toLowerCase();
}
