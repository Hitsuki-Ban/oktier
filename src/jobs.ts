// Queue に積むジョブ。
// Queues の無料枠は 1 日 1 万 ops（1 メッセージ ≒ 3 ops）なので、解決・価格更新は 1 メッセージに JOB_BATCH 件ずつまとめる。
// 1 メッセージ = 1 回の Worker 実行なので、まとめすぎると無料プランの CPU 10ms を超える。
import type { Candidate } from './engine/types';

export type Job =
  | { type: 'discover'; genreId: string; visit?: number }
  | { type: 'deals' }
  | { type: 'resolve'; cands: Candidate[] }
  | { type: 'refresh'; productIds: number[] }
  | { type: 'enrich'; productId: number; important?: boolean };

export function chunk<T>(xs: T[], n: number): T[][] {
  const size = Math.max(1, Math.floor(n));
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}
