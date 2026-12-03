// 商品の性質の見当：形のある物か（サービス・回線・チャージ・ギフト券など「実体のない物」でないか）、
// 特定の製品・サービスに依存する付属品か。AI の判定（ai.virtual / ai.accessory）があればそちらを優先し、
// 無いときは商品名とショップの細かいジャンル名から見当を付ける（言い切れないものは false にしておく）。

const VIRTUAL_TITLE = new RegExp([
  'レンタル', '(ギガ|データ)チャージ', 'チャージ\\s*(wi-?fi|ワイファイ|sim)', 'プリペイド\\s*(sim|カード)', 'データ\\s*sim', 'esim', 'simカード',
  'ギフト(券|カード|コード)', '商品券', 'オンラインコード', 'ダウンロード(版|コード)', 'コード版', '利用券', '(宿泊|食事|入場)券',
  '延長保証', '保証サービス', '設置(サービス|工事)', '取付工事', '会員権', 'サブスクリプション'
].join('|'), 'i');
const VIRTUAL_GENRE = /レンタル|サービス|ギフト券|商品券|チケット|回線|sim|プリペイド|会員|保証|工事/i;
const ACCESSORY_TITLE = new RegExp([
  '専用', '交換用', '替え(ブラシ|刃|芯|ゴム|パッド)', '互換', '対応\\s*(ケース|カバー|フィルム)', '保護(フィルム|ガラス)', '(ケース|カバー)\\s*for\\b'
].join('|'), 'i');

export interface KindHint { virtual?: unknown; accessory?: unknown }

export function classify(p: { title: string; leaf?: string | null; ai?: KindHint | null }): { virtual: boolean; accessory: boolean } {
  const ai = p.ai ?? {};
  const virtual = typeof ai.virtual === 'boolean' ? ai.virtual || VIRTUAL_GENRE.test(p.leaf ?? '') : VIRTUAL_TITLE.test(p.title) || VIRTUAL_GENRE.test(p.leaf ?? '');
  const accessory = typeof ai.accessory === 'boolean' ? ai.accessory : ACCESSORY_TITLE.test(p.title);
  return { virtual, accessory: accessory && !virtual };
}
