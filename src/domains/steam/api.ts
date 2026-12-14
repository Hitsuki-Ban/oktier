// Steam ストアの公開 API（無料・キー不要）。日本円で取るため、いつも cc=JP・l=japanese を付ける。
// - スペシャル（セール中）の検索：store.steampowered.com/search/results（レビュー数順、JSON に HTML の断片）
// - 価格：store.steampowered.com/api/appdetails?filters=price_overview（目安 5 分 200 回）
// - 評価：store.steampowered.com/appreviews/<appid>?json=1&num_per_page=0（query_summary だけ）
const STORE = 'https://store.steampowered.com';

/** 検索の 1 行（HTML の断片から読む）。価格は円 */
export interface SearchRow { appid: number; name: string; discount: number; final?: number; original?: number; released?: string; reviewPct?: number; reviewN?: number; reviewDesc?: string; img?: string; tags?: number[] }

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const yenOf = (s: string | undefined) => { const m = s?.replace(/[,\s]/g, '').match(/[¥￥]\s*(\d+)/); return m ? Number(m[1]) : undefined; };

/** 検索結果の HTML（results_html）を行に分ける。読めない行は飛ばす */
export function parseSearchHtml(html: string): SearchRow[] {
  const out: SearchRow[] = [];
  for (const chunk of html.split(/<a\s+href="https:\/\/store\.steampowered\.com\/(?:app|bundle|sub)\//).slice(1)) {
    const id = chunk.match(/data-ds-appid="(\d+)"/);
    if (!id) continue;   // バンドル・パッケージ（appid が無い）は飛ばす
    const name = chunk.match(/<span class="title">([^<]*)<\/span>/)?.[1];
    const disc = chunk.match(/data-discount="(\d+)"/)?.[1] ?? chunk.match(/discount_pct">-(\d+)%/)?.[1];
    const final = chunk.match(/data-price-final="(\d+)"/)?.[1];
    const orig = chunk.match(/discount_original_price">([^<]*)</)?.[1];
    const fin2 = chunk.match(/discount_final_price">([^<]*)</)?.[1];
    const tip = chunk.match(/data-tooltip-html="([^"]*)"/)?.[1];
    const tipT = tip ? decode(tip) : '';
    // 例：「非常に好評<br>このゲームのユーザーレビュー 12,345 件のうち 95% が好評です」
    const pct = tipT.match(/(\d+)%/)?.[1];
    const n = tipT.match(/([\d,]+)\s*件/)?.[1] ?? tipT.match(/of the ([\d,]+) user reviews/)?.[1];
    out.push({
      appid: Number(id[1]),
      name: decode(name ?? '').trim(),
      discount: Number(disc ?? 0),
      // data-price-final は通貨の最小単位（円は 100 倍で来ることがあるので、表示の ¥ を優先）
      final: yenOf(fin2) ?? (final ? Number(final) : undefined),
      original: yenOf(orig),
      released: chunk.match(/search_released[^>]*>([^<]*)</)?.[1]?.trim(),
      reviewPct: pct ? Number(pct) : undefined,
      reviewN: n ? Number(n.replace(/,/g, '')) : undefined,
      reviewDesc: tipT.split('<br>')[0]?.trim() || undefined,
      img: chunk.match(/<img src="([^"]+)"/)?.[1],
      tags: tagsOf(chunk.match(/data-ds-tagids="([^"]*)"/)?.[1])
    });
  }
  return out;
}

/** data-ds-tagids（「[19,4182,…]」。&quot; で来ることもある）→ タグ ID（Steam が付けた順＝よく使われる順） */
function tagsOf(raw: string | undefined): number[] | undefined {
  const ids = (raw ? decode(raw) : '').match(/\d+/g)?.map(Number);
  return ids?.length ? ids.slice(0, TAGS_KEPT) : undefined;
}
/** カードに残すタグの数（検索の行には最大 7 個並ぶ） */
export const TAGS_KEPT = 7;

export function searchUrl(start: number, count = 100): string {
  const q = new URLSearchParams({ specials: '1', cc: 'JP', l: 'japanese', sort_by: 'Reviews_DESC', start: String(start), count: String(count), infinite: '1', category1: '998' });
  return `${STORE}/search/results/?${q}`;
}
export const appdetailsUrl = (appids: number[], priceOnly = true) =>
  `${STORE}/api/appdetails?${new URLSearchParams({ appids: appids.join(','), cc: 'JP', l: 'japanese', ...(priceOnly ? { filters: 'price_overview' } : {}) })}`;
export const reviewsUrl = (appid: number) =>
  `${STORE}/appreviews/${appid}?${new URLSearchParams({ json: '1', language: 'all', purchase_type: 'all', num_per_page: '0', filter: 'summary', l: 'japanese' })}`;

/**
 * 買い方別の評価の集計（レビューの付き方を確かめる用）。steam＝Steam で買った人、non_steam_purchase＝キーで有効化した人など。
 * 言語は全部（日本語だけだとキー経由の件数が少なすぎて比べられない）
 */
export const reviewsByPurchaseUrl = (appid: number, purchase: 'steam' | 'non_steam_purchase') =>
  `${STORE}/appreviews/${appid}?${new URLSearchParams({ json: '1', language: 'all', purchase_type: purchase, num_per_page: '0', filter: 'summary', l: 'japanese' })}`;

/** appdetails の price_overview（円は 100 倍の整数で来る：final 198000 = ¥1,980） */
export interface PriceOverview { currency: string; initial: number; final: number; discount_percent: number; initial_formatted?: string; final_formatted?: string }
export interface ReviewSummary { num_reviews?: number; review_score?: number; review_score_desc?: string; total_positive?: number; total_negative?: number; total_reviews?: number }
