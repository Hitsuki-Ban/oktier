// 買いアリRANKING フロント。/api/tiers を 1 回取って、全部手元で描く。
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
  flt: 'すべて',    // 種類の軸（すべて・NEW・最安値更新・急落・分類）。1 つだけ選ぶ
  cap: null,       // 予算の軸（上限の円。null = 指定なし）。種類の軸と AND
  pts: store.get('oktier.pts', true),
  virt: store.get('oktier.virt', false),
  voted: new Set(store.get('oktier.voted', [])),   // アリを押した商品 = 巣に保存した商品
  cOpen: false,
  open: null,      // 詳細を開いている商品の id（1 件だけ）
  sv: new Set(),   // 割引の札を「¥x お得」にしている商品（タップで切り替え。保存しない）
  calcOpen: false  // 詳細の「価格の計算」を開いているか（描き直しても保つ）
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
// 量あたりを出してよいか（家電・道具などは出さない）は、組み立てのときに src/engine/content.ts の contentShown で決め、出さない品のカードには ct が無い
// 中身の量あたりの価格（src/domains/shopping/unit.ts の unitPrice と同じ決め方）。ml・g は 100 あたり、枚・錠などは 1 あたり
function unitOf(c, price, it) {
  const ct = c.ct;
  if (!ct || !(ct.n > 0) || !(price > 0)) return '';
  let base = ct.u === 'ml' || ct.u === 'g' ? 100 : 1;
  while ((price / ct.n) * base < 1 && base < 1000) base *= 10;
  if (ct.n < base / 10) return '';
  const v = (price / ct.n) * base;
  // まとめ売り（q 個）の価格なら、何個分の量かが分かるように個数も出す（「24個・100mlあたり ¥7」）
  return `${c.q > 1 ? `${c.q}個・` : ''}${base}${ct.u}あたり ¥${v < 10 ? (Math.round(v * 10) / 10).toLocaleString('ja-JP') : Math.round(v).toLocaleString('ja-JP')}`;
}
// カードの店名の横：中身の量が分かれば量あたり、まとめ売りなら 1 個あたり
const perOf = (c, price, it) => unitOf(c, price, it) || (c.q ? `${c.q}個・1個 ¥${Math.round(price / c.q).toLocaleString('ja-JP')}` : '');
const votes = (it) => it.v + (st.voted.has(it.c.id) ? 1 : 0);
const off = (c) => Math.max(0, c.real);

const NEST = '巣';
const FIXED = [
  ['すべて', () => true],
  [NEST, (it) => st.voted.has(it.c.id)],
  ['NEW', (it) => it.c.nw],
  ['最安記録', (it) => !!it.c.rec || it.c.tr === '最安値を更新'],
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
  const u = (v, l, cls = '', pad = true) => `<span class="u${cls}"><b class="num">${pad ? String(v).padStart(2, '0') : v}</b><small>${l}</small></span>`;
  // 1 時間を切ったら「時間」を消し、分・秒だけを大きく
  return `<span class="cl">${urgency(sale) ? 'まもなく終了' : tg.label}</span>${d ? u(d, '日', '', false) : ''}${d || h ? u(h, '時間') : ''}${u(m, '分')}${u(s, '秒', ' us')}`;
}
// 終わりが近いか：開催中で 24 時間を切ったら soon、1 時間を切ったら last（開始までのカウントダウンは急がせない）
function urgency(sale, now = Date.now() / 1000) {
  if (siteMode(sale, now) !== 'active' || !sale.end) return '';
  const left = sale.end - now;
  return left < 3600 ? 'last' : left < 86400 ? 'soon' : '';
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
      <span class="rp">${unitOf(it.c, r.eff, it) ? `<small class="ru">${unitOf(it.c, r.eff, it)}</small>` : ''}<span class="num">${yen(r.eff)}</span>${ARROW}</span></a>`).join('');
  const extra = (it.c.ex ?? []).map(({ nm, u }) =>
    `<a class="row sub" href="${safeUrl(u)}" target="_blank" rel="noopener"${ti}><span class="rn">${esc(nm)}</span><span class="rp">で検索${ARROW}</span></a>`).join('');
  return `${shops}${extra}<p class="cap">${st.pts ? 'ポイント・送料込みの実質価格' : '送料込み・ポイント除く'}</p>`;
}

// TRAP の「盛り」：ショップが出している見せかけの値段（参考価格）を取り消し線で。無ければ見せかけの割引率
const moriHtml = (c) => (c.list ? `<span class="mori was"><b>盛り</b><s>${yen(c.list)}</s></span>` : c.shown ? `<span class="mori was"><b>盛り</b><s>表示 -${c.shown}%</s></span>` : '');
// 割引の札：割引の大きさで 3 段（20% 未満は線だけ、20〜39% は黒、40% 以上は赤）。TRAP は見せかけなので TRAP の色
const offLv = (it) => (it.t === 'T' ? 'T' : off(it.c) >= 40 ? 'l3' : off(it.c) >= 20 ? 'l2' : 'l1');
// 安くなった金額。普段の価格が当てになるとき（価格の履歴がある、または 2 店以上の相場）だけ
function saveOf(it, best) {
  const c = it.c;
  if (it.t === 'T' || !(c.real > 0) || !(c.us === 'history' || c.sh.length >= 2)) return 0;
  // 服・靴でサイズの中央の値段（cs）があれば、割引と同じくサイズの中央で測った金額
  const s = c.cs ? Math.round((c.usual * c.real) / 100) : Math.round(c.usual - best.eff);
  return s > 0 ? s : 0;
}
// 札を押す（ホバー）と「¥x お得」に変わる。金額が出せないときは押せない札
// 割引が 1% 未満（四捨五入で 0%）なら札を出さない（「-0%」は割引に見えて紛らわしい）
// 普段の価格の根拠が弱い品（wk）：割引は出すが、薄い色と小さな「?」。ホバー・タップで一言
const WK_TIP = '比べた元の価格が怪しいので参考程度に';
/** 価格の確認時刻（もとのデータの時刻。Amazon は Keepa の最終更新、Yahoo! は取得時刻）。店が複数なら古い方 */
function checkedAt(c) {
  // いちばん安い Amazon の価格（Keepa）が 3 時間以上古い：今もその値段か確かめているところ
  const s0 = (c.sh || [])[0];
  if (c.stl || (s0 && s0.k === 'a' && s0.at > 0 && Date.now() / 1000 - s0.at >= 3 * 3600)) return '確認中';
  const ts = (c.sh || []).map((s) => s.at).filter((t) => t > 0);
  if (!ts.length) return '';
  const s = Math.max(0, Date.now() / 1000 - Math.min(...ts));
  if (s < 60) return 'たった今確認';
  if (s < 3600) return `${Math.floor(s / 60)}分前に確認`;
  if (s < 86400) return `${Math.floor(s / 3600)}時間前に確認`;
  return `${Math.floor(s / 86400)}日前に確認`;
}

function offHtml(it, save) {
  if (off(it.c) < 1) return '';
  if (it.c.wk) return `<button type="button" class="off wk" data-act="wq" aria-expanded="false" aria-label="${off(it.c)}%安い。${WK_TIP}"><span class="num op">-${off(it.c)}%</span><span class="wq" aria-hidden="true">?</span><span class="tip" role="tooltip">${WK_TIP}</span></button>`;
  const cls = `off ${offLv(it)}`;
  const pct = `<span class="num op">-${off(it.c)}%</span>`;
  if (!save) return `<span class="${cls}" aria-hidden="true">${pct}</span>`;
  const on = st.sv.has(it.c.id);
  return `<button type="button" class="${cls}" data-act="sv" aria-pressed="${on}" aria-label="普段より${yen(save)}お得（${off(it.c)}%安い）">${pct}<span class="num os">${yen(save)} お得</span></button>`;
}

function cardHtml(it) {
  const c = it.c;
  const best = bestOf(it);
  const save = saveOf(it, best);
  const trap = it.t === 'T';
  // TRAP の盛り札。あるときは店名を読めるように「+N店」を省く（店の数は詳細と読み上げに残る）
  const mori = trap ? moriHtml(c) : '';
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
    <button type="button" class="ari" data-act="ari" aria-pressed="${voted}" aria-label="${ariLabel(n, it.t === 'T')}" data-tip="巣に保存"><span class="ab">${ANT}<span class="at">${ariWord(it.t === 'T')}</span><span class="an num">${n || ''}</span></span></button>
    <div class="mid">${miniSpark(it)}<p class="w${trap || it.ax[1] < 35 || it.ser === 'old' || it.vr ? ' warn' : ''}">${esc(it.w || it.why)}</p></div>
    <div class="pw${st.sv.has(c.id) ? ' saved' : ''}" style="--pl:${[...yen(best.eff)].length}">
      <button type="button" class="price" data-act="det" aria-expanded="${open}" aria-controls="dtl-${c.id}" aria-label="${esc(best.nm)}で${yen(best.eff)}${rowsLen(c) > 1 ? `（ほか${rowsLen(c) - 1}店）` : ''}${off(c) >= 1 ? `、実質${off(c)}%安い` : ''}。店舗別の価格と詳しい情報を${open ? '閉じる' : '開く'}">
        <span class="pt"><small class="sh"><span class="sn">${esc(best.nm)}</span>${rowsLen(c) > 1 && !mori ? `<span class="sx">+${rowsLen(c) - 1}店</span>` : ''}</small>${mori}${save ? `<small class="bl" aria-hidden="true"><span class="blw">普段 <s>${yen(c.usual)}</s></span><b class="bln">${yen(save)} お得</b></small>` : ''}</span>
        ${perOf(c, best.eff, it) ? `<span class="pu">${perOf(c, best.eff, it)}</span>` : ''}
        <span class="pb"><b class="num">${yen(best.eff)}</b><span class="osp" aria-hidden="true"></span>${CHEV}</span>
      </button>
      ${offHtml(it, save)}
      ${c.ps || checkedAt(c) ? `<small class="ck">${c.ps ? `<b class="ps" title="この値段で買えるのは一部のサイズ・色だけ${c.cs ? `。割引は多くのサイズの値段（${yen(c.cs)}前後）で測っています` : ''}">一部サイズのみ${c.cs ? `・多くは${yen(c.cs)}` : ''}</b>` : ''}${checkedAt(c)}</small>` : ''}
      <div class="hov" aria-hidden="true">${shopRows(it, shopsOf(c), true)}</div>
    </div>
  </article>`;
}
const rowsLen = (c) => c.sh.length;
const LINE = { S: '#D8361C', A: '#A67100', B: '#2563C9', C: '#8A8578', T: '#2B2233' };
// 最安の記録のバッジ。幅の狭いカード（2 列の 320px など）では短い形にする
const REC_SHORT = { '記録開始以来最安': '記録上最安' };
const recBadge = (r) => REC_SHORT[r] ? `<b class="rec"><span class="rl">${esc(r)}</span><span class="rs">${esc(REC_SHORT[r])}</span></b>` : `<b class="rec">${esc(r)}</b>`;
const HOT = new Set(['最安値を更新', '直近で急落', 'じわじわ下落', '値上げ→値下げ']);
// カードの小さな価格推移（履歴があるときだけ）。点線 = 普段の価格
function miniSpark(it) {
  const c = it.c;
  if (c.us !== 'history' || c.h.length < 3) return '';
  const sp = sparkPaths(c);
  return `<span class="ms" style="color:${it.t === 'T' ? '#F5B400' : LINE[it.t]}" aria-hidden="true"><svg viewBox="0 0 100 30" preserveAspectRatio="none"><path d="${sp.u}" fill="none" stroke="#C9C3B5" stroke-width="1" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/><path d="${sp.d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>${c.rec ? recBadge(c.rec) : c.ylt ? `<b class="rec">${esc(c.ylt)}</b>` : HOT.has(c.tr) ? `<b>${esc(c.tr)}</b>` : ''}</span>`;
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
    // Tier の中は割引の大きい順（同じなら元の並び）
    // 根拠の弱い割引（wk、「?」付き）は並びでは 0% 扱い（Tier の判定と同じ）
    const key = (c) => (c.wk ? 0 : off(c));
    const list = vis.filter((it) => it.t === k).map((it, i) => [it, i]).sort((a, b) => key(b[0].c) - key(a[0].c) || a[1] - b[1]).map(([it]) => it);
    if (!list.length) continue;
    const T = k === 'T' ? { name: 'TRAP — アリジゴク', desc: '見せかけの割引' } : TIERS[k];
    const fold = k === 'C' && foldC;
    const show = !fold || st.cOpen;
    html += `<section aria-label="${T.name}"${k === 'T' ? ' id="trap" tabindex="-1"' : ''}><div class="th"><span class="tk ${k}">${tkMark(k)}</span><span class="tn"><small>${T.name}</small><b>${T.desc}</b></span>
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
  placeDetail();
}

// ───────── 詳細（カードの下に開く） ─────────
function sparkHtml(c, color) {
  const sp = sparkPaths(c);
  return `<div class="spark" style="color:${color}"><div class="sl"><b>${esc(c.rec || c.ylt || c.tr)}</b><span>普段 ${yen(c.usual)}</span>${c.y1t ? `<span class="y1">${esc(c.y1t)}</span>` : ''}</div>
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
        <span class="sh-k"><span class="tk ${it.t}">${tkMark(it.t)}</span>${kindBtn(it)}</span>
        <h2>${esc(qname(it))}</h2>
      </div>
      <button type="button" class="x" data-act="det" aria-label="詳細を閉じる">${CLOSE}</button>
    </header>
    <p class="why${it.ax[1] < 35 || it.ser === 'old' || it.t === 'T' ? ' warn' : ''}">${esc(it.why)}</p>
    <div class="rows" role="group" aria-label="ショップ別の実質価格">${shopRows(it, shopsOf(c))}</div>
    ${graphHtml(it, T.line, hasHist)}
    ${calcHtml(it)}
    <div class="axes">${ax}</div>
    ${ai.tags?.length ? `<div class="tags">${ai.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
    ${c.desc || ai.desc ? `<p class="desc">${esc(ai.desc || c.desc)}</p>` : ''}
    ${ai.specs?.length ? `<div class="specs">${ai.specs.map(([k, v]) => `<div><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join('')}</div>` : ''}
    <p class="meta2">${c.r ? `★${c.r.toFixed(1)}（${c.rc.toLocaleString('ja-JP')}件）` : 'レビューなし'}${c.rk ? '・' + esc(c.rk) : ''}${ser ? '・' + ser : ''}・総合 ${it.s}</p>
    ${c.on ? `<p class="orig"><small>ショップでの商品名</small>${esc(c.on)}</p>` : ''}
  </div></section>`;
}

// ───────── 計算の内訳（詳細） ─────────
// 実質価格（商品価格＋送料−ポイント）と、普段の価格をどこから出したか。分からない値は 0 円や確定値として見せない
function usualBasis(c) {
  const ub = c.ub;
  const span = ub && ub.from != null ? `${md(ub.from)}〜${md(ub.to)}` : '';
  const kp = ub?.kp ? `。うち ${ub.kp} 日分は Amazon の価格履歴（Keepa）で補った値` : '';
  if (!ub) return c.us === 'history' ? { t: 'このサイトの価格記録の中央値', est: false } : { t: '他店の出品価格・ショップの通常価格から（履歴が足りないため）', est: true };
  const cap = ub.cap === 'market' ? '。ただし今日の他店の相場の 1.5 倍までに抑えた' : ub.cap === 'list' ? '。ただし参考価格の 1.2 倍までに抑えた' : '';
  const b = baseBasis(ub, span, kp);
  return { t: b.t + cap, est: b.est };
}
function baseBasis(ub, span, kp) {
  switch (ub.how) {
    case 'stable': return { t: `直近 28 日のうち ${ub.n} 日（${span}）が今の値段とほぼ同じかそれより安いので、その日たちの値段が普段の価格`, est: false };
    case 'win': return { t: `${span} の価格記録 ${ub.n} 日分の中央値${kp}`, est: false };
    case 'all': return { t: `${span} の価格記録 ${ub.n} 日分の中央値（直近 7 日を除く）${kp}`, est: false };
    case 'reg': return { t: 'ショップの通常価格（価格記録が足りないため）', est: true };
    case 'mkt': return { t: '他店の出品価格の中央値＝相場（価格記録が足りないため）', est: true };
    default: return { t: '比べる価格が無い（今の価格のまま。割引は 0% 扱い）', est: true };
  }
}
function calcHtml(it) {
  const c = it.c;
  const rows = shopsOf(c);
  const best = rows[0];
  const u = usualBasis(c);
  // 服・靴でサイズの中央の値段（cs）があれば、カードと同じくその値段で測った割引
  const real = c.cs ? Math.round(c.real) : Math.round((1 - best.eff / c.usual) * 100);
  const shop = (r) => `<tr><th scope="row">${esc(r.nm)}</th><td>${yen(r.p)}</td><td>${r.sk ? (r.s ? '＋' + yen(r.s) : '無料') : `<span class="unk">${r.s ? '＋' + yen(r.s) + '（推定）' : '不明'}</span>`}</td>${st.pts ? `<td>${r.pt ? '−' + yen(r.pt) : '0'}</td>` : ''}<td><b>${yen(r.eff)}</b>${r.sk ? '' : r.s ? '<small>推定</small>' : '<small>以上</small>'}</td></tr>`;
  return `<details class="calc"${st.calcOpen ? ' open' : ''}><summary>価格の計算</summary>
    <table><caption>実質価格（${st.pts ? '商品価格＋送料−ポイント' : '商品価格＋送料。ポイントは除く'}）</caption>
      <thead><tr><th scope="col">ショップ</th><th scope="col">価格</th><th scope="col">送料</th>${st.pts ? '<th scope="col">還元</th>' : ''}<th scope="col">実質</th></tr></thead>
      <tbody>${rows.map(shop).join('')}</tbody></table>
    <p class="cn">${st.pts ? 'ポイントは通常会員の付与見込み（キャンペーン分は含めない）。' : ''}送料は東京都宛ての目安。${rows.some((r) => !r.sk && r.s) ? '送料が「推定」の店は、ショップの条件から見積もった送料を足しています。' : ''}${rows.some((r) => !r.sk && !r.s) ? '<b>送料が「不明」の店は送料を足していないので、実際はもっと高くなります。</b>' : ''}</p>
    <dl>
      <dt>普段の価格${u.est ? '<em>推定</em>' : ''}</dt><dd><b>${yen(c.usual)}</b>：${esc(u.t)}</dd>
      <dt>割引</dt><dd>普段 ${yen(c.usual)} に対して、${c.cs ? `多くのサイズの値段 ${yen(c.cs)}（いちばん安いサイズは ${esc(best.nm)} の ${yen(best.eff)}）` : `今いちばん安い ${esc(best.nm)} の ${yen(best.eff)}`} → <b>${real > 0 ? `-${real}%` : '値下げなし'}</b>${c.wk && real > 0 ? `<button type="button" class="wq" data-act="wq" aria-expanded="false" aria-label="${WK_TIP}">?<span class="tip" role="tooltip">${WK_TIP}</span></button>` : ''}</dd>
      ${c.shown ? `<dt>ショップ表示の割引</dt><dd>-${c.shown}%${c.list ? `（参考価格 ${yen(c.list)} に対して）` : ''}。このサイトの判定には使っていません</dd>` : ''}
    </dl></details>`;
}

document.addEventListener('toggle', (e) => { if (e.target.classList?.contains('calc')) st.calcOpen = e.target.open; }, true);

// ───────── 価格のグラフ（詳細） ─────────
// なぞる（マウス・指・矢印キー）と、その日の価格を出す。セール期間は帯、点線は普段の価格、点は今の価格。
// 履歴が無いときは、今の価格の平らな線と「記録はこれから」
const DAY0 = Date.UTC(2020, 0, 1);  // 日インデックス 0（src/engine/time.ts の dayIndex と同じ）
const dayOf = (t) => Math.floor((t + 9 * 3600 - DAY0 / 1000) / 86400);
const md = (d) => { const x = new Date(DAY0 + d * 864e5); return `${x.getUTCMonth() + 1}/${x.getUTCDate()}`; };
function graphPts(c) {
  const h = c.h;
  const days = c.hd && c.hd.length === h.length ? c.hd.map((x) => c.d0 + x) : h.map((_, i) => i);
  return h.map((p, i) => ({ d: days[i], p, dated: !!c.hd }));
}
function graphHtml(it, color, hasHist) {
  const c = it.c;
  const now = bestOf(it).eff;
  if (!hasHist) {
    return `<div class="gr flat" style="color:${color}"><div class="gl"><b>記録はこれから</b><span>${c.us === 'market' ? `他店の相場 ${yen(c.usual)}` : ''}</span></div>
      <div class="gp"><svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">${c.us === 'market' ? '<path d="M0 12 H100" class="gu"/>' : ''}<path d="M0 26 H100" class="gline"/></svg>
      <span class="gnow" style="left:100%;top:65%;background:${color}"></span></div>
      <p class="gc">今 ${yen(now)}・価格の記録が 3 日分たまると、ここに推移が出ます</p></div>`;
  }
  const pts = graphPts(c);
  const lo = Math.min(...pts.map((x) => x.p), c.usual);
  const hi = Math.max(...pts.map((x) => x.p), c.usual);
  const d0 = pts[0].d, d1 = pts[pts.length - 1].d;
  const X = (d) => ((d - d0) / (d1 - d0 || 1)) * 100;
  const Y = (v) => 36 - ((v - lo) / (hi - lo || 1)) * 32;
  const line = pts.map((q, i) => `${i ? 'L' : 'M'}${X(q.d).toFixed(2)} ${Y(q.p).toFixed(2)}`).join(' ');
  // セール期間の帯（グラフの範囲に入る分だけ）
  let band = '';
  const s = st.data?.sale;
  if (s && pts[0].dated) {
    const a = Math.max(d0, dayOf(s.start)), b = Math.min(d1, s.end ? dayOf(s.end) : d1);
    if (b >= a && a <= d1) band = `<rect x="${X(a).toFixed(2)}" y="0" width="${Math.max(0.8, X(b) - X(a)).toFixed(2)}" height="40" class="gband"/>`;
  }
  const minP = Math.min(...pts.map((x) => x.p));
  const minQ = pts.find((x) => x.p === minP);
  const label = `価格の推移。今 ${yen(now)}、普段 ${yen(c.usual)}、記録の最安 ${yen(minP)}${minQ.dated ? `（${md(minQ.d)}）` : ''}。左右の矢印キーで日ごとの価格`;
  return `<div class="gr" style="color:${color}" data-n="${pts.length}"><div class="gl"><b>${esc(c.rec || c.ylt || c.tr)}</b><span>普段 ${yen(c.usual)}</span>${c.y1t ? `<span class="y1">${esc(c.y1t)}</span>` : ''}</div>
    <div class="gp" tabindex="0" role="slider" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="${pts.length - 1}" aria-valuenow="${pts.length - 1}" aria-valuetext="今 ${yen(now)}"
      data-pts='${JSON.stringify(pts.map((q) => [q.dated ? md(q.d) : '', q.p, +X(q.d).toFixed(2), +((Y(q.p) / 40) * 100).toFixed(1)]))}'>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">${band}<path d="M0 ${Y(c.usual).toFixed(2)} H100" class="gu"/><path d="${line}" class="gline"/></svg>
      <span class="gnow" style="left:100%;top:${((Y(pts[pts.length - 1].p) / 40) * 100).toFixed(1)}%;background:${color}"></span>
      <span class="gx" hidden><i></i><b></b></span>
      ${band ? '<span class="gbl">セール</span>' : ''}
    </div>
    <div class="gax"><span>${pts[0].dated ? md(d0) : ''}</span><span>${pts[0].dated ? md(d1) : '今'}</span></div></div>`;
}
// なぞった位置の点を出す
function scrub(gp, i) {
  const pts = JSON.parse(gp.dataset.pts);
  const k = Math.max(0, Math.min(pts.length - 1, i));
  const [d, p, x, y] = pts[k];
  const gx = gp.querySelector('.gx');
  gx.hidden = false;
  gx.style.left = x + '%';
  gx.querySelector('i').style.top = y + '%';
  gx.querySelector('b').textContent = `${d ? d + ' ' : ''}${yen(p)}`;
  gx.classList.toggle('flip', x > 70);
  gp.dataset.k = k;
  gp.setAttribute('aria-valuenow', k);
  gp.setAttribute('aria-valuetext', `${d ? d + ' ' : ''}${yen(p)}`);
}
function scrubAt(gp, clientX) {
  const r = gp.getBoundingClientRect();
  const pts = JSON.parse(gp.dataset.pts);
  const fx = ((clientX - r.left) / r.width) * 100;
  let best = 0;
  pts.forEach((q, i) => { if (Math.abs(q[2] - fx) < Math.abs(pts[best][2] - fx)) best = i; });
  scrub(gp, best);
}
document.addEventListener('pointermove', (e) => { const gp = e.target.closest?.('.gp[data-pts]'); if (gp) scrubAt(gp, e.clientX); });
document.addEventListener('pointerdown', (e) => { const gp = e.target.closest?.('.gp[data-pts]'); if (gp) scrubAt(gp, e.clientX); });
document.addEventListener('pointerout', (e) => {
  // 指で触ったときは、指を離しても出したままにする（次に触るまで読めるように）
  const gp = e.target.closest?.('.gp[data-pts]');
  if (gp && e.pointerType !== 'touch' && !gp.contains(e.relatedTarget) && document.activeElement !== gp) gp.querySelector('.gx').hidden = true;
});
document.addEventListener('keydown', (e) => {
  const gp = e.target.closest?.('.gp[data-pts]');
  if (!gp || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const n = Number(gp.closest('.gr').dataset.n);
  const k = gp.dataset.k === undefined ? n - 1 : Number(gp.dataset.k);
  scrub(gp, e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : k + (e.key === 'ArrowLeft' ? -1 : 1));
});
document.addEventListener('focusout', (e) => { const gp = e.target.closest?.('.gp[data-pts]'); if (gp) gp.querySelector('.gx').hidden = true; });

/** 詳細を開く・閉じる。開いたら見える位置へ、閉じたら価格のボタンへフォーカスを戻す */
// 詳細は段の最後のカードの後ろへ移す。2 列で左のカードを開いても、右隣が同じ段に残る
// （grid-auto-flow:dense だけに頼らない。Safari でも段の並びが崩れないように）
function placeDetail() {
  const dtl = st.open != null ? $(`#dtl-${st.open}`) : null;
  const grid = dtl?.parentElement;
  if (!grid) return;
  const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 1;
  const cards = [...grid.children].filter((e) => e.classList.contains('card'));
  const i = cards.findIndex((c) => c.dataset.id === String(st.open));
  if (i < 0) return;
  const last = cards[Math.min(cards.length - 1, Math.floor(i / cols) * cols + cols - 1)];
  if (last.nextElementSibling !== dtl) last.after(dtl);
}
// 押したカードの画面上の位置を、描き直しの前後で同じに保つ（上で開いていた詳細が閉じても、押したカードが跳ねない）
function keepPlace(el, redraw) {
  const before = el?.getBoundingClientRect().top;
  redraw();
  return (after) => { if (before != null && after) scrollBy(0, after.getBoundingClientRect().top - before); };
}
// 開け閉めは、#main 全体を描き直さず、押したカード（と前に開いていたカード）と詳細だけを差し替える。
// 対象のカードが画面に無い（畳んだ C など）ときだけ、全体を描き直す
function swapDetail(id) {
  const itemOf = (x) => st.data?.items.find((it) => it.c.id === x);
  const prev = st.open;
  const next = prev === id ? null : id;
  const elOf = (x) => $(`.card[data-id="${x}"]`);
  if ((prev != null && !elOf(prev)) || (next != null && (!elOf(next) || !itemOf(next)))) { st.open = next; render(); return; }
  st.open = next;
  const redraw = (x) => { const el = elOf(x), it = itemOf(x); if (el && it) el.outerHTML = cardHtml(it); };
  if (prev != null) { $(`#dtl-${prev}`)?.remove(); redraw(prev); }
  if (next != null) { redraw(next); elOf(next).insertAdjacentHTML('afterend', dtlHtml(itemOf(next))); placeDetail(); }
}
function toggleDetail(id) {
  const card = () => $(`.card[data-id="${id}"]`);
  const fix = keepPlace(card(), () => swapDetail(id));
  fix(card());
  const btn = $(`.card[data-id="${id}"] .price`);
  btn?.focus({ preventScroll: true });
  const dtl = st.open !== null ? $(`#dtl-${id}`) : null;
  if (!dtl) {
    // 閉じた：詳細の下のほう（×）で閉じてカードが画面の外なら、カードが見える所へ
    const r = card()?.getBoundingClientRect();
    if (r && (r.top < 0 || r.bottom > innerHeight)) card().scrollIntoView({ block: 'nearest' });
    return;
  }
  // 開いた：詳細が画面の外に出ているときだけ動かす（カードの上端は画面に残す）。
  // 開くアニメーションは位置と透明度だけで大きさは最初から決まっているので、終わるのを待たずにすぐ動かす
  const r = dtl.getBoundingClientRect(), c = card()?.getBoundingClientRect();
  if (r.bottom <= innerHeight) return;
  const by = Math.min(r.bottom - innerHeight + 8, c ? c.top - 8 : Infinity);
  if (by > 0) scrollBy({ top: by, behavior: reduced.matches ? 'auto' : 'smooth' });
}
// C の「件を見る」「閉じる」：見出しの位置を保つ。下のほうで閉じて見出しが画面の上に外れていたら、見出しへ戻る
function toggleFold(btn) {
  const head = () => $('button.fold')?.closest('.th');
  const top = head()?.getBoundingClientRect().top;
  st.cOpen = !st.cOpen;
  render();
  const h = head();
  if (!h) return;
  if (top != null && top < 0) h.scrollIntoView({ block: 'start' });
  else if (top != null) scrollBy(0, h.getBoundingClientRect().top - top);
  $('button.fold')?.focus({ preventScroll: true });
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
// 巣のチップの数：render() のチップと同じ数え方（サービス類の表示に合わせた品目のうち、TRAP 以外で巣にある物）。
// 今のデータに無い商品や TRAP の id は数えない
// render() の巣チップと同じ数え方（実体なしの切り替え・予算の軸を効かせる）
const nestCount = () => st.data.items.filter((it) => (st.virt || !it.vr) && it.t !== 'T' && capOk(it) && st.voted.has(it.c.id)).length;
// TRAP の品は「アリ？」（押したときの動き・数え方は同じ）
const ariWord = (trap) => (trap ? 'アリ？' : 'アリ');
const ariLabel = (n, trap) => `${ariWord(trap)}（巣に保存）${n}件`;
function vote(btn, id) {
  const on = !st.voted.has(id);
  if (on) st.voted.add(id);
  else st.voted.delete(id);
  store.set('oktier.voted', [...st.voted]);
  const it = st.data.items.find((x) => x.c.id === id);
  const n = it ? votes(it) : 0;
  btn.setAttribute('aria-pressed', String(on));
  btn.setAttribute('aria-label', ariLabel(n, !!btn.closest('.card.tT')));
  rollCount(btn.querySelector('.an'), n, on);
  btn.classList.remove('carry', 'undo');
  void btn.offsetWidth; // 動きをやり直す
  btn.classList.add(on ? 'carry' : 'undo');
  if (on && it?.t === 'T') antlion(btn);
  if (on && !reduced.matches) navigator.vibrate?.(8);
  // 巣のチップの数を合わせる（巣で絞り込み中に外した物は、次に描くときに消える）
  const chip = $(`#chips [data-flt="${NEST}"]`);
  if (chip) chip.querySelector('.num').textContent = nestCount();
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
  // セール終了時点の順位を出しているとき（/api/tiers の final = 終了時刻の UNIX 秒）
  if (d.final) $('#sale').textContent = `${d.sale?.name ?? 'セール'}は終了しました。終了時点（${new Date(d.final * 1000).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}）の順位です`;
  // Tier ごとの件数（実体のない物を隠しているときは数えない）
  const its = d.items.filter((it) => st.virt || !it.vr);
  $('#hs').innerHTML = ['S', 'A', 'B', 'T'].map((t) => {
    const n = its.filter((it) => it.t === t).length;
    const inner = `<span class="tk ${t}">${tkMark(t)}</span><b class="num">${n}</b><small>${t === 'T' ? 'TRAP' : '件'}</small>`;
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
  cd.dataset.u = urgency(d.sale);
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

// 割引の札の切り替え。再描画せず、その札だけ（ほかのカードの動きを止めないため）
function toggleSave(btn, id) {
  const on = !st.sv.has(id);
  if (on) st.sv.add(id);
  else st.sv.delete(id);
  btn.setAttribute('aria-pressed', String(on));
  btn.closest('.pw').classList.toggle('saved', on);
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
  if (!btn) {
    // カードの本文（商品へのリンク・ボタン以外）を押したら詳細を開く。文字を選んでいるときは開かない
    const card = e.target.closest('.card');
    if (card && !e.target.closest('a, button') && !String(getSelection()).length) toggleDetail(Number(card.dataset.id));
    return;
  }
  const card = btn.closest('[data-id]');
  const id = card ? Number(card.dataset.id) : null;
  switch (btn.dataset.act) {
    case 'det': toggleDetail(id); break;
    case 'fold': toggleFold(btn); break;
    case 'ari': vote(btn, id); break;
    case 'sv': toggleSave(btn, id); break;
    case 'wq': btn.setAttribute('aria-expanded', String(btn.getAttribute('aria-expanded') !== 'true')); break;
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
