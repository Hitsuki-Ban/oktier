// ローカル開発用の偽 API（楽天ランキング／楽天検索／Yahoo! 検索）。キーなしでパイプライン全体を動かすため。
// 使い方: node scripts/mock-apis.mjs  → .dev.vars の *_URL を http://localhost:8788/... に向ける
import { createServer } from 'node:http';

const SALE_START = Math.floor(Date.parse('2026-11-27T00:00:00+09:00') / 1000);
const SALE_END = Math.floor(Date.parse('2026-12-07T23:59:00+09:00') / 1000);
const GENRE_WORDS = ['イヤホン', 'SSD', 'ケトル', '洗剤', 'ドライヤー', '焚き火台', '給餌器', 'ブロック'];

function products(genreId) {
  const g = Number(genreId) || 0;
  return Array.from({ length: 8 }, (_, i) => {
    const k = (g + i) % GENRE_WORDS.length;
    const base = 3000 + ((g * 7 + i * 1931) % 40000);
    return { jan: `49${String(1e10 + g * 100 + i).slice(-11)}`, name: `テストメーカー ${GENRE_WORDS[k]} モデル${g % 97}-${i}`, base, cut: i % 3 === 0 ? 0.7 : 0.95 };
  });
}
const all = new Map();
function remember(list) { for (const p of list) all.set(p.jan, p); return list; }

function rakutenItem(p, i, extra = {}) {
  return {
    itemName: `【送料無料】${p.name}`, itemCode: `shop:${p.jan}`, itemPrice: Math.round(p.base * p.cut), itemUrl: `https://item.rakuten.co.jp/mock/${p.jan}/`,
    pointRate: i % 2 ? 10 : 1, pointRateStartTime: '2026-12-04 20:00', pointRateEndTime: '2026-12-11 01:59', postageFlag: i % 4 === 3 ? 1 : 0,
    reviewAverage: 4.1 + (i % 5) / 10, reviewCount: 50 + i * 120, genreId: 1000 + i, rank: i + 1, ...extra
  };
}
function yahooHit(p, i, priceMul = 1) {
  const price = Math.round(p.base * p.cut * priceMul);
  return {
    name: p.name, url: `https://store.shopping.yahoo.co.jp/mock/${p.jan}-${i}.html`, inStock: true, condition: 'new', janCode: p.jan,
    price, priceLabel: { defaultPrice: p.base, discountedPrice: p.cut < 1 ? price : null, fixedPrice: Math.round(p.base * 1.4), periodStart: SALE_START, periodEnd: SALE_END },
    point: { amount: 0, lyLimitedAmount: Math.round(price * 0.03) }, shipping: { code: 2 }, review: { rate: 4.3, count: 200 + i * 10 },
    genreCategory: { id: 99, name: 'テストジャンル', depth: 3 }, parentGenreCategories: [{ id: 1, name: '家電、AV', depth: 1 }]
  };
}

const log = [];
createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  log.push(`${u.pathname} referer=${req.headers.referer ? 'yes' : 'no'} ua=${/Yahoo AppID/.test(req.headers['user-agent'] ?? '') ? 'appid' : '-'}`);
  let body = {};
  if (u.pathname === '/rakuten/ranking') {
    body = { Items: remember(products(u.searchParams.get('genreId') ?? '0')).map((p, i) => rakutenItem(p, i)) };
  } else if (u.pathname === '/rakuten/search') {
    const p = all.get(u.searchParams.get('keyword') ?? '');
    body = { Items: p ? [0, 1, 2].map((i) => rakutenItem(p, i, { itemPrice: Math.round(p.base * p.cut * (1 + i * 0.03)) })) : [] };
  } else if (u.pathname === '/yahoo/search') {
    const jan = u.searchParams.get('jan_code');
    const q = u.searchParams.get('query') ?? '';
    if (u.searchParams.get('sort') === '-review_count') { // 探索（楽天キーなし）
      const g = [...q].reduce((s, ch) => s + ch.charCodeAt(0), 0) % 500;
      body = { hits: remember(products(String(g)).map((x) => ({ ...x, name: `${x.name} ${q}` }))).map((x, i) => yahooHit(x, i)) };
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); return;
    }
    const p = jan ? all.get(jan) : [...all.values()].find((x) => q.includes(x.name.split(' ')[2]) && q.includes(x.name.split(' ')[1]));
    body = { hits: p ? [0, 1, 2, 3].map((i) => yahooHit(p, i, 1 + i * 0.02)) : [] };
  } else if (u.pathname === '/keepa/product') {
    // 過去 120 日：普段は base。i=1 の商品だけ「セール直前 2 週間だけ値上げ」（値上げ型 TRAP）
    const p = all.get(u.searchParams.get('code') ?? '');
    const km = (s) => s / 60 - 21564000;
    const nowS = Math.floor(Date.now() / 1000);
    if (p) {
      const hike = p.jan.endsWith('1');
      const series = [km(nowS - 120 * 86400), p.base];
      if (hike) series.push(km(SALE_START - 14 * 86400), Math.round(p.base * 1.3), km(SALE_START), Math.round(p.base * 1.02));
      else series.push(km(SALE_START), Math.round(p.base * p.cut * 1.05));
      body = { tokensLeft: 1000, refillRate: 20, products: [{ asin: 'B0MOCK' + p.jan.slice(-4), title: p.name, csv: [series], stats: { current: [series[series.length - 1]] } }] };
    } else body = { tokensLeft: 1000, refillRate: 20, products: [] };
  } else if (u.pathname === '/log') {
    body = log;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}).listen(8788, () => console.log('mock APIs on :8788'));
