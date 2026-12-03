// 日本の通販セールの名前付け（出どころのショップと開始時刻から）
import { jstDay } from '../../engine/time';

export function saleName(origin: string | null, start: number): string {
  const [, m, d] = jstDay(start).split('-').map(Number);
  if (origin === 'r') {
    if (m === 11 && d >= 15) return 'BLACK FRIDAY';
    return [3, 6, 9, 12].includes(m) ? '楽天スーパーSALE' : '楽天お買い物マラソン';
  }
  if ((m === 11 && d >= 15) || (m === 12 && d <= 10)) return 'BLACK FRIDAY';
  if (origin === 'a' && m === 7) return 'プライムデー';
  if (m === 1 && d <= 7) return '初売り';
  if (origin === 'y') return 'Yahoo!ショッピングのセール';
  return 'SALE';
}
