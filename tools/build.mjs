// src/* -> один самодостаточный dist/index.html
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const r = await build({ entryPoints: ['src/main.js'], bundle: true, minify: true, format: 'iife', target: 'es2022', write: false });
const gz = (f) => gzipSync(readFileSync(f), { level: 9 }).toString('base64');
const font = (s, range) => `@font-face{font-family:"Golos Text Variable";font-weight:400 900;font-display:swap;src:url(data:font/woff2;base64,${readFileSync(`node_modules/@fontsource-variable/golos-text/files/golos-text-${s}-wght-normal.woff2`).toString('base64')}) format("woff2");unicode-range:${range}}`;
const put = { '/*ICON*/': readFileSync('src/icon.svg').toString('base64'), '/*FONTS*/': font('cyrillic', 'U+0301,U+0400-045F,U+0490-0491,U+04B0-04B1,U+2116') + font('latin', 'U+0000-00FF,U+2000-206F,U+2190-2193,U+2212'), '/*JSON*/': gz('src/model.json'), '/*BIN*/': gz('src/model.bin'), '/*JS*/': r.outputFiles[0].text.replaceAll('</script', '<\\/script') };
let html = readFileSync('src/template.html', 'utf8');
for (const [k, v] of Object.entries(put)) html = html.replace(k, () => v);
mkdirSync('dist', { recursive: true });
writeFileSync('dist/index.html', html);
copyFileSync('src/icon-180.png', 'dist/apple-touch-icon.png');
console.log('dist/index.html', (html.length / 1e6).toFixed(2), 'МБ');
