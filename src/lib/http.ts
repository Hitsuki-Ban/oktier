// 外部 API 呼び出しの共通処理。
// URL のクエリには API キーが入ることがあるので、エラーやログには URL を出さない。

export class ApiError extends Error {
  constructor(public source: string, public status: number, detail = '') {
    super(`${source} の API が ${status} を返しました${detail ? `: ${detail}` : ''}`);
  }
}

/** エラー文から URL のクエリ部分と、キーらしき長い英数字を消す */
export function redact(text: string): string {
  return text
    .replace(/(https?:\/\/[^\s?"']+)\?[^\s"']*/g, '$1?…')
    .replace(/\b[A-Za-z0-9_\-]{24,}\b/g, '…');
}

export async function getJson<T>(
  source: string,
  url: string,
  init: RequestInit = {},
  { timeoutMs = 10000, retries = 1, retry429 = true }: { timeoutMs?: number; retries?: number; retry429?: boolean } = {}
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      if (attempt < retries) { await sleep(1000); continue; }
      throw new ApiError(source, 0, redact(String(e)));
    }
    if (((res.status === 429 && retry429) || res.status >= 500) && attempt < retries) {
      await res.body?.cancel();
      await sleep(1500 * (attempt + 1));
      continue;
    }
    if (!res.ok) {
      const body = redact((await res.text()).slice(0, 200));
      throw new ApiError(source, res.status, body);
    }
    return (await res.json()) as T;
  }
}

/** この回は呼ばずに飛ばした（上限・停止中など）。失敗とは数えず、次の回でまた拾う */
export class SkipError extends Error {
  name = 'SkipError';
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 楽天・Yahoo! の日時文字列（'2026-12-04 20:00' や ISO8601）か UNIX 秒を UNIX 秒に */
export function toUnix(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  if (typeof v === 'number') return v > 1e12 ? Math.floor(v / 1000) : v;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return toUnix(Number(s));
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + '+09:00';
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.floor(t / 1000) : undefined;
}

export const int = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : undefined;
};
