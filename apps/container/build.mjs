// Konteyner EMS konsolu — tek dosya statik build (esbuild).
// Kaynak ağacı referans EMS konsolundan taşındı (KONTEYNER-EMS-UI-MIMARISI K1/A3).
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { gzipSync } from 'zlib';

/** Statik dosyayı yazar + nginx `gzip_static` için `.gz` kopyasını üretir. */
const writeStatic = (path, content) => {
  writeFileSync(path, content);
  writeFileSync(`${path}.gz`, gzipSync(content, { level: 9 }));
};

const r = await build({ entryPoints: ['demo/ems-app.js'], bundle: true, write: false, format: 'iife', minify: !process.env.NO_MIN, target: 'es2020', logLevel: 'error' });
const logo = k => 'data:image/png;base64,' + readFileSync(`demo/logo-${k.toLowerCase()}.png`).toString('base64');
const css = (readFileSync('src/mimic.css', 'utf8') + '\n' + readFileSync('demo/app.css', 'utf8')).replace(/LOGO_(LIGHT|DARK)/g, (_, k) => logo(k));
const html = readFileSync('demo/ems.html', 'utf8')
  .replace('<!--CSS-->', () => `<style>\n${css}\n</style>`)
  .replace('<!--JS-->', () => `<script>\n${r.outputFiles[0].text}\n</script>`);   // function form: no $-pattern expansion
mkdirSync('dist', { recursive: true });
writeStatic('dist/index.html', html);
writeStatic('dist/ems.html', html);
console.log('ok', (html.length / 1024).toFixed(0), 'KB');
