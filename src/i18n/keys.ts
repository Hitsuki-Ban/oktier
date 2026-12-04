// 種類・ジャンルのコード表（codes.ts と ja.ts の両方が使う）
import { KINDS, type Kind } from '../ai';
import { GENRES } from '../domains/shopping/genres';

/** 商品の種類（src/ai.ts の KINDS 72 語）→ 英字コード */
export const KIND_CODES: Record<Kind, string> = {
  'スマートフォン': 'smartphone', 'タブレット': 'tablet', 'ノートPC': 'laptop', 'デスクトップPC': 'desktop_pc', 'モニター': 'monitor',
  'キーボード': 'keyboard', 'マウス': 'mouse', 'プリンター': 'printer', 'ストレージ': 'storage', 'メモリーカード': 'memory_card',
  'ルーター': 'router', '充電器': 'charger', 'モバイルバッテリー': 'power_bank', 'ケーブル': 'cable', 'イヤホン': 'earphones',
  'ヘッドホン': 'headphones', 'スピーカー': 'speaker', 'テレビ': 'tv', 'カメラ': 'camera', 'スマートウォッチ': 'smartwatch',
  '腕時計': 'watch', 'ゲーム機': 'game_console', 'ゲームソフト': 'video_game', 'PCパーツ': 'pc_parts', 'PC周辺機器': 'pc_peripheral',
  'スマホアクセサリー': 'phone_accessory', '電池': 'battery', '冷蔵庫': 'fridge', '洗濯機': 'washer', '掃除機': 'vacuum',
  '電子レンジ': 'microwave', '炊飯器': 'rice_cooker', '調理家電': 'kitchen_appliance', 'エアコン': 'air_conditioner',
  '空調家電': 'climate_appliance', '照明': 'lighting', '理美容家電': 'beauty_appliance', '健康家電': 'health_appliance',
  '日用品': 'household', '洗剤': 'detergent', 'キッチン用品': 'kitchenware', '収納用品': 'storage_goods', '寝具': 'bedding',
  '家具': 'furniture', 'インテリア': 'interior', '文房具': 'stationery', '工具': 'tools', 'カー用品': 'car_goods', '食品': 'food',
  '飲料': 'drink', 'お酒': 'alcohol', 'サプリメント': 'supplement', '化粧品': 'cosmetics', 'ヘアケア': 'hair_care',
  'ボディケア': 'body_care', '医薬品': 'medicine', 'ファッション': 'fashion', 'バッグ': 'bag', '靴': 'shoes', 'スポーツ用品': 'sports',
  'アウトドア用品': 'outdoor', 'おもちゃ': 'toy', 'ベビー用品': 'baby', 'ペット用品': 'pet', '本': 'book', '楽器': 'instrument',
  'WiFiレンタル': 'wifi_rental', 'SIM・回線': 'sim', 'ギフト券': 'gift_card', 'ソフトウェア': 'software', 'サービス': 'service',
  'その他': 'other'
};
export const KIND_BY_CODE: Record<string, Kind> = Object.fromEntries(KINDS.map((k) => [KIND_CODES[k], k]));
export const kindCode = (kind: string | null | undefined): string | undefined => (kind ? KIND_CODES[kind as Kind] : undefined);

/**
 * 大ジャンル名（カードの g）→ 楽天の大ジャンル ID。探索のジャンル（genres.ts）の名前と、
 * Yahoo!・Keepa から来る別名（CD・DVD・テレビなど）。楽天に当たる大ジャンルが無い名前（その他・ファッション）は無し
 */
export const GENRE_ALIASES: Record<string, string> = {
  'CD': '101240', 'DVD': '101240', 'DIY': '100005', '車': '101114', 'ペット用品': '101213', 'ダイエット': '100938',
  'テレビ': '211742', 'スポーツ用品': '101070'
};
export const GENRE_IDS: Record<string, string> = {
  ...Object.fromEntries(GENRES.filter((g) => !g.broad).map((g) => [g.name, g.id])),
  ...GENRE_ALIASES
};
/** 楽天の大ジャンル ID → 日本語の名前（探索のジャンル名。別名は戻らない） */
export const GENRE_NAMES: Record<string, string> = Object.fromEntries(GENRES.filter((g) => !g.broad).map((g) => [g.id, g.name]));
export const genreId = (name: string | null | undefined): string | undefined => (name ? GENRE_IDS[name] : undefined);

