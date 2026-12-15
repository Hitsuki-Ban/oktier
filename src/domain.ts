// どのドメインで動かすかを決める唯一の場所。
// 姉妹ツール（ゲームセールなど）は、src/domains/<名前>/ に Domain を実装し、ここで返すものを替える。
import { createShoppingDomain } from './domains/shopping';
import { createSteamDomain } from './domains/steam';
import type { Domain } from './engine/types';
import { scoringConfig, type ScoringConfig } from './engine/scoring';
import type { Env } from './env';
import { num } from './env';

/** ゲーム版：レビューの付き方を確かめた結果（appid → [気になる点の数, 日]）を crawl_state の 1 行に置く（巡回 1 回で 1 行だけ書く） */
function steamTrustStore(env: Env) {
  return {
    load: async () => JSON.parse((await env.DB.prepare("SELECT value FROM crawl_state WHERE key = 'steam_trust'").first<{ value: string }>())?.value ?? '{}'),
    save: async (m: Record<string, number[]>) => { await env.DB.prepare("INSERT INTO crawl_state (key, value) VALUES ('steam_trust', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(JSON.stringify(m)).run(); },
    // 確かめる順：いま一覧に出ている品の Tier（S が先）。読めなければ順なし（日付の古い順だけ）
    rank: async () => {
      const out = new Map<string, number>();
      const order: Record<string, number> = { S: 0, A: 1, B: 2, T: 3, C: 4 };
      try {
        const raw = await env.KV.get('tiers');
        for (const it of (raw ? (JSON.parse(raw) as { items?: { t: string; c: { key?: string } }[] }).items ?? [] : [])) {
          const id = it.c.key?.match(/^steam:(\d+)$/)?.[1];
          const r = order[it.t] ?? 9;
          if (id && r < (out.get(id) ?? 99)) out.set(id, r);
        }
      } catch { /* 順なし */ }
      return out;
    }
  };
}

export function domainFrom(env: Env): Domain {
  // ゲーム版（wrangler の [env.games]・crawl-games.yml）：Steam だけ。AI 補足なし
  if (env.DOMAIN === 'steam') return createSteamDomain({ maxGames: num(env.STEAM_MAX_GAMES, 3000), minReviews: num(env.STEAM_MIN_REVIEWS, 100), gapMs: num(env.STEAM_GAP_MS, 1500), trustStore: steamTrustStore(env), trustPerRun: num(env.STEAM_TRUST_PER_RUN, 40), log: (s) => console.log(s) });
  return createShoppingDomain({
    rakutenAppId: env.RAKUTEN_APP_ID,
    rakutenAccessKey: env.RAKUTEN_ACCESS_KEY,
    yahooClientId: env.YAHOO_CLIENT_ID,
    keepaApiKey: env.KEEPA_API_KEY,
    keepaTokens: {
      get: async () => (await env.DB.prepare("SELECT value FROM crawl_state WHERE key = 'keepa_tokens'").first<{ value: string }>())?.value ?? null,
      set: async (v) => { await env.DB.prepare("INSERT INTO crawl_state (key, value) VALUES ('keepa_tokens', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(v).run(); }
    },
    keepaMisses: {
      checkedAt: async (jan) => (await env.DB.prepare('SELECT checked_at FROM keepa_miss WHERE jan = ?').bind(jan).first<{ checked_at: number }>())?.checked_at ?? null,
      add: async (jan, at) => { await env.DB.prepare('INSERT OR REPLACE INTO keepa_miss (jan, checked_at) VALUES (?, ?)').bind(jan, at).run(); }
    },
    keepaMissDays: num(env.KEEPA_MISS_DAYS, 7),
    keepaRating: env.KEEPA_RATING === '1',
    wordsPerGenre: num(env.DISCOVER_WORDS_PER_GENRE, 2),
    yahooMaxCalls: Number(env.YAHOO_CALLS_PER_RUN) || undefined,
    keepaReserve: num(env.KEEPA_RESERVE, 5),
    keepaUrl: env.KEEPA_URL,
    rakutenSearchUrl: env.RAKUTEN_SEARCH_URL,
    rakutenRankingUrl: env.RAKUTEN_RANKING_URL,
    yahooSearchUrl: env.YAHOO_SEARCH_URL,
    siteUrl: env.SITE_URL,
    shippingEstimate: num(env.SHIPPING_ESTIMATE, 660)
  });
}

export const scoringOf = (d: Domain): ScoringConfig => scoringConfig(d.scoring);
