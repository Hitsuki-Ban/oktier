// tiers.json の要約（Tier 別の件数、各 Tier の上位、TRAP の例、セール）
import { readFileSync } from 'node:fs';
const d = JSON.parse(readFileSync(process.argv[2] ?? 'tiers.json', 'utf8'));
const by = {};
for (const it of d.items) (by[it.t] ??= []).push(it);
console.log(`== tiers.json: demo=${d.demo ?? false} 件数=${d.items.length} セール=${d.sale ? `${d.sale.name} (${d.sale.source}, ${d.sale.status}, 終了 ${d.sale.end ? new Date(d.sale.end * 1000).toISOString() : '-'})` : 'なし'}`);
console.log('Tier 別:', Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.length])));
const us = {};
for (const it of d.items) us[it.c.us] = (us[it.c.us] ?? 0) + 1;
console.log('普段価格の出どころ:', us);
for (const t of ['S', 'A', 'B', 'C', 'T']) {
  for (const it of (by[t] ?? []).slice(0, t === 'T' ? 5 : 4)) {
    const c = it.c;
    const shops = c.sh.map((s) => `${s.nm}${s.p}${s.pt ? `+${s.pt}pt` : ''}`).join(' / ');
    console.log(`[${t} ${it.s}] ${c.n} | ${c.g}/${c.leaf ?? ''} | 普段 ${c.usual}(${c.us}) 実質 ${c.real >= 0 ? '-' : '+'}${Math.abs(c.real)}% 表示 -${c.shown ?? '-'}% | ${c.tr} | ${it.why} | D/Q/P/V=${it.ax.join('/')} | ${shops} | 履歴 ${c.h.length} 日`);
  }
}
