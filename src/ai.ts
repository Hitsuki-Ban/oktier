// OpenAI で、カードの詳細に出す短い名前・タグ・説明・スペックと、新旧モデルの見当を作る。
// 1 商品 1 回だけ作って D1 に保存する（再生成は 30 日ごと）。
import { getJson } from './lib/http';

export interface AiInfo {
  name: string;
  /** 商品の種類（「ルーター」「イヤホン」など、カードのバッジ） */
  kind: string;
  /** 実体のない物（サービス・回線・チャージ・ギフト券など） */
  virtual: boolean;
  /** 特定の製品・サービス専用の付属品・交換部品・追加チャージ */
  accessory: boolean;
  tags: string[];
  desc: string;
  specs: [string, string][];
  ser: 'new' | 'old' | 'unknown';
  /** 作ったモデル。OPENAI_MODEL と違えば作り直す */
  model?: string;
}

export type Effort = 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** 構造化出力（strict）の型。仕様は [項目, 値] の組ではなく、{k, v} の配列で受ける（strict は組を表せないため） */
export const AI_SCHEMA = {
  name: 'product_info',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'kind', 'virtual', 'accessory', 'tags', 'desc', 'specs', 'ser'],
    properties: {
      name: { type: 'string' },
      kind: { type: 'string' },
      virtual: { type: 'boolean' },
      accessory: { type: 'boolean' },
      tags: { type: 'array', items: { type: 'string' } },
      desc: { type: 'string' },
      specs: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['k', 'v'], properties: { k: { type: 'string' }, v: { type: 'string' } } } },
      ser: { type: 'string', enum: ['new', 'old', 'unknown'] }
    }
  }
} as const;

const SYSTEM = `あなたは日本の通販商品の情報を短く整理する編集者です。
与えられた商品名と説明から、次の JSON だけを返してください。
{"name": 何の商品か一目で分かる短い名前を全角20字以内で（「ブランド＋商品の種類＋特徴1つ」の形。例「TP-Link Wi-Fi 6 ルーター」「アイリスオーヤマ 単機能レンジ 17L」。宣伝文句・送料・ポイント・型番や検索語の羅列は入れない）,
 "kind": 商品の種類を一般名詞1語で、全角8字以内（例「ルーター」「イヤホン」「電子レンジ」「WiFiレンタル」）,
 "virtual": 形のある商品でなければ true（レンタル、回線、データチャージ、ギフト券、ポイント、会員権、利用券、ダウンロード版、保証・工事などのサービス）。物なら false,
 "accessory": 特定の製品・サービス専用の付属品・交換部品・追加チャージなら true（例: 特定機種のケース、交換用フィルター）。単体で使える物なら false,
 "tags": 特徴を表す短い語を最大4つ（各8字以内）,
 "desc": どんな人・場面に向くかを60字以内で1文,
 "specs": [{"k":"項目","v":"値"}, ...] 主な仕様を最大3つ（説明文に書いてあることだけ。推測しない）,
 "ser": この型番に後継機がすでに出ていると分かっていれば "old"、発売1年以内の最新型と分かっていれば "new"、分からなければ "unknown"}
誇張せず、説明文にない数値は書かないでください。`;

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
      name: str(j.name, 30),
      kind: str(j.kind, 10),
      virtual: j.virtual === true,
      accessory: j.accessory === true,
      tags: Array.isArray(j.tags) ? j.tags.map((t: unknown) => str(t, 10)).filter(Boolean).slice(0, 4) : [],
      desc: str(j.desc, 80),
      specs,
      ser: j.ser === 'new' || j.ser === 'old' ? j.ser : 'unknown'
    };
  } catch {
    return null;
  }
}

export async function enrich(
  apiKey: string,
  model: string,
  p: { title: string; genre: string; description?: string; price: number },
  effort: Effort = 'low'
): Promise<AiInfo | null> {
  const user = `商品名: ${p.title}\nジャンル: ${p.genre}\n価格: ${p.price}円\n説明: ${(p.description ?? '').slice(0, 600)}`;
  const data = await getJson<{ choices?: { message?: { content?: string }; finish_reason?: string }[] }>(
    'OpenAI',
    'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: user }
        ],
        response_format: { type: 'json_schema', json_schema: AI_SCHEMA },
        // 推論モデルは考える分も上限に数えるので、少なすぎると本文が空で返る
        reasoning_effort: effort,
        max_completion_tokens: 2000
      })
    },
    { timeoutMs: 30000 }
  );
  const text = data.choices?.[0]?.message?.content;
  if (!text) console.warn(`OpenAI の応答が空でした（finish_reason: ${data.choices?.[0]?.finish_reason ?? '-'}）`);
  const info = text ? parseAi(text) : null;
  if (info) info.model = model;
  if (text && !info) console.warn('OpenAI の応答を JSON として読めませんでした');
  return info;
}
