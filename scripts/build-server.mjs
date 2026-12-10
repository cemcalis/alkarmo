// Sunucu sürümü istemci derlemesi: dist-server/ (index.html + karma adlı JS/CSS + kendi sunucusundan yazı tipleri)
// Sayfalardaki "ops" içe aktarımları src/client/remote-ops.js'e yönlendirilir: kayıt yazan işlemler sunucuda çalışır.
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve('.');
const out = path.join(root, 'dist-server');
const assets = path.join(out, 'assets');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(assets, 'fonts'), { recursive: true });

const opsFile = path.join(root, 'src/engine/ops.js');
const remoteOps = path.join(root, 'src/client/remote-ops.js');
const redirectOps = {
  name: 'remote-ops',
  setup(b) {
    b.onResolve({ filter: /engine\/ops\.js$/ }, (args) => {
      const target = path.resolve(args.resolveDir, args.path);
      if (target !== opsFile) return null;
      const from = args.importer;
      const isUi = /[\\/]src[\\/](pages|ui|client)[\\/]|[\\/]src[\\/](routes|main)\.jsx$/.test(from);
      if (!isUi || from === remoteOps || /[\\/]src[\\/]client[\\/]api\.js$/.test(from)) return null;
      return { path: remoteOps };
    });
  },
};

const r = await esbuild.build({
  entryPoints: { app: 'src/client/main.jsx' }, bundle: true, minify: !process.env.DEV, format: 'iife', target: ['es2019'],
  jsx: 'automatic', jsxImportSource: 'preact', write: false, legalComments: 'none', sourcemap: false,
  define: { __PANEL_URL__: '""', __SERVER__: 'true' }, logLevel: 'warning', plugins: [redirectOps],
});
const js = r.outputFiles[0].contents;
const h = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 10);

// Yazı tipleri: Archivo (genişlik + kalınlık değişken) ve belgeler için Noto Sans Arabic — dış bağlantı yok (KVKK)
const fontSrc = [
  ['node_modules/@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2', 'archivo-latin.woff2'],
  ['node_modules/@fontsource-variable/archivo/files/archivo-latin-ext-wdth-normal.woff2', 'archivo-latin-ext.woff2'],
  ['node_modules/@fontsource/noto-sans-arabic/files/noto-sans-arabic-arabic-400-normal.woff2', 'noto-arabic-400.woff2'],
  ['node_modules/@fontsource/noto-sans-arabic/files/noto-sans-arabic-arabic-700-normal.woff2', 'noto-arabic-700.woff2'],
];
const fontUrl = {};
for (const [src, name] of fontSrc) {
  const buf = fs.readFileSync(src);
  const n = name.replace('.woff2', `-${h(buf)}.woff2`);
  fs.writeFileSync(path.join(assets, 'fonts', n), buf);
  fontUrl[name] = `/assets/fonts/${n}`;
}
const LATIN = 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const LATIN_EXT = 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';
const fontCss = `
@font-face{font-family:'Archivo';font-style:normal;font-display:swap;font-weight:100 900;font-stretch:62% 125%;src:url(${fontUrl['archivo-latin-ext.woff2']}) format('woff2');unicode-range:${LATIN_EXT}}
@font-face{font-family:'Archivo';font-style:normal;font-display:swap;font-weight:100 900;font-stretch:62% 125%;src:url(${fontUrl['archivo-latin.woff2']}) format('woff2');unicode-range:${LATIN}}
@font-face{font-family:'Noto Sans Arabic';font-style:normal;font-display:swap;font-weight:400;src:url(${fontUrl['noto-arabic-400.woff2']}) format('woff2')}
@font-face{font-family:'Noto Sans Arabic';font-style:normal;font-display:swap;font-weight:700;src:url(${fontUrl['noto-arabic-700.woff2']}) format('woff2')}
`;
const css = Buffer.from(fontCss + fs.readFileSync('src/styles.css', 'utf8'));
const cssName = `app-${h(css)}.css`;
const jsName = `app-${h(js)}.js`;
fs.writeFileSync(path.join(assets, cssName), css);
fs.writeFileSync(path.join(assets, jsName), js);

// Uygulama simgeleri ve ana ekrana ekleme (PWA)
for (const f of fs.readdirSync('public')) fs.copyFileSync(path.join('public', f), path.join(out, f));
const html = `<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#1E3A8A">
<meta name="robots" content="noindex, nofollow">
<title>FTS Travel CRM</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="preload" href="${fontUrl['archivo-latin.woff2']}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/${cssName}">
<script defer src="/assets/${jsName}"></script>
</head>
<body>
<div id="app"><div class="loading-screen"><div class="spinner"></div><span>Panel açılıyor…</span></div></div>
<noscript>Bu panel için tarayıcıda JavaScript açık olmalı.</noscript>
</body>
</html>
`;
fs.writeFileSync(path.join(out, 'index.html'), html);
fs.writeFileSync(path.join(out, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
console.log('dist-server/', jsName, (js.length / 1024).toFixed(0) + ' KB', cssName, (css.length / 1024).toFixed(0) + ' KB');
