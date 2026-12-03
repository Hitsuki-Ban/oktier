// CI 用：wrangler.toml の D1 / KV の ID と SITE_URL を、GitHub の Variables の値に置き換える。
import { readFileSync, writeFileSync } from 'node:fs';

const { D1_ID = '', KV_ID = '', SITE = '' } = process.env;
if (!/^[0-9a-f-]{32,36}$/i.test(D1_ID)) throw new Error('D1_DATABASE_ID の形式が違います');
if (!/^[0-9a-f]{32}$/i.test(KV_ID)) throw new Error('KV_NAMESPACE_ID の形式が違います');
let toml = readFileSync('wrangler.toml', 'utf8')
  .replace('__D1_DATABASE_ID__', D1_ID)
  .replace('__KV_NAMESPACE_ID__', KV_ID);
if (SITE) {
  if (!/^https:\/\/[a-z0-9.-]+(\/)?$/i.test(SITE)) throw new Error('SITE_URL の形式が違います');
  toml = toml.replace(/^SITE_URL = ".*"$/m, `SITE_URL = "${SITE.replace(/\/$/, '')}"`);
}
writeFileSync('wrangler.toml', toml);
console.log('wrangler.toml を更新しました');
