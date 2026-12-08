// CI 用：環境変数に入っているシークレットだけを `wrangler secret bulk` で Worker に渡す。
// 値は一時ファイル経由で渡し、標準出力やログには出さない。
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const NAMES = ['RAKUTEN_APP_ID', 'RAKUTEN_ACCESS_KEY', 'YAHOO_CLIENT_ID', 'OPENAI_API_KEY', 'KEEPA_API_KEY', 'ADMIN_TOKEN', 'VOTE_SALT'];
const secrets = Object.fromEntries(NAMES.filter((n) => process.env[n]).map((n) => [n, process.env[n]]));
const names = Object.keys(secrets);
if (!names.length) {
  console.log('渡すシークレットがありません');
  process.exit(0);
}
const dir = mkdtempSync(join(tmpdir(), 'oktier-'));
const file = join(dir, 'secrets.json');
try {
  writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
  // 引数はそのまま wrangler に渡す（ゲーム版は --env games）
  execFileSync('npx', ['wrangler', 'secret', 'bulk', file, ...process.argv.slice(2)], { stdio: ['ignore', 'ignore', 'inherit'] });
  console.log(`シークレットを設定しました: ${names.join(', ')}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
