// どのドメインで動かすかを決める唯一の場所。
// 姉妹ツール（ゲームセールなど）は、src/domains/<名前>/ に Domain を実装し、ここで返すものを替える。
import { createShoppingDomain } from './domains/shopping';
import type { Domain } from './engine/types';
import { scoringConfig, type ScoringConfig } from './engine/scoring';
import type { Env } from './env';
import { num } from './env';

export function domainFrom(env: Env): Domain {
  return createShoppingDomain({
    rakutenAppId: env.RAKUTEN_APP_ID,
    rakutenAccessKey: env.RAKUTEN_ACCESS_KEY,
    yahooClientId: env.YAHOO_CLIENT_ID,
    keepaApiKey: env.KEEPA_API_KEY,
    rakutenSearchUrl: env.RAKUTEN_SEARCH_URL,
    rakutenRankingUrl: env.RAKUTEN_RANKING_URL,
    yahooSearchUrl: env.YAHOO_SEARCH_URL,
    siteUrl: env.SITE_URL,
    shippingEstimate: num(env.SHIPPING_ESTIMATE, 660)
  });
}

export const scoringOf = (d: Domain): ScoringConfig => scoringConfig(d.scoring);
