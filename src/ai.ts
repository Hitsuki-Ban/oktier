// OpenAI で、カードの詳細に出す短い名前・種類・タグ・説明・スペックと、新旧モデルの見当を作る（enrich v2）。
// 入力は商品名だけでなく、Keepa・Yahoo から集めた事実（ブランド・メーカー・型番・カテゴリ・特徴・説明）を項目ごとに出典つきで渡す。
// 1 商品 1 回だけ作って D1 に保存する。再生成は 30 日ごと・モデルを替えたとき・PROMPT_VERSION を上げたとき。
import { estimateTokens, type AiBudget } from './aiBudget';
import { getJson, redact } from './lib/http';
import type { Detail } from './engine/types';

/** プロンプト・スキーマ・検査を変えたら上げる。保存済みの ai.pv と違う物は作り直す */
export const PROMPT_VERSION = 'v2.5';
/** 前の版のうち、作り直さない版（v2.5 は種類の直しだけなので、v2.4 で作った物はそのまま使う。種類が一覧に無い物だけ作り直す） */
export const PV_KEEP = ['v2.4'];

/** カードのバッジに使う種類。表記をそろえるため、この中から選ばせる（どれにも当たらなければ「その他」） */
export const KINDS = [
  // 家電・PC・スマホ
  'スマートフォン', 'タブレット', 'ノートPC', 'デスクトップPC', 'モニター', 'キーボード', 'マウス', 'プリンター',
  'ストレージ', 'メモリーカード', 'ルーター', '充電器', 'モバイルバッテリー', 'ケーブル', 'イヤホン', 'ヘッドホン',
  'スピーカー', 'テレビ', 'カメラ', 'スマートウォッチ', '腕時計', 'ゲーム機', 'ゲームソフト', 'PCパーツ', 'PC周辺機器',
  'スマホアクセサリー', '電池',
  // 生活家電
  '冷蔵庫', '洗濯機', '掃除機', '電子レンジ', '炊飯器', '調理家電', 'エアコン', '空調家電', '照明', '理美容家電', '健康家電',
  // 生活用品・食品
  '日用品', '洗剤', 'キッチン用品', '収納用品', '寝具', '家具', 'インテリア', '文房具', '工具', 'カー用品',
  '食品', '飲料', 'お酒', 'サプリメント', '化粧品', 'ヘアケア', 'ボディケア', '医薬品',
  // 衣料・趣味・その他
  'ファッション', 'バッグ', '靴', 'スポーツ用品', 'アウトドア用品', 'おもちゃ', 'ベビー用品', 'ペット用品', '本', '楽器',
  // 形のない物
  'WiFiレンタル', 'SIM・回線', 'ギフト券', 'ソフトウェア', 'サービス',
  'その他'
] as const;
export type Kind = (typeof KINDS)[number];

/** 一覧に無い語を一覧の種類に寄せる（AI が一覧に無い語を返したとき） */
const KIND_ALIAS: [string[], Kind][] = [
  [['サンダル', 'スニーカー', 'ブーツ', 'スリッパ', 'パンプス', 'ミュール', 'クロッグ'], '靴'],
  [['リュック', 'スーツケース', 'トート', 'ポーチ', '財布'], 'バッグ'],
  [['服', 'ウェア', '帽子', '手袋', '靴下', '下着'], 'ファッション'],
  [['CD', 'DVD', 'Blu-ray', '音楽ソフト', '映像ソフト'], 'その他'],
  [['PC用メモリ', 'メモリ', 'メモリー', 'PCメモリ', 'パソコン用メモリ', 'デスクトップ用メモリ', 'ノート用メモリ', 'CPU', 'GPU'], 'PCパーツ'],
  [['MIDIキーボード', '電子ピアノ', 'シンセサイザー', '電子楽器'], '楽器'],
  [['マイク'], 'PC周辺機器'],
  [['ポータブル電源'], 'モバイルバッテリー'],
  [['カーテン', 'ラグ'], 'インテリア'],
  [['カーナビ', 'バイク用品', '自転車用品'], 'カー用品'],
  [['お茶', '紅茶', 'コーヒー'], '飲料'],
  [['プロテイン'], 'サプリメント']
];
const ALIAS = new Map(KIND_ALIAS.flatMap(([ws, k]) => ws.map((w) => [w.toLowerCase(), k] as const)));
/** 種類を一覧の語にそろえる。一覧の語ならそのまま、別名なら一覧の語、どちらでもなければ undefined */
export function normalizeKind(kind: string): Kind | undefined {
  const k = kind.trim();
  if ((KINDS as readonly string[]).includes(k)) return k as Kind;
  return ALIAS.get(k.toLowerCase());
}
const isKind = (k: string) => (KINDS as readonly string[]).includes(k);
/** 種類だけの問題（名前は消さない） */
const KIND_ISSUE = '種類が一覧に無い';

/** カテゴリから見て、種類がおかしくないか（やわらかい検査：medium で 1 回やり直し、結果はそのまま採用） */
const SHOE_CAT = /靴|シューズ|サンダル|スニーカー|ブーツ|スリッパ|パンプス|ミュール|クロッグ|ローファー/;
const SHOE_OK: readonly string[] = ['靴', 'ファッション', 'スポーツ用品', 'アウトドア用品', 'ベビー用品', '日用品', 'その他'];
const BAG_CAT = /バッグ|リュック|スーツケース|キャリーケース|財布|ポーチ|トート|かばん|鞄|ランドセル/;
const BAG_OK: readonly string[] = ['バッグ', 'ファッション'];
export function softIssues(info: AiInfo, f: Facts): string[] {
  const d = f.detail ?? {};
  const cat = [d.category?.v, d.group?.v, f.genre].filter(Boolean).join(' ');
  if (!cat) return [];
  if (SHOE_CAT.test(cat) && !SHOE_OK.includes(info.kind)) return [`カテゴリが靴なのに種類が違う（${info.kind}）`];
  if (!SHOE_CAT.test(cat) && BAG_CAT.test(cat) && !BAG_OK.includes(info.kind)) return [`カテゴリがバッグなのに種類が違う（${info.kind}）`];
  return [];
}

export interface AiInfo {
  name: string;
  /** 商品のブランド（事実のブランド欄から。無ければ空） */
  brand: string;
  /** 商品の種類（KINDS のどれか、カードのバッジ） */
  kind: string;
  /** 実体のない物（サービス・回線・チャージ・ギフト券など） */
  virtual: boolean;
  /** 特定の製品・サービス専用の付属品・交換部品・追加チャージ */
  accessory: boolean;
  tags: string[];
  desc: string;
  specs: [string, string][];
  ser: 'new' | 'old' | 'unknown';
  /** 事実が足りて言い切れるか。検査に通らず元の商品名に戻したときも low */
  confidence: 'high' | 'low';
  /** 作ったモデル。OPENAI_MODEL と違えば作り直す */
  model?: string;
  /** 作ったプロンプトの版。PROMPT_VERSION と違えば作り直す */
  pv?: string;
  /** 最後に使った推論の強さ（検査に通らず medium でやり直したら medium） */
  effort?: Effort;
  /** 検査に通らなかった理由（やり直しても通らなかったとき） */
  issues?: string[];
  /** hard のモデルで作り直した理由 */
  esc?: string[];
}

export type Effort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** 構造化出力（strict）の型。仕様は [項目, 値] の組ではなく、{k, v} の配列で受ける（strict は組を表せないため） */
export const AI_SCHEMA = {
  name: 'product_info',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'brand', 'kind', 'virtual', 'accessory', 'tags', 'desc', 'specs', 'ser', 'confidence'],
    properties: {
      name: { type: 'string' },
      brand: { type: 'string' },
      // enum にすると、一覧に無い語（サンダル）が頭の字の同じ語（サプリメント・サービス）に押し込まれるので、文字列で受けて normalizeKind でそろえる
      kind: { type: 'string' },
      virtual: { type: 'boolean' },
      accessory: { type: 'boolean' },
      tags: { type: 'array', items: { type: 'string' } },
      desc: { type: 'string' },
      specs: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['k', 'v'], properties: { k: { type: 'string' }, v: { type: 'string' } } } },
      ser: { type: 'string', enum: ['new', 'old', 'unknown'] },
      confidence: { type: 'string', enum: ['high', 'low'] }
    }
  }
} as const;

// 変わらない指示を先に置く（OpenAI のプロンプトキャッシュは先頭の一致で効く）。商品ごとの事実はユーザー側に置く。
// 規則は 1 か所に 1 回だけ書く。
export const SYSTEM = `あなたは日本の通販サイトの商品情報を、短く正確に整理する編集者です。
入力は 1 商品の事実です。各行は「項目: 値 〔出典〕」の形で、出典は Amazon（Keepa）か Yahoo! ショッピングです。

# 規則
1. 入力にある事実だけを使う。入力に無い数値・仕様・評判は書かない。
2. brand: 商品名(元)に書かれているブランド名・シリーズ名を、その表記のまま書く。訳さない。ローマ字やカタカナに書き直さない。親会社・メーカーの名前に置き換えない（「マミーポコ」を「unicharm」にしない）。「ブランド」欄・「メーカー」欄は手がかりで、そこに会社名が入っていることがある。商品名(元)にブランド名が無いときだけ、Amazon の「ブランド」欄、無ければ「メーカー」欄の値を使う（括弧で英語表記が併記されていれば、どちらか一方）。Yahoo の「ブランド」欄はショップが付けるので、商品名(元)か「説明」に同じ語があるときだけ使う。どれも無ければ空文字。ただし商品名から別の製品向けの互換品・対応品・交換部品と読めるとき（「対応」「互換」「用」など）は、対象の製品名（「ダイソン」「GARMIN」など）は brand にしない。
3. name: 全角20字以内（英数字は半角で0.5字）。「ブランド＋商品の種類＋特徴1つ」の形。brand が空でなければ必ず含める。互換品・対応品は「◯◯用」と対象を書く。ゲーム・本・映像・音楽など作品名がある物は、作品名を訳さずそのまま入れる。型番は「型番」欄にあり、かつ8文字以下のときだけ入れてよい。KN95・N95・USB-C・Wi-Fi 6・IPX7 のような規格名は型番ではなく、買う人が比べる性能なので、商品名にあれば name か tags に必ず残す。宣伝文句・送料・ポイント・セール・検索用の語の羅列は入れない。
4. kind: 下の一覧の語を一字一句そのまま1つ書く。一覧に無い物は近い分類を選ぶ（サンダル・スニーカー・ブーツは「靴」、リュック・財布は「バッグ」、帽子・靴下・下着は「ファッション」、プロテインは「サプリメント」、お茶・コーヒーは「飲料」、ポータブル電源は「モバイルバッテリー」、パソコンのメモリは「PCパーツ」）。どれにも当たらなければ「その他」。
5. virtual: 形のある物でなければ true（レンタル、回線、データチャージ、ギフト券、ダウンロード版、保証・工事などのサービス）。
6. accessory: 特定の製品・サービス専用の付属品・交換部品・追加チャージなら true。単体で使える物なら false。
7. tags: 特徴を表す短い語を最大4つ（各全角8字以内）。
8. desc: どんな人・場面に向くかを全角60字以内の1文で。宣伝文句・送料・ポイントは書かない。
9. specs: 主な仕様を最大3つ（{"k":"項目","v":"値"}）。入力に書いてある値だけ。
10. ser: この製品に後継機が出ていると入力から分かれば "old"、最新型と分かれば "new"、それ以外は "unknown"。
11. confidence: 何の商品か事実から言い切れるなら "high"。商品名が検索語の羅列だけ・事実が矛盾する・何の商品か分からないときは "low"。

# 例
入力:
商品名(元): 【P10倍】アイリスオーヤマ 電子レンジ 17L 単機能 フラットテーブル ホワイト IMB-F1701-W 送料無料 〔Yahoo〕
ブランド: アイリスオーヤマ(IRIS OHYAMA) 〔Amazon〕
型番: IMB-F1701-W 〔Amazon〕
カテゴリ: 家電 > キッチン家電 > 電子レンジ・オーブン > 電子レンジ 〔Amazon〕
特徴: 庫内容量17L / フラットテーブルで手入れが簡単 / 50Hz・60Hz対応 〔Amazon〕
価格: 9980円
出力:
{"name":"アイリスオーヤマ 単機能電子レンジ 17L","brand":"アイリスオーヤマ","kind":"電子レンジ","virtual":false,"accessory":false,"tags":["単機能","17L","フラット庫内"],"desc":"温めが中心の一人暮らしや、手入れを楽にしたい家庭に","specs":[{"k":"容量","v":"17L"},{"k":"周波数","v":"50/60Hz"}],"ser":"unknown","confidence":"high"}

入力:
商品名(元): メリット シャンプー 本体 480ml 花王 〔Amazon〕
ブランド: 花王 〔Amazon〕
カテゴリ: ビューティー > ヘアケア > シャンプー 〔Amazon〕
価格: 698円
出力:
{"name":"メリット シャンプー 480mL","brand":"メリット","kind":"ヘアケア","virtual":false,"accessory":false,"tags":["本体","480mL"],"desc":"家族みんなで毎日使うシャンプーを探している人に","specs":[{"k":"容量","v":"480mL"}],"ser":"unknown","confidence":"high"}

入力:
商品名(元): ポケットWiFi レンタル 30日 無制限 5G WiFi レンタル 往復送料無料 即日発送 〔Yahoo〕
カテゴリ: スマホ、タブレット、パソコン > モバイルWi-Fi > レンタルWi-Fi 〔Yahoo〕
説明: 5G対応のモバイルルーターを30日間レンタル。データ容量無制限。 〔Yahoo〕
価格: 5980円
出力:
{"name":"5G ポケットWiFi 30日レンタル","brand":"","kind":"WiFiレンタル","virtual":true,"accessory":false,"tags":["5G","30日","容量無制限"],"desc":"出張や旅行、引っ越し直後など短期間だけネットが必要な人に","specs":[{"k":"期間","v":"30日"},{"k":"データ容量","v":"無制限"}],"ser":"unknown","confidence":"high"}

入力:
商品名(元): GREENTECH ダイソン 掃除機 交換用 フィルター V8 V7 対応 互換品 2個セット 〔Yahoo〕
ブランド: GREENTECH 〔Yahoo〕
カテゴリ: 家電 > 掃除機 > 掃除機用アクセサリー > フィルター 〔Yahoo〕
価格: 1280円
出力:
{"name":"GREENTECH ダイソン用互換フィルター 2個","brand":"GREENTECH","kind":"掃除機","virtual":false,"accessory":true,"tags":["互換品","V7/V8用","2個入り"],"desc":"ダイソンV7・V8の吸引力が落ちてきたときの交換用に","specs":[{"k":"対応機種","v":"V7/V8"},{"k":"入数","v":"2個"}],"ser":"unknown","confidence":"high"}

入力:
商品名(元): [イフミー] キッズ サンダル 子供 水陸両用 マジックテープ 15cm-21cm 〔Amazon〕
ブランド: IFME 〔Amazon〕
カテゴリ: シューズ > キッズ > サンダル 〔Amazon〕
価格: 2990円
出力:
{"name":"イフミー キッズサンダル 水陸両用","brand":"イフミー","kind":"靴","virtual":false,"accessory":false,"tags":["キッズ","水陸両用","マジックテープ"],"desc":"水遊びや公園で、子どもが一人で履きやすいサンダルを探す人に","specs":[{"k":"サイズ","v":"15cm-21cm"}],"ser":"unknown","confidence":"high"}

# 種類の一覧
${KINDS.join('、')}`;

/** 事実の項目と、入力での見出し（この順で並べる） */
const LABELS: [keyof NonNullable<Detail>, string][] = [
  ['brand', 'ブランド'], ['maker', 'メーカー'], ['model', '型番'], ['part', '部品番号'], ['category', 'カテゴリ'],
  ['group', '商品グループ'], ['features', '特徴'], ['desc', '説明'], ['color', '色'], ['size', 'サイズ']
];
const SRC: Record<string, string> = { amazon: 'Amazon', yahoo: 'Yahoo' };

export interface Facts {
  title: string;
  /** 商品名の出典（ショップ） */
  titleSrc?: string;
  detail?: Detail | null;
  jan?: string;
  price?: number;
  /** 事実にカテゴリが無いときのジャンル名 */
  genre?: string;
}

/** 1 商品分の、見出しと出典つきの入力 */
export function buildInput(f: Facts): string {
  const src = (s?: string) => (s ? ` 〔${SRC[s] ?? s}〕` : '');
  const lines = [`商品名(元): ${f.title}${src(f.titleSrc)}`];
  const d = f.detail ?? {};
  for (const [k, label] of LABELS) {
    const x = d[k];
    if (x?.v) lines.push(`${label}: ${x.v.replace(/\s+/g, ' ').trim()}${src(x.src)}`);
  }
  if (!d.category && f.genre) lines.push(`カテゴリ: ${f.genre}`);
  if (f.jan) lines.push(`JAN: ${f.jan}`);
  if (f.price) lines.push(`価格: ${f.price}円`);
  return lines.join('\n');
}

/** 全角を 1、半角（英数字・半角カナ）を 0.5 と数えた幅 */
export function width(s: string): number {
  let w = 0;
  for (const ch of s) w += /[ -~｡-ﾟ]/.test(ch) ? 0.5 : 1;
  return w;
}

const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\-・_.]/g, '');
export const NO_BRAND = /^(ノーブランド|ノンブランド|ブランド登録なし|ブランドなし|no\s*brand|non\s*brand|generic|unbranded|不明|なし|その他|-)/i;

/** ブランド欄の表記ゆれ（「アイリスオーヤマ(IRIS OHYAMA)」なら両方） */
export function brandForms(brand: string): string[] {
  if (!brand || NO_BRAND.test(brand.trim())) return [];
  const parts = [brand, ...brand.split(/[()（）［］\[\]/／|｜,、]/)];
  return [...new Set(parts.map(norm).filter((x) => x.length >= 2))];
}

// 規格名：買う人が比べる性能。商品名にあれば、名前かタグに残っていること（KN95 → 「不織布マスク」のように消さない）
const STANDARDS: [RegExp, string][] = [
  // マスクの規格は 1 つにまとめる（検索用に「n95 kf94」と並べた商品名が多いので、どれか 1 つ残っていればよい）
  [/(?<![A-Z0-9])(KN95|N95|KF94|FFP[23])(?![0-9])/, 'マスク規格'],
  [/(?<![A-Z0-9])(USB ?)?TYPE ?C(?![A-Z0-9])|(?<![A-Z0-9])USB ?C(?![A-Z0-9])/, 'USB-C'], [/(?<![A-Z0-9])WIFI ?(6E|6|7)(?![0-9])/, 'Wi-Fi'], [/(?<![A-Z0-9])IPX?[0-8]{1,2}(?![0-9])/, 'IP'],
];
// 全角・大文字小文字・「-」「.」の違いをそろえる。語の区切り（空白）は残す
const stdKey = (s: string) => s.normalize('NFKC').toUpperCase().replace(/[\-_・.]/g, '').replace(/\s+/g, ' ');
export function standardsOf(s: string): string[] {
  const k = stdKey(s);
  return STANDARDS.filter(([re]) => re.test(k)).map(([, n]) => n);
}

/** 出力の検査。問題があれば理由を返す（空なら合格） */
export function validate(info: AiInfo, f: Facts): string[] {
  const issues: string[] = [];
  if (info.name) {
    const kept = new Set(standardsOf([info.name, ...info.tags].join(' ')));
    const lost = standardsOf(f.title).filter((s) => !kept.has(s));
    if (lost.length) issues.push(`規格名が抜けた（${lost.join('・')}）`);
  }
  if (!info.name) issues.push('名前が空');
  else if (width(info.name) > 20) issues.push(`名前が長い（${width(info.name)}字）`);
  if (!isKind(info.kind)) issues.push(`${KIND_ISSUE}（${info.kind}）`);
  // ブランド：Amazon のブランド欄には会社名（unicharm・コイズミ）が入ることがあり、Yahoo! のブランド欄はショップの付け間違いがある。
  // なので欄の値と同じかは見ない。AI の brand が名前に入っていること、入力のどこかに書いてあること（作った名前でないこと）を見る
  const d = f.detail ?? {};
  const forms = brandForms(info.brand);
  if (forms.length) {
    if (info.name && !forms.some((b) => norm(info.name).includes(b))) issues.push('名前にブランドが無い');
    const src = norm([f.title, d.brand?.v, d.maker?.v, d.desc?.v].filter(Boolean).join(' '));
    if (!forms.some((b) => src.includes(b))) issues.push('ブランドが入力に無い');
  } else if (info.name && d.brand && /amazon/i.test(d.brand.src)) {
    // brand が空なのに、Amazon のブランド欄の語が商品名(元)にある：ブランドを落としている
    const t = norm(f.title), n = norm(info.name);
    if (brandForms(d.brand.v).some((b) => t.includes(b) && !n.includes(b))) issues.push('名前にブランドが無い');
  }
  return issues;
}

export function parseAi(text: string): AiInfo | null {
  try {
    const j = JSON.parse(text);
    const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
    // 仕様は {k, v}（構造化出力）でも [項目, 値]（前の形）でも読む
    const specs = Array.isArray(j.specs)
      ? j.specs
        .map((x: unknown) => (Array.isArray(x) && x.length >= 2 ? [x[0], x[1]] : x && typeof x === 'object' && 'k' in x && 'v' in x ? [(x as { k: unknown }).k, (x as { v: unknown }).v] : null))
        .filter((x: unknown[] | null): x is unknown[] => !!x)
        .slice(0, 3).map((x: unknown[]) => [str(x[0], 12), str(x[1], 24)] as [string, string])
        .filter(([k, v]: [string, string]) => k && v)
      : [];
    return {
      // 名前は検査で長さを見るので、ここでは切らない（切ると検査をすり抜ける）
      name: str(j.name, 60),
      brand: str(j.brand, 30),
      kind: str(j.kind, 12),
      virtual: j.virtual === true,
      accessory: j.accessory === true,
      tags: Array.isArray(j.tags) ? j.tags.map((t: unknown) => str(t, 10)).filter(Boolean).slice(0, 4) : [],
      desc: str(j.desc, 80),
      specs,
      ser: j.ser === 'new' || j.ser === 'old' ? j.ser : 'unknown',
      confidence: j.confidence === 'high' ? 'high' : 'low'
    };
  } catch {
    return null;
  }
}

type ChatResponse = {
  choices?: { message?: { content?: string; refusal?: string }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
};

/** 呼び出し回数とトークン（ログ用。キーや本文は持たない）。モデルごとにも数える */
export const aiUsage = {
  items: 0, calls: 0, retries: 0, escalations: 0, fallbacks: 0, skipped: 0, input: 0, cached: 0, output: 0,
  byModel: {} as Record<string, { calls: number; input: number; cached: number; output: number }>,
  /** 作り直した理由（1 件に複数あれば、それぞれ数える） */
  reasons: {} as Record<string, number>,
  /** 1 回目の検査で見つかった問題の種類（「名前が長い（23字）」は「名前が長い」として数える） */
  issues: {} as Record<string, number>
};

export function resetAiUsage() {
  Object.assign(aiUsage, { items: 0, calls: 0, retries: 0, escalations: 0, fallbacks: 0, skipped: 0, input: 0, cached: 0, output: 0, byModel: {}, reasons: {}, issues: {} });
}

/** 使うモデルと推論の強さ */
export interface Route { model: string; effort: Effort }

export interface EnrichOptions {
  /** 難しい物を作り直すモデル。無ければ作り直さない */
  hard?: Route;
  /** 商品名・ジャンルからの性質の見当。AI の判定と食い違えば作り直す */
  guess?: { virtual: boolean; accessory: boolean };
  /** 1 日の枠（src/aiBudget.ts）。呼ぶ前に見込みを予約し、呼んだ後に実績で確定する。予約が通らなければ呼ばない */
  budget?: Pick<AiBudget, 'reserve' | 'settle'>;
}

/** 出力の上限（推論のトークンも含む）。予約の見込みにもこの数を使う */
export const MAX_OUT = 2000;

type Asked = { info: AiInfo | null; input: number; output: number };

async function ask(apiKey: string, route: Route, input: string): Promise<Asked> {
  const { model, effort } = route;
  const data = await getJson<ChatResponse>(
    'OpenAI',
    'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: input }
        ],
        response_format: { type: 'json_schema', json_schema: AI_SCHEMA },
        reasoning_effort: effort,
        verbosity: 'low',
        // 同じ指示を使う呼び出しを同じキャッシュに寄せる
        prompt_cache_key: `oktier-enrich-${PROMPT_VERSION}`,
        // 推論モデルは考える分も上限に数えるので、少なすぎると本文が空で返る
        max_completion_tokens: MAX_OUT
      })
    },
    { timeoutMs: 45000 }
  );
  const inTok = data.usage?.prompt_tokens ?? 0;
  const outTok = data.usage?.completion_tokens ?? 0;
  const cached = data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  const m = (aiUsage.byModel[model] ??= { calls: 0, input: 0, cached: 0, output: 0 });
  aiUsage.calls++; m.calls++;
  aiUsage.input += inTok; m.input += inTok;
  aiUsage.cached += cached; m.cached += cached;
  aiUsage.output += outTok; m.output += outTok;
  const text = data.choices?.[0]?.message?.content;
  if (!text) console.warn(`OpenAI の応答が空でした（${model}、finish_reason: ${data.choices?.[0]?.finish_reason ?? '-'}）`);
  const info = text ? parseAi(text) : null;
  if (text && !info) console.warn(`OpenAI の応答を JSON として読めませんでした（${model}）`);
  return { info, input: inTok, output: outTok };
}

/** 作り直す理由（空なら作り直さない） */
export function escalationReasons(info: AiInfo | null, issues: string[], o: EnrichOptions): string[] {
  const r: string[] = [];
  if (!info || issues.length) r.push('検査');
  if (info?.confidence === 'low') r.push('確信が低い');
  if (info && o.guess && (o.guess.virtual !== info.virtual || o.guess.accessory !== info.accessory)) r.push('性質の判定が揺れる');
  return r;
}

/**
 * 1 商品分を作る。まず bulk のモデルで作り、検査に通らない・確信が低い・性質の判定が揺れるときだけ
 * hard のモデルで 1 回だけ作り直す（今日の上限を超えていれば作り直さず bulk の結果を使う）。
 * hard が使えず検査にも通らなければ、bulk を medium で 1 回やり直す。それでも通らなければ
 * 名前は空（＝カードは元の商品名のまま）にして confidence を low にする。bulk が今日の上限を超えていれば作らない（null）。
 */
export async function enrich(apiKey: string, bulk: Route, f: Facts, o: EnrichOptions = {}): Promise<AiInfo | null> {
  const input = buildInput(f);
  // 見込み＝送る文（指示・事実・出力の形）の見積もり＋出力の上限
  const est = estimateTokens(SYSTEM + input + JSON.stringify(AI_SCHEMA)) + MAX_OUT;
  /** 1 回呼ぶ。枠の予約が通らなければ null（呼ばない）。失敗・例外でも予約は必ず戻す */
  const run = async (route: Route): Promise<{ info: AiInfo | null; issues: string[] } | null> => {
    const t = o.budget ? await o.budget.reserve(route.model, est) : null;
    if (o.budget && !t) return null;
    let a: Asked;
    try {
      a = await ask(apiKey, route, input);
    } catch (err) {
      if (t) await o.budget!.settle(t, 0, 0);
      throw err;
    }
    if (t) await o.budget!.settle(t, a.input, a.output);
    // 一覧に無い種類は、別名なら一覧の語に直す（直せなければそのまま。検査で「種類が一覧に無い」になる）
    const info = a.info ? { ...a.info, kind: normalizeKind(a.info.kind) ?? a.info.kind } : null;
    return { info, issues: info ? validate(info, f) : ['応答なし'] };
  };
  const first = await run(bulk);
  if (!first) { aiUsage.skipped++; return null; }
  aiUsage.items++;
  let { info, issues } = first;
  let used: Route = bulk;
  const soft = info ? softIssues(info, f) : [];
  // 種類だけの問題では hard で作り直さない（medium で 1 回やり直す）
  const reasons = escalationReasons(info, issues.filter((i) => !i.startsWith(KIND_ISSUE)), o);
  for (const i of [...issues, ...soft]) { const k = i.replace(/（.*$/, ''); aiUsage.issues[k] = (aiUsage.issues[k] ?? 0) + 1; }
  let escalated: string[] | undefined;
  if (reasons.length && o.hard && o.hard.model !== bulk.model) {
    // 作り直しが失敗しても、1 回目の結果は捨てない。枠が無ければ（null）作り直さない
    const again = await run(o.hard).catch((err) => { console.warn(`OpenAI の作り直しに失敗: ${redact(String(err))}`); return undefined; });
    if (again !== null) {
      aiUsage.escalations++;
      for (const r of reasons) aiUsage.reasons[r] = (aiUsage.reasons[r] ?? 0) + 1;
      escalated = reasons;
      if (again?.info && (!again.issues.length || !info)) { ({ info, issues } = again); used = o.hard; }
    }
  }
  // まだ検査に通らなければ（作り直しが使えない・作り直しも通らない）、またはカテゴリと種類が合わなければ（やわらかい検査）、
  // bulk を medium で 1 回やり直す。やわらかい検査でのやり直しは、結果をそのまま採用する
  const softRetry = !!soft.length && used === bulk;
  if ((issues.length || softRetry) && bulk.effort !== 'medium') {
    const again = await run({ ...bulk, effort: 'medium' }).catch((err) => { console.warn(`OpenAI のやり直しに失敗: ${redact(String(err))}`); return undefined; });
    if (again !== null) aiUsage.retries++;
    if (again?.info && (softRetry || !again.issues.length || !info)) { ({ info, issues } = again); used = { ...bulk, effort: 'medium' }; }
  }
  if (!info) return null;
  // 種類だけの問題なら、名前は残して種類を「その他」にする
  if (issues.length && issues.every((i) => i.startsWith(KIND_ISSUE))) {
    info = { ...info, kind: 'その他', issues };
    issues = [];
  }
  if (issues.length) {
    aiUsage.fallbacks++;
    info = { ...info, name: '', kind: (KINDS as readonly string[]).includes(info.kind) ? info.kind : 'その他', confidence: 'low', issues };
  }
  return { ...info, model: used.model, pv: PROMPT_VERSION, effort: used.effort, ...(escalated ? { esc: escalated } : {}) };
}
