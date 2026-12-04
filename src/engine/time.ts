// JST の日付を扱う小さな関数群
const JST = 9 * 3600;
const EPOCH_DAY0 = Date.UTC(2020, 0, 1) / 1000; // 日インデックス 0 = 2020-01-01（JST）

export const nowSec = () => Math.floor(Date.now() / 1000);

/** UNIX 秒 → JST の 'YYYY-MM-DD' */
export function jstDay(t: number): string {
  return new Date((t + JST) * 1000).toISOString().slice(0, 10);
}

/** UNIX 秒 → 2020-01-01（JST）からの日数 */
export function dayIndex(t: number): number {
  return Math.floor((t + JST - EPOCH_DAY0) / 86400);
}

/** 日インデックス → その日の JST 0 時の UNIX 秒 */
export function dayStart(i: number): number {
  return EPOCH_DAY0 + i * 86400 - JST;
}

// 'YYYY-MM-DD'（JST の日付）→ 日インデックス
export function dayIndexOfDay(day: string): number {
  return Math.floor((Date.parse(day + 'T00:00:00Z') / 1000 - EPOCH_DAY0) / 86400);
}
