// 確かめる用（何も書かない）：GitHub Actions から Steam の公開 API が日本円で返るか、429 が出ないかを実測する
import { appdetailsUrl, parseSearchHtml, reviewsUrl, searchUrl, type PriceOverview, type ReviewSummary } from '../domains/steam/api';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function hit(url: string): Promise<{ status: number; ms: number; text: string; retryAfter?: string }> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { headers: { 'Accept-Language': 'ja' }, signal: AbortSignal.timeout(20000) });
    const text = await res.text();
    return { status: res.status, ms: Date.now() - t0, text, retryAfter: res.headers.get('retry-after') ?? undefined };
  } catch (e) {
    return { status: 0, ms: Date.now() - t0, text: String(e).slice(0, 200) };
  }
}

export async function runSteamProbe(log: (s: string) => void, opts: { pages?: number; priceCalls?: number; priceGapMs?: number; reviewCalls?: number } = {}) {
  const P = (s: string) => log(`STEAM|${s}`);
  const stat = (xs: { status: number; ms: number }[]) => {
    const by: Record<number, number> = {};
    for (const x of xs) by[x.status] = (by[x.status] ?? 0) + 1;
    const ms = xs.map((x) => x.ms).sort((a, b) => a - b);
    return `状態 ${JSON.stringify(by)}・時間 中央値 ${ms[ms.length >> 1] ?? 0} ms・最大 ${ms.at(-1) ?? 0} ms`;
  };

  // 1. スペシャル（セール中）をレビュー数順に
  const rows = [];
  const sr = [];
  for (let p = 0; p < (opts.pages ?? 5); p++) {
    const r = await hit(searchUrl(p * 100, 100));
    sr.push(r);
    if (r.status !== 200) { P(`検索 ${p + 1} ページ目：${r.status} ${r.retryAfter ? `retry-after ${r.retryAfter}` : ''} ${r.text.slice(0, 160)}`); break; }
    let j: { success?: number; total_count?: number; results_html?: string };
    try { j = JSON.parse(r.text); } catch { P(`検索 ${p + 1} ページ目：JSON でない ${r.text.slice(0, 200)}`); break; }
    const got = parseSearchHtml(j.results_html ?? '');
    if (p === 0) {
      P(`検索：total_count ${j.total_count}・1 ページ ${got.length} 行`);
      const first = (j.results_html ?? '').split('<a href=')[1] ?? '';
      P(`  1 行目の HTML（先頭 900 字）：${first.replace(/\s+/g, ' ').slice(0, 900)}`);
    }
    rows.push(...got);
    await sleep(1500);
  }
  P(`検索 ${sr.length} 回：${stat(sr)}。読めた行 ${rows.length}`);
  const withN = rows.filter((x) => x.reviewN !== undefined);
  P(`  レビュー数が読めた ${withN.length}・100 件以上 ${withN.filter((x) => x.reviewN! >= 100).length}・最後の行のレビュー数 ${rows.at(-1)?.reviewN ?? '-'}`);
  for (const x of rows.slice(0, 5)) P(`  例 ${JSON.stringify(x).slice(0, 400)}`);
  for (const x of rows.filter((x) => x.final === undefined).slice(0, 3)) P(`  値段の読めない行 ${JSON.stringify(x).slice(0, 300)}`);
  const ids = rows.map((x) => x.appid);
  if (!ids.length) return;

  // 2. 価格：まとめて（filters=price_overview なら複数 appid を 1 回で取れるか）
  const b = await hit(appdetailsUrl(ids.slice(0, 50)));
  try {
    const j = JSON.parse(b.text) as Record<string, { success: boolean; data?: { price_overview?: PriceOverview } | [] }>;
    const ok = Object.values(j).filter((v) => v.success && v.data && !Array.isArray(v.data) && v.data.price_overview);
    const cur: Record<string, number> = {};
    for (const v of ok) { const c = (v.data as { price_overview: PriceOverview }).price_overview.currency; cur[c] = (cur[c] ?? 0) + 1; }
    P(`価格（50 本を 1 回で）：${b.status}・${b.ms} ms・${b.text.length} バイト・返った ${Object.keys(j).length}・価格あり ${ok.length}・通貨 ${JSON.stringify(cur)}`);
    P(`  例 ${JSON.stringify(ok.slice(0, 2).map((v) => v.data))}`);
  } catch { P(`価格（50 本を 1 回で）：${b.status} ${b.text.slice(0, 200)}`); }

  // 3. 価格：1 本ずつ、間を空けて続けて呼ぶ（429 が出るか）
  const pr = [];
  const n = Math.min(opts.priceCalls ?? 60, ids.length);
  const gap = opts.priceGapMs ?? 1500;
  let firstOver = -1;
  for (let i = 0; i < n; i++) {
    const r = await hit(appdetailsUrl([ids[i]]));
    pr.push(r);
    if (r.status === 429 && firstOver < 0) { firstOver = i; P(`  価格 ${i + 1} 回目で 429（retry-after ${r.retryAfter ?? '-'}）`); }
    await sleep(gap);
  }
  P(`価格（1 本ずつ ${n} 回、間 ${gap} ms）：${stat(pr)}`);

  // 4. 評価（query_summary）
  const rv = [];
  const sums: string[] = [];
  for (let i = 0; i < Math.min(opts.reviewCalls ?? 30, ids.length); i++) {
    const r = await hit(reviewsUrl(ids[i]));
    rv.push(r);
    if (r.status === 200 && sums.length < 3) {
      try { const q = (JSON.parse(r.text) as { query_summary?: ReviewSummary }).query_summary; sums.push(`${ids[i]} ${JSON.stringify(q)}`); } catch { /* */ }
    }
    await sleep(1000);
  }
  P(`評価（${rv.length} 回、間 1000 ms）：${stat(rv)}`);
  for (const s of sums) P(`  例 ${s}`);

  // 5. 詳しい情報（filters なし：名前・発売日・ヘッダー画像・種類）を 3 本
  for (const id of ids.slice(0, 3)) {
    const r = await hit(appdetailsUrl([id], false));
    try {
      const d = (JSON.parse(r.text) as Record<string, { data?: { type?: string; name?: string; release_date?: unknown; header_image?: string; price_overview?: PriceOverview; genres?: unknown } }>)[String(id)]?.data;
      P(`詳しい情報 ${id}：${r.status}・${r.text.length} バイト・${JSON.stringify({ type: d?.type, name: d?.name, release_date: d?.release_date, header_image: d?.header_image, price: d?.price_overview, genres: d?.genres }).slice(0, 500)}`);
    } catch { P(`詳しい情報 ${id}：${r.status} ${r.text.slice(0, 160)}`); }
    await sleep(1500);
  }
}
