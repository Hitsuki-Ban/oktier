-- 商品の事実情報（ブランド・メーカー・型番・カテゴリ・特徴・説明など、項目ごとに出典つき）。enrich v2 の入力に使う
ALTER TABLE products ADD COLUMN detail TEXT;
