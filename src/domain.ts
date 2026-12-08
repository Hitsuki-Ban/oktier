// どのドメインで動かすかを決める唯一の場所。
// 姉妹ツール（ゲームセールなど）は、src/domains/<名前>/ に Domain を実装し、ここで返すものを替える。
import { createShoppingDomain } from './domains/shopping';
import { createSteamDomain } from './domains/steam';
import type { Domain } from './engine/types';
import { scoringConfig, type ScoringConfig } from './engine/scoring';
import type { Env } from './env';
import { num } from './env';

export function domainFrom(env: Env): Domain {
  // ゲーム版（wrangler の [env.games]・crawl-games.yml）：Steam だけ。AI 補足なし
  if (env.DOMAIN === 'steam') return createSteamDomain({ maxGames: num(env.STEAM_MAX_GAMES, 3000), minReviews: num(env.STEAM_MIN_REVIEWS, 100), gapMs: num(env.STEAM_GAP_MS, 1500), log: (s) => console.log(s) });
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
