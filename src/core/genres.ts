// 探索の起点にする楽天市場の大ジャンル。
// 「目的のない買い物に目的を」：特定カテゴリに絞らず、全ジャンルのランキングを順番に巡回する。
// ID が変わってランキング API がエラーを返したジャンルは、そのジャンルだけ飛ばして先へ進む。
// （JAN が付きにくいファッション系は、JAN を解決できた商品だけが残る）

export interface Genre { id: string; name: string }

export const GENRES: Genre[] = [
  { id: '0', name: '総合' },
  { id: '562637', name: '家電' },
  { id: '211742', name: 'AV・カメラ' },
  { id: '100026', name: 'PC' },
  { id: '564500', name: 'スマホ' },
  { id: '101205', name: 'ゲーム' },
  { id: '558944', name: 'キッチン' },
  { id: '215783', name: '日用品' },
  { id: '100804', name: 'インテリア' },
  { id: '100939', name: '美容' },
  { id: '100938', name: '健康' },
  { id: '551167', name: '医薬品' },
  { id: '100227', name: '食品' },
  { id: '100316', name: '飲料' },
  { id: '510915', name: 'お酒' },
  { id: '101070', name: 'アウトドア' },
  { id: '101114', name: '車・バイク' },
  { id: '100005', name: 'DIY・花' },
  { id: '101213', name: 'ペット' },
  { id: '100533', name: 'ベビー' },
  { id: '566382', name: 'おもちゃ' },
  { id: '101164', name: 'ホビー' },
  { id: '112493', name: '楽器' },
  { id: '200162', name: '本' },
  { id: '101240', name: 'CD・DVD' },
  { id: '558929', name: '腕時計' },
  { id: '216131', name: 'バッグ' },
  { id: '558885', name: '靴' },
  { id: '551177', name: 'メンズ' },
  { id: '100371', name: 'レディース' },
  { id: '216129', name: 'アクセサリー' },
  { id: '100433', name: 'インナー' },
];

export const genreName = (id: string) => GENRES.find((g) => g.id === id)?.name ?? 'その他';

/** 前回の続きから n ジャンルを選ぶ */
export function nextGenres(cursor: number, n: number): { picks: Genre[]; cursor: number } {
  const picks: Genre[] = [];
  for (let i = 0; i < n; i++) picks.push(GENRES[(cursor + i) % GENRES.length]);
  return { picks, cursor: (cursor + n) % GENRES.length };
}
