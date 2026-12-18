// 確かめる用：英語・中国語の作品名・説明を、画面に出ている品のぶん先に取って KV gloc に置く（試し表示・本番の前の下ごしらえ。D1 には書かない）
import { GLOC_KEY, refreshLocal } from '../domains/steam/local';
export async function runRegionProbe(log: (s: string) => void, kv: { get: (k: string) => Promise<string | null>; put: (k: string, v: string) => Promise<void> }) {
  const r = await refreshLocal({
    tiersJson: await kv.get('tiers'),
    current: await kv.get(GLOC_KEY),
    fetchJson: async (url) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    put: (v) => kv.put(GLOC_KEY, v),
    perRun: Number(process.env.GLOC_PER_RUN ?? 130),
    gapMs: 1600,
    deadline: Date.now() + 8 * 60_000,
    nowSec: Math.floor(Date.now() / 1000)
  });
  log(`GLOC|${JSON.stringify(r)}`);
}
