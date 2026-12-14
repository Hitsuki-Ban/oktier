import type { Job } from './jobs';

export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  JOBS: Queue<Job>;
  ASSETS: Fetcher;

  SITE_URL: string;
  RAKUTEN_SEARCH_URL: string;
  RAKUTEN_RANKING_URL: string;
  YAHOO_SEARCH_URL: string;
  OPENAI_MODEL: string;
  /** reasoning_effort（none / low / medium / high / xhigh / max） */
  OPENAI_EFFORT?: string;
  /** 難しい物を作り直すモデル（空なら作り直さない） */
  OPENAI_MODEL_HARD?: string;
  /** 1 日（UTC）のトークン上限（入力＋出力）。OPENAI_MODEL / OPENAI_MODEL_HARD */
  OPENAI_DAILY_BUDGET?: string;
  OPENAI_DAILY_BUDGET_HARD?: string;
  /** OpenAI の枠の予約・確定に使う DB。Actions の巡回で本番 D1（HTTP API）を渡す。無ければ DB */
  AI_BUDGET_DB?: import('./aiBudget').BudgetDb;
  REFRESH_PER_RUN: string;
  /** 優先枠の外の品を取り直す間隔（秒）。既定 6 時間。ゲーム版は検索 1 回で全品の値段が取れるので毎時 */
  REFRESH_REST_AGE?: string;
  /** 毎回優先して取り直す件数（S・アリ付き・A のすぐ下の B・A の上位）。既定 200 */
  PRIORITY_SLOT?: string;
  /** 取り直しのやり方：priority（優先枠・書き込みを減らす）/ legacy（前のやり方）。既定 legacy */
  REFRESH_MODE?: string;
  DISCOVER_GENRES_PER_RUN: string;
  ENRICH_PER_RUN: string;
  SHIPPING_ESTIMATE: string;
  /** 'true' のときだけ Worker の cron・Queue で巡回する（ふだんは GitHub Actions の crawl.yml が巡回する） */
  CRAWL_IN_WORKER?: string;

  // secrets（wrangler secret put / .dev.vars）
  RAKUTEN_APP_ID?: string;
  RAKUTEN_ACCESS_KEY?: string;
  YAHOO_CLIENT_ID?: string;
  OPENAI_API_KEY?: string;
  /** crawl.yml を起動する GitHub の fine-grained トークン（wrangler secret。無ければ起動しない） */
  GH_DISPATCH_TOKEN?: string;
  /** AI 補足を作り直す品の id（「1,2,3」。crawl.yml の入力 reenrich_ids） */
  REENRICH_IDS?: string;
  /** 起動するリポジトリ（既定 Hitsuki-Ban/oktier） */
  GH_REPO?: string;
  KEEPA_API_KEY?: string;
  KEEPA_RESERVE?: string;
  KEEPA_MISS_DAYS?: string;
  /** Keepa でレビュー数（rating=1、1 品 1 トークン増える）も取るか：'1' = すべて、'candidates' = 「十分な履歴」の候補だけ、空 = 取らない */
  KEEPA_RATING?: string;
  DISCOVER_WORDS_PER_GENRE?: string;
  /** 目玉枠（Keepa Deals）で 1 回に取り込む数。0 で止める */
  DEALS_PER_RUN?: string;
  /** 目玉枠で Deals を何ページまで見るか（1 ページ 150 件・5 トークン） */
  DEALS_PAGES?: string;
  /** 目玉枠で 1 回に使う Keepa トークンの上限（ページ・ASIN→JAN・そのあとの価格取得の見込みを含む） */
  DEALS_TOKENS?: string;
  /** 1 回の巡回で Yahoo! を呼ぶ上限 */
  YAHOO_CALLS_PER_RUN?: string;
  JOB_BATCH?: string;
  BUILD_LIMIT?: string;
  /** どのドメインで動かすか（空 = 通販の買いアリ、'steam' = ゲーム版） */
  DOMAIN?: string;
  /** 画面の名前（空 = 買いアリRANKING のまま。ゲーム版は wrangler の [env.games.vars] で 1 か所だけ決める） */
  SITE_NAME?: string;
  /** '1' なら検索エンジンに載せない（全応答に X-Robots-Tag: noindex、robots.txt は Disallow: /） */
  NOINDEX?: string;
  /** ゲーム版：候補にする本数・レビュー数の下限 */
  STEAM_MAX_GAMES?: string;
  STEAM_MIN_REVIEWS?: string;
  /** Steam を続けて呼ぶときの間（ミリ秒） */
  STEAM_GAP_MS?: string;
  /** ゲーム版：1 回の巡回で新しくレビューの付き方を確かめる本数（1 本に Steam を 2 回呼ぶ） */
  STEAM_TRUST_PER_RUN?: string;
  /** セールの終わり（UNIX 秒）。過ぎたら、その前の一覧を終了時点の順位として残し、/api/tiers はそれを返す。空なら使わない */
  /** 前のやり方の「セールの終わり」（UNIX 秒）。入っていればそちらで動く。ふだんは空で、登録したセールの終わりを使う */
  FINAL_AT?: string;
  /** セールが終わってからアーカイブ（終了時点の順位と答え合わせ）を出す日数。既定 14 */
  ARCHIVE_DAYS?: string;
  KEEPA_URL?: string;
  ADMIN_TOKEN?: string;
  VOTE_SALT?: string;
}

export const num = (v: string | undefined, d: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

export const crawlInWorker = (env: Env) => env.CRAWL_IN_WORKER === 'true';
