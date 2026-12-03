// Queue に積むジョブ。1 メッセージ = 1 回の Worker 実行なので、
// 無料枠の CPU 10ms／外部リクエスト 50 件の制限を 1 件ずつ受ける形になる。
export type Job =
  | { type: 'discover'; genreId: string }
  | { type: 'resolve'; itemCode: string; title: string; price: number; genreId: string; rank: number }
  | { type: 'refresh'; productId: number }
  | { type: 'enrich'; productId: number };
