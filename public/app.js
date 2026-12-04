// お買い得TIER フロント。/api/tiers を 1 回取って、全部手元で描く。
import { CATS, catOf } from './cats.js';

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

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};

const st = {
  data: null,
  flt: 'すべて',    // 種類の軸（すべて・NEW・最安値更新・急落・分類）。1 つだけ選ぶ
  cap: null,       // 予算の軸（上限の円。null = 指定なし）。種類の軸と AND
  pts: store.get('oktier.pts', true),
  virt: store.get('oktier.virt', false),
  voted: new Set(store.get('oktier.voted', [])),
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
// 「その他」（AI が一覧から選べなかった）はバッジにしない
const kindOf = (it) => (it.ai?.kind && it.ai.kind !== 'その他' ? it.ai.kind : '') || (it.c.leaf && it.c.leaf.length <= 8 && !/[、，,　]/.test(it.c.leaf) ? it.c.leaf : '');
// 表示の分類（チップ・バッジの色）。AI の種類から、無ければショップのジャンルから
const catOfIt = (it) => catOf(it.ai?.kind, it.c.g);
// 種類のバッジ。押すとその分類で絞り込む（ボタンなので、ショップへのリンクの外に置く）
function kindBtn(it, cls = '') {
  const kind = kindOf(it);
  if (!kind) return '';
  const cat = catOfIt(it);
  const col = CATS[cat] ?? CATS['その他'];
  return `<button type="button" class="kind${cls}" data-flt="${esc(cat)}" style="--kb:${col.bg};--kf:${col.fg}" aria-label="${esc(kind)}（${esc(cat)}で絞り込む）">${esc(kind)}</button>`;
}
const votes = (it) => it.v + (st.voted.has(it.c.id) ? 1 : 0);
const off = (c) => Math.max(0, c.real);

const FIXED = [
  ['すべて', () => true],
  ['NEW', (it) => it.c.nw],
  ['最安値更新', (it) => it.c.tr === '最安値を更新'],
  ['急落', (it) => it.c.tr === '直近で急落']
];
// 予算の軸。種類の軸とは別に選べる（同じ軸の中では 1 つだけ）
const CAPS = [[5000, '〜5千円'], [10000, '〜1万円']];
const capOk = (it) => st.cap == null || bestOf(it).eff <= st.cap;
const capName = (v) => CAPS.find(([x]) => x === v)?.[1] ?? '';

// 絞り込みを URL に残す（再読み込み・共有で同じ条件を出す）。?g=種類&max=上限の円。条件なしは / のまま
function syncUrl() {
  const q = new URLSearchParams(location.search);
  q.delete('g'); q.delete('max');
  if (st.flt !== 'すべて') q.set('g', st.flt);
  if (st.cap != null) q.set('max', String(st.cap));
  const s = q.toString();
  const url = location.pathname + (s ? '?' + s : '') + location.hash;
  if (url !== location.pathname + location.search + location.hash) history.replaceState(null, '', url);
}
function readUrl() {
  const q = new URLSearchParams(location.search);
  st.flt = q.get('g') || 'すべて';
  const m = Number(q.get('max'));
  st.cap = CAPS.some(([x]) => x === m) ? m : null;
}
readUrl();
function filters(items) {
  // 分類のチップは、いま多い分類から順に。「その他」は最後
  const count = new Map();
  for (const it of items) if (it.t !== 'T') { const c = catOfIt(it); count.set(c, (count.get(c) ?? 0) + 1); }
  const cats = [...count.entries()]
    .sort((a, b) => (a[0] === 'その他') - (b[0] === 'その他') || b[1] - a[1])
    .map(([c]) => [c, (it) => catOfIt(it) === c, CATS[c]]);
  return [...FIXED, ...cats];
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

function cardHtml(it) {
  const c = it.c;
  const best = bestOf(it);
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
      <span class="ttl"><span class="nm">${esc(qname(it))}</span></span>
    </a>
    ${kindBtn(it, ' kb')}
    <button type="button" class="ari" data-act="ari" aria-pressed="${voted}" aria-label="アリ（${n}票）"><span class="ab">${THUMB}<span class="an num">${n || ''}</span></span></button>
    <div class="mid">${miniSpark(it)}<p class="w${trap || it.ax[1] < 35 || it.ser === 'old' || it.vr ? ' warn' : ''}">${esc(it.w || it.why)}</p></div>
    <div class="pw">
      <button type="button" class="price" data-act="det" aria-expanded="${open}" aria-controls="dtl-${c.id}" aria-label="${esc(best.nm)}で${yen(best.eff)}${rowsLen(c) > 1 ? `（ほか${rowsLen(c) - 1}店）` : ''}、実質${off(c)}%安い。店舗別の価格と詳しい情報を${open ? '閉じる' : '開く'}">
        <span class="pt"><small><span class="sn">${esc(best.nm)}</span>${rowsLen(c) > 1 ? `<span class="sx">+${rowsLen(c) - 1}店</span>` : ''}${c.q ? `<span class="sx">${c.q}個・1個 ¥${Math.round(best.p / c.q).toLocaleString('ja-JP')}</span>` : ''}</small>${trap && c.shown ? `<s class="was">表示 -${c.shown}%</s>` : ''}</span>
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
  return `<span class="ms" style="color:${LINE[it.t]}" aria-hidden="true"><svg viewBox="0 0 100 30" preserveAspectRatio="none"><path d="${sp.u}" fill="none" stroke="#C9C3B5" stroke-width="1" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/><path d="${sp.d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>${HOT.has(c.tr) ? `<b>${esc(c.tr)}</b>` : ''}</span>`;
}

function render() {
  const d = st.data;
  if (!d) return;
  const items = d.items.filter((it) => st.virt || !it.vr);
  const F = filters(items);
  // URL の種類が今のデータに無ければ「すべて」に戻す
  if (!F.some(([g]) => g === st.flt)) st.flt = 'すべて';
  const f = F.find(([g]) => g === st.flt)[1];
  const vis = items.filter((it) => f(it) && capOk(it));
  syncUrl();

  // チップの数は、もう一方の軸の選択を効かせた件数。0 件のチップは出さない（「すべて」と、いま選んでいるものは残す）
  const kinds = F.map(([g, fn, col]) => {
    const n = items.filter((it) => it.t !== 'T' && fn(it) && capOk(it)).length;
    if (!n && g !== 'すべて' && g !== st.flt) return '';
    const on = g === 'すべて' ? st.flt === 'すべて' && st.cap == null : g === st.flt;
    return `<button type="button" class="chip${col ? ' cat' : ''}" data-flt="${esc(g)}" aria-pressed="${on}"${col ? ` style="--kb:${col.bg};--kf:${col.fg}"` : ''}>${esc(g)}<span class="num">${n}</span></button>`;
  });
  const caps = CAPS.map(([v, name]) => {
    const n = items.filter((it) => it.t !== 'T' && f(it) && bestOf(it).eff <= v).length;
    return `<button type="button" class="chip cap" data-cap="${v}" aria-pressed="${st.cap === v}">${name}<span class="num">${n}</span></button>`;
  });
  // 「すべて」の次に予算、その後に種類（分類が多くても予算は左に見えるように）
  $('#chips').innerHTML = [kinds[0], ...caps, '<span class="csep" aria-hidden="true"></span>', ...kinds.slice(1)].join('');
  chipEdges();

  // S・A・B が少ないうちは C を畳まない（情報が少なく見えるため）
  const upper = vis.filter((it) => it.t === 'S' || it.t === 'A' || it.t === 'B').length;
  const foldC = upper >= 6;
  let html = '';
  for (const k of ['S', 'A', 'B', 'C', 'T']) {
    const list = vis.filter((it) => it.t === k);
    if (!list.length) continue;
    const T = k === 'T' ? { name: 'TRAP', desc: '見せかけの割引' } : TIERS[k];
    const fold = k === 'C' && foldC;
    const show = !fold || st.cOpen;
    html += `<section aria-label="${T.name}"${k === 'T' ? ' id="trap" tabindex="-1"' : ''}><div class="th"><span class="tk ${k}">${k === 'T' ? '!' : k}</span><span class="tn"><small>${T.name}</small><b>${T.desc}</b></span>
      ${fold ? `<button type="button" class="fold" data-act="fold" aria-expanded="${st.cOpen}">${st.cOpen ? '閉じる' : list.length + '件を見る'}</button>` : `<span class="tc">${list.length}<small> 件</small></span>`}</div>
      ${show ? `<div class="grid${k === 'S' ? ' gS' : ''}">${list.map((it) => cardHtml(it) + (st.open === it.c.id ? dtlHtml(it) : '')).join('')}</div>` : ''}</section>`;
  }
  if (!vis.length) {
    // 0 件：どちらかの条件を外す・すべてに戻す
    const off = [];
    if (st.flt !== 'すべて' && st.cap != null) {
      off.push(`<button type="button" class="chip" data-cap="${st.cap}">「${esc(capName(st.cap))}」を外す</button>`);
      off.push(`<button type="button" class="chip" data-flt="${esc(st.flt)}" data-off="1">「${esc(st.flt)}」を外す</button>`);
    }
    html = `<div class="empty"><p>この条件の商品はありません</p><div class="eacts">${off.join('')}<button type="button" class="chip" data-flt="すべて">すべてに戻す</button></div></div>`;
  }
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
        <span class="sh-k"><span class="tk ${it.t}">${it.t === 'T' ? '!' : it.t}</span>${kindBtn(it)}</span>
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
function vote(btn, id) {
  const on = !st.voted.has(id);
  on ? st.voted.add(id) : st.voted.delete(id);
  store.set('oktier.voted', [...st.voted]);
  const it = st.data.items.find((x) => x.c.id === id);
  const n = it ? votes(it) : 0;
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', `アリ（${n}票）`);
  btn.querySelector('.an').textContent = n || '';
  btn.classList.remove('boom', 'undo');
  void btn.offsetWidth; // アニメーションをやり直す
  btn.classList.add(on ? 'boom' : 'undo');
  if (on && !reduced.matches) {
    const ab = btn.querySelector('.ab');
    for (let i = 0; i < 8; i++) {
      const s = document.createElement('i');
      s.className = 'spk';
      s.style.setProperty('--a', `${i * 45 + Math.random() * 20}deg`);
      s.style.setProperty('--c', ['#D8361C', '#F5B400', '#2563C9'][i % 3]);
      ab.appendChild(s);
      setTimeout(() => s.remove(), 650);
    }
    navigator.vibrate?.(8);
  }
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
    const inner = `<span class="tk ${t}">${t === 'T' ? '!' : t}</span><b class="num">${n}</b><small>${t === 'T' ? 'TRAP' : '件'}</small>`;
    // TRAP の件数は「見せかけの割引」へのリンク（0 件なら出さない）
    if (t === 'T') return n ? `<a class="hn go-trap" href="#trap" aria-label="TRAP ${n}件（見せかけの割引を見る）">${inner}</a>` : '';
    return `<span class="hn">${inner}</span>`;
  }).join('') + trapExample(its);
  tick();
}
// TRAP の実例を 1 件：ショップの表示割引と、このサイトの判定（実質の割引）の差がいちばん大きい物
function trapExample(its) {
  let best = null;
  for (const it of its) {
    if (it.t !== 'T' || !it.c.shown) continue;
    const real = Math.max(0, Math.round((1 - bestOf(it).eff / it.c.usual) * 100));
    const gap = it.c.shown - real;
    if (gap > 0 && (!best || gap > best.gap)) best = { it, real, gap };
  }
  if (!best) return '';
  return `<a class="hx" href="#trap">例：ショップ表示 <b>-${best.it.c.shown}%</b> → このサイトの判定 <b>${best.real ? `-${best.real}%` : '実質0%'}</b></a>`;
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

// 絞り込みの列：はみ出した側だけ端をぼかし、マウスの環境では矢印を出す
function chipEdges() {
  const el = $('#chips');
  const l = el.scrollLeft > 2;
  const r = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
  const bar = $('#cbar');
  bar.classList.toggle('fl', l);
  bar.classList.toggle('fr', r);
  $('#cxl').hidden = !l;
  $('#cxr').hidden = !r;
}
$('#chips').addEventListener('scroll', chipEdges, { passive: true });
addEventListener('resize', chipEdges);
for (const [id, dir] of [['#cxl', -1], ['#cxr', 1]]) {
  $(id).addEventListener('click', () => {
    const el = $('#chips');
    el.scrollBy({ left: dir * el.clientWidth * 0.7, behavior: reduced.matches ? 'auto' : 'smooth' });
  });
}

// ───────── 操作 ─────────
document.addEventListener('click', (e) => {
  const capBtn = e.target.closest('[data-cap]');
  if (capBtn) {
    const v = Number(capBtn.dataset.cap);
    st.cap = st.cap === v ? null : v;   // もう一度押すと外れる
    render();
    return;
  }
  // TRAP の件数・実例：絞り込みで TRAP が見えていなければ「すべて」に戻してから移る
  const toTrap = e.target.closest('a[href="#trap"]');
  if (toTrap) {
    e.preventDefault();
    if (!$('#trap')) { st.flt = 'すべて'; st.cap = null; render(); }
    const sec = $('#trap');
    if (sec) { sec.scrollIntoView({ block: 'start', behavior: reduced.matches ? 'auto' : 'smooth' }); sec.focus({ preventScroll: true }); }
    return;
  }
  const chip = e.target.closest('[data-flt]');
  if (chip) {
    const g = chip.dataset.flt;
    // 「すべて」は両方の軸を外す。選んでいる種類をもう一度押すと外れる
    if (g === 'すべて') { st.flt = 'すべて'; st.cap = null; }
    else st.flt = st.flt === g && !chip.classList.contains('kind') ? 'すべて' : g;
    render();
    // カードのバッジから絞り込んだら、絞り込みの列まで戻して、選んだチップを見せる
    if (chip.classList.contains('kind')) {
      const bar = $('#cbar');
      if (bar.getBoundingClientRect().top < 0) bar.scrollIntoView({ block: 'start', behavior: reduced.matches ? 'auto' : 'smooth' });
      $('#chips [aria-pressed=true]')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: reduced.matches ? 'auto' : 'smooth' });
    }
    return;
  }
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
