// お買い得TIER フロント。/api/tiers を 1 回取って、全部手元で描く。
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const safeUrl = (u) => (/^https?:\/\//.test(String(u)) ? esc(u) : '#');
const yen = (n) => '¥' + Math.round(n).toLocaleString('ja-JP');

const TIERS = {
  S: { name: 'TIER S', desc: '迷わず買い', line: '#D8361C' },
  A: { name: 'TIER A', desc: 'かなり良い', line: '#A67100' },
  B: { name: 'TIER B', desc: '条件つきで買い', line: '#2563C9' },
  C: { name: 'TIER C', desc: '急がなくていい', line: '#8A8578' }
};
const ARROW = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>';
const CHEV = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const TAG = '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="#6F6A5E" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/></svg>';

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};

const st = {
  data: null,
  flt: 'すべて',
  pts: store.get('oktier.pts', true),
  voted: new Set(store.get('oktier.voted', [])),
  open: new Set(),
  pop: null,
  cOpen: false
};

// ───────── 計算 ─────────
function shopsOf(c) {
  return c.sh
    .map((s) => ({ ...s, eff: s.p - (st.pts ? s.pt : 0) + s.s }))
    .sort((x, y) => x.eff - y.eff);
}
const bestOf = (it) => shopsOf(it.c)[0];
const qname = (it) => it.ai?.name || it.c.n;

const FIXED = [
  ['すべて', () => true],
  ['NEW', (it) => it.c.nw],
  ['最安値更新', (it) => it.c.tr === '最安値を更新'],
  ['急落', (it) => it.c.tr === '直近で急落'],
  ['〜5千円', (it) => bestOf(it).eff <= 5000],
  ['〜1万円', (it) => bestOf(it).eff <= 10000]
];
function filters(items) {
  // ジャンルのチップは固定にしない。いま S〜B に多いジャンルから順に出す
  const count = new Map();
  for (const it of items) if (it.t !== 'T' && it.t !== 'C') count.set(it.c.g, (count.get(it.c.g) ?? 0) + 1);
  const genres = [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([g]) => [g, (it) => it.c.g === g]);
  return [...FIXED, ...genres];
}

function sparkPaths(c) {
  const p = c.h.length > 1 ? c.h : [c.usual, ...c.h];
  const lo = Math.min(...p, c.usual);
  const hi = Math.max(...p, c.usual);
  const y = (v) => 28 - ((v - lo) / (hi - lo || 1)) * 26;
  const d = p.map((v, i) => (i ? 'L' : 'M') + ((i / (p.length - 1)) * 100).toFixed(2) + ' ' + y(v).toFixed(2)).join(' ');
  return { d, u: 'M0 ' + y(c.usual).toFixed(2) + ' H100', top: ((y(p[p.length - 1]) / 30) * 100).toFixed(1) + '%' };
}

function countdown(sale) {
  if (!sale) return '';
  const now = Date.now() / 1000;
  const name = sale.name;
  if (sale.status === 'upcoming' || sale.start > now) {
    const h = Math.max(0, Math.floor((sale.start - now) / 3600));
    return `${name}　まもなく（あと${h >= 24 ? Math.floor(h / 24) + '日' : h + '時間'}）`;
  }
  if (!sale.end) return `${name}　開催中`;
  const ms = (sale.end - now) * 1000;
  if (ms <= 0) return `${name}　終了`;
  const h = Math.floor(ms / 3600000);
  return `${name}　のこり ` + (h >= 24 ? Math.floor(h / 24) + '日' + (h % 24) + '時間' : h + '時間' + Math.floor((ms % 3600000) / 60000) + '分');
}

// サイトのモード（src/engine/sale.ts の siteMode と同じ判定）
const MODE_LABEL = { active: 'アクティブ（開催中）', waiting: '待機中', archive: 'アーカイブ（セール終了・結果表示中）' };
function siteMode(sale, now = Date.now() / 1000) {
  if (!sale) return 'archive';
  if (sale.start > now) return 'waiting';
  if (sale.end && sale.end <= now) return 'archive';
  return 'active';
}

// ───────── 描画 ─────────
function popHtml(it, rows) {
  const links = rows.map((r, i) =>
    `<a class="row${i === 0 ? ' best' : ''}" href="${safeUrl(r.u)}" target="_blank" rel="noopener sponsored" aria-label="${esc(r.nm)}で見る、実質${yen(r.eff)}（新しいタブで開く）"><span>${esc(r.nm)}${r.sk ? '' : '<em> 送料目安</em>'}</span><span style="display:flex;align-items:center;gap:6px"><span class="num">${yen(r.eff)}</span>${ARROW}</span></a>`
  ).join('');
  const extra = (it.c.ex ?? [])
    .map(({ nm, u }) => `<a class="row sub" href="${safeUrl(u)}" target="_blank" rel="noopener" aria-label="${esc(nm)}で検索（新しいタブで開く）"><span>${esc(nm)}</span><span style="display:flex;align-items:center;gap:6px;font-size:12px">検索${ARROW}</span></a>`).join('');
  return `<div class="pop${st.pop === it.c.id ? ' open' : ''}" role="group" aria-label="ショップ別の実質価格">${links}${extra}<div class="cap">${st.pts ? 'ポイント・送料込み' : '送料込み・ポイント除く'}</div></div>`;
}

function cardHtml(it) {
  const c = it.c;
  const big = it.t === 'S';
  const rows = shopsOf(c);
  const best = rows[0];
  const T = TIERS[it.t];
  const sp = sparkPaths(c);
  const voted = st.voted.has(c.id);
  const open = st.open.has(c.id);
  const ser = it.ser === 'old' ? '・旧モデル' : it.ser === 'new' ? '・最新モデル' : '';
  const rate = (c.r ? `★${c.r.toFixed(1)}（${c.rc.toLocaleString('ja-JP')}件）` : 'レビューなし') + (c.rk ? '・' + c.rk : '') + ser;
  const warn = it.ax[1] < 35 || it.ser === 'old';
  const img = c.img ? `<img src="${safeUrl(c.img)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : TAG;
  const spark = `<div class="spark" style="color:${T.line}"><div class="sl"><b>${esc(c.tr)}</b><span>${c.us === 'market' ? '相場' : '普段'} ${yen(c.usual)}</span></div>
    <span class="sv"><svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path d="${sp.u}" fill="none" stroke="#B8B2A3" stroke-width="1" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/><path d="${sp.d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg><span class="dot" style="top:${sp.top};background:${T.line}"></span></span></div>`;
  const ax = ['お得', '品質', '人気', '同類比'].map((l, i) => {
    const v = it.ax[i];
    return `<span class="ax${v < 35 ? ' low' : ''}"><span><span>${l}</span><b>${v}</b></span><i><i style="width:${v}%"></i></i></span>`;
  }).join('');
  const ai = it.ai || {};
  const det = open ? `<div class="det">
      ${ai.tags?.length ? `<div class="tags">${ai.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
      ${c.desc || ai.desc ? `<p class="desc">${esc(ai.desc || c.desc)}</p>` : ''}
      ${ai.specs?.length ? `<div class="specs">${ai.specs.map(([k, v]) => `<div><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join('')}</div>` : ''}
      ${big ? '' : spark}
      <div class="axes">${ax}</div>
      <span class="note">総合 ${it.s}・${c.us === 'market' ? '価格の記録が短いので、他店の相場と比べています' : '過去の価格と比べています'}</span>
    </div>` : '';
  return `<article class="card t${it.t}${big ? ' big' : ''}${st.pop === c.id ? ' popon' : ''}" data-id="${c.id}">
    <div class="body">
      <span class="thumb">${img}</span>
      <span class="info">
        <a class="name" href="${safeUrl(best.u)}" target="_blank" rel="noopener sponsored" aria-label="${esc(qname(it))}、${esc(best.nm)}で実質${yen(best.eff)}、${T.name}（新しいタブで開く）">${c.nw ? '<span class="new">NEW</span>' : ''}${esc(qname(it))}</a>
        <span class="rate">${esc(rate)}</span>
        <span class="pw"><button type="button" class="pb" data-act="pop" aria-expanded="${st.pop === c.id}" aria-label="${yen(best.eff)}。各ショップの価格を見る">${yen(best.eff)}</button>${popHtml(it, rows)}</span>
        ${big ? '' : `<span class="why${warn ? ' warn' : ''}">${esc(it.why)}</span>`}
      </span>
      <span class="disc">${c.shown ? `<span class="shown">表示-${c.shown}%</span>` : ''}<span class="real ${it.t}"><i aria-hidden="true"></i>-${Math.max(0, c.real)}%</span></span>
      ${big ? `<span class="why${warn ? ' warn' : ''}">${esc(it.why)}</span>${spark}` : ''}
    </div>
    <div class="acts">
      <button type="button" class="more" data-act="det" aria-expanded="${open}">${open ? '閉じる' : '詳細'}${CHEV}</button>
      <button type="button" class="ari" data-act="ari" aria-pressed="${voted}" aria-label="${voted ? 'アリを取り消す' : 'アリに1票入れる'}"><span>アリ${it.v + (voted ? 1 : 0) ? ' ' + (it.v + (voted ? 1 : 0)) : ''}</span></button>
    </div>
    ${det}
  </article>`;
}

function render() {
  const d = st.data;
  if (!d) return;
  const items = d.items;
  const F = filters(items);
  const f = (F.find(([g]) => g === st.flt) ?? F[0])[1];
  const vis = items.filter(f);

  $('#chips').innerHTML = F.map(([g, fn]) => {
    const n = items.filter((it) => it.t !== 'T' && fn(it)).length;
    return `<button type="button" class="chip" data-flt="${esc(g)}" aria-pressed="${g === st.flt}">${esc(g)}<span class="num">${n}</span></button>`;
  }).join('');

  let html = '';
  for (const k of ['S', 'A', 'B', 'C']) {
    const list = vis.filter((it) => it.t === k);
    if (!list.length) continue;
    const T = TIERS[k];
    const fold = k === 'C';
    const show = !fold || st.cOpen;
    html += `<section aria-label="${T.name}"><div class="th"><span class="tk ${k}">${k}</span><span class="tn"><small>${T.name}</small><b>${T.desc}</b></span>
      ${fold ? `<button type="button" class="fold" data-act="fold" aria-expanded="${st.cOpen}">${st.cOpen ? '閉じる' : list.length + '件を見る'}</button>` : `<span class="tc">${list.length}<small> 件</small></span>`}</div>
      ${show ? `<div class="grid">${list.map(cardHtml).join('')}</div>` : ''}</section>`;
  }
  const traps = vis.filter((it) => it.t === 'T');
  if (traps.length) {
    html += `<section aria-label="TRAP"><div class="th"><span class="tk T">!</span><span class="tn"><small>TRAP</small><b>見せかけの割引</b></span><span class="tc">${traps.length}<small> 件</small></span></div>
      <div class="traps">${traps.map((it) => {
        const b = bestOf(it);
        return `<a class="trap" href="${safeUrl(b.u)}" target="_blank" rel="noopener sponsored"><span class="n">${esc(qname(it))}</span><span class="p">${it.c.shown ? `<s>表示-${it.c.shown}%</s>` : ''}<span class="num">実質-${Math.max(0, it.c.real)}%</span></span><span class="r">${esc(it.why)}</span></a>`;
      }).join('')}</div></section>`;
  }
  if (!vis.length) html = '<p class="empty">該当なし</p>';
  $('#main').innerHTML = html;
}

function renderHead() {
  const d = st.data;
  const sale = $('#sale');
  const text = countdown(d?.sale);
  sale.hidden = !text && !d?.demo;
  sale.innerHTML = esc(text) + (d?.demo ? ' <span class="demo">デモデータ</span>' : '');
  const mode = $('#mode');
  if (d) {
    const m = siteMode(d.sale);
    mode.className = `mode ${m}`;
    mode.textContent = MODE_LABEL[m];
    mode.hidden = false;
  }
  if (d) {
    const t = new Date(d.updatedAt * 1000);
    $('#updated').textContent = `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')} 更新`;
  }
  $('#pts').setAttribute('aria-pressed', String(st.pts));
}

// ───────── 操作 ─────────
document.addEventListener('click', async (e) => {
  const chip = e.target.closest('[data-flt]');
  if (chip) { st.flt = chip.dataset.flt; st.pop = null; render(); return; }
  const btn = e.target.closest('[data-act]');
  if (!btn) { if (st.pop !== null && !e.target.closest('.pop')) { st.pop = null; render(); } return; }
  const card = btn.closest('[data-id]');
  const id = card ? Number(card.dataset.id) : null;
  switch (btn.dataset.act) {
    case 'pop': st.pop = st.pop === id ? null : id; break;
    case 'det': st.open.has(id) ? st.open.delete(id) : st.open.add(id); break;
    case 'fold': st.cOpen = !st.cOpen; break;
    case 'ari': {
      const on = !st.voted.has(id);
      on ? st.voted.add(id) : st.voted.delete(id);
      store.set('oktier.voted', [...st.voted]);
      if (!st.data.demo) fetch('/api/vote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, on }) }).catch(() => {});
      break;
    }
  }
  render();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && st.pop !== null) { st.pop = null; render(); } });
$('#pts').addEventListener('click', () => { st.pts = !st.pts; store.set('oktier.pts', st.pts); renderHead(); render(); });

async function load() {
  try {
    const res = await fetch('/api/tiers');
    st.data = await res.json();
    // 追跡を始めたばかり（大半が 3 日以内）のうちは、全部が NEW になって意味が無いので付けない
    const its = st.data.items ?? [];
    if (its.filter((it) => it.c.nw).length > its.length / 2) for (const it of its) it.c.nw = false;
    // 投票済みの分はサーバーの数に含まれているので、二重に足さない
    if (!st.data.demo) for (const it of st.data.items) if (st.voted.has(it.c.id) && it.v > 0) it.v -= 1;
  } catch {
    $('#main').innerHTML = '<p class="empty">読み込めませんでした。少し待ってから開き直してください。</p>';
    return;
  }
  renderHead();
  $('#main').classList.add('fresh');
  render();
  setTimeout(() => $('#main').classList.remove('fresh'), 800);
}
renderHead();
load();
setInterval(renderHead, 30000);
