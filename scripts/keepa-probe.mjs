// Keepa の実キーでの疎通確認（GitHub Actions の手動実行用）。消費は 10 トークン前後。
// キーは環境変数から読み、URL・キー・応答の生データは出力しない。数値の要約だけ出す。
// JAN は Yahoo! の検索（実キー）から人気の 3 件を取る。D1・KV には何も書かない。
const { KEEPA_API_KEY: KEY, YAHOO_CLIENT_ID: YID } = process.env;
if (!KEY) { console.log('KEEPA_API_KEY が未設定'); process.exit(1); }
const km2unix = (m) => (m + 21564000) * 60;
const day = (s) => new Date((s + 9 * 3600) * 1000).toISOString().slice(0, 10);
const fail = (what, status) => { console.log(`${what}: HTTP ${status}`); };

async function keepa(path, params) {
  const q = new URLSearchParams({ key: KEY, ...params });
  const res = await fetch(`https://api.keepa.com/${path}?${q}`);
  const text = await res.text();
  let j = {};
  try { j = JSON.parse(text); } catch { /* 生データは出さない */ }
  return { status: res.status, j };
}

async function yahoo(params) {
  const q = new URLSearchParams({ condition: 'new', in_stock: 'true', ...params });
  const res = await fetch(`https://shopping.yahooapis.jp/ShoppingWebService/V3/itemSearch?${q}`, { headers: { 'User-Agent': `Yahoo AppID: ${YID}` } });
  if (!res.ok) { fail('Yahoo!', res.status); return []; }
  return (await res.json()).hits ?? [];
}

const t0 = await keepa('token', {});
console.log(`token 確認: HTTP ${t0.status} 残り=${t0.j.tokensLeft} 補充=${t0.j.refillRate}/分`);
if (t0.status !== 200 || (t0.j.tokensLeft ?? 0) < 12) { console.log('トークンが足りないので中止'); process.exit(t0.status === 200 ? 0 : 1); }

// JAN：Yahoo! の「レビューの多い順」（探索で使う並び順の確認も兼ねる）
let items = [];
if (YID) {
  for (const word of ['ワイヤレスイヤホン', '電気ケトル', 'SSD']) {
    const hits = await yahoo({ query: word, results: '10', sort: '-review_count' });
    const counts = hits.map((h) => h.review?.count ?? 0);
    const sorted = counts.every((c, i) => i === 0 || counts[i - 1] >= c);
    console.log(`Yahoo! sort=-review_count「${word}」: ${hits.length} 件, レビュー件数 ${counts.slice(0, 5).join(',')}…, 降順=${sorted}`);
    const h = hits.find((x) => /^\d{13}$/.test(x.janCode ?? ''));
    if (h) items.push({ jan: h.janCode, yahooPrice: h.price, name: String(h.name).slice(0, 30) });
  }
}
if (!items.length) items = [{ jan: '4902370548495', yahooPrice: undefined, name: '(固定 JAN)' }];

let before = t0.j.tokensLeft;
let extraDone = false;
for (const [i, it] of items.entries()) {
  // A: 本番と同じ呼び方
  const a = await keepa('product', { domain: '5', code: it.jan, stats: '90', history: '1', days: '120' });
  if (a.status !== 200) { fail(`product A (${it.jan})`, a.status); continue; }
  const p = a.j.products?.[0];
  const costA = a.j.tokensConsumed ?? (before - a.j.tokensLeft);
  before = a.j.tokensLeft;
  const amazon = p?.csv?.[0] ?? [];
  const newp = p?.csv?.[1] ?? [];
  const firstT = (s) => (s.length >= 2 ? day(km2unix(s[0])) : '-');
  console.log(`\n[${i + 1}] ${it.name} JAN=${it.jan}`);
  console.log(`  A(stats+history+days=120): 商品数=${a.j.products?.length ?? 0} ASIN=${p?.asin ?? '-'} 消費=${costA}`);
  console.log(`  現在: Amazon=${p?.stats?.current?.[0]} 新品=${p?.stats?.current?.[1]} 参考=${p?.stats?.current?.[4]}  Yahoo!=${it.yahooPrice}`);
  console.log(`  履歴: Amazon 点数=${amazon.length / 2} 最初=${firstT(amazon)} / 新品 点数=${newp.length / 2} 最初=${firstT(newp)}`);
  const ints = [...amazon, ...newp].filter((_, k) => k % 2 === 1 && _ > 0);
  console.log(`  価格は整数か: ${ints.every(Number.isInteger)}（例 ${ints.slice(-3).join(',')}）`);
  if (extraDone || !p?.asin) continue;
  extraDone = true;
  // B: stats も履歴も無し（基本の費用）
  const b = await keepa('product', { domain: '5', code: it.jan, history: '0' });
  const costB = b.j.tokensConsumed ?? (before - b.j.tokensLeft);
  before = b.j.tokensLeft ?? before;
  console.log(`  B(stats なし, history=0): HTTP ${b.status} 消費=${costB}`);
  // C: days 指定なし（全履歴）→ 最初の日付が A より古ければ days が効いている
  const c = await keepa('product', { domain: '5', code: it.jan, history: '1' });
  const pc = c.j.products?.[0];
  const costC = c.j.tokensConsumed ?? (before - c.j.tokensLeft);
  before = c.j.tokensLeft ?? before;
  console.log(`  C(days 指定なし): HTTP ${c.status} 消費=${costC} Amazon 点数=${(pc?.csv?.[0]?.length ?? 0) / 2} 最初=${firstT(pc?.csv?.[0] ?? [])} / 新品 最初=${firstT(pc?.csv?.[1] ?? [])}`);
}
const t1 = await keepa('token', {});
console.log(`\n終了時の残り=${t1.j.tokensLeft}（開始 ${t0.j.tokensLeft}、補充 ${t0.j.refillRate}/分）`);
