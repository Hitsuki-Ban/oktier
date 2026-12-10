// public/i18n.js と public/manifest.webmanifest を、src/i18n のカタログから作る。
//   npx tsx scripts/build-i18n.ts        書き出す
// test/i18n-ui.test.ts が、置いてあるファイルがここで作る物と同じかを確かめる（直し忘れで落ちる）
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
import { buildSync } from 'esbuild';
import { UI_JA } from '../src/i18n/ui';
import { JA } from '../src/i18n/ja';
import { EN, ZH } from '../src/i18n/words';
import { UI_EN, UI_ZH } from '../src/i18n/ui-langs';

/** 画面で使う言葉：画面のカタログと、tiers の値動き・記録・長期の価格・順位（app.js がデータの言葉と比べる・作り直す）。
 *  英語・中国語は、データの言葉（理由・種類・ジャンルなど）も全部持つ（tiers は日本語なので、画面で訳す） */
export function frontCatalog(locale = 'ja'): Record<string, string> {
  if (locale === 'en') return { ...UI_EN, ...EN };
  if (locale === 'zh-Hans') return { ...UI_ZH, ...ZH };
  const pick = Object.fromEntries(Object.entries(JA).filter(([k]) => /^(trend|rec|long)\.|^rank$/.test(k)));
  return { ...UI_JA, ...pick };
}

export function i18nJs(): string {
  const r = buildSync({
    entryPoints: [join(ROOT, 'src/i18n/front.ts')],
    bundle: true, format: 'esm', target: 'es2020', write: false, legalComments: 'none', charset: 'utf8',
    define: { __CATALOGS__: JSON.stringify({ ja: frontCatalog('ja'), en: frontCatalog('en'), 'zh-Hans': frontCatalog('zh-Hans') }) }
  });
  return `// 自動生成（scripts/build-i18n.ts。元は src/i18n）。手で直さない\n${r.outputFiles[0].text}`;
}

export function manifest(): string {
  const m = {
    name: '買いアリRANKING',
    short_name: UI_JA['site.short'],
    description: UI_JA['site.desc'],
    lang: 'ja',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#F5F2EA',
    theme_color: '#F5F2EA',
    icons: [
      { src: '/brand/favicon-32.svg', type: 'image/svg+xml', sizes: 'any' },
      { src: '/brand/icon-192.png', type: 'image/png', sizes: '192x192' },
      { src: '/brand/icon-512.png', type: 'image/png', sizes: '512x512' },
      { src: '/brand/icon-maskable-512.png', type: 'image/png', sizes: '512x512', purpose: 'maskable' }
    ]
  };
  // 今の manifest と同じ形（上の段は 1 行ずつ、icons は 1 件 1 行）
  const top = Object.entries(m).filter(([k]) => k !== 'icons').map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
  const icons = m.icons.map((i) => `    ${JSON.stringify(i).replace(/,"/g, ', "').replace(/":/g, '": ').replace(/^\{/, '{ ').replace(/\}$/, ' }')}`);
  return `{\n${top.join('\n')}\n  "icons": [\n${icons.join(',\n')}\n  ]\n}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(join(ROOT, 'public/i18n.js'), i18nJs());
  writeFileSync(join(ROOT, 'public/manifest.webmanifest'), manifest());
  console.log('public/i18n.js・public/manifest.webmanifest を書きました');
}
