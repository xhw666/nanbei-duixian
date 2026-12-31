// 把样式 + 全部前端脚本打进一个 standalone.html，公网隧道下只需 1 个页面请求即可开玩。
// 用法：npm run build；构建后可用 http://localhost:4173/play 预览。
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const publicDir = path.join(root, 'public');

const result = await build({
  entryPoints: [path.join(publicDir, 'js/app.js')],
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  minify: true,
  write: false,
  charset: 'utf8',
  legalComments: 'none',
  logLevel: 'warning',
});
const js = result.outputFiles[0].text;
const css = await fs.readFile(path.join(publicDir, 'css/styles.css'), 'utf8');
const faviconSvg = await fs.readFile(path.join(publicDir, 'favicon.svg'), 'utf8');
let html = await fs.readFile(path.join(publicDir, 'index.html'), 'utf8');

const faviconData = `data:image/svg+xml,${encodeURIComponent(faviconSvg)}`;

html = html
  .replace(
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />',
    `<link rel="icon" href="${faviconData}" type="image/svg+xml" />`,
  )
  .replace(
    '<link rel="stylesheet" href="/css/styles.css" />',
    `<style>\n${css.replace(/<\/style/gi, '<\\/style')}\n</style>`,
  )
  .replace(
    '<script type="module" src="/js/app.js"></script>',
    `<script>\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>`,
  );

if (html.includes('/css/styles.css') || html.includes('/js/app.js')) {
  throw new Error('inline 替换失败：请检查 index.html 里的资源标签是否被改动');
}

await fs.writeFile(path.join(publicDir, 'standalone.html'), html, 'utf8');
console.log(
  `standalone.html 已生成：${(Buffer.byteLength(html) / 1024).toFixed(1)} KB（JS ${(Buffer.byteLength(js) / 1024).toFixed(1)} KB，CSS ${(Buffer.byteLength(css) / 1024).toFixed(1)} KB）`,
);
