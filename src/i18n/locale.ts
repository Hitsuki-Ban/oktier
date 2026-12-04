// 表示言語の決め方。今は日本語だけ（対応言語を足すのはフェーズ 1b 以降）。
// 順番：URL の ?lang= → 保存した選択 → 端末の言語一覧を上から → どれも合わなければ日本語。

/** 対応している言語（画面を出せる言語） */
export const LOCALES = ['ja'] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = 'ja';

/** これから対応する予定も含めた言語コード（端末の言語を寄せる先） */
export type LangCode = 'ja' | 'en' | 'zh-Hans';

/** 端末・URL の言語タグを、扱う言語コードに寄せる。寄せられなければ undefined
 *  ja* → ja、en* → en、zh-CN / zh-SG / zh-Hans / zh → zh-Hans、zh-TW / zh-HK / zh-Hant → 当面 zh-Hans */
export function normalize(tag: string | null | undefined): LangCode | undefined {
  const t = (tag ?? '').trim().replace(/_/g, '-').toLowerCase();
  if (!t) return undefined;
  const [base] = t.split('-');
  if (base === 'ja') return 'ja';
  if (base === 'en') return 'en';
  if (base === 'zh') return 'zh-Hans';
  return undefined;
}

const supported = (x: LangCode | undefined, list: readonly string[]): Locale | undefined =>
  x && (list as readonly string[]).includes(x) ? (x as Locale) : undefined;

/**
 * 表示言語を決める。query = ?lang= の値、saved = 保存した選択、accept = 端末の言語一覧（navigator.languages や Accept-Language の順）。
 * 対応言語（supported、既定は LOCALES）に無いものは飛ばして次を見る
 */
export function resolve(query: string | null | undefined, saved: string | null | undefined, accept: readonly string[] = [], list: readonly string[] = LOCALES): Locale {
  for (const c of [query, saved, ...accept]) {
    const hit = supported(normalize(c), list);
    if (hit) return hit;
  }
  return DEFAULT_LOCALE;
}
