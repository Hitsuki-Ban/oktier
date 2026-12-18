// 確かめる用（何も書かない）：Steam の国ごとの値段（cc）と言語ごとの名前（l）を実測する。ゲーム版 i18n の下調べ
import { parseSearchHtml, searchUrl } from '../domains/steam/api';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const STORE = 'https://store.steampowered.com';

async function hit(url: string): Promise<{ status: number; ms: number; text: string }> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
    return { status: res.status, ms: Date.now() - t0, text: await res.text() };
  } catch (e) {
    return { status: 0, ms: Date.now() - t0, text: String(e).slice(0, 200) };
  }
}
interface PO { currency: string; initial: number; final: number; discount_percent: number }
type Reply = Record<string, { success: boolean; data?: { price_overview?: PO } | [] }>;

export async function runRegionProbe(log: (s: string) => void) {
  const P = (s: string) => log(`REGION|${s}`);
  // 1. 日本のセール中（レビュー数順）300 本
  const jp: { appid: number; name: string; final?: number }[] = [];
  for (let p = 0; p < 3; p++) {
    const r = await hit(searchUrl(p * 100, 100));
    if (r.status !== 200) { P(`検索 ${p + 1}：${r.status}`); break; }
    jp.push(...parseSearchHtml((JSON.parse(r.text) as { results_html?: string }).results_html ?? ''));
    await sleep(1500);
  }
  const ids = jp.map((x) => x.appid);
  P(`JP の検索：${ids.length} 本`);
  if (!ids.length) return;

  // 2. 国ごとの値段（100 本ずつ）
  const ccs = ['JP', 'US', 'CN', 'TW', 'HK', 'KR', 'GB', 'DE'];
  const per: Record<string, Map<number, PO | null>> = {};
  for (const cc of ccs) {
    const m = new Map<number, PO | null>();
    const st: number[] = []; let bytes = 0; const ms: number[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const q = new URLSearchParams({ appids: chunk.join(','), cc, filters: 'price_overview' });
      const r = await hit(`${STORE}/api/appdetails?${q}`);
      st.push(r.status); ms.push(r.ms); bytes += r.text.length;
      if (r.status !== 200) { P(`${cc}：${r.status} ${r.text.slice(0, 120)}`); continue; }
      let j: Reply | null = null;
      try { j = JSON.parse(r.text) as Reply; } catch { P(`${cc}：JSON でない（${r.text.slice(0, 80)}）`); continue; }
      for (const id of chunk) {
        const v = j?.[String(id)];
        if (!v) { m.set(id, undefined as unknown as null); continue; }
        m.set(id, v.success && v.data && !Array.isArray(v.data) && v.data.price_overview ? v.data.price_overview : null);
      }
      await sleep(1500);
    }
    per[cc] = m;
    const vals = [...m.values()];
    const cur: Record<string, number> = {};
    for (const v of vals) if (v) cur[v.currency] = (cur[v.currency] ?? 0) + 1;
    const notSold = ids.filter((id) => m.has(id) && m.get(id) === null).length;
    const missing = ids.filter((id) => !m.has(id) || m.get(id) === undefined).length;
    const onSale = vals.filter((v) => v && v.discount_percent > 0).length;
    P(`${cc}：状態 ${JSON.stringify(st)}・時間 ${ms.join('/')} ms・${bytes} バイト・価格あり ${vals.filter(Boolean).length}・価格なし（販売なし・無料・地域外） ${notSold}・返事なし ${missing}・割引中 ${onSale}・通貨 ${JSON.stringify(cur)}`);
  }
  // 3. JP との違い
  const jpM = per.JP;
  for (const cc of ccs.filter((c) => c !== 'JP')) {
    const m = per[cc];
    let sameDisc = 0, diffDisc = 0, noSaleThere = 0, notSoldThere = 0;
    const ex: string[] = [];
    for (const id of ids) {
      const a = jpM.get(id), b = m.get(id);
      if (!a) continue;
      if (b === null) { notSoldThere++; if (ex.length < 4) ex.push(`${id} 販売なし`); continue; }
      if (!b) continue;
      if (b.discount_percent === a.discount_percent) sameDisc++; else { diffDisc++; if (b.discount_percent === 0) noSaleThere++; if (ex.length < 8) ex.push(`${id} JP-${a.discount_percent}% ${cc}-${b.discount_percent}%`); }
    }
    P(`${cc} と JP：割引率が同じ ${sameDisc}・違う ${diffDisc}（うち ${cc} では割引なし ${noSaleThere}）・${cc} で販売なし ${notSoldThere}。例 ${ex.join(', ')}`);
  }
  // 4. 言語ごとの名前・短い説明（5 本）
  for (const id of ids.slice(0, 5)) {
    const names: string[] = [];
    for (const l of ['japanese', 'english', 'schinese']) {
      const r = await hit(`${STORE}/api/appdetails?${new URLSearchParams({ appids: String(id), cc: 'JP', l })}`);
      try {
        const d = (JSON.parse(r.text) as Record<string, { data?: { name?: string; short_description?: string; supported_languages?: string } }>)[String(id)]?.data;
        names.push(`${l}=「${d?.name}」「${(d?.short_description ?? '').slice(0, 50)}」`);
        if (l === 'japanese') names.push(`言語=${(d?.supported_languages ?? '').replace(/<[^>]+>/g, '').slice(0, 160)}`);
      } catch { names.push(`${l}=${r.status}`); }
      await sleep(1500);
    }
    P(`名前 ${id}：${names.join(' ｜ ')}`);
  }
  // 5. タグ名の一覧
  for (const l of ['english', 'schinese', 'japanese']) {
    const r = await hit(`${STORE}/tagdata/populartags/${l}`);
    try { const j = JSON.parse(r.text) as { tagid: number; name: string }[]; P(`タグ ${l}：${r.status}・${j.length} 個・例 ${JSON.stringify(j.slice(0, 3))}`); } catch { P(`タグ ${l}：${r.status} ${r.text.slice(0, 100)}`); }
    await sleep(1000);
  }
  // 6. US の検索（英語）で、JP に無いセール品がどれだけあるか（先頭 100 本）
  const q = new URLSearchParams({ specials: '1', cc: 'US', l: 'english', sort_by: 'Reviews_DESC', start: '0', count: '100', infinite: '1', category1: '998' });
  const r = await hit(`${STORE}/search/results/?${q}`);
  if (r.status === 200) {
    const us = parseSearchHtml((JSON.parse(r.text) as { results_html?: string }).results_html ?? '');
    const jpSet = new Set(ids);
    const only = us.filter((x) => !jpSet.has(x.appid));
    P(`US の検索 先頭 ${us.length} 本：JP の 300 本に無い ${only.length}。例 ${only.slice(0, 6).map((x) => `${x.appid} ${x.name}`).join(', ')}`);
  } else P(`US の検索：${r.status}`);
}
