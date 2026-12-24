// 買いアリRANKING フロント。/api/tiers を 1 回取って、全部手元で描く。
import { CATS, catOf } from './cats.js';
import { TAG_NAMES, TAG_NAMES_L, GAME_GENRES, GENRE_NAMES_L } from './game-tags.js';
import { t, tx, yen, num, date, resolve, setLocale, savedLang, keyOfJa, DEFAULT_LOCALE, LOCALES } from './i18n.js';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const safeUrl = (u) => (/^https?:\/\//.test(String(u)) ? esc(u) : '#');
// 表示言語：?lang= → 保存した選択（localStorage の oktier.lang・cookie の lang）→ 端末の言語。どれも合わなければ日本語
// ゲーム版（Worker が <html data-site="games"> を付ける）。言語の決め方は本体と同じ
const GAME = document.documentElement.dataset.site === 'games';
const LANG = (() => {
  let stored = null;
  try { stored = localStorage.getItem('oktier.lang'); } catch {}
  return resolve(new URLSearchParams(location.search).get('lang'), savedLang(stored, document.cookie), navigator.languages ?? []);
})();
setLocale(LANG);
document.documentElement.lang = LANG;
// ゲーム版の英中の画面：タブの名前も画面の言語に（日本語は Worker が SITE_NAME に差し替え済み）
if (GAME && LANG !== DEFAULT_LOCALE) document.title = t('game.site');
// HTML に最初から書いてある言葉（data-i18n＝中身、data-i18n-attr＝「属性:キー;…」）。サイトの名前は書かない（ゲーム版は Worker が差し替える）
for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
for (const el of document.querySelectorAll('[data-i18n-attr]')) {
  for (const pair of el.dataset.i18nAttr.split(';')) { const [a, k] = pair.split(':'); el.setAttribute(a, t(k)); }
}
// 表示言語の切り替え：選んだら保存して（localStorage と cookie）、?lang= を外して読み直す
{
  const sel = $('#lang');
  if (sel) {
    sel.value = LANG;
    sel.addEventListener('change', () => {
      const v = LOCALES.includes(sel.value) ? sel.value : DEFAULT_LOCALE;
      try { localStorage.setItem('oktier.lang', JSON.stringify(v)); } catch {}
      document.cookie = `lang=${encodeURIComponent(v)}; path=/; max-age=31536000; samesite=lax`;
      const u = new URL(location.href);
      u.searchParams.delete('lang');
      location.replace(u.toString());
    });
  }
}
// ゲーム版の値段の国（日本・米国・中国）。表示言語とは別に選ぶ。採点と並び順は日本のまま、値段と割引だけその国の Steam の物
// ?cc= → 保存した選択（localStorage の oktier.cc）→ 訪問者の国（Worker が <html data-cc> に付ける。日米中以外は米国）
const REGIONS = ['JP', 'US', 'CN'];
const REGION = (() => {
  if (!GAME) return 'JP';
  const q = (new URLSearchParams(location.search).get('cc') ?? '').toUpperCase();
  if (REGIONS.includes(q)) return q;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('oktier.cc')); } catch {}
  if (REGIONS.includes(saved)) return saved;
  return REGIONS.includes(document.documentElement.dataset.cc) ? document.documentElement.dataset.cc : 'US';
})();
// 値段の国の切り替え：選んだら保存して、?cc= を外して読み直す
{
  const sel = $('#cc');
  if (sel && GAME) {
    sel.value = REGION;
    const short = $('#ccs');
    if (short) short.textContent = REGION;
    sel.addEventListener('change', () => {
      const v = REGIONS.includes(sel.value) ? sel.value : 'JP';
      try { localStorage.setItem('oktier.cc', JSON.stringify(v)); } catch {}
      const u = new URL(location.href);
      u.searchParams.delete('cc');
      u.searchParams.delete('max'); // 予算の区切りは国ごとに違う
      location.replace(u.toString());
    });
  }
}
// いま値段を出している国（米国・中国の値段がまだ無いときは日本のまま出す）と、その国の通貨
let PR = REGION;
let CUR = 'JPY';
// 通貨の最小単位（セント・分）→ その国の書き方（$4.99、¥19.80 など）
const money = (v) => new Intl.NumberFormat(LANG, { style: 'currency', currency: CUR, minimumFractionDigits: v % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(v / 100);
/** 日本以外の国の値段。null = 日本の値段のまま。k：ok（売っている）・none（その国では売っていない）・free（値段なし）・wait（まだ確かめていない） */
function rv(c) {
  if (PR === 'JP') return null;
  const p = c.rp;
  if (Array.isArray(p)) return { k: 'ok', now: p[0], list: p[1], pct: p[2] };
  return { k: p === 0 ? 'none' : p === -1 ? 'free' : 'wait' };
}
const rvText = (r) => (r.k === 'ok' ? money(r.now) : t(`rg.${r.k}`));

// 分類の画面の言葉（絞り込みの値は日本語の名前のまま）
const catLabel = (c) => t(`cat.${(CATS[c] ?? CATS['その他']).code}`);
// 月/日（日本時間）
const mdOf = (ms) => date(ms, LANG, { month: 'numeric', day: 'numeric' });

const TIERS = {
  S: { name: t('tier.name', { t: 'S' }), desc: t('tier.S'), line: GAME ? '#FF4D6A' : '#D8361C' },
  A: { name: t('tier.name', { t: 'A' }), desc: t('tier.A'), line: GAME ? '#FFC23D' : '#A67100' },
  B: GAME ? { name: t('game.tier_b_name'), desc: t('game.tier_b'), line: '#4F9DFF' } : { name: t('tier.name', { t: 'B' }), desc: t('tier.B'), line: '#2563C9' },
  C: { name: t('tier.name', { t: 'C' }), desc: t('tier.C'), line: GAME ? '#8E8CA0' : '#8A8578' }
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

// 絞り込みの値（URL の ?g= に出る。言語に依らず日本語の名前のまま）
const ALL = 'すべて';
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};

const st = {
  data: null,
  epic: null,      // ゲーム版：Epic の無料配布（/api/epic）
  flt: ALL,        // 種類の軸（すべて・NEW・最安値更新・急落・分類）。1 つだけ選ぶ
  cap: null,       // 予算の軸（上限の円。null = 指定なし）。種類の軸と AND
  // ゲーム版はポイントも形のない商品も無いので、切り替えを出さずに固定する
  pts: GAME ? false : store.get('oktier.pts', true),
  virt: GAME ? true : store.get('oktier.virt', false),
  voted: new Set(store.get('oktier.voted', [])),   // アリを押した商品 = 巣に保存した商品
  cOpen: false,
  more: new Set(), // 頭だけ出している Tier（S・A・B）のうち、「あと N 件を見る」で全部開いたもの
  open: null,      // 詳細を開いている商品の id（1 件だけ）
  sv: new Set(),   // 割引の札を「¥x お得」にしている商品（タップで切り替え。保存しない）
  calcOpen: false, // 詳細の「価格の計算」を開いているか（描き直しても保つ）
  base: null,      // 最初に読んだ一覧（アーカイブ中は終了時点の順位）
  live: null,      // アーカイブ中に「いまの値下がり」を選んだときの今の一覧（選んだときに読む）
  view: new URLSearchParams(location.search).get('v') === 'live' ? 'live' : 'final', // アーカイブ中の表示（終了時点・いま）
  recap: null,     // 答え合わせ（/api/recap。アーカイブ中だけ）
  past: []         // 過去のセール（/api/sales。終了時点の順位が残っている物、新しい順）
};
// 過去のセールを見ているとき（?sale=<セールID>）。そのセールの終了時点の順位と答え合わせを出す
const PAST = (() => { const v = new URLSearchParams(location.search).get('sale'); return /^\d{1,6}$/.test(v ?? '') ? v : null; })();
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

// ───────── 計算 ─────────
function shopsOf(c) {
  return c.sh
    .map((s) => ({ ...s, eff: s.p - (st.pts ? s.pt : 0) + s.s }))
    .sort((x, y) => x.eff - y.eff);
}
const bestOf = (it) => shopsOf(it.c)[0];
const qname = (it) => it.ai?.name || it.c.n;
// ゲーム版：画面の言語の対応（日本語の画面は gdetail の ja、英中の画面は gloc の lv）。0 なし・1 字幕など・2 音声も
const langLv = (c) => (LANG === DEFAULT_LOCALE ? c.gd?.ja : c.gl?.lv) ?? 0;
// 種類のバッジ：AI の判定。無ければショップの細かいジャンル名が短いときだけ
// 「その他」（AI が一覧から選べなかった）はバッジにしない
// 日本語以外は種類のコード（kc）を訳す（ショップのジャンル名は日本語なので出さない）
const kindOf = (it) => LANG !== DEFAULT_LOCALE
  ? (it.c.kc && it.c.kc !== 'other' ? tx(`kind.${it.c.kc}`) ?? '' : '')
  : (it.ai?.kind && it.ai.kind !== 'その他' ? it.ai.kind : '') || (it.c.leaf && it.c.leaf.length <= 8 && !/[、，,　]/.test(it.c.leaf) ? it.c.leaf : '');
// 表示の分類（チップ・バッジの色）。AI の種類から、無ければショップのジャンルから
const catOfIt = (it) => catOf(it.ai?.kind, it.c.g);
// 種類のバッジ。押すとその分類で絞り込む（ボタンなので、ショップへのリンクの外に置く）
function kindBtn(it, cls = '') {
  const kind = kindOf(it);
  if (!kind) return '';
  const cat = catOfIt(it);
  const col = CATS[cat] ?? CATS['その他'];
  return `<button type="button" class="kind${cls}" data-flt="${esc(cat)}" style="--kb:${col.bg};--kf:${col.fg}" aria-label="${esc(t('card.kind', { kind, cat: catLabel(cat) }))}">${esc(kind)}</button>`;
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
  return `${c.q > 1 ? t('unit.pack', { q: c.q }) : ''}${t('unit.per', { base, u: t(`unit.u.${ct.u}`), price: '¥' + (v < 10 ? num(Math.round(v * 10) / 10, LANG, 1) : num(v, LANG)) })}`;
}
// カードの店名の横：中身の量が分かれば量あたり、まとめ売りなら 1 個あたり
const perOf = (c, price, it) => unitOf(c, price, it) || (c.q ? t('unit.each', { q: c.q, price: yen(price / c.q) }) : '');
const votes = (it) => it.v + (st.voted.has(it.c.id) ? 1 : 0);
const off = (c) => Math.max(0, c.real);

const NEST = '巣';
// [絞り込みの値, 当てはまるか, 分類の色, 画面の言葉]
const FIXED = [
  [ALL, () => true, null, t('filter.all')],
  [NEST, (it) => st.voted.has(it.c.id), null, t('filter.nest')],
  ['NEW', (it) => it.c.nw, null, t('filter.new')],
  ['最安記録', (it) => !!it.c.rec || it.c.tr === t('trend.new_low'), null, t('filter.rec')],
  ['急落', (it) => it.c.tr === t('trend.plunge'), null, t('filter.drop')]
];
// 予算の軸。種類の軸とは別に選べる（同じ軸の中では 1 つだけ）
// ゲーム版はゲームの値段に合わせた区切り
// 米国・中国は、その国の通貨の最小単位（セント・分）で区切る（$5・$10・$20、¥20・¥50・¥100）
const REGION_CAPS = { US: [500, 1000, 2000], CN: [2000, 5000, 10000] };
const JP_CAPS = GAME ? [[500, t('cap.500')], [1000, t('cap.1000')], [2000, t('cap.2000')]] : [[5000, t('cap.5000')], [10000, t('cap.10000')]];
// 一覧を読むまでは区切りの値だけ（URL の ?max= を読むため）。名前は通貨が分かってから付ける
let CAPS = REGION === 'JP' ? JP_CAPS : REGION_CAPS[REGION].map((v) => [v, '']);
// 値段の国が決まったら（一覧を読んだ後）予算の区切りを合わせる
function setCaps() {
  CAPS = PR === 'JP' ? JP_CAPS : REGION_CAPS[PR].map((v) => [v, t('cap.under', { price: money(v) })]);
  if (st.cap != null && !CAPS.some(([x]) => x === st.cap)) st.cap = null;
}
// 予算と比べる値段。米国・中国は、その国で売っていない・まだ分からない品は予算の絞り込みに入れない
const capPrice = (it) => { const r = rv(it.c); return r ? (r.k === 'ok' ? r.now : Infinity) : bestOf(it).eff; };
// 予算の軸と、ゲーム版の条件（gfOk）。件数・一覧のどちらにも効かせる
const capOk = (it) => (st.cap == null || capPrice(it) <= st.cap) && gfOk(it);
const capName = (v) => CAPS.find(([x]) => x === v)?.[1] ?? '';
// 種類の軸の値 → 画面の言葉（決まった物はカタログ、分類は cat.<code>。知らない値はそのまま）
const fltLabel = (g) => [...FIXED, ...GAME_FIXED].find(([x]) => x === g)?.[3] ?? (CATS[g] ? catLabel(g) : g);

// 絞り込みを URL に残す（再読み込み・共有で同じ条件を出す）。?g=種類&max=上限の円。条件なしは / のまま
function syncUrl() {
  const q = new URLSearchParams(location.search);
  q.delete('g'); q.delete('max'); q.delete('v');
  if (st.flt !== ALL) q.set('g', st.flt);
  if (st.cap != null) q.set('max', String(st.cap));
  // ゲーム版の条件：?m=c,v&ja=1&y=2&tr=1
  for (const k of ['m', 'ja', 'y', 'tr', 'tag']) q.delete(k);
  if (GAME) {
    if (st.gf.m.size) q.set('m', GF_MODES.filter((k) => st.gf.m.has(k)).join(','));
    if (st.gf.tg.size) q.set('tag', [...st.gf.tg].join(','));
    if (st.gf.ja) q.set('ja', String(st.gf.ja));
    if (st.gf.y) q.set('y', String(st.gf.y));
    if (st.gf.tr) q.set('tr', '1');
  }
  // アーカイブ中に今の一覧を見ているとき（?v=live）
  if (hasFinal() && st.view === 'live') q.set('v', 'live');
  const s = q.toString();
  const url = location.pathname + (s ? '?' + s : '') + location.hash;
  if (url !== location.pathname + location.search + location.hash) history.replaceState(null, '', url);
}
function readUrl() {
  const q = new URLSearchParams(location.search);
  st.flt = q.get('g') || ALL;
  const m = Number(q.get('max'));
  st.cap = CAPS.some(([x]) => x === m) ? m : null;
  if (!GAME) return;
  st.gf = gfEmpty();
  for (const k of (q.get('m') ?? '').split(',')) if (GF_MODES.includes(k)) st.gf.m.add(k);
  st.gf.ja = [1, 2].includes(Number(q.get('ja'))) ? Number(q.get('ja')) : 0;
  st.gf.y = [2, 5].includes(Number(q.get('y'))) ? Number(q.get('y')) : 0;
  st.gf.tr = q.get('tr') === '1';
  // カードのタグ（?tag=19,4182）。名前の分かるタグだけ
  for (const k of (q.get('tag') ?? '').split(',')) if (TAG_NAMES[Number(k)]) st.gf.tg.add(Number(k));
  // 前の URL（?g=ja・?g=party）は条件に読み替える
  if (st.flt === 'ja') { st.flt = ALL; st.gf.ja ||= 1; }
  if (st.flt === 'party') { st.flt = ALL; st.gf.m.add('p'); }
}
// ゲーム版：ジャンルのチップ（Steam のタグで。カードのタグのどれかが当てはまれば入る）。いま多いジャンルから順に
const GENRE_SETS = GAME_GENRES.map(([name, ids]) => [name, new Set(ids)]);
const inGenre = (it, set) => !!it.c.tg?.some((id) => set.has(id));
// ゲーム版：中身で絞るチップ（日本語あり・みんなで遊べる）。当てはまる品が無ければ出さない
const PARTY = new Set(['c', 'v', 'm', 'l']);
const GAME_FIXED = [];
// ゲーム版の条件（重ねて絞る。軸の中は OR、軸どうしは AND）。
// m = 遊び方（p みんなで・s 1人用・c 協力・v 対戦・l 同じ画面で）、ja = 日本語（1 字幕以上・2 音声も）、y = 発売から何年以内、tr = 信頼できる高評価だけ、
// tg = カードのタグ（押したタグを重ねる。タグどうしは AND：全部付いているゲームだけ）
const GF_MODES = ['p', 's', 'c', 'v', 'l'];
const gfEmpty = () => ({ m: new Set(), ja: 0, y: 0, tr: false, tg: new Set() });
st.gf = gfEmpty();
st.gfOpen = false;
const modeOk = (it, k) => { const m = it.c.gd?.m ?? []; return k === 'p' ? m.some((x) => PARTY.has(x)) : m.includes(k); };
const YEAR = 365.25 * 86400;
// 信頼できる高評価：好評 80% 以上で、レビューの付き方に気になる点が 2 つ以上無い
const trusted = (it) => (it.c.r ?? 0) >= 80 && (it.c.ts ?? 0) < 2;
const GF_AXES = {
  m: (g) => g.m.size ? (it) => [...g.m].some((k) => modeOk(it, k)) : null,
  ja: (g) => g.ja ? (it) => langLv(it.c) >= g.ja : null,
  y: (g) => g.y ? (it) => it.c.rel > 0 && Date.now() / 1000 - it.c.rel <= g.y * YEAR : null,
  tr: (g) => g.tr ? trusted : null,
  tg: (g) => g.tg.size ? (it) => [...g.tg].every((id) => it.c.tg?.includes(id)) : null
};
const gfOk = (it, g = st.gf) => !GAME || Object.values(GF_AXES).every((ax) => { const f = ax(g); return !f || f(it); });
const gfN = (g = st.gf) => g.m.size + (g.ja ? 1 : 0) + (g.y ? 1 : 0) + (g.tr ? 1 : 0) + g.tg.size;
const gfClone = (g) => ({ ...g, m: new Set(g.m), tg: new Set(g.tg) });
// 条件の値（data-gf の "軸:値"）を押したときの次の条件。同じものをもう一度押すと外れる
function gfToggle(g, key) {
  const [ax, v] = key.split(':');
  const n = gfClone(g);
  if (ax === 'm') n.m.has(v) ? n.m.delete(v) : n.m.add(v);
  if (ax === 'ja') n.ja = n.ja === Number(v) ? 0 : Number(v);
  // 上の列の「日本語あり」：字幕でも音声でも、選んでいれば外す
  if (ax === 'jaq') n.ja = n.ja ? 0 : 1;
  if (ax === 'y') n.y = n.y === Number(v) ? 0 : Number(v);
  if (ax === 'tr') n.tr = !n.tr;
  if (ax === 'tg') n.tg.has(Number(v)) ? n.tg.delete(Number(v)) : n.tg.add(Number(v));
  return n;
}
const gfOn = (g, key) => { const [ax, v] = key.split(':'); return ax === 'm' ? g.m.has(v) : ax === 'tg' ? g.tg.has(Number(v)) : ax === 'tr' ? g.tr : ax === 'jaq' ? g.ja > 0 : g[ax] === Number(v); };
// 条件の値のうち、この値だけにしたときの条件（件数を出すため）。軸の中の他の値は外す
function gfOnly(g, key) {
  const [ax, v] = key.split(':');
  const n = gfClone(g);
  if (ax === 'm') n.m = new Set([v]); else if (ax === 'tg') n.tg = new Set([Number(v)]); else if (ax === 'tr') n.tr = true; else n[ax] = Number(v);
  return n;
}
const GF_LABEL = { 'm:p': 'game.f_party', 'm:s': 'game.m_s', 'm:c': 'game.m_c', 'm:v': 'game.m_v', 'm:l': 'game.m_l', 'ja:1': 'gf.ja1', 'ja:2': 'gf.ja2', 'y:2': 'gf.y2', 'y:5': 'gf.y5', 'tr:1': 'gf.trust' };
const GF_SECTIONS = [['gf.mode', ['m:p', 'm:s', 'm:c', 'm:v', 'm:l']], ['gf.ja', ['ja:1', 'ja:2']], ['gf.new', ['y:2', 'y:5']], ['gf.rate', ['tr:1']]];
// 選んでいる条件（札にする）
const gfKeys = (g) => [...GF_MODES.filter((k) => g.m.has(k)).map((k) => `m:${k}`), ...(g.ja ? [`ja:${g.ja}`] : []), ...(g.y ? [`y:${g.y}`] : []), ...(g.tr ? ['tr:1'] : []), ...[...g.tg].map((id) => `tg:${id}`)];
// 札の名前。タグは画面の言語のタグ名（TAGS は下で決まる。札を描くときには決まっている）
const gfLabel = (k) => k.startsWith('tg:') ? (TAGS[Number(k.slice(3))] ?? k.slice(3)) : t(GF_LABEL[k]);
readUrl();
function gameFilters(items) {
  const own = GAME_FIXED;
  const genres = GENRE_SETS
    .map(([name, set]) => [name, items.filter((it) => it.t !== 'T' && inGenre(it, set)).length, set])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([name, , set]) => [name, (it) => inGenre(it, set), null, GENRE_NAMES_L[LANG]?.[name] ?? name]);
  return [...FIXED, ...own, ...genres];
}
// カードに出すタグ（名前の分かるものから 3 つ）
const TAGS = TAG_NAMES_L[LANG] ?? TAG_NAMES;
// タグで絞り込んでいるときは、選んだタグを先に出す（絞り込んだ理由がカードで見えるように）
const tagsOf = (c) => {
  const ids = (c.tg ?? []).filter((id) => TAGS[id]);
  const sel = GAME && st.gf?.tg?.size ? ids.filter((id) => st.gf.tg.has(id)) : [];
  return [...sel, ...ids.filter((id) => !sel.includes(id))].slice(0, 3).map((id) => [id, TAGS[id]]);
};
function filters(items) {
  if (GAME) return gameFilters(items);
  // 分類のチップは、いま多い分類から順に。「その他」は最後
  const count = new Map();
  for (const it of items) if (it.t !== 'T') { const c = catOfIt(it); count.set(c, (count.get(c) ?? 0) + 1); }
  const cats = [...count.entries()]
    .sort((a, b) => (a[0] === 'その他') - (b[0] === 'その他') || b[1] - a[1])
    .map(([c]) => [c, (it) => catOfIt(it) === c, CATS[c], catLabel(c)]);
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
  if (m === 'active' && sale.end) return { label: t('cd.left'), t: sale.end };
  if (m === 'waiting') return { label: t('cd.until'), t: sale.start };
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
  return `<span class="cl">${urgency(sale) ? t('cd.soon') : tg.label}</span>${d ? u(d, t('cd.day'), '', false) : ''}${d || h ? u(h, t('cd.hour')) : ''}${u(m, t('cd.min'))}${u(s, t('cd.sec'), ' us')}`;
}
// 終わりが近いか：開催中で 24 時間を切ったら soon、1 時間を切ったら last（開始までのカウントダウンは急がせない）
function urgency(sale, now = Date.now() / 1000) {
  if (siteMode(sale, now) !== 'active' || !sale.end) return '';
  const left = sale.end - now;
  return left < 3600 ? 'last' : left < 86400 ? 'soon' : '';
}
function rel(at) {
  const s = Date.now() / 1000 - at;
  if (s < 60) return t('upd.now');
  if (s < 3600) return t('upd.min', { n: Math.floor(s / 60) });
  if (s < 86400) return t('upd.hour', { n: Math.floor(s / 3600) });
  return t('upd.date', { date: mdOf(at * 1000) });
}

// セールの日程から見た状態（src/engine/sale.ts の siteMode と同じ判定）。カウントダウンに使う
const MODE_LABEL = { active: t('mode.active'), waiting: t('mode.waiting'), archive: t('mode.archive') };
function siteMode(sale, now = Date.now() / 1000) {
  if (!sale) return 'archive';
  if (sale.start > now) return 'waiting';
  if (sale.end && sale.end <= now) return 'archive';
  return 'active';
}
// サイトのモード：/api/tiers の site（サーバーが登録したセールから決めた物）。無ければ一覧の sale から
const modeOf = (d) => d.site?.mode ?? (d.final ? 'archive' : d.sale ? siteMode(d.sale) : 'waiting');
// カウントダウンと見出しのセール：モードを決めたセール（待機中は 7 日以内に始まるセール。無ければ null）
const saleOf = (d) => (d.site ? d.site.sale : d.sale);
// 終了時点の順位を出せるアーカイブか（タブを出す）。いま出しているのが終了時点の順位か
const hasFinal = () => !!st.base && modeOf(st.base) === 'archive' && !!st.base.final;
const showingFinal = () => hasFinal() && st.view === 'final';

// 答え合わせ：終了時点の値段と、その後の値段（src/engine/recap.ts の moveOf と同じく 5% 未満は同じ）
function recapMove(from, to) {
  const r = (to - from) / from;
  return r >= 0.05 ? 'up' : r <= -0.05 ? 'down' : 'same';
}
function recapHtml(it) {
  if (!showingFinal()) return '';
  const r = st.recap?.items?.[it.c.id];
  if (!r) return '';
  const [, from, to] = r;
  if (to == null || !(from > 0)) return `<p class="rcp wait">${t('recap.wait')}</p>`;
  const m = recapMove(from, to);
  const txt = m === 'up' ? t('recap.up', { diff: yen(to - from) }) : m === 'down' ? t('recap.down') : t('recap.same');
  return `<p class="rcp ${m}">${txt}</p>`;
}
// 一番上の 1 行：「S の◯割は終了後に値上がりしました」（S が無ければ A）
function recapSum() {
  const now = st.recap?.now;
  if (!showingFinal() || !now || !(st.recap.day >= 1)) return '';
  const k = now.S?.n ? 'S' : now.A?.n ? 'A' : '';
  if (!k) return '';
  const n = Math.round((now[k].up / now[k].n) * 10);
  if (n < 1) return '';
  return n >= 10 ? t('recap.sum_all', { tier: k }) : t('recap.sum', { tier: k, n });
}

// ───────── 描画 ─────────
function shopRows(it, rows, mouseOnly = false) {
  const ti = mouseOnly ? ' tabindex="-1"' : '';
  const shops = rows.map((r, i) =>
    `<a class="row${i === 0 ? ' best' : ''}" href="${safeUrl(r.u)}" target="_blank" rel="${REL}"${ti}>
      <span class="rn"><span class="rs">${esc(r.nm)}</span>${i === 0 ? `<em class="lo">${t('row.shown')}</em>` : ''}${r.sk ? '' : `<em>${t('row.ship_est')}</em>`}</span>
      <span class="rp">${unitOf(it.c, r.eff, it) ? `<small class="ru">${unitOf(it.c, r.eff, it)}</small>` : ''}<span class="num">${GAME && rv(it.c) ? esc(rvText(rv(it.c))) : yen(r.eff)}</span>${ARROW}</span></a>`).join('');
  const extra = (it.c.ex ?? []).map(({ nm, u }) =>
    `<a class="row sub" href="${safeUrl(u)}" target="_blank" rel="noopener"${ti}><span class="rn">${esc(nm)}</span><span class="rp">${t('row.search')}${ARROW}</span></a>`).join('');
  return `${shops}${extra}<p class="cap">${st.pts ? t('row.cap_pts') : t('row.cap_nopts')}</p>`;
}

// TRAP の「盛り」：ショップが出している見せかけの値段（参考価格）を取り消し線で。無ければ見せかけの割引率
const moriHtml = (c) => (c.list ? `<span class="mori was"><b>${t('card.mori')}</b><s>${yen(c.list)}</s></span>` : c.shown ? `<span class="mori was"><b>${t('card.mori')}</b><s>${t('card.mori_shown', { pct: c.shown })}</s></span>` : '');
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
const WK_TIP = t('card.weak_tip');
/**
 * 価格の確認時刻（もとのデータの時刻。Amazon は Keepa の最終更新、Yahoo! は取得時刻）。店が複数なら古い方。
 * ゲーム版の Steam は出品の時刻が日の始まりに丸めてあるので、品ごとに最後に取り直した時刻（一覧の lr）があればそちらを使う
 */
function checkedAt(c, lr) {
  // 終了時点の順位（アーカイブ・過去のセール）は、その時の値段の記録なので、確認の鮮度は出さない（その後は答え合わせの行が出す）
  if (showingFinal()) return '';
  // いちばん安い Amazon の価格（Keepa）が 3 時間以上古い：今もその値段か確かめているところ
  const s0 = (c.sh || [])[0];
  if (c.stl || (s0 && s0.k === 'a' && s0.at > 0 && Date.now() / 1000 - s0.at >= 3 * 3600)) return t('ck.checking');
  const ts = (c.sh || []).map((s) => (s.k === 'steam' && lr > (s.at || 0) ? lr : s.at)).filter((t) => t > 0);
  if (!ts.length) return '';
  const s = Math.max(0, Date.now() / 1000 - Math.min(...ts));
  if (s < 60) return t('ck.now');
  if (s < 3600) return t('ck.min', { n: Math.floor(s / 60) });
  if (s < 86400) return t('ck.hour', { n: Math.floor(s / 3600) });
  return t('ck.day', { n: Math.floor(s / 86400) });
}

function offHtml(it, save) {
  if (off(it.c) < 1) return '';
  if (it.c.wk) return `<button type="button" class="off wk" data-act="wq" aria-expanded="false" aria-label="${t('card.off_weak', { pct: off(it.c), tip: WK_TIP })}"><span class="num op">-${off(it.c)}%</span><span class="wq" aria-hidden="true">?</span><span class="tip" role="tooltip">${WK_TIP}</span></button>`;
  const cls = `off ${offLv(it)}`;
  const pct = `<span class="num op">-${off(it.c)}%</span>`;
  if (!save) return `<span class="${cls}" aria-hidden="true">${pct}</span>`;
  const on = st.sv.has(it.c.id);
  return `<button type="button" class="${cls}" data-act="sv" aria-pressed="${on}" aria-label="${t('card.save_label', { save: yen(save), pct: off(it.c) })}">${pct}<span class="num os">${t('card.save', { save: yen(save) })}</span></button>`;
}

// カードの一言。ゲーム版は遊んだ人の声（レビューのまとめ）を出す。注意の札（アリ？・評価の割れ・確かめ中など）のときと、一言がまだ無いときは値段の理由
const wordWarn = (it, trap) => trap || it.ax[1] < 35 || it.ser === 'old' || it.vr;
// レビューの付き方に気になる点がある品・発売直後の割引は、その理由を残す
const headWord = (it, c, trap) => (GAME && !(wordWarn(it, trap) || (c.ts ?? 0) >= 2 || it.ln) ? wordOf(c) : '');
function cardWord(it, c, trap) {
  const warn = wordWarn(it, trap);
  const gw = headWord(it, c, trap);
  if (gw) return `<p class="w gw">${esc(gw)}</p>`;
  if (GAME) {
    // ゲーム版：どの Tier でも、カードの上は「どんなゲームか」をそろえて出す（一言、無ければストアの説明）。
    // 注意の札（評価の割れ・レビューの付き方・発売直後など）は、その下に小さく 1 行で
    const word = wordOf(c);
    const what = word || descOf(c);
    const flag = warn || (c.ts ?? 0) >= 2 || it.ln;
    if (what) return `<p class="w gw${word ? '' : ' gds'}">${esc(what)}</p>${flag ? `<p class="gwn${warn ? ' warn' : ''}">${esc(it.w || it.why)}</p>` : ''}`;
  }
  return `<p class="w${warn ? ' warn' : ''}">${esc(it.w || it.why)}</p>`;
}
// ゲーム版：遊んだ人の声（/api/gdetail の w）。画面の言語の物だけ
const wordOf = (c) => c.gw?.[LANG === 'en' ? 'en' : LANG.startsWith('zh') ? 'zh' : 'ja'] ?? '';
// ゲーム版：評価の行（Steam の評価の言葉・好評率・件数・発売年）とタグ。
// レビューの付き方に気になる点が 2 つ以上（ts）の品は、好評率を薄くして「？」を付ける（理由の一言はカードの上の行に出る）
function gameLine(c) {
  const y = c.rel ? new Date((c.rel + 9 * 3600) * 1000).getUTCFullYear() : 0;
  const doubt = (c.ts ?? 0) >= 2;
  const rk = keyOfJa('game.rd', c.rd);
  const rd = LANG === DEFAULT_LOCALE ? c.rd : rk ? t(rk) : '';
  const r = c.r ? (rd ? t('game.reviews_w', { w: rd, r: Math.round(c.r), n: num(c.rc, LANG) }) : t('game.reviews', { r: Math.round(c.r), n: num(c.rc, LANG) })) : '';
  const rv = r ? (doubt ? `<span class="dbt" title="${esc(t('game.trust_tip'))}">${esc(r)}<b aria-hidden="true">${t('game.doubt')}</b></span>` : esc(r)) : '';
  const parts = [rv, y ? esc(t('game.year', { y })) : '', ptHtml(c)].filter(Boolean).join(t('dtl.sep'));
  const tags = tagsOf(c);
  // ストアの説明は、一言が無いときにカードの上（cardWord）に出すので、ここには出さない（カードの形を Tier でそろえる）
  const badges = gdBadges(c);
  return `${parts ? `<p class="gv">${parts}</p>` : ''}${badges ? `<p class="gb">${badges}</p>` : ''}${tags.length ? `<p class="gt">${tags.map(([id, x]) => { const on = st.gf.tg.has(id); return `<button type="button" class="gtag" data-gf="tg:${id}" aria-pressed="${on}" title="${esc(t(on ? 'empty.remove' : 'gf.tag_tip', { name: x }))}">${esc(x)}</button>`; }).join('')}</p>` : ''}`;
}
// レビューした人の遊んだ時間（中央値。Steam のレビュー 100 件から。/api/gdetail の pt・ptn）。人数が足りない物（-1）は出さない
const CLOCK_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
function ptHtml(c) {
  const pt = c.gd?.pt;
  if (!(pt >= 0)) return '';
  const label = pt < 1 ? t('game.pt_lt1') : t('game.pt', { n: num(pt, LANG) });
  return `<span class="gpt" title="${esc(t('game.pt_tip', { n: num(c.gd.ptn ?? 0, LANG) }))}">${CLOCK_SVG}${esc(label)}</span>`;
}
// ゲーム版：ゲームの中身（Steam のストアから。/api/gdetail）。画面の言語の対応（langLv）と遊び方。
// 英語の画面では、英語の字幕・画面はほぼどのゲームにもあるので、無いときと音声つきのときだけ出す
const JA_LABEL = ['game.ja0', 'game.ja1', 'game.ja2'];
function gdBadges(c) {
  const g = c.gd;
  if (!g) return '';
  const known = LANG === DEFAULT_LOCALE || c.gl;
  const lv = langLv(c);
  const ja = known && !(LANG === 'en' && lv === 1) ? `<span class="ja${lv ? '' : ' no'}">${esc(t(JA_LABEL[lv]))}</span>` : '';
  return ja + padBadge(g.pad) + (g.m ?? []).map((m) => `<span>${esc(t(`game.m_${m}`))}</span>`).join('');
}
// コントローラーの対応（Steam のカテゴリ。2 完全・1 一部）。アイコン 1 つで、言葉は title と読み上げに
const PAD_SVG = '<svg width="16" height="12" viewBox="0 0 24 18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2h12a5 5 0 0 1 5 5.6l-.9 6.2a2.8 2.8 0 0 1-5 1.2L14.5 12h-5L6.9 15a2.8 2.8 0 0 1-5-1.2L1 7.6A5 5 0 0 1 6 2z"/><path d="M7 6v4M5 8h4"/><circle cx="16" cy="7" r=".6" fill="currentColor"/><circle cx="18" cy="9.5" r=".6" fill="currentColor"/></svg>';
const padBadge = (pad) => (pad ? `<span class="pad${pad === 1 ? ' part' : ''}" role="img" title="${esc(t(`game.pad${pad}`))}" aria-label="${esc(t(`game.pad${pad}`))}">${PAD_SVG}</span>` : '');
// 一言説明。Steam は日本語の無いゲームでは英語で返す。日本語の画面ではどちらも出し、英語の画面では英語だけ出す
// （中国語の画面は日本語の説明も漢字で大まかに読めるので出す）
const descOf = (c) => {
  if (LANG !== DEFAULT_LOCALE && c.gl?.d) return c.gl.d;
  const d = c.gd?.d;
  if (!d) return '';
  return LANG === 'en' && /[\u3040-\u30ff\u4e00-\u9fff]/.test(d) ? '' : d;
};
// Steam のストアは ?l= でページの言語を選べる（日本語の画面はそのまま）
const STEAM_L = { en: 'english', 'zh-Hans': 'schinese' }[LANG];
const STEAM_APP = (id) => `https://store.steampowered.com/app/${id}/${STEAM_L ? `?l=${STEAM_L}` : ''}`;
const SHOT = (id, stem) => `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/${stem}.600x338.jpg`;
const appidOf = (c) => { const m = /^steam:(\d+)$/.exec(c.key ?? ''); return m ? Number(m[1]) : 0; };
// 詳細：画面写真（4 枚まで）・開発元・ストア（予告編）への案内
function gameDtl(c, head) {
  const g = c.gd;
  const id = appidOf(c);
  if (!g || !id) return '';
  const shots = (g.ss ?? []).filter((x) => /^[A-Za-z0-9_]+$/.test(x)).slice(0, 4);
  const desc = descOf(c);
  return `<div class="gdx">
    ${shots.length ? `<div class="gss" role="list" aria-label="${esc(t('game.shots'))}">${shots.map((x) => `<a role="listitem" href="${SHOT(id, x).replace('.600x338', '.1920x1080')}" target="_blank" rel="${REL}"><img src="${SHOT(id, x)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a>`).join('')}</div>` : ''}
    ${head ? (LANG === 'ja' && c.gw?.no ? `<p class="gwd"><span class="gno">${esc(c.gw.no)}</span></p>` : '') : wordOf(c) ? `<p class="gwd"><b>${esc(t('game.voice'))}</b>${esc(wordOf(c))}${LANG === 'ja' && c.gw?.no ? `<span class="gno">${esc(c.gw.no)}</span>` : ''}</p>` : ''}
    ${desc ? `<p class="gdd">${esc(desc)}</p>` : ''}
    <p class="gdm">${gdBadges(c)}${g.dev ? `<span class="dev">${esc(t('game.dev', { dev: g.dev }))}</span>` : ''}</p>
    <a class="gtr" href="${STEAM_APP(id)}" target="_blank" rel="${REL}">${esc(t(g.mv ? 'game.trailer' : 'game.store'))}</a>
  </div>`;
}
// ゲーム版：定価（Steam の割引前の値段）の取り消し線
const listHtml = (c, best) => (c.list > best.eff ? `<small class="bl" aria-hidden="true"><span class="blw">${t('game.list')} <s>${yen(c.list)}</s></span></small>` : '');
// 米国・中国の値段の定価と割引の札（Steam がその国で出している割引率）
const rvListHtml = (r) => (r.k === 'ok' && r.list > r.now ? `<small class="bl" aria-hidden="true"><span class="blw">${t('game.list')} <s>${esc(money(r.list))}</s></span></small>` : '');
function rvOffHtml(it, r) {
  if (r.k !== 'ok' || r.pct < 1) return '';
  const lv = it.t === 'T' ? 'T' : r.pct >= 40 ? 'l3' : r.pct >= 20 ? 'l2' : 'l1';
  return `<span class="off ${lv}${it.c.wk ? ' wk' : ''}" aria-hidden="true"><span class="num op">-${r.pct}%</span></span>`;
}

// 表紙画像。ゲーム版は Steam の画像の置き場所が画像ごとに違い、一覧の URL が外れることがあるので、
// ストアの詳細の header（gd.h）→ 一覧の URL → 古い置き場所 の順に試し、どれも出なければ札の絵にする（下の error の受け口）
const STEAM_IMG = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/';
function imgSrcs(c) {
  const id = GAME ? appidOf(c) : 0;
  if (!id) return c.img ? [c.img] : [];
  const h = c.gd?.h && /^(?:[0-9a-f]{20,64}\/)?header(?:_[a-z]+)?\.jpg$/.test(c.gd.h) ? `${STEAM_IMG}${id}/${c.gd.h}` : '';
  return [...new Set([h, c.img, `https://cdn.akamai.steamstatic.com/steam/apps/${id}/header.jpg`].filter(Boolean))];
}
function imgHtml(c, extra) {
  const [src, ...rest] = imgSrcs(c);
  if (!src) return TAG;
  return `<img src="${safeUrl(src)}" alt=""${extra} decoding="async" referrerpolicy="no-referrer"${rest.length ? ` data-alt="${esc(rest.join(' '))}"` : ''}>`;
}
// 商品画像が読めなかったら次の候補へ。候補が尽きたら壊れた画像の印ではなく、タグの絵に替える
document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.closest('.ph, .sh-ph')) return;
  const [next, ...rest] = (img.dataset.alt ?? '').split(' ').filter(Boolean);
  if (next && /^https:\/\//.test(next)) { img.dataset.alt = rest.join(' '); img.src = next; return; }
  img.outerHTML = TAG;
}, true);

function cardHtml(it) {
  const c = it.c;
  const best = bestOf(it);
  const save = saveOf(it, best);
  const trap = it.t === 'T';
  // TRAP の盛り札。あるときは店名を読めるように「+N店」を省く（店の数は詳細と読み上げに残る）
  const mori = trap ? moriHtml(c) : '';
  const voted = st.voted.has(c.id);
  const n = votes(it);
  const img = imgHtml(c, ' loading="lazy"');
  const open = st.open === c.id;
  // 米国・中国の値段を出すとき（r）。割引の札・定価・読み上げもその国の物
  const r = rv(c);
  const ptxt = r ? rvText(r) : yen(best.eff);
  const pct = r ? (r.k === 'ok' ? r.pct : 0) : off(c);
  return `<article class="card t${it.t}${open ? ' open' : ''}" data-id="${c.id}">
    <a class="go" href="${safeUrl(best.u)}" target="_blank" rel="${REL}" aria-label="${esc(t('card.go', { name: qname(it), shop: best.nm }))}">
      <span class="ph">${img}
        ${trap ? `<span class="flag">${t('card.trap')}</span>` : GAME && it.ln ? `<span class="flag new">${t('game.launch')}</span>` : c.nw ? `<span class="flag new">${t('card.new')}</span>` : ''}
      </span>
      <span class="ttl"><span class="nm">${esc(qname(it))}${c.nv ? ` <small class="nv">${esc(c.nv)}</small>` : ''}</span>${c.vn > 1 ? `<small class="vn">${esc(t('card.variants', { n: c.vn - 1 }))}</small>` : ''}</span>
    </a>
    ${kindBtn(it, ' kb')}
    <button type="button" class="ari" data-act="ari" aria-pressed="${voted}" aria-label="${ariLabel(n, it.t === 'T')}" data-tip="${t('ari.tip')}"><span class="ab">${ANT}<span class="at">${ariWord(it.t === 'T')}</span><span class="an num">${n || ''}</span></span></button>
    <div class="mid">${miniSpark(it)}${cardWord(it, c, trap)}${GAME ? gameLine(c) : ''}</div>
    <div class="pw${st.sv.has(c.id) ? ' saved' : ''}${r && r.k !== 'ok' ? ' rgx' : ''}" style="--pl:${[...ptxt].length}">
      <button type="button" class="price" data-act="det" aria-expanded="${open}" aria-controls="dtl-${c.id}" aria-label="${esc(t('card.price', { shop: best.nm, price: ptxt }))}${rowsLen(c) > 1 ? t('card.price_more', { n: rowsLen(c) - 1 }) : ''}${pct >= 1 ? t('card.price_off', { pct }) : ''}${open ? t('card.price_close') : t('card.price_open')}">
        <span class="pt"><small class="sh"><span class="sn">${esc(best.nm)}</span>${rowsLen(c) > 1 && !mori ? `<span class="sx">${t('card.more_shops', { n: rowsLen(c) - 1 })}</span>` : ''}</small>${mori}${r ? rvListHtml(r) : GAME ? listHtml(c, best) : save ? `<small class="bl" aria-hidden="true"><span class="blw">${t('card.usual')}<s>${yen(c.usual)}</s></span><b class="bln">${t('card.save', { save: yen(save) })}</b></small>` : ''}</span>
        ${!r && perOf(c, best.eff, it) ? `<span class="pu">${perOf(c, best.eff, it)}</span>` : ''}
        <span class="pb"><b class="num">${esc(ptxt)}</b><span class="osp" aria-hidden="true"></span>${CHEV}</span>
      </button>
      ${r ? rvOffHtml(it, r) : offHtml(it, save)}
      ${c.ps || checkedAt(c, it.lr) || (r?.k === 'ok' && !r.pct) ? `<small class="ck">${r?.k === 'ok' && !r.pct ? `<b class="ps">${t('rg.nodisc')}</b>` : ''}${c.ps ? `<b class="ps" title="${t('card.size_title')}${c.cs ? t('card.size_title_cs', { price: yen(c.cs) }) : ''}">${t('card.size')}${c.cs ? t('card.size_cs', { price: yen(c.cs) }) : ''}</b>` : ''}${checkedAt(c, it.lr)}</small>` : ''}
      <div class="hov" aria-hidden="true">${shopRows(it, shopsOf(c), true)}</div>
    </div>
    ${recapHtml(it)}
  </article>`;
}
/** Tier ごとに最初に出す件数と、その下に残っていても全部出す件数 */
// ゲーム版は件数が少ないので畳まない
const TOP_N = GAME ? {} : { S: 12, A: 12, B: 12 };
const TOP_SLACK = 4;
const rowsLen = (c) => c.sh.length;
// ゲーム版の Steam へのリンクは nofollow・sponsored を付けない（買いアリはアフィリエイトなので sponsored）
const REL = GAME ? 'noopener' : 'noopener sponsored';
// 線の色（グラフ・ミニグラフ）。ゲーム版は暗い地なので明るめ（style.css のゲーム版の色と合わせる）
const LINE = GAME ? { S: '#FF4D6A', A: '#FFC23D', B: '#4F9DFF', C: '#8E8CA0', T: '#B9A6E0' } : { S: '#D8361C', A: '#A67100', B: '#2563C9', C: '#8A8578', T: '#2B2233' };
// 最安の記録のバッジ。幅の狭いカード（2 列の 320px など）では短い形にする
const REC_SHORT = { [t('rec.first')]: t('card.rec_first_short') };
const recBadge = (r) => REC_SHORT[r] ? `<b class="rec"><span class="rl">${esc(r)}</span><span class="rs">${esc(REC_SHORT[r])}</span></b>` : `<b class="rec">${esc(r)}</b>`;
const HOT = new Set([t('trend.new_low'), t('trend.plunge'), t('trend.gradual'), t('trend.hike')]);
// カードの小さな価格推移（履歴があるときだけ）。点線 = 普段の価格
function miniSpark(it) {
  const c = it.c;
  if (c.us !== 'history' || c.h.length < 3) return '';
  const sp = sparkPaths(c);
  return `<span class="ms" style="color:${it.t === 'T' ? '#F5B400' : LINE[it.t]}" aria-hidden="true"><svg viewBox="0 0 100 30" preserveAspectRatio="none"><path d="${sp.u}" fill="none" stroke="#C9C3B5" stroke-width="1" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/><path d="${sp.d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>${c.rec ? recBadge(c.rec) : c.ylt ? `<b class="rec">${esc(c.ylt)}</b>` : HOT.has(c.tr) ? `<b>${esc(c.tr)}</b>` : ''}</span>`;
}

// ゲーム版：条件の欄（開いているとき）か、選んでいる条件の札（閉じているとき）
function gfPanel(cnt, shown) {
  const el = $('#gpan');
  const keys = gfKeys(st.gf);
  if (st.gfOpen) {
    const secs = GF_SECTIONS.map(([title, opts]) => `<div class="gfs"><b>${esc(t(title))}</b><div class="gfo">${opts.map((k) => {
      const on = gfOn(st.gf, k);
      const n = cnt(gfOnly(st.gf, k));
      return `<button type="button" class="chip" data-gf="${k}" aria-pressed="${on}"${!n && !on ? ' disabled' : ''}${k === 'tr:1' ? ` title="${esc(t('gf.trust_tip'))}"` : ''}>${esc(t(GF_LABEL[k]))}<span class="num">${n}</span></button>`;
    }).join('')}</div></div>`).join('');
    el.innerHTML = `<div class="gfp" role="group" aria-label="${esc(t('gf.title'))}">${secs}<div class="gff">${keys.length ? `<button type="button" class="chip" data-gf="clear">${esc(t('gf.clear'))}</button>` : ''}<button type="button" class="chip gfgo" data-gfopen="0">${esc(t('gf.show', { n: shown }))}</button></div></div>`;
    el.hidden = false;
  } else if (keys.length) {
    el.innerHTML = `<div class="gpills">${keys.map((k) => `<button type="button" class="pill" data-gf="${k}" aria-label="${esc(t('empty.remove', { name: gfLabel(k) }))}">${esc(gfLabel(k))}<span aria-hidden="true">×</span></button>`).join('')}<button type="button" class="pill clr" data-gf="clear">${esc(t('gf.clear'))}</button></div>`;
    el.hidden = false;
  } else { el.innerHTML = ''; el.hidden = true; }
}

function render() {
  const d = st.data;
  if (!d) return;
  const items = d.items.filter((it) => st.virt || !it.vr);
  const F = filters(items);
  // URL の種類が今のデータに無ければ「すべて」に戻す
  if (!F.some(([g]) => g === st.flt)) st.flt = ALL;
  const f = F.find(([g]) => g === st.flt)[1];
  const vis = items.filter((it) => f(it) && capOk(it));
  syncUrl();

  // チップの数は、もう一方の軸の選択を効かせた件数。0 件のチップは出さない（「すべて」と、いま選んでいるものは残す）
  const kinds = F.map(([g, fn, col, label]) => {
    const n = items.filter((it) => it.t !== 'T' && fn(it) && capOk(it)).length;
    if (!n && g !== ALL && g !== st.flt) return '';
    const on = g === ALL ? st.flt === ALL && st.cap == null && !gfN() : g === st.flt;
    return `<button type="button" class="chip${col ? ' cat' : ''}" data-flt="${esc(g)}" aria-pressed="${on}"${col ? ` style="--kb:${col.bg};--kf:${col.fg}"` : ''}>${esc(label)}<span class="num">${n}</span></button>`;
  });
  const caps = CAPS.map(([v, name]) => {
    const n = items.filter((it) => it.t !== 'T' && f(it) && capPrice(it) <= v && gfOk(it)).length;
    return `<button type="button" class="chip cap" data-cap="${v}" aria-pressed="${st.cap === v}">${name}<span class="num">${n}</span></button>`;
  });
  // 「すべて」の次に予算、その後に種類（分類が多くても予算は左に見えるように）
  // ゲーム版：よく使う条件（日本語・みんなで）を予算の前に。残りの条件は「条件」から開く欄に
  const cnt = (g) => items.filter((it) => it.t !== 'T' && f(it) && (st.cap == null || capPrice(it) <= st.cap) && gfOk(it, g)).length;
  // 英語の画面では「英語あり」はほぼ全部に当てはまるので、すぐ押せる所には出さない（条件の欄には残す）
  const quick = GAME ? [...(LANG === 'en' ? [] : [['jaq:1', t('game.f_ja')]]), ['m:p', t('game.f_party')]].map(([k, label]) => {
    const on = gfOn(st.gf, k);
    return `<button type="button" class="chip" data-gf="${k}" aria-pressed="${on}">${esc(label)}<span class="num">${cnt(on ? st.gf : gfToggle(st.gf, k))}</span></button>`;
  }) : [];
  const more = GAME ? [`<button type="button" class="chip gmore" data-gfopen="1" aria-expanded="${st.gfOpen}" aria-controls="gpan"${gfN() ? ' aria-pressed="true"' : ''}>${esc(gfN() ? t('gf.more_n', { n: gfN() }) : t('gf.more'))}<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${st.gfOpen ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'}"/></svg></button>`] : [];
  $('#chips').innerHTML = [kinds[0], ...more, ...quick, ...caps, '<span class="csep" aria-hidden="true"></span>', ...kinds.slice(1)].join('');
  if (GAME) gfPanel(cnt, vis.filter((it) => it.t !== 'T').length);
  chipEdges();

  // S・A・B が少ないうちは C を畳まない（情報が少なく見えるため）
  const upper = vis.filter((it) => it.t === 'S' || it.t === 'A' || it.t === 'B').length;
  const foldC = upper >= 6;
  let html = '';
  for (const k of ['S', 'A', 'B', 'C', 'T']) {
    // Tier の中は割引の大きい順（同じなら元の並び）
    // 根拠の弱い割引（wk、「?」付き）は並びでは 0% 扱い（Tier の判定と同じ）
    const key = (c) => (c.wk ? 0 : off(c));
    // ゲーム版の日本語・中国語の画面では、同じ Tier の中でその言語で遊べる物を先に（言語の対応が分からない物は後ろに回さない）
    const lk = (c) => (GAME && LANG !== 'en' ? (LANG === DEFAULT_LOCALE ? c.gd?.ja : c.gl?.lv) === 0 ? 1 : 0 : 0);
    const list = vis.filter((it) => it.t === k).map((it, i) => [it, i]).sort((a, b) => lk(a[0].c) - lk(b[0].c) || key(b[0].c) - key(a[0].c) || a[1] - b[1]).map(([it]) => it);
    if (!list.length) continue;
    const T = k === 'T' ? { name: t('tier.T_name'), desc: t('tier.T') } : TIERS[k];
    const fold = k === 'C' && foldC;
    const show = !fold || st.cOpen;
    // S・A・B は頭の TOP_N 件だけ出し、残りは「あと N 件を見る」で開く（S が 100 件近くあるとスマホで 50 行になるため）。
    // 残りが少ない（TOP_SLACK 件以下）・開いている詳細が残りの方にあるときは全部出す
    const cut = TOP_N[k] && list.length > TOP_N[k] + TOP_SLACK && !st.more.has(k) && !list.slice(TOP_N[k]).some((it) => it.c.id === st.open) ? TOP_N[k] : list.length;
    const shown = list.slice(0, cut);
    const rest = list.length - cut;
    html += `<section aria-label="${T.name}"${k === 'T' ? ' id="trap" tabindex="-1"' : ''}><div class="th"><span class="tk ${k}">${tkMark(k)}</span><span class="tn"><small>${T.name}</small><b>${T.desc}</b></span>
      ${fold ? `<button type="button" class="fold" data-act="fold" aria-expanded="${st.cOpen}">${st.cOpen ? t('tier.fold_close') : t('tier.fold_open', { n: list.length })}</button>` : `<span class="tc">${list.length}<small>${t('tier.count')}</small></span>`}</div>
      ${show ? `<div class="grid${k === 'S' ? ' gS' : ''}">${shown.map((it) => cardHtml(it) + (st.open === it.c.id ? dtlHtml(it) : '')).join('')}</div>${rest ? `<button type="button" class="more" data-act="more" data-t="${k}">${t('tier.more', { n: rest })}</button>` : ''}` : ''}</section>`;
  }
  if (!vis.length) {
    // 0 件：どちらかの条件を外す・すべてに戻す
    const off = [];
    if (st.flt !== ALL && st.cap != null) {
      off.push(`<button type="button" class="chip" data-cap="${st.cap}">${esc(t('empty.remove', { name: capName(st.cap) }))}</button>`);
      off.push(`<button type="button" class="chip" data-flt="${esc(st.flt)}" data-off="1">${esc(t('empty.remove', { name: fltLabel(st.flt) }))}</button>`);
    }
    if (GAME && gfN()) off.push(`<button type="button" class="chip" data-gf="clear">${esc(t('gf.clear'))}</button>`);
    html = `<div class="empty"><p>${t('empty.none')}</p><div class="eacts">${off.join('')}<button type="button" class="chip" data-flt="${ALL}">${t('empty.reset')}</button></div></div>`;
  }
  $('#main').innerHTML = html;
  placeDetail();
}

// ───────── 詳細（カードの下に開く） ─────────
function sparkHtml(c, color) {
  const sp = sparkPaths(c);
  return `<div class="spark" style="color:${color}"><div class="sl"><b>${esc(c.rec || c.ylt || c.tr)}</b><span>${t('gr.usual', { price: yen(c.usual) })}</span>${c.y1t ? `<span class="y1">${esc(c.y1t)}</span>` : ''}</div>
    <span class="sv"><svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><path d="${sp.u}" fill="none" stroke="#B8B2A3" stroke-width="1" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/><path d="${sp.d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg><span class="dot" style="top:${sp.top};background:${color}"></span></span></div>`;
}

function dtlHtml(it) {
  const c = it.c;
  const T = it.t === 'T' ? { name: 'TRAP', line: GAME ? '#B9A6E0' : '#2B2233' } : TIERS[it.t];
  const ai = it.ai || {};
  const ser = it.ser === 'old' ? t('dtl.old') : it.ser === 'new' ? t('dtl.new') : '';
  const hasHist = c.us === 'history' && c.h.length > 2;
  const ax = [t('dtl.ax.deal'), t('dtl.ax.quality'), t('dtl.ax.popular'), t('dtl.ax.peer')].map((l, i) => {
    const v = it.ax[i];
    return `<span class="ax${v < 35 ? ' low' : ''}"><span><span>${l}</span><b>${v}</b></span><i><i style="width:${v}%"></i></i></span>`;
  }).join('');
  const img = imgHtml(c, '');
  // ゲーム版：見出しは「何をして遊ぶか＋なぜ面白いか」の一言。注意の札のときは値段の理由のまま
  const hw = headWord(it, c, it.t === 'T');
  return `<section class="dtl t${it.t}" id="dtl-${c.id}" data-id="${c.id}" aria-label="${esc(t('dtl.label', { name: qname(it) }))}"><div class="sh-in">
    <header class="sh-h">
      <span class="sh-ph">${img}</span>
      <div class="sh-t">
        <span class="sh-k"><span class="tk ${it.t}">${tkMark(it.t)}</span>${kindBtn(it)}</span>
        <h2>${esc(qname(it))}</h2>
      </div>
      <button type="button" class="x" data-act="det" aria-label="${t('dtl.close')}">${CLOSE}</button>
    </header>
    ${hw ? `<p class="why gwh">${esc(hw)}</p>` : `<p class="why${it.ax[1] < 35 || it.ser === 'old' || it.t === 'T' ? ' warn' : ''}">${esc(it.why)}</p>`}
    ${GAME ? gameDtl(c, !!hw) : ''}
    <div class="rows" role="group" aria-label="${t('dtl.rows')}">${shopRows(it, shopsOf(c))}</div>
    ${rv(c) ? `<p class="rgn">${esc(t('rg.jp_record'))}</p>` : ''}
    ${graphHtml(it, T.line, hasHist)}
    ${calcHtml(it)}
    <div class="axes">${ax}</div>
    ${ai.tags?.length ? `<div class="tags">${ai.tags.map((t) => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
    ${c.desc || ai.desc ? `<p class="desc">${esc(ai.desc || c.desc)}</p>` : ''}
    ${ai.specs?.length ? `<div class="specs">${ai.specs.map(([k, v]) => `<div><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join('')}</div>` : ''}
    <p class="meta2">${GAME && c.r ? t('game.rating', { r: Math.round(c.r), n: num(c.rc, LANG) }) : c.r ? t('dtl.rating', { r: c.r.toFixed(1), n: num(c.rc, LANG) }) : t('dtl.no_review')}${c.rk ? t('dtl.sep') + esc(c.rk) : ''}${ser ? t('dtl.sep') + ser : ''}${t('dtl.sep')}${t('dtl.score', { s: it.s })}</p>
    ${c.on ? `<p class="orig"><small>${t('dtl.orig')}</small>${esc(c.on)}</p>` : ''}
  </div></section>`;
}

// ───────── 計算の内訳（詳細） ─────────
// 実質価格（商品価格＋送料−ポイント）と、普段の価格をどこから出したか。分からない値は 0 円や確定値として見せない
function usualBasis(c) {
  const ub = c.ub;
  const span = ub && ub.from != null ? t('basis.span', { from: md(ub.from), to: md(ub.to) }) : '';
  const kp = ub?.kp ? t('basis.keepa', { n: ub.kp }) : '';
  if (!ub) return c.us === 'history' ? { t: t('basis.hist'), est: false } : { t: t('basis.market_fallback'), est: true };
  const cap = ub.cap === 'market' ? t('basis.cap_market') : ub.cap === 'list' ? t('basis.cap_list') : '';
  const b = baseBasis(ub, span, kp);
  const sold = ub.sold ? t('basis.sold', { n: ub.sold }) : '';
  const promo = ub.promo ? t('basis.promo', { n: ub.promo }) : '';
  return { t: b.t + promo + cap + sold, est: b.est };
}
function baseBasis(ub, span, kp) {
  switch (ub.how) {
    case 'stable': return { t: t('basis.stable', { n: ub.n, span }), est: false };
    case 'win': return { t: t('basis.win', { span, n: ub.n, kp }), est: false };
    case 'all': return { t: t('basis.all', { span, n: ub.n, kp }), est: false };
    case 'reg': return { t: t('basis.reg'), est: true };
    case 'mkt': return { t: t('basis.mkt'), est: true };
    default: return { t: t('basis.none'), est: true };
  }
}
function calcHtml(it) {
  const c = it.c;
  const rows = shopsOf(c);
  const best = rows[0];
  const u = usualBasis(c);
  // 服・靴でサイズの中央の値段（cs）があれば、カードと同じくその値段で測った割引
  const real = c.cs ? Math.round(c.real) : Math.round((1 - best.eff / c.usual) * 100);
  const shop = (r) => `<tr><th scope="row">${esc(r.nm)}</th><td>${yen(r.p)}</td><td>${r.sk ? (r.s ? t('calc.ship_add', { price: yen(r.s) }) : t('calc.ship_free')) : `<span class="unk">${r.s ? t('calc.ship_est', { price: yen(r.s) }) : t('calc.ship_unknown')}</span>`}</td>${st.pts ? `<td>${r.pt ? t('calc.back_minus', { price: yen(r.pt) }) : '0'}</td>` : ''}<td><b>${yen(r.eff)}</b>${r.sk ? '' : r.s ? `<small>${t('calc.est')}</small>` : `<small>${t('calc.atleast')}</small>`}</td></tr>`;
  return `<details class="calc"${st.calcOpen ? ' open' : ''}><summary>${t('calc.title')}</summary>
    <table><caption>${st.pts ? t('calc.caption_pts') : t('calc.caption_nopts')}</caption>
      <thead><tr><th scope="col">${t('calc.shop')}</th><th scope="col">${t('calc.price')}</th><th scope="col">${t('calc.ship')}</th>${st.pts ? `<th scope="col">${t('calc.back')}</th>` : ''}<th scope="col">${t('calc.real')}</th></tr></thead>
      <tbody>${rows.map(shop).join('')}</tbody></table>
    <p class="cn">${st.pts ? t('calc.note_pts') : ''}${t('calc.note_ship')}${rows.some((r) => !r.sk && r.s) ? t('calc.note_est') : ''}${rows.some((r) => !r.sk && !r.s) ? `<b>${t('calc.note_unknown')}</b>` : ''}</p>
    <dl>
      <dt>${t('calc.usual')}${u.est ? `<em>${t('calc.est')}</em>` : ''}</dt><dd><b>${yen(c.usual)}</b>${t('calc.colon')}${esc(u.t)}</dd>
      <dt>${t('calc.off')}</dt><dd>${esc(c.cs ? t('calc.off_text_cs', { usual: yen(c.usual), cs: yen(c.cs), shop: best.nm, price: yen(best.eff) }) : t('calc.off_text', { usual: yen(c.usual), shop: best.nm, price: yen(best.eff) }))}<b>${real > 0 ? t('calc.off_pct', { pct: real }) : t('calc.off_none')}</b>${c.wk && real > 0 ? `<button type="button" class="wq" data-act="wq" aria-expanded="false" aria-label="${WK_TIP}">?<span class="tip" role="tooltip">${WK_TIP}</span></button>` : ''}</dd>
      ${c.shown ? `<dt>${t('calc.shown')}</dt><dd>${t('calc.shown_text', { pct: c.shown, list: c.list ? t('calc.shown_list', { price: yen(c.list) }) : '' })}</dd>` : ''}
    </dl></details>`;
}

document.addEventListener('toggle', (e) => { if (e.target.classList?.contains('calc')) st.calcOpen = e.target.open; }, true);

// ───────── 価格のグラフ（詳細） ─────────
// なぞる（マウス・指・矢印キー）と、その日の価格を出す。セール期間は帯、点線は普段の価格、点は今の価格。
// 履歴が無いときは、今の価格の平らな線と「記録はこれから」
const DAY0 = Date.UTC(2020, 0, 1);  // 日インデックス 0（src/engine/time.ts の dayIndex と同じ）
const dayOf = (t) => Math.floor((t + 9 * 3600 - DAY0 / 1000) / 86400);
// 日インデックスの日（日本時間の日の始まり）を月/日に
const md = (d) => mdOf(DAY0 + d * 864e5 - 9 * 3600e3);
function graphPts(c) {
  const h = c.h;
  const days = c.hd && c.hd.length === h.length ? c.hd.map((x) => c.d0 + x) : h.map((_, i) => i);
  return h.map((p, i) => ({ d: days[i], p, dated: !!c.hd }));
}
function graphHtml(it, color, hasHist) {
  const c = it.c;
  const now = bestOf(it).eff;
  if (!hasHist) {
    return `<div class="gr flat" style="color:${color}"><div class="gl"><b>${t('gr.none')}</b><span>${c.us === 'market' ? t('gr.market', { price: yen(c.usual) }) : ''}</span></div>
      <div class="gp"><svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">${c.us === 'market' ? '<path d="M0 12 H100" class="gu"/>' : ''}<path d="M0 26 H100" class="gline"/></svg>
      <span class="gnow" style="left:100%;top:65%;background:${color}"></span></div>
      <p class="gc">${t('gr.none_note', { price: yen(now) })}</p></div>`;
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
  const label = t('gr.label', { now: yen(now), usual: yen(c.usual), min: yen(minP), at: minQ.dated ? t('gr.label_at', { date: md(minQ.d) }) : '' });
  return `<div class="gr" style="color:${color}" data-n="${pts.length}"><div class="gl"><b>${esc(c.rec || c.ylt || c.tr)}</b><span>${t('gr.usual', { price: yen(c.usual) })}</span>${c.y1t ? `<span class="y1">${esc(c.y1t)}</span>` : ''}</div>
    <div class="gp" tabindex="0" role="slider" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="${pts.length - 1}" aria-valuenow="${pts.length - 1}" aria-valuetext="${t('gr.now', { price: yen(now) })}"
      data-pts='${JSON.stringify(pts.map((q) => [q.dated ? md(q.d) : '', q.p, +X(q.d).toFixed(2), +((Y(q.p) / 40) * 100).toFixed(1)]))}'>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">${band}<path d="M0 ${Y(c.usual).toFixed(2)} H100" class="gu"/><path d="${line}" class="gline"/></svg>
      <span class="gnow" style="left:100%;top:${((Y(pts[pts.length - 1].p) / 40) * 100).toFixed(1)}%;background:${color}"></span>
      <span class="gx" hidden><i></i><b></b></span>
      ${band ? `<span class="gbl">${t('gr.sale')}</span>` : ''}
    </div>
    <div class="gax"><span>${pts[0].dated ? md(d0) : ''}</span><span>${pts[0].dated ? md(d1) : t('gr.now_short')}</span></div></div>`;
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
  const el = $('#toast');
  el.textContent = t('ari.toast');
  el.hidden = false;
  el.classList.remove('out');
  setTimeout(() => el.classList.add('out'), 3200);
  setTimeout(() => { el.hidden = true; }, 3400);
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
const ariWord = (trap) => (trap ? t('ari.word_trap') : t('ari.word'));
const ariLabel = (n, trap) => t('ari.label', { word: ariWord(trap), n });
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

// 日本時間で 12/15〜12/25 か（クリスマスの飾りを出す時期）
function isXmas(now = Date.now()) {
  const j = new Date(now + 9 * 3600e3);
  return j.getUTCMonth() === 11 && j.getUTCDate() >= 15 && j.getUTCDate() <= 25;
}
function renderHead() {
  const d = st.data;
  $('#pts')?.setAttribute('aria-pressed', String(st.pts));
  $('#virt')?.setAttribute('aria-pressed', String(st.virt));
  if (!d) return;
  const m = modeOf(st.base ?? d);
  const sale = saleOf(st.base ?? d);
  const hero = $('#hero');
  hero.className = `hero ${m}`;
  // クリスマスの飾り（買いアリだけ）：セール開催中で、日本時間の 12/15〜12/25 のとき。セールが終わってモードが変われば自動で外れる
  const xmas = !GAME && m === 'active' && isXmas();
  document.documentElement.classList.toggle('xmas', xmas);
  $('#xtag').textContent = xmas ? t('xmas.tag') : '';
  $('#xtag').hidden = !xmas;
  $('#mode b').textContent = modeLabel(m, sale) + (d.demo ? t('mode.demo') : '');
  $('#updated').textContent = rel(d.updatedAt);
  // 見出し：開催中・まもなくはセールの名前。アーカイブの終了時点は終了の一文。それ以外（待機・終了後のいま）は「いまの値下がり」
  $('#sale').textContent = m === 'archive' && d.final
    ? t('sale.final', { sale: d.sale?.name ?? t('sale.default'), at: date(d.final * 1000, LANG, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) })
    : m === 'archive' || !sale ? t('view.live_title') : sale.name;
  const sum = recapSum();
  $('#rsum').textContent = sum;
  $('#rsum').hidden = !sum;
  viewTabs();
  renderPast();
  // Tier ごとの件数（実体のない物を隠しているときは数えない）
  const its = d.items.filter((it) => st.virt || !it.vr);
  $('#hs').innerHTML = ['S', 'A', 'B', 'T'].map((k) => {
    const n = its.filter((it) => it.t === k).length;
    const inner = `<span class="tk ${k}">${tkMark(k)}</span><b class="num">${n}</b><small>${k === 'T' ? t('hero.trap') : t('hero.count')}</small>`;
    // TRAP の件数は「見せかけの割引」へのリンク（0 件なら出さない）
    if (k === 'T') return n ? `<a class="hn go-trap" href="#trap" aria-label="${t('hero.trap_label', { n })}">${inner}</a>` : '';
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
  return `<a class="hx" href="#trap">${t('hero.trap_ex', { shown: `<b>-${best.it.c.shown}%</b>`, real: `<b>${best.real ? `-${best.real}%` : t('hero.trap_zero')}</b>` })}</a>`;
}
// モードの札：待機中は、7 日以内に始まるセールがあれば「まもなく」、無ければ「セール期間外」。アーカイブで今の一覧を見ているときは「セール終了後」
function modeLabel(m, sale) {
  if (m === 'waiting' && !sale) return t('mode.idle');
  if (m === 'archive' && !showingFinal()) return t('mode.after');
  return MODE_LABEL[m];
}
// アーカイブ中の切り替え（終了時点の順位・いまの値下がり）
function viewTabs() {
  const el = $('#vtabs');
  if (!hasFinal()) { el.hidden = true; return; }
  el.hidden = false;
  el.setAttribute('aria-label', t('view.label'));
  // 過去のセール：終了時点の順位と、いまのランキングへ戻る入口
  if (PAST) { el.innerHTML = `<button type="button" class="chip vt" aria-pressed="true">${t('view.final')}</button><a class="chip vt" href="/">${t('view.back')}</a>`; return; }
  el.innerHTML = [['final', t('view.final')], ['live', t('view.live')]]
    .map(([v, l]) => `<button type="button" class="chip vt" data-view="${v}" aria-pressed="${st.view === v}">${l}</button>`).join('');
}
async function setView(v) {
  if (v === st.view || !hasFinal() || PAST) return;
  st.view = v;
  if (v === 'live' && !st.live) {
    try { st.live = await getTiers(true); } catch { st.view = 'final'; $('#main').innerHTML = `<p class="empty">${t('site.load_error')}</p>`; return; }
  }
  st.data = v === 'live' ? st.live : st.base;
  st.open = null;
  syncUrl();
  renderHead();
  render();
}
function tick() {
  const d = st.data;
  if (!d) return;
  const s0 = saleOf(st.base ?? d);
  const html = s0 ? cdHtml(s0) : '';
  const cd = $('#cd');
  cd.innerHTML = html;
  cd.hidden = !html;
  cd.dataset.u = s0 ? urgency(s0) : '';
  const tg = s0 ? target(s0) : null;
  const mode = modeLabel(modeOf(st.base ?? d), s0), sale = $('#sale').textContent;
  // 日時はいつも日本時間（端末の時刻帯に依らない）。形は toLocaleString の既定と同じ（年/月/日 時:分:秒）
  $('#hero').setAttribute('aria-label', tg ? t('hero.label_cd', { mode, sale, label: tg.label, at: date(tg.t * 1000, LANG, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }) }) : t('hero.label', { mode, sale }));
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
  const vt = e.target.closest('[data-view]');
  if (vt) { setView(vt.dataset.view); return; }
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
    if (!$('#trap')) { st.flt = ALL; st.cap = null; render(); }
    const sec = $('#trap');
    if (sec) { sec.scrollIntoView({ block: 'start', behavior: reduced.matches ? 'auto' : 'smooth' }); sec.focus({ preventScroll: true }); }
    return;
  }
  // ゲーム版の条件：値を押すと重ねる／外す。「条件」で欄を開け閉め
  const gfb = e.target.closest('[data-gf]');
  if (gfb) {
    const k = gfb.dataset.gf;
    st.gf = k === 'clear' ? gfEmpty() : gfToggle(st.gf, k);
    render();
    // カードのタグから絞り込んだら、絞り込みの列まで戻して、選んだタグの札を見せる
    if (gfb.classList.contains('gtag')) {
      const bar = $('#cbar');
      if (bar.getBoundingClientRect().top < 0) bar.scrollIntoView({ block: 'start', behavior: reduced.matches ? 'auto' : 'smooth' });
    }
    return;
  }
  const gfo = e.target.closest('[data-gfopen]');
  if (gfo) {
    st.gfOpen = gfo.dataset.gfopen === '0' ? false : !st.gfOpen;
    render();
    if (!st.gfOpen && gfo.dataset.gfopen === '0') $('#cbar').scrollIntoView({ block: 'nearest', behavior: reduced.matches ? 'auto' : 'smooth' });
    return;
  }
  const chip = e.target.closest('[data-flt]');
  if (chip) {
    const g = chip.dataset.flt;
    // 「すべて」は両方の軸を外す。選んでいる種類をもう一度押すと外れる
    if (g === ALL) { st.flt = ALL; st.cap = null; if (GAME) st.gf = gfEmpty(); }
    else st.flt = st.flt === g && !chip.classList.contains('kind') ? ALL : g;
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
    case 'more': st.more.add(btn.dataset.t); render(); break;
    case 'ari': vote(btn, id); break;
    case 'sv': toggleSave(btn, id); break;
    case 'wq': btn.setAttribute('aria-expanded', String(btn.getAttribute('aria-expanded') !== 'true')); break;
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && st.open !== null) toggleDetail(st.open); });
const toggle = (key, el, field) => el?.addEventListener('click', () => {
  st[field] = !st[field];
  store.set(key, st[field]);
  renderHead();
  render();
});
toggle('oktier.pts', $('#pts'), 'pts');
toggle('oktier.virt', $('#virt'), 'virt');

// 一覧を読む。live = アーカイブ中の今の一覧（?live=1）
// 一覧は言語に依らない（index.html の preload と同じ URL）。日本語以外は、読んだ後に手元で訳す（localize）
async function getTiers(live = false) {
  const [res, tr, gd, gl, gp] = await Promise.all([fetch('/api/tiers' + (live ? '?live=1' : PAST ? `?sale=${PAST}` : '')), getI18n(), getGdetail(), getGloc(), getGprice()]);
  const d = localize(await res.json(), tr);
  // ゲーム版：ゲームの中身を appid で付ける（返らなかった品 x は付けない）
  if (gd?.items) for (const it of d.items ?? []) { const id = appidOf(it.c); const g = gd.items[id]; if (g && !g.x) it.c.gd = g; const w = gd.w?.[id]; if (w && !w.x) it.c.gw = w; }
  // ゲーム版の英中の画面：Steam の公式の作品名・説明・その言語の対応（/api/gloc）。名前は Steam の日本語の名前と違うときだけ差し替える
  if (gl?.items) for (const it of d.items ?? []) {
    const x = gl.items[appidOf(it.c)];
    if (!x) continue;
    it.c.gl = x;
    if (x.n && x.n !== it.c.n) it.ai = { ...(it.ai ?? {}), name: x.n };
  }
  // ゲーム版の米国・中国の値段（/api/gprice）を appid で付ける。まだ無ければ日本の値段のまま出す
  if (gp?.cur && gp.items) {
    CUR = gp.cur;
    for (const it of d.items ?? []) { const p = gp.items[appidOf(it.c)]; if (p !== undefined) it.c.rp = p; }
  } else PR = 'JP';
  setCaps();
  // 追跡を始めたばかり（大半が 3 日以内）のうちは、全部が NEW になって意味が無いので付けない
  const its = d.items ?? [];
  if (its.filter((it) => it.c.nw).length > its.length / 2) for (const it of its) it.c.nw = false;
  // 投票済みの分はサーバーの数に含まれているので、二重に足さない
  if (!d.demo) for (const it of its) if (st.voted.has(it.c.id) && it.v > 0) it.v -= 1;
  if (!GAME) tidyWords(its);
  return d;
}
// 数字の言い方をそろえる（買いアリだけ）
//  - TRAP（見せかけの割引）には「最安」の札を出さない（「見せかけ」と「最安」が同じカードに並ぶと矛盾して読める）
//  - 同じ Tier に同じ名前のカードが並ぶときは、違う仕様を 1 つ名前の後ろに小さく添える（nv）
function tidyWords(its) {
  for (const it of its) {
    const c = it.c;
    if (it.t === 'T') { delete c.rec; delete c.ylt; }
  }
  const groups = new Map();
  for (const it of its) {
    const k = `${it.t}|${qname(it)}`;
    groups.set(k, [...(groups.get(k) ?? []), it]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    for (const it of g) {
      const specs = it.ai?.specs ?? [];
      const diff = specs.find(([label, v]) => g.some((o) => o !== it && (o.ai?.specs ?? []).find(([l2]) => l2 === label)?.[1] !== v));
      // 値が短い（「4つ」など）ときは何の値か分かるよう項目名を前に
      if (diff) it.c.nv = (String(diff[1]).length <= 6 ? `${diff[0]} ${diff[1]}` : String(diff[1])).slice(0, 18);
    }
  }
}
// ゲーム版の英中の画面：作品名・説明（/api/gloc）。1 回だけ読む。日本語の画面では読まない
let glP = null;
function getGloc() {
  if (!GAME || LANG === DEFAULT_LOCALE) return Promise.resolve(null);
  glP ??= fetch(`/api/gloc?lang=${encodeURIComponent(LANG)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return glP;
}
// ゲーム版の米国・中国の値段（/api/gprice）。1 回だけ読む。日本では読まない
let gpP = null;
function getGprice() {
  if (!GAME || REGION === 'JP') return Promise.resolve(null);
  gpP ??= fetch(`/api/gprice?cc=${REGION}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return gpP;
}
// ゲーム版：ゲームの中身（/api/gdetail）。1 回だけ読む。読めなければ中身なしで出す
let gdP = null;
function getGdetail() {
  if (!GAME) return Promise.resolve(null);
  gdP ??= fetch('/api/gdetail').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return gdP;
}
// ゲーム版：Epic の無料配布（/api/epic）。一覧の後に 1 回読み、絞り込みの上に小さな枠で出す。読めない・何も無いときは出さない。
// 今無料か・次かは手元の時刻で分ける（巡回は 1 時間ごとなので、切り替わりの直後でも正しく出る）。時刻は日本時間
const EPIC_L = { en: 'en-US', 'zh-Hans': 'zh-CN' }[LANG] ?? 'ja';
const EPIC_P = `https://store.epicgames.com/${EPIC_L}/p/`;
const EPIC_FREE = `https://store.epicgames.com/${EPIC_L}/free-games`;
async function loadEpic() {
  if (!GAME) return;
  try { const r = await fetch('/api/epic'); if (!r.ok) return; st.epic = await r.json(); } catch { return; }
  renderEpic();
}
async function renderEpic() {
  const d = st.epic;
  if (!d) return;
  const now = Date.now() / 1000;
  const all = [...(d.now ?? []), ...(d.next ?? [])].filter((x) => x && typeof x.t === 'string' && x.s > 0 && x.e > x.s);
  const cur = all.filter((x) => x.s <= now && now < x.e);
  const later = all.filter((x) => x.s > now).sort((a, b) => a.s - b.s);
  const nxt = later.filter((x) => x.s === later[0]?.s);
  let el = $('#epic');
  if (!cur.length && !nxt.length) { if (el) el.hidden = true; return; }
  if (!el) { el = document.createElement('aside'); el.id = 'epic'; el.className = 'epic'; el.setAttribute('aria-label', t('epic.label')); $('#cbar').before(el); }
  // Steam にもあるゲームは、遊んだ人の声（一言）とタグを借りる（無ければ Epic の紹介）
  const gd = await getGdetail();
  const LK = LANG === 'en' ? 'en' : LANG.startsWith('zh') ? 'zh' : 'ja';
  const at = (s) => date(s * 1000, LANG, { month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const nm = (x) => (x.my ? t('epic.mystery') : esc(x.t));
  const href = (x) => (x.p && !x.my ? EPIC_P + esc(x.p) : EPIC_FREE);
  const itemOf = (id) => (st.data?.items ?? []).find((it) => appidOf(it.c) === id);
  const steam = (x) => {
    if (!x.sa) return '';
    const tr = itemOf(x.sa)?.t;
    const txt = tr && 'SABC'.includes(tr) ? t('epic.steam_tier', { t: tr }) : t('epic.steam');
    return `<a class="es" href="${STEAM_APP(Number(x.sa))}" target="_blank" rel="noopener">${txt}</a>`;
  };
  // 紹介：Steam の一言（画面の言語）→ Epic の紹介（日本語。英語の画面では日本語の文は出さない）
  const blurb = (x) => {
    const w = x.sa ? gd?.w?.[x.sa] : null;
    const word = w && !w.x ? w[LK] : '';
    if (word) return word;
    const sd = x.st?.[LK]?.d ?? (LK === 'ja' ? '' : x.st?.en?.d);
    if (typeof sd === 'string' && sd) return sd;
    const dd = typeof x.d === 'string' ? x.d : '';
    return LANG === 'en' && /[\u3040-\u30ff\u4e00-\u9fff]/.test(dd) ? '' : dd;
  };
  // 画像：Epic の横長のキービジュアル → Steam の一覧にあればその表紙
  const imgOf = (x) => (typeof x.img === 'string' && /^https:\/\/[a-z0-9.-]+\.(epicgames|unrealengine)\.com\//.test(x.img) ? x.img : itemOf(x.sa)?.c?.img || '');
  const tagsOfEpic = (x) => {
    const it = x.sa ? itemOf(x.sa) : null;
    if (it) return tagsOf(it.c);
    const g = x.st?.[LK]?.g ?? x.st?.en?.g;
    return Array.isArray(g) ? g.filter((n) => typeof n === 'string').slice(0, 3).map((n) => [n, n]) : [];
  };
  const devOf = (x) => (typeof x.st?.dev === 'string' && x.st.dev) || x.dev || '';
  const banner = (x) => {
    const img = x.my ? '' : imgOf(x);
    const text = x.my ? t('epic.mystery_now') : blurb(x);
    const tags = x.my ? [] : tagsOfEpic(x);
    const go = esc(t('epic.go', { name: x.my ? t('epic.mystery') : x.t }));
    return `<div class="eb${img ? '' : ' noimg'}">`
      + (img ? `<a class="ei" href="${href(x)}" target="_blank" rel="noopener" tabindex="-1" aria-hidden="true"><img src="${esc(img)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></a>` : '')
      + `<div class="ex"><a class="et" href="${href(x)}" target="_blank" rel="noopener" aria-label="${go}">${nm(x)}</a>`
      + (text ? `<p class="ed">${esc(text)}</p>` : '')
      + (tags.length ? `<p class="gt">${tags.map(([, n]) => `<span>${esc(n)}</span>`).join('')}</p>` : '')
      + `<p class="em"><span class="eu">${t('epic.until', { at: at(x.e) })}</span>${devOf(x) ? `<span class="edv">${esc(t('game.dev', { dev: devOf(x) }))}</span>` : ''}${steam(x)}</p>`
      + `<a class="eg" href="${href(x)}" target="_blank" rel="noopener">${esc(t('epic.get'))}</a></div></div>`;
  };
  // スマホ（幅 560px 以下）では、最初は 1 行の帯（小さな画像・名前・期限）に畳み、「詳しく」で開く（ランキングを最初の画面に入れるため）。PC は CSS で畳まない
  el.classList.toggle('fold', cur.length > 0 && !st.epicOpen);
  if (!el.dataset.tg) { el.dataset.tg = '1'; el.addEventListener('click', (e) => { if (!e.target.closest('.etg')) return; st.epicOpen = !st.epicOpen; renderEpic().then(() => el.querySelector('.etg')?.focus()); }); }
  const tg = cur.length ? `<button type="button" class="etg" aria-expanded="${!!st.epicOpen}">${esc(t(st.epicOpen ? 'epic.close' : 'epic.open'))}</button>` : '';
  el.innerHTML = `<p class="eh"><b>${cur.length ? t('epic.title') : t('epic.soon')}</b>${tg}</p>`
    + (cur.length ? `<div class="ebs">${cur.map(banner).join('')}</div>` : '')
    + (nxt.length ? `<p class="en">${t('epic.next', { at: at(nxt[0].s), names: nxt.map((x) => (x.p && !x.my ? `<a href="${href(x)}" target="_blank" rel="noopener">${nm(x)}</a>` : nm(x))).join(t('dtl.sep')) })}</p>` : '');
  el.hidden = false;
}
// 商品の訳（/api/i18n。日本語では読まない）。1 回だけ読んで使い回す。読めなければ訳なし（商品名は日本語のまま）
let i18nP = null;
function getI18n() {
  if (LANG === DEFAULT_LOCALE) return Promise.resolve(null);
  i18nP ??= fetch(`/api/i18n?lang=${encodeURIComponent(LANG)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return i18nP;
}
// 一覧のデータの言葉（日本語の欄）を、並べて持っている言語に依らないコードから訳して置き換える（日本語では何もしない）。
// 置き換えるので、絞り込み（FIXED）・HOT・REC_SHORT は今の言語のカタログの言葉と比べればよい。訳せない欄は日本語のまま
function localize(d, tr) {
  if (LANG === DEFAULT_LOCALE || !d) return d;
  const code = (prefix, x) => {
    if (x == null) return undefined;
    const [k, p] = Array.isArray(x) ? x : [x, {}];
    return tx(`${prefix}.${k}`, p);
  };
  const saleName = (s) => { if (s?.name) s.name = tx(`sale.n.${s.name}`) ?? s.name; };
  saleName(d.sale);
  if (d.site?.sale !== d.sale) saleName(d.site?.sale);
  const items = tr?.items ?? {};
  for (const it of d.items ?? []) {
    const c = it.c;
    it.why = code('reason', it.wc) ?? it.why;
    it.w = code('short', it.wsc) ?? (it.wc ? it.why : it.w);
    // ゲーム版の理由（コードは付かないので、日本語の言葉からキーを逆引き）。訳せなければ日本語のまま
    if (GAME) { const kw = keyOfJa('game.r', it.why), ks = keyOfJa('game.r', it.w); if (kw) it.why = t(kw); if (ks) it.w = t(ks); }
    c.tr = code('trend', c.tc) ?? c.tr;
    c.rec = code('rec', c.rcd) ?? c.rec;
    // 順位：楽天の大ジャンルが分からない物は出さない（ジャンル名が日本語のため）
    c.rk = c.rk2 ? t('rank', { genre: tx(`genre.${c.rk2[0]}`) ?? '', rank: num(c.rk2[1], LANG) }) : '';
    if (c.y1t && Array.isArray(c.y1)) c.y1t = t('long.y1', { price: yen(c.y1[0]), month: date(Date.UTC(Math.floor(c.y1[1] / 10000), Math.floor(c.y1[1] / 100) % 100 - 1, 15), LANG, { month: 'short' }) });
    if (c.ylt) c.ylt = t('long.y1low');
    // 名前・タグ・説明・仕様：訳があれば差し替え、ショップでの名前（日本語）を下に出す。訳が無ければ名前は日本語のまま、ほかは出さない
    const x = items[c.id];
    if (x?.n) {
      c.on = c.on || c.n;
      it.ai = { ...(it.ai ?? {}), name: x.n, tags: x.t ?? [], desc: x.d ?? '', specs: x.s ?? [] };
    } else if (it.ai) it.ai = { ...it.ai, tags: [], desc: '', specs: [] };
    c.desc = '';
  }
  return d;
}
// 答え合わせ（アーカイブ中だけ）。読めなければ出さない
async function loadRecap() {
  try {
    const res = await fetch(PAST ? `/api/recap?sale=${PAST}` : '/api/recap');
    if (!res.ok) return;
    st.recap = await res.json();
  } catch { return; }
  if (showingFinal()) { renderHead(); render(); }
}
// 過去のセールの一覧（買いアリだけ）。読めなければ出さない
async function loadPast() {
  if (GAME) return;
  try {
    const res = await fetch('/api/sales');
    if (!res.ok) return;
    st.past = (await res.json()).items ?? [];
  } catch { return; }
  renderPast();
}
// 過去のセールの答え合わせへの入口：待機中・アーカイブ中・過去のセールを見ているとき。いま出しているセールは除く
function renderPast() {
  const el = $('#past');
  if (!el) return;
  const d = st.base;
  const m = d ? modeOf(d) : null;
  const cur = saleOf(d ?? {})?.id;
  const its = (st.past ?? []).filter((s) => s.id !== cur);
  if (GAME || !d || m === 'active' || !its.length) { el.hidden = true; return; }
  el.hidden = false;
  el.setAttribute('aria-label', t('past.title'));
  el.innerHTML = `<span class="pl">${t('past.title')}</span>` + its.slice(0, 4).map((s) =>
    `<a class="chip ps" href="/?sale=${encodeURIComponent(s.id)}">${t('past.item', { sale: esc(s.name), date: esc(mdOf(s.end * 1000)) })}</a>`).join('');
}
async function load() {
  try {
    st.base = await getTiers(false);
    st.data = st.base;
    if (PAST) st.view = 'final';
    if (hasFinal()) {
      loadRecap();
      if (st.view === 'live' && !PAST) { st.live = await getTiers(true); st.data = st.live; }
    } else st.view = 'final';
  } catch {
    $('#main').innerHTML = `<p class="empty">${t('site.load_error')}</p>`;
    return;
  }
  renderHead();
  loadPast();
  loadEpic();
  $('#main').classList.add('fresh');
  render();
  setTimeout(() => $('#main').classList.remove('fresh'), 800);
}
renderHead();
load();
setInterval(() => { renderHead(); renderEpic(); }, 30000);
setInterval(tick, 1000);
