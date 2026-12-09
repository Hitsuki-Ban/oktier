-- ゲーム版だけ：products_refresh の索引を外す。
-- 巡回は Actions で本番の行を手元に読んで並べるので、本番 D1 でこの索引は使わない。
-- 取り直しのたびに last_refresh が変わり、索引の書き換えで D1 の書き込み行数が 1 品あたり増えていた
DROP INDEX IF EXISTS products_refresh;
