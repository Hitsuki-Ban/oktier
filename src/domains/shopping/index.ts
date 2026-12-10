// 通販ドメイン（日本の通販：楽天市場・Yahoo!ショッピング・Amazon〔Keepa〕）。
// エンジンの Domain を実装する。Cloudflare の Env には依存せず、設定値だけを受け取る。
import { SkipError, sleep } from '../../lib/http';
import type { Candidate, Collected, Domain } from '../../engine/types';
import { isFashion } from '../../engine/scoring';
import { KeepaAdapter, type MissStore, type TokenStore } from './adapters/keepa';
import { RakutenAdapter } from './adapters/rakuten';
import type { Offer, ShopAdapter } from './adapters/types';
import { YahooAdapter } from './adapters/yahoo';
import { GENRES, wordsFor } from './genres';
import { aggregate, cleanTitle, pickJan } from './match';
import { saleName } from './saleNames';
import { classify } from './kind';
import { usage } from './usage';

export interface ShoppingConfig {
  rakutenAppId?: string;
  rakutenAccessKey?: string;
  yahooClientId?: string;
  keepaApiKey?: string;
  /** Keepa のトークン残りを覚える場所（無ければ毎回呼ぶ） */
  keepaTokens?: TokenStore;
  /** これより残りが少なければ Keepa を呼ばない */
  keepaReserve?: number;
  /** Amazon に無かった JAN を覚える場所 */
  keepaMisses?: MissStore;
  /** Amazon に無かった JAN を何日呼ばないか */
  keepaMissDays?: number;
  /** Keepa でレビュー数（rating=1）も取る */
  keepaRating?: boolean;
  /** 1 回の巡回で Yahoo! を呼ぶ上限（無ければ上限なし） */
  yahooMaxCalls?: number;
  /** 楽天なしの探索で、1 ジャンル 1 回に使う検索語の数 */
  wordsPerGenre?: number;
  /** ローカルの偽 API 用（普段は未設定） */
  keepaUrl?: string;
  rakutenSearchUrl: string;
  rakutenRankingUrl: string;
  yahooSearchUrl: string;
  siteUrl: string;
  shippingEstimate: number;
}

const search = {
  amazon: (q: string) => 'https://www.amazon.co.jp/s?k=' + encodeURIComponent(q),
  yodobashi: (q: string) => 'https://www.yodobashi.com/?word=' + encodeURIComponent(q)
};

export function createShoppingDomain(c: ShoppingConfig): Domain {
  const rakuten = c.rakutenAppId && c.rakutenAccessKey
    ? new RakutenAdapter({ appId: c.rakutenAppId, accessKey: c.rakutenAccessKey, searchUrl: c.rakutenSearchUrl, rankingUrl: c.rakutenRankingUrl, siteUrl: c.siteUrl, shippingEstimate: c.shippingEstimate })
    : undefined;
  const yahoo = c.yahooClientId ? new YahooAdapter({ clientId: c.yahooClientId, searchUrl: c.yahooSearchUrl, shippingEstimate: c.shippingEstimate }) : undefined;
  const keepa = c.keepaApiKey ? new KeepaAdapter(c.keepaApiKey, c.keepaTokens, c.keepaReserve, c.keepaUrl || undefined, c.keepaMisses, c.keepaMissDays) : undefined;
  if (keepa && c.keepaRating) keepa.withRating = true;
  if (c.yahooMaxCalls) usage.yahoo.max = c.yahooMaxCalls;
  const shops = [yahoo, rakuten, keepa].filter((a): a is NonNullable<typeof a> => !!a) as ShopAdapter[];

  return {
    id: 'shopping',
    genres: GENRES,
    // 楽天のキーが無ければ Yahoo! だけで探す（JAN の解決には Yahoo! が要る）
    canDiscover: !!yahoo,
    canCollect: shops.length > 0,

    async discover(genreId, visit) {
      if (rakuten) {
        const items = await rakuten.ranking(genreId);
        return items.map((i) => ({ code: i.itemCode, title: i.title, price: i.offer.price, genreId, rank: i.rank }));
      }
      if (!yahoo) return [];
      // そのジャンルを回るたびに次の言葉へ進む（総合は楽天ランキングでしか探せないので空）
      const words = wordsFor(genreId, visit ?? Math.floor(Date.now() / 10_800_000), c.wordsPerGenre ?? 2);
      const seen = new Set<string>();
      const norm = (s: string) => s.normalize('NFKC').toLowerCase();
      const out: Candidate[] = [];
      for (const word of words) {
        const hits = await yahoo.popular(word, 50);
        // レビュー順だと、言葉を詰め込んだ別ジャンルの商品が混ざるので、商品名に検索語が入っている物だけ残す
        const tokens = norm(word).split(/\s+/).filter(Boolean);
        for (const h of hits) {
          if (!h.jan || seen.has(h.jan) || !tokens.every((t) => norm(h.title).includes(t))) continue;
          seen.add(h.jan);
          out.push({ code: 'jan:' + h.jan, title: h.title, price: h.price, genreId });
        }
      }
      return out;
    },

    // 楽天の商品には JAN が無いので、Yahoo! で名前を検索して JAN を選ぶ
    async resolve(cand) {
      // Yahoo! から見つけた候補は最初から JAN が分かっている
      if (cand.code.startsWith('jan:')) return { key: cand.code.slice(4), title: cleanTitle(cand.title).slice(0, 120) };
      if (!yahoo) return undefined;
      const hits = await yahoo.search(cleanTitle(cand.title).slice(0, 60), 20);
      const jan = pickJan(cand.title, cand.price, hits);
      await sleep(1000); // 直後の価格取得で Yahoo! を連続して叩かないよう 1 秒あける
      return jan ? { key: jan, title: cleanTitle(cand.title).slice(0, 120) } : undefined;
    },

    // 目玉枠：Keepa Deals（Amazon で 1 日に 20% 以上下がった物）→ ASIN から JAN を引いて、普通の候補にする。
    // 1 ページ目はほとんど取り込み済みになるので、知らない ASIN が limit 件たまるまで pages ページまで進む。
    // 使うトークンは tokens まで：ページ 5、ASIN→JAN 1、そのあとの価格取得 約 1（rating=1 なら最大 2）
    deals: keepa && yahoo ? async (limit, known, opts = {}) => {
      const pages = opts.pages ?? 1, tokens = opts.tokens ?? Infinity, perItem = opts.perItem ?? 2;
      const t0 = usage.keepa.consumed;
      const spent = () => usage.keepa.consumed - t0;
      const pick: string[] = [];
      for (let p = 0; p < pages && pick.length < limit && spent() + 5 + perItem <= tokens; p++) {
        const list = await keepa.deals(p);
        const skip = await known(list.map((d) => 'asin:' + d.asin));
        for (const d of list) if (pick.length < limit && !skip.has('asin:' + d.asin) && !pick.includes(d.asin)) pick.push(d.asin);
        if (list.length < 150) break;
      }
      pick.splice(Math.max(0, Math.floor((tokens - spent()) / perItem)));
      const found = await keepa.byAsin(pick);
      // 服・靴のサイズ・色違い：同じ親は 1 回に 1 つだけ、もう追っている親（parent:親ASIN）は取り込まない（価格の取得と D1 の書き込みを減らす）。
      // 服・靴以外（容量違いなど）は別の品なので、そのまま
      const famOf = (f: { parent?: string; title: string }) => (f.parent && isFashion(null, null, f.title, null) ? f.parent : undefined);
      const parents = [...new Set(found.map(famOf).filter((x): x is string => !!x))];
      const had = parents.length ? await known(parents.map((x) => 'parent:' + x)) : new Set<string>();
      const seenP = new Set<string>();
      const keep = found.filter((f) => {
        const fp = famOf(f);
        if (!fp) return true;
        if (had.has('parent:' + fp) || seenP.has(fp)) return false;
        seenP.add(fp);
        return true;
      });
      return {
        cands: keep.map((f) => ({ code: 'jan:' + f.jan, title: f.title, price: 0, genreId: 'deals' })),
        checked: pick.map((a) => 'asin:' + a)
      };
    } : undefined,

    usage: () => ({ ...usage, yahoo: { ...usage.yahoo, max: Number.isFinite(usage.yahoo.max) ? usage.yahoo.max : null } }),

    /** 確かめる用：JAN の出品をまとめずにそのまま返す */
    async offers(jan: string): Promise<Offer[]> {
      const settled = await Promise.allSettled(shops.map((a) => a.offersByJan(jan)));
      return settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
    },

    async collect(jan, opts = {}): Promise<Collected> {
      // Yahoo! が止まっている回は、Amazon だけの値で上書きしないよう取得ごと飛ばす（Keepa のトークンも使わない）
      if (yahoo && (usage.yahoo.stopped || usage.yahoo.calls >= usage.yahoo.max)) throw new SkipError('Yahoo! が止まっているので価格の取得を飛ばす');
      const settled = await Promise.allSettled(shops.map((a) => a.offersByJan(jan, opts)));
      const offers: Offer[] = [];
      const failed: string[] = [];
      settled.forEach((r, i) => (r.status === 'fulfilled'
        ? offers.push(...r.value)
        : failed.push(`${shops[i].name}（${r.reason instanceof Error ? r.reason.message : String(r.reason)}）`)));
      if (failed.length && !offers.length) throw new Error(`${failed.join('・')} の取得に失敗`);
      const col = aggregate(offers);
      const q = col.title ? cleanTitle(col.title).slice(0, 60) : jan;
      col.links = [
        ...(col.sellers.some((s) => s.seller === 'a') ? [] : [{ label: 'Amazon', url: search.amazon(q) }]),
        { label: 'ヨドバシ', url: search.yodobashi(q) }
      ];
      return col;
    },

    saleName,
    classify,
  };
}

