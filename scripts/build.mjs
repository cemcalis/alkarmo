import * as esbuild from 'esbuild';
import fs from 'fs';
const panelUrl = process.env.PANEL_URL || '';
const r = await esbuild.build({
  entryPoints: ['src/main.jsx'], bundle: true, minify: !process.env.DEV, format: 'iife', target: ['es2019'],
  jsx: 'automatic', jsxImportSource: 'preact', write: false, legalComments: 'none',
  define: { __PANEL_URL__: JSON.stringify(panelUrl) }, logLevel: 'warning',
});
const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = fs.readFileSync('src/styles.css', 'utf8');
const html = fs.readFileSync('src/index.html', 'utf8').replace('/*CSS*/', () => css).replace('/*JS*/', () => js);
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/index.html', html);
console.log('dist/index.html', (html.length / 1024).toFixed(0) + ' KB', 'js', (js.length / 1024).toFixed(0) + ' KB');
