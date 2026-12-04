import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DISPATCH_CRON, dispatchCrawl, skipReason } from '../src/dispatch';
import type { Env } from '../src/env';

const now = Date.parse('2026-12-03T20:47:00Z');
const run = (min: number, status = 'completed', event = 'workflow_dispatch') => ({ status, event, created_at: new Date(now - min * 60_000).toISOString() });

describe('crawl.yml を Worker の cron から起動する', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('動いている・待っている・45 分以内に始まった巡回があれば起動しない', () => {
    expect(skipReason([run(70)], now)).toBeNull();
    expect(skipReason([run(70, 'in_progress')], now)).toMatch(/in_progress/);
    expect(skipReason([run(90, 'queued')], now)).toMatch(/queued/);
    expect(skipReason([run(30, 'completed', 'schedule')], now)).toMatch(/30 分前.*schedule/);
  });

  it('ブランチで動いている確かめ用の実行（enricheval・scores）は数えない', () => {
    expect(skipReason([{ ...run(5, 'in_progress'), head_branch: 'feat/scoring' }, { ...run(10), head_branch: 'eval/v2.3' }, run(70)], now)).toBeNull();
    expect(skipReason([{ ...run(5, 'in_progress'), head_branch: 'main' }], now)).toMatch(/in_progress/);
  });

  it('トークンが無ければ何もしない', async () => {
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect(await dispatchCrawl({} as Env, now)).toMatch(/GH_DISPATCH_TOKEN が無い/);
    expect(f).not.toHaveBeenCalled();
  });

  it('起動するときは main の crawl を workflow_dispatch で。トークンは結果に出さない', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => {
      calls.push([u, init]);
      return u.endsWith('/dispatches') ? new Response(null, { status: 204 }) : Response.json({ workflow_runs: [run(70)] });
    }));
    const m = await dispatchCrawl({ GH_DISPATCH_TOKEN: 'github_pat_secret' } as Env, now);
    expect(m).toBe('巡回を起動した');
    expect(m).not.toContain('github_pat_secret');
    expect(calls[1][0]).toBe('https://api.github.com/repos/Hitsuki-Ban/oktier/actions/workflows/crawl.yml/dispatches');
    expect(JSON.parse(String(calls[1][1].body))).toEqual({ ref: 'main', inputs: { mode: 'crawl' } });
  });

  it('wrangler.toml の crons と同じ文字列', () => {
    expect(readFileSync('wrangler.toml', 'utf8')).toContain(`crons = ["${DISPATCH_CRON}"]`);
  });
});
