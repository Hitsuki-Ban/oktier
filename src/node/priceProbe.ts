// このブランチだけ：米国・中国の値段を取り、試し用の KV キー gprice:test に置く（本番の gprice には書かない）
import { kvGet, kvPut, type CfConfig } from './cloudflare';
import { refreshPrices } from '../domains/steam/prices';

export async function runPriceProbe(cf: CfConfig, log: (s: string) => void) {
  const tiersJson = await (await fetch('https://gamesale.hitsuki.space/api/tiers', { headers: { 'user-agent': 'oktier-priceprobe' } })).text();
  const started = Date.now();
  const r = await refreshPrices({
    tiersJson,
    current: await kvGet(cf, 'gprice:test'),
    fetchJson: async (url) => { const res = await fetch(url, { headers: { 'user-agent': 'oktier-priceprobe' } }); if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); },
    put: async (v) => { await kvPut(cf, 'gprice:test', v); },
    gapMs: 1600,
    deadline: Date.now() + 3 * 60_000,
    nowSec: Math.floor(Date.now() / 1000)
  });
  console.log(`値段の下調べ: ${JSON.stringify(r)}（${Math.round((Date.now() - started) / 1000)} 秒）`);
  const s = JSON.parse((await kvGet(cf, 'gprice:test')) ?? '{}');
  for (const cc of ['US', 'CN']) {
    const items = Object.values(s.r?.[cc]?.items ?? {}) as unknown[];
    const kinds = { ok: items.filter(Array.isArray).length, none: items.filter((x) => x === 0).length, free: items.filter((x) => x === -1).length, nodisc: items.filter((x) => Array.isArray(x) && x[2] === 0).length };
    console.log(`${cc} ${s.r?.[cc]?.cur}: ${JSON.stringify(kinds)}`);
  }
}
