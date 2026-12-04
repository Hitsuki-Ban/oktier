// GitHub の定期実行（crawl.yml の schedule）が動かないときの代わり：Worker の cron から 1 時間ごとに crawl.yml を起動する。
// トークンは wrangler secret の GH_DISPATCH_TOKEN（このリポジトリだけ・Actions の読み書きだけの fine-grained トークン）。
// 無ければ何もしない。トークンはログに出さない。
import type { Env } from './env';

const API = 'https://api.github.com';
/** crawl.yml を起動する cron（wrangler.toml の crons と同じ文字列） */
export const DISPATCH_CRON = '47 * * * *';
/** この時間内に巡回が始まっていれば起動しない（手動・GitHub の定期実行と重ねないため） */
export const RECENT_MS = 45 * 60_000;

interface Run { status: string; created_at: string; event: string; head_branch?: string }

/** 起動しない理由（無ければ起動してよい） */
export function skipReason(all: Run[], now: number): string | null {
  // 見るのは main の巡回だけ。ブランチで動かす確かめ用（enricheval・scores など、書かない）は数えない
  const runs = all.filter((r) => !r.head_branch || r.head_branch === 'main');
  const busy = runs.find((r) => ['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(r.status));
  if (busy) return `巡回が ${busy.status}（${busy.event}）`;
  const recent = runs.find((r) => now - Date.parse(r.created_at) < RECENT_MS);
  if (recent) return `${Math.round((now - Date.parse(recent.created_at)) / 60_000)} 分前に巡回が始まっている（${recent.event}）`;
  return null;
}

export async function dispatchCrawl(env: Env, now = Date.now()): Promise<string> {
  const token = env.GH_DISPATCH_TOKEN;
  if (!token) return 'GH_DISPATCH_TOKEN が無いので、巡回の起動を飛ばした';
  const repo = env.GH_REPO || 'Hitsuki-Ban/oktier';
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'oktier-worker' };
  const list = await fetch(`${API}/repos/${repo}/actions/workflows/crawl.yml/runs?branch=main&per_page=10`, { headers });
  if (!list.ok) return `巡回の一覧を読めなかった（HTTP ${list.status}）`;
  const runs = ((await list.json()) as { workflow_runs?: Run[] }).workflow_runs ?? [];
  const why = skipReason(runs, now);
  if (why) return `起動しない：${why}`;
  const res = await fetch(`${API}/repos/${repo}/actions/workflows/crawl.yml/dispatches`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: 'main', inputs: { mode: 'crawl' } })
  });
  return res.status === 204 ? '巡回を起動した' : `巡回を起動できなかった（HTTP ${res.status}）`;
}
