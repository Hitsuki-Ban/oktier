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
const ARROW = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7M8 7h9v9"/></svg>';
const CHEV = '<svg class="chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const CLOSE = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const TAG = '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#9A9486" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.5"/></svg>';
const THUMB = '<svg class="ic" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 21H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3m0 10V11m0 10h9.3a2 2 0 0 0 2-1.6l1.4-7A2 2 0 0 0 17.7 10H14V5.5A2.5 2.5 0 0 0 11.5 3L7 11" fill="currentColor" fill-opacity="var(--fill,0)" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';

// アリ（巣に保存）の蟻。押した状態は塗りつぶし＋パンくず
const ANT = '<svg class="ic ant" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor" fill-opacity="var(--fill,0)" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="7" cy="13" rx="3.2" ry="2.6"/><circle cx="12.2" cy="12.6" r="1.9"/><circle cx="16.6" cy="11.6" r="2.4"/><path d="M18.4 9.6 20 7.2M17 9.4l.2-2.6M10.8 14.3 9.6 17.4M12.4 14.5 12.6 17.8M13.8 14.1 15.4 17M10.8 10.9 9.4 8M12.4 10.7 12.8 7.6M13.8 11.1 15.6 8.6" fill="none"/></g><rect class="crumb" x="19.2" y="12.6" width="3" height="3" rx=".8" fill="currentColor"/></svg>';
// TRAP（アリジゴク）の印：すり鉢の渦
const SWIRL = '<svg class="swirl" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 12.2c.6-.6 1.4 0 1.2.8-.3 1.2-2 1.4-2.8.4-1.1-1.4-.1-3.5 1.6-3.7 2.3-.3 4 1.9 3.5 4.1-.6 2.9-3.9 4.2-6.5 3-3.3-1.5-4.1-5.8-2.1-8.6 2.4-3.4 7.5-3.7 10.4-.9"/></svg>';
const tkMark = (t) => (t === 'T' ? SWIRL : t);

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};

const st = {
  data: null,
  flt: 'すべて',
  pts: store.get('oktier.pts', true),
  virt: store.get('oktier.virt', false),
  voted: new Set(store.get('oktier.voted', [])),   // アリを押した商品 = 巣に保存した商品
  cOpen: false,
  open: null       // 詳細を開いている商品の id（1 件だけ）
};
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

// ───────── 計算 ─────────
function shopsOf(c) {
  return c.sh
    .map((s) => ({ ...s, eff: s.p - (st.pts ? s.pt : 0) + s.s }))
    .sort((x, y) => x.eff - y.eff);
}
const bestOf = (it) => shopsOf(it.c)[0];
const qname = (it) => it.ai?.name || it.c.n;
// 種類のバッジ：AI の判定。無ければショップの細かいジャンル名が短いときだけ
const kindOf = (it) => it.ai?.kind || (it.c.leaf && it.c.leaf.length <= 8 && !/[、，,　]/.test(it.c.leaf) ? it.c.leaf : '');
const votes = (it) => it.v + (st.voted.has(it.c.id) ? 1 : 0);
const off = (c) => Math.max(0, c.real);

const NEST = '巣';
const FIXED = [
  ['すべて', () => true],
  [NEST, (it) => st.voted.has(it.c.id)],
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

// カウントダウン：開催中は終了まで、セール前は開始まで
function target(sale, now = Date.now() / 1000) {
  const m = siteMode(sale, now);
  if (m === 'active' && sale.end) return { label: 'のこり', t: sale.end };
  if (m === 'waiting') return { label: '開始まで', t: sale.start };
  return null;
}
function cdHtml(sale) {
  const tg = target(sale);
  if (!tg) return '';
  let s = Math.max(0, Math.floor(tg.t - Date.now() / 1000));
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  const u = (v, l, pad = true) => `<span class="u"><b class="num">${pad ? String(v).padStart(2, '0') : v}</b><small>${l}</small></span>`;
  return `<span class="cl">${tg.label}</span>${d ? u(d, '日', false) : ''}${u(h, '時間')}${u(m, '分')}${u(s, '秒')}`;
}
function rel(t) {
  const s = Date.now() / 1000 - t;
  if (s < 60) return 'たった今更新';
  if (s < 3600) return `${Math.floor(s / 60)}分前に更新`;
  if (s < 86400) return `${Math.floor(s / 3600)}時間前に更新`;
  const d = new Date(t * 1000);
  return `${d.getMonth() + 1}/${d.getDate()} 更新`;
}

// サイトのモード（src/engine/sale.ts の siteMode と同じ判定）
const MODE_LABEL = { active: '開催中', waiting: 'まもなく', archive: '終了・結果を表示中' };
function siteMode(sale, now = Date.now() / 1000) {
  if (!sale) return 'archive';
  if (sale.start > now) return 'waiting';
  if (sale.end && sale.end <= now) return 'archive';
  return 'active';
}

// ───────── 描画 ─────────
function shopRows(it, rows, mouseOnly = false) {
  const ti = mouseOnly ? ' tabindex="-1"' : '';
  const shops = rows.map((r, i) =>
    `<a class="row${i === 0 ? ' best' : ''}" href="${safeUrl(r.u)}" target="_blank" rel="noopener sponsored"${ti}>
      <span class="rn"><span class="rs">${esc(r.nm)}</span>${i === 0 ? '<em class="lo">表示中</em>' : ''}${r.sk ? '' : '<em>送料目安</em>'}</span>
      <span class="rp"><span class="num">${yen(r.eff)}</span>${ARROW}</span></a>`).join('');
  const extra = (it.c.ex ?? []).map(({ nm, u }) =>
    `<a class="row sub" href="${safeUrl(u)}" target="_blank" rel="noopener"${ti}><span class="rn">${esc(nm)}</span><span class="rp">で検索${ARROW}</span></a>`).join('');
  return `${shops}${extra}<p class="cap">${st.pts ? 'ポイント・送料込みの実質価格' : '送料込み・ポイント除く'}</p>`;
}

// TRAP の「盛り」：ショップが出している見せかけの値段（参考価格）を取り消し線で。無ければ見せかけの割引率
const moriHtml = (c) => (c.list ? `<span class="mori was"><b>盛り</b><s>${yen(c.list)}</s></span>` : c.shown ? `<span class="mori was"><b>盛り</b><s>表示 -${c.shown}%</s></span>` : '');

function cardHtml(it) {
  const c = it.c;
  const best = bestOf(it);
  const kind = kindOf(it);
  const trap = it.t === 'T';
  const voted = st.voted.has(c.id);
  const n = votes(it);
  const img = c.img ? `<img src="${safeUrl(c.img)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : TAG;
  const open = st.open === c.id;
  return `<article class="card t${it.t}${open ? ' open' : ''}" data-id="${c.id}">
    <a class="go" href="${safeUrl(best.u)}" target="_blank" rel="noopener sponsored" aria-label="${esc(qname(it))}を${esc(best.nm)}で見る（新しいタブ）">
      <span class="ph">${img}
        ${trap ? '<span class="flag">TRAP</span>' : c.nw ? '<span class="flag new">NEW</span>' : ''}
      </span>
      <span class="ttl">${kind ? `<span class="kind">${esc(kind)}</span>` : ''}<span class="nm">${esc(qname(it))}</span></span>
    </a>
    <button type="button" class="ari" data-act="ari" aria-pressed="${voted}" aria-label="${ariLabel(n)}" data-tip="巣に保存"><span class="ab">${ANT}<span class="at">アリ</span><span class="an num">${n || ''}</span></span></button>
    <div class="mid">${miniSpark(it)}<p class="w${trap || it.ax[1] < 35 || it.ser === 'old' || it.vr ? ' warn' : ''}">${esc(it.w || it.why)}</p></div>
    <div class="pw">
      <button type="button" class="price" data-act="det" aria-expanded="${open}" aria-controls="dtl-${c.id}" aria-label="${esc(best.nm)}で${yen(best.eff)}${rowsLen(c) > 1 ? `（ほか${rowsLen(c) - 1}店）` : ''}、実質${off(c)}%安い。店舗別の価格と詳しい情報を${open ? '閉じる' : '開く'}">
        <span class="pt"><small><span class="sn">${esc(best.nm)}</span>${rowsLen(c) > 1 ? `<span class="sx">+${rowsLen(c) - 1}店</span>` : ''}${c.q ? `<span class="sx">${c.q}個・1個 ¥${Math.round(best.p / c.q).toLocaleString('ja-JP')}</span>` : ''}</small>${trap ? moriHtml(c) : ''}</span>
        <span class="pb"><b class="num">${yen(best.eff)}</b><span class="off ${it.t}"><span class="num">-${off(c)}%</span></span>${CHEV}</span>
      </button>
      <div class="hov" aria-hidden="true">${shopRows(it, shopsOf(c), true)}</div>
    </div>
  </article>`;
}
const rowsLen = (c) => c.sh.length;
const LINE = { S: '#D8361C', A: '#A67100', B: '#2563C9', C: '#8A8578', T: '#2B2233' };
const HOT = new Set(['最安値を更新', '直近で急落', 'じわじわ下落', '値上げ→値下げ']);
// カードの小さな価格推移（履歴があるときだけ）。点線 = 普段の価格
function miniSpark(it) {
  const c = it.c;
  if (c.us !== 'history' || c.h.length < 3) return '';
  const sp = sparkPaths(c);
  return `<span class="ms" style="color:${it.t === 'T' ? '#F5B400' : LINE[it.t]}" aria-hidden="true"><svg viewBox="0 0 100 30" preserveAspectRatio="none"><path d="${sp.u}" fill="none" stroke="#C9C3B5" stroke-width="1" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/><path d="${sp.d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>${HOT.has(c.tr) ? `<b>${esc(c.tr)}</b>` : ''}</span>`;
}

function render() {
  const d = st.data;
  if (!d) return;
  const items = d.items.filter((it) => st.virt || !it.vr);
  const F = filters(items);
  const f = (F.find(([g]) => g === st.flt) ?? F[0])[1];
  const vis = items.filter(f);

  $('#chips').innerHTML = F.map(([g, fn]) => {
    const n = items.filter((it) => it.t !== 'T' && fn(it)).length;
    return `<button type="button" class="chip" data-flt="${esc(g)}" aria-pressed="${g === st.flt}">${esc(g)}<span class="num">${n}</span></button>`;
  }).join('');

  // S・A・B が少ないうちは C を畳まない（情報が少なく見えるため）
  const upper = vis.filter((it) => it.t === 'S' || it.t === 'A' || it.t === 'B').length;
  const foldC = upper >= 6;
  let html = '';
  for (const k of ['S', 'A', 'B', 'C', 'T']) {
    const list = vis.filter((it) => it.t === k);
    if (!list.length) continue;
    const T = k === 'T' ? { name: 'TRAP — アリジゴク', desc: '見せかけの割引' } : TIERS[k];
    const fold = k === 'C' && foldC;
    const show = !fold || st.cOpen;
    html += `<section aria-label="${T.name}"><div class="th"><span class="tk ${k}">${tkMark(k)}</span><span class="tn"><small>${T.name}</small><b>${T.desc}</b></span>
      ${fold ? `<button type="button" class="fold" data-act="fold" aria-expanded="${st.cOpen}">${st.cOpen ? '閉じる' : list.length + '件を見る'}</button>` : `<span class="tc">${list.length}<small> 件</small></span>`}</div>
      ${show ? `<div class="grid${k === 'S' ? ' gS' : ''}">${list.map((it) => cardHtml(it) + (st.open === it.c.id ? dtlHtml(it) : '')).join('')}</div>` : ''}</section>`;
  }
  if (!vis.length) html = '<p class="empty">該当なし</p>';
  $('#main').innerHTML = html;
}

// ───────── 詳細（カードの下に開く） ─────────
function sparkHtml(c, color) {
  const sp = sparkPaths(c);
  return `<div class="spark" style="color:${color}"><div class="sl"><b>${esc(c.tr)}</b><span>普段 ${yen(c.usual)}</span></div>
    <span class="sv"><svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path d="${sp.u}" fill="none" stroke="#B8B2A3" stroke-width="1" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/><path d="${sp.d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg><span class="dot" style="top:${sp.top};background:${color}"></span></span></div>`;
}

function dtlHtml(it) {
  const c = it.c;
  const T = it.t === 'T' ? { name: 'TRAP', line: '#2B2233' } : TIERS[it.t];
  const ai = it.ai || {};
  const kind = kindOf(it);
  const ser = it.ser === 'old' ? '旧モデル（後継機あり）' : it.ser === 'new' ? '最新モデル' : '';
  const hasHist = c.us === 'history' && c.h.length > 2;
  const ax = ['お得', '品質', '人気', '同類比'].map((l, i) => {
    const v = it.ax[i];
    return `<span class="ax${v < 35 ? ' low' : ''}"><span><span>${l}</span><b>${v}</b></span><i><i style="width:${v}%"></i></i></span>`;
  }).join('');
  const img = c.img ? `<img src="${safeUrl(c.img)}" alt="" decoding="async" referrerpolicy="no-referrer">` : TAG;
  return `<section class="dtl t${it.t}" id="dtl-${c.id}" data-id="${c.id}" aria-label="${esc(qname(it))}の詳細"><div class="sh-in">
    <header class="sh-h">
      <span class="sh-ph">${img}</span>
      <div class="sh-t">
        <span class="sh-k"><span class="tk ${it.t}">${tkMark(it.t)}</span>${kind ? `<span class="kind">${esc(kind)}</span>` : ''}</span>
        <h2>${esc(qname(it))}</h2>
      </div>
      <button type="button" class="x" data-act="det" aria-label="詳細を閉じる">${CLOSE}</button>
    </header>
    <p class="why${it.ax[1] < 35 || it.ser === 'old' || it.t === 'T' ? ' warn' : ''}">${esc(it.why)}</p>
    <div class="rows" role="group" aria-label="ショップ別の実質価格">${shopRows(it, shopsOf(c))}</div>
    ${hasHist ? sparkHtml(c, T.line) : `<p class="nohist">価格履歴なし${c.us === 'market' ? `（他店の相場 ${yen(c.usual)} と比べています）` : ''}</p>`}
    <div class="axes">${ax}</div>
    ${ai.tags?.length ? `<div class="tags">${ai.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
    ${c.desc || ai.desc ? `<p class="desc">${esc(ai.desc || c.desc)}</p>` : ''}
    ${ai.specs?.length ? `<div class="specs">${ai.specs.map(([k, v]) => `<div><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join('')}</div>` : ''}
    <p class="meta2">${c.r ? `★${c.r.toFixed(1)}（${c.rc.toLocaleString('ja-JP')}件）` : 'レビューなし'}${c.rk ? '・' + esc(c.rk) : ''}${ser ? '・' + ser : ''}・総合 ${it.s}</p>
    ${c.on ? `<p class="orig"><small>ショップでの商品名</small>${esc(c.on)}</p>` : ''}
  </div></section>`;
}

/** 詳細を開く・閉じる。開いたら見える位置へ、閉じたら価格のボタンへフォーカスを戻す */
function toggleDetail(id) {
  st.open = st.open === id ? null : id;
  render();
  const btn = $(`.card[data-id="${id}"] .price`);
  btn?.focus({ preventScroll: true });
  if (st.open !== null) $(`#dtl-${id}`)?.scrollIntoView({ block: 'nearest', behavior: reduced.matches ? 'auto' : 'smooth' });
  else btn?.scrollIntoView({ block: 'nearest' });
}

// ───────── アリ ─────────
// 票数を桁送りで変える（増えたら下から、減ったら上から）。200ms、--e-snap
function rollCount(el, n, up) {
  el.textContent = n || '';
  if (reduced.matches || !n) return;
  el.classList.remove('roll-up', 'roll-down');
  void el.offsetWidth;
  el.classList.add(up ? 'roll-up' : 'roll-down');
}
// 初めて巣に保存したときだけ、どこで見られるかを知らせる
function nestToast() {
  if (store.get('oktier.nestToast', false)) return;
  store.set('oktier.nestToast', true);
  const t = $('#toast');
  t.textContent = '巣に保存しました。上の「巣」で見られます';
  t.hidden = false;
  t.classList.remove('out');
  setTimeout(() => t.classList.add('out'), 3200);
  setTimeout(() => { t.hidden = true; }, 3400);
}
// TRAP のカードでアリを押すと、アリジゴク。訪れた人ごとに初めての 1 回は 900ms、2 回目からは渦だけ 250ms
function antlion(btn) {
  if (reduced.matches) return;
  const ph = btn.closest('.card')?.querySelector('.ph');
  if (!ph) return;
  const first = !store.get('oktier.antlion', false);
  store.set('oktier.antlion', true);
  ph.querySelector('.al')?.remove();
  const al = document.createElement('span');
  al.className = `al${first ? ' first' : ''}`;
  al.setAttribute('aria-hidden', 'true');
  al.innerHTML = `<span class="pit">${SWIRL}</span>${first ? `<span class="jaw l"></span><span class="jaw r"></span><span class="walker">${ANT}</span>` : ''}`;
  ph.appendChild(al);
  setTimeout(() => al.remove(), first ? 950 : 300);
}
const ariLabel = (n) => `アリ（巣に保存）${n}件`;
function vote(btn, id) {
  const on = !st.voted.has(id);
  if (on) st.voted.add(id);
  else st.voted.delete(id);
  store.set('oktier.voted', [...st.voted]);
  const it = st.data.items.find((x) => x.c.id === id);
  const n = it ? votes(it) : 0;
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', ariLabel(n));
  rollCount(btn.querySelector('.an'), n, on);
  btn.classList.remove('carry', 'undo');
  void btn.offsetWidth; // 動きをやり直す
  btn.classList.add(on ? 'carry' : 'undo');
  if (on && it?.t === 'T') antlion(btn);
  if (on && !reduced.matches) navigator.vibrate?.(8);
  // 巣のチップの数を合わせる（巣で絞り込み中に外した物は、次に描くときに消える）
  const chip = $(`#chips [data-flt="${NEST}"]`);
  if (chip) chip.querySelector('.num').textContent = st.voted.size;
  else if (on) render();
  if (on) nestToast();
  if (!st.data.demo) fetch('/api/vote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, on }) }).catch(() => {});
}

function renderHead() {
  const d = st.data;
  $('#pts').setAttribute('aria-pressed', String(st.pts));
  $('#virt').setAttribute('aria-pressed', String(st.virt));
  if (!d) return;
  const m = siteMode(d.sale);
  const hero = $('#hero');
  hero.className = `hero ${m}`;
  $('#mode b').textContent = MODE_LABEL[m] + (d.demo ? '・デモデータ' : '');
  $('#updated').textContent = rel(d.updatedAt);
  $('#sale').textContent = d.sale?.name ?? 'いまはセール期間外';
  // Tier ごとの件数（実体のない物を隠しているときは数えない）
  const its = d.items.filter((it) => st.virt || !it.vr);
  $('#hs').innerHTML = ['S', 'A', 'B', 'T'].map((t) => {
    const n = its.filter((it) => it.t === t).length;
    return `<span class="hn"><span class="tk ${t}">${tkMark(t)}</span><b class="num">${n}</b><small>${t === 'T' ? 'TRAP' : '件'}</small></span>`;
  }).join('');
  tick();
}
function tick() {
  const d = st.data;
  if (!d) return;
  const html = cdHtml(d.sale);
  const cd = $('#cd');
  cd.innerHTML = html;
  cd.hidden = !html;
  const tg = target(d.sale);
  $('#hero').setAttribute('aria-label', `${MODE_LABEL[siteMode(d.sale)]}。${d.sale?.name ?? ''}${tg ? `、${tg.label} ${new Date(tg.t * 1000).toLocaleString('ja-JP')}` : ''}`);
}

// ───────── 操作 ─────────
document.addEventListener('click', (e) => {
  const chip = e.target.closest('[data-flt]');
  if (chip) { st.flt = chip.dataset.flt; render(); return; }
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const card = btn.closest('[data-id]');
  const id = card ? Number(card.dataset.id) : null;
  switch (btn.dataset.act) {
    case 'det': toggleDetail(id); break;
    case 'fold': st.cOpen = !st.cOpen; render(); break;
    case 'ari': vote(btn, id); break;
  }
});
// 商品画像が読めなかったら、壊れた画像の印ではなく、タグの絵に替える
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.closest('.ph, .sh-ph')) return;
  img.insertAdjacentHTML('afterend', TAG);
  img.remove();
}, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && st.open !== null) toggleDetail(st.open); });
const toggle = (key, el, field) => el.addEventListener('click', () => {
  st[field] = !st[field];
  store.set(key, st[field]);
  renderHead();
  render();
});
toggle('oktier.pts', $('#pts'), 'pts');
toggle('oktier.virt', $('#virt'), 'virt');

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
setInterval(tick, 1000);
