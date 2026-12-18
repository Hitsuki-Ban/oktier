// このブランチだけ：ゲーム版の一覧の表紙画像が取れているかを確かめる（書かない）
export async function runImgProbe(log: (s: string) => void) {
  const r = await fetch('https://gamesale.hitsuki.space/api/tiers', { headers: { 'user-agent': 'oktier-imgprobe' } });
  const d = (await r.json()) as { items?: { t: string; c: { id: string; n: string; img?: string; u?: string } }[] };
  const its = d.items ?? [];
  log(`一覧 ${its.length} 件・img なし ${its.filter((it) => !it.c.img).length} 件`);
  const bad: string[] = [];
  const hosts = new Map<string, number>();
  let i = 0;
  const one = async (it: (typeof its)[number]) => {
    const u = it.c.img;
    if (!u) { bad.push(`NOIMG ${it.t} ${it.c.id} ${it.c.n}`); return; }
    const path = u.replace(/^https:\/\/[^/]+/, '').replace(/\/[^/]+$/, '/');
    const key = /\/apps\/\d+\/[0-9a-f]{20,}\//.test(path) ? 'hashed' : 'plain';
    hosts.set(key, (hosts.get(key) ?? 0) + 1);
    let st = 0;
    try { st = (await fetch(u, { method: 'HEAD' })).status; } catch { st = -1; }
    if (st !== 200) bad.push(`${st} ${it.t} ${it.c.id} ${it.c.n} ${u}`);
  };
  const q = [...its];
  await Promise.all(Array.from({ length: 8 }, async () => { while (q.length) { await one(q.shift()!); i++; } }));
  log(`確かめた ${i} 件・道筋 ${JSON.stringify(Object.fromEntries(hosts))}`);
  log(`取れない ${bad.length} 件`);
  for (const b of bad) log(`  ${b}`);
  // 取れない物の正しい画像を appdetails で見る（最初の 10 件）
  for (const b of bad.slice(0, 10)) {
    const id = b.match(/steam:(\d+)/)?.[1];
    if (!id) continue;
    try {
      const a = (await (await fetch(`https://store.steampowered.com/api/appdetails?appids=${id}&cc=JP&l=japanese&filters=basic`)).json()) as Record<string, { data?: { header_image?: string; capsule_image?: string } }>;
      log(`  appdetails ${id}: header=${a[id]?.data?.header_image} capsule=${a[id]?.data?.capsule_image}`);
    } catch (e) { log(`  appdetails ${id}: ${String(e)}`); }
    await new Promise((s) => setTimeout(s, 1500));
  }
}
