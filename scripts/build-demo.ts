// デモデータ（src/demo.json）を作る。API キーがまだ無いときや、KV が空のときに画面に出す。
// 商品・価格はすべて架空。本番のスコアリング・Tier 組み立てと同じ関数を通す。
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTiers, computeMetrics, currentSale, dayIndex, makeCard, windows, type BuildRow, type SaleEvent, type SellerBest, type Series } from '../src/engine';

type Trend = 'drop' | 'slide' | 'flat' | 'hike' | 'low';
interface Demo {
  name: string; g: string; leaf: string; usual: number; now: number; list: number; r: number; n: number;
  rank?: number; ser: Series; tr: Trend; ry: [number, number]; ptsR: number; ptsY: number; shipR?: number; fresh?: boolean;
}

const ITEMS: Demo[] = [
  { name: 'ノイキャン ワイヤレスイヤホン', g: 'AV・カメラ', leaf: 'イヤホン', usual: 19800, now: 12800, list: 29800, r: 4.4, n: 3200, rank: 3, ser: 'new', tr: 'low', ry: [12980, 13200], ptsR: 649, ptsY: 396 },
  { name: '27インチ 4Kモニター', g: 'PC', leaf: 'モニター', usual: 44800, now: 32980, list: 54800, r: 4.3, n: 850, rank: 8, ser: 'old', tr: 'slide', ry: [33800, 33480], ptsR: 338, ptsY: 1674 },
  { name: 'NVMe SSD 2TB', g: 'PC', leaf: '内蔵SSD', usual: 17980, now: 13480, list: 24800, r: 4.6, n: 5400, rank: 2, ser: null, tr: 'drop', ry: [13480, 13780], ptsR: 140, ptsY: 413, fresh: true },
  { name: 'メカニカルキーボード 赤軸', g: 'PC', leaf: 'キーボード', usual: 11980, now: 8980, list: 14800, r: 4.5, n: 1200, rank: 12, ser: 'new', tr: 'drop', ry: [9680, 8980], ptsR: 97, ptsY: 284 },
  { name: '電動歯ブラシ', g: '家電', leaf: '電動歯ブラシ', usual: 8480, now: 6480, list: 12000, r: 4.2, n: 2100, rank: 10, ser: 'old', tr: 'slide', ry: [6480, 6780], ptsR: 324, ptsY: 203 },
  { name: 'モバイルバッテリー 20000mAh', g: 'スマホ', leaf: 'モバイルバッテリー', usual: 4580, now: 3980, list: 6990, r: 4.4, n: 9800, rank: 1, ser: null, tr: 'flat', ry: [4280, 3980], ptsR: 43, ptsY: 119, fresh: true },
  { name: '電気ケトル 1.0L', g: 'キッチン', leaf: '電気ケトル', usual: 3180, now: 2980, list: 3980, r: 4.3, n: 4100, rank: 6, ser: null, tr: 'flat', ry: [3080, 2980], ptsR: 31, ptsY: 89, shipR: 550 },
  { name: '洗濯洗剤 詰め替え 12個', g: '日用品', leaf: '洗濯洗剤', usual: 3480, now: 2980, list: 4200, r: 4.5, n: 12000, rank: 1, ser: null, tr: 'flat', ry: [2980, 3380], ptsR: 30, ptsY: 101 },
  { name: 'ゲーミングチェア', g: 'インテリア', leaf: 'ゲーミングチェア', usual: 24980, now: 24800, list: 49800, r: 3.9, n: 640, rank: 30, ser: null, tr: 'flat', ry: [26800, 24800], ptsR: 1340, ptsY: 774 },
  { name: '全自動コーヒーメーカー', g: 'キッチン', leaf: 'コーヒーメーカー', usual: 10200, now: 9980, list: 19800, r: 4.1, n: 900, rank: 20, ser: null, tr: 'hike', ry: [10800, 9980], ptsR: 108, ptsY: 314 },
  { name: 'ロボット掃除機', g: '家電', leaf: 'ロボット掃除機', usual: 42800, now: 29800, list: 59800, r: 4.4, n: 2600, rank: 5, ser: 'new', tr: 'low', ry: [29800, 32800], ptsR: 2980, ptsY: 984, fresh: true },
  { name: 'スチーム式加湿器', g: '家電', leaf: '加湿器', usual: 7280, now: 5480, list: 9800, r: 3.6, n: 180, rank: 45, ser: null, tr: 'drop', ry: [5980, 5480], ptsR: 60, ptsY: 175 },
  { name: '35mmフィルムスキャナー', g: 'AV・カメラ', leaf: 'フィルムスキャナー', usual: 21800, now: 15800, list: 24800, r: 4.5, n: 140, rank: 2, ser: null, tr: 'low', ry: [16800, 15800], ptsR: 168, ptsY: 479, fresh: true },
  { name: 'ソロキャンプ用 焚き火台', g: 'アウトドア', leaf: '焚き火台', usual: 6980, now: 4980, list: 8800, r: 4.6, n: 760, rank: 4, ser: null, tr: 'drop', ry: [4980, 5280], ptsR: 249, ptsY: 158 },
  { name: '自動給餌器 猫用', g: 'ペット', leaf: '給餌器', usual: 12800, now: 8980, list: 16800, r: 4.3, n: 1500, rank: 7, ser: 'new', tr: 'low', ry: [9280, 8980], ptsR: 93, ptsY: 269 },
  { name: 'ドリップコーヒー 100袋', g: '食品', leaf: 'コーヒー', usual: 3280, now: 2580, list: 4000, r: 4.4, n: 6800, rank: 3, ser: null, tr: 'drop', ry: [2580, 2680], ptsR: 26, ptsY: 80 },
  { name: 'ヘアドライヤー 大風量', g: '美容', leaf: 'ドライヤー', usual: 15800, now: 15400, list: 26800, r: 4.2, n: 2300, rank: 9, ser: null, tr: 'flat', ry: [15400, 15600], ptsR: 154, ptsY: 468 },
  { name: 'ブロック 基本セット', g: 'おもちゃ', leaf: 'ブロック', usual: 5480, now: 4380, list: 6600, r: 4.7, n: 980, rank: 5, ser: null, tr: 'drop', ry: [4380, 4580], ptsR: 44, ptsY: 137 },
  { name: 'ミニ三脚 スマホ対応', g: 'AV・カメラ', leaf: '三脚', usual: 2980, now: 2480, list: 3980, r: 3.4, n: 90, rank: 60, ser: null, tr: 'drop', ry: [2480, 2580], ptsR: 25, ptsY: 77 },
];

let seed = 7;
const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);

const now = Math.floor(Date.parse('2026-12-03T13:00:00+09:00') / 1000);
const today = dayIndex(now);
const events: SaleEvent[] = [{
  name: 'BLACK FRIDAY', origin: null, source: 'manual', confidence: 1,
  start: Math.floor(Date.parse('2026-11-27T00:00:00+09:00') / 1000),
  end: Math.floor(Date.parse('2026-12-07T23:59:00+09:00') / 1000)
}];
const sale = currentSale(events, now);
const w = windows(sale, today, sale ? dayIndex(sale.start) : undefined);

function history(it: Demo, ptsRate: number): [number, number][] {
  const days = 120;
  const usual = it.usual * (1 - ptsRate);
  const p: number[] = [];
  for (let i = 0; i < days; i++) p.push(Math.round(usual * (0.98 + rnd() * 0.04)));
  const saleDays = today - w.ref;
  if (it.tr === 'hike') for (let i = days - saleDays - 14; i < days - saleDays; i++) p[i] = Math.round(usual * 1.25);
  if (it.tr === 'slide') for (let i = days - 40; i < days; i++) p[i] = Math.round(usual + (it.now * 1.03 - usual) * ((i - (days - 40)) / 40));
  if (it.tr === 'drop') { p[50] = Math.round(it.now * 0.97); for (let i = days - saleDays; i < days; i++) p[i] = Math.round(it.now * 1.02); }
  if (it.tr === 'low') for (let i = days - saleDays; i < days; i++) p[i] = Math.round(it.now * 1.04);
  return p.map((v, i) => [today - days + i, v]);
}

const rows: BuildRow[] = ITEMS.map((it, i) => {
  const id = i + 1;
  const q = encodeURIComponent(it.name);
  const shops: SellerBest[] = [
    { seller: 'r', label: '楽天', price: it.ry[0], points: it.ptsR, ship: it.shipR ?? 0, shipKnown: true, url: `https://search.rakuten.co.jp/search/mall/${q}/`, offersN: 5 },
    { seller: 'y', label: 'Yahoo!', price: it.ry[1], points: it.ptsY, ship: 0, shipKnown: true, url: `https://shopping.yahoo.co.jp/search?p=${q}`, offersN: 5 }
  ].sort((a, b) => a.price - a.points + a.ship - (b.price - b.points + b.ship));
  const best = shops[0];
  const eff = best.price - best.points + best.ship;
  const hist = [...history(it, best.points / best.price), [today, eff] as [number, number]];
  const m = computeMetrics({
    hist, today, now: eff, nowBody: best.price, listPrice: it.list, rating: it.r, reviews: it.n,
    rank: it.rank, windows: w
  });
  const card = makeCard({
    id, title: it.name, rootGenre: it.g, leafGenre: it.leaf, firstSeen: it.fresh ? now - 86400 : now - 120 * 86400, now,
    rating: it.r, reviews: it.n, rank: it.rank, sellers: shops, hist, m, listPrice: it.list, key: `demo-${id}`,
    links: [{ label: 'Amazon', url: `https://www.amazon.co.jp/s?k=${q}` }, { label: 'ヨドバシ', url: `https://www.yodobashi.com/?word=${q}` }],
    description: `${it.leaf}のデモ商品です。実データが入るとショップの説明が表示されます。`
  });
  const ai = { name: it.name, kind: it.leaf, virtual: false, accessory: false, tags: [it.leaf, it.g], desc: card.desc, specs: [['ジャンル', it.leaf]], ser: it.ser ?? 'unknown' };
  return {
    id, genre: it.g, metrics: JSON.stringify(m), card: JSON.stringify(card), ai: JSON.stringify(ai),
    ser: it.ser, reviews: it.n, votes: Math.floor(rnd() * 20), shops: shops.length
  };
});

writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/demo.json'), buildTiers(rows, sale, now, { demo: true }) + '\n');
console.log(`demo.json: ${rows.length} 件`);
