// Queue に積むジョブ。1 メッセージ = 1 回の Worker 実行なので、
// 無料枠の CPU 10ms／外部リクエスト 50 件の制限を 1 件ずつ受ける形になる。
import type { Candidate } from './engine/types';

export type Job =
  | { type: 'discover'; genreId: string }
  | { type: 'resolve'; cand: Candidate }
  | { type: 'refresh'; productId: number }
  | { type: 'enrich'; productId: number };
