import type { Env } from '../env';
import { num } from '../env';
import { KeepaAdapter } from './keepa';
import { RakutenAdapter } from './rakuten';
import type { ShopAdapter } from './types';
import { YahooAdapter } from './yahoo';

export interface Adapters {
  rakuten?: RakutenAdapter;
  yahoo?: YahooAdapter;
  /** JAN で出品を集めるアダプタ全部（キーが入っているものだけ） */
  shops: ShopAdapter[];
}

export function adaptersFrom(env: Env): Adapters {
  const shippingEstimate = num(env.SHIPPING_ESTIMATE, 660);
  const rakuten = env.RAKUTEN_APP_ID && env.RAKUTEN_ACCESS_KEY
    ? new RakutenAdapter({
        appId: env.RAKUTEN_APP_ID,
        accessKey: env.RAKUTEN_ACCESS_KEY,
        searchUrl: env.RAKUTEN_SEARCH_URL,
        rankingUrl: env.RAKUTEN_RANKING_URL,
        siteUrl: env.SITE_URL,
        shippingEstimate
      })
    : undefined;
  const yahoo = env.YAHOO_CLIENT_ID
    ? new YahooAdapter({ clientId: env.YAHOO_CLIENT_ID, searchUrl: env.YAHOO_SEARCH_URL, shippingEstimate })
    : undefined;
  const keepa = env.KEEPA_API_KEY ? new KeepaAdapter(env.KEEPA_API_KEY) : undefined;
  const shops = [yahoo, rakuten, keepa].filter((a): a is NonNullable<typeof a> => !!a);
  return { rakuten, yahoo, shops };
}
