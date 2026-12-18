// Builds the single-file PMS/EMS console pages from the ES modules.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { gzipSync } from 'zlib';

/** Statik dosyayı yazar + nginx `gzip_static` için `.gz` kopyasını üretir. */
const writeStatic = (path, content) => {
  writeFileSync(path, content);
  writeFileSync(`${path}.gz`, gzipSync(content, { level: 9 }));
};

const r = await build({ entryPoints: ['demo/app.js'], bundle: true, write: false, format: 'iife', minify: true, target: 'es2020', logLevel: 'error' });
const logo = k => 'data:image/png;base64,' + readFileSync(`demo/logo-${k.toLowerCase()}.png`).toString('base64');
const css = (readFileSync('src/mimic.css', 'utf8') + '\n' + readFileSync('demo/app.css', 'utf8')).replace(/LOGO_(LIGHT|DARK)/g, (_, k) => logo(k));
let html = readFileSync('demo/index.html', 'utf8')
  .replace('<!--CSS-->', () => `<style>\n${css}\n</style>`)
  .replace('<!--JS-->', () => `<script>\n${r.outputFiles[0].text}\n</script>`);   // function form: no $-pattern expansion
mkdirSync('dist', { recursive: true });
writeStatic('dist/gdpms-demo.html', html);
writeStatic('dist/index.html', html);
console.log('ok', (html.length / 1024).toFixed(0) + ' KB');

// Register catalogue + default mapping as JSON for the backend Device Service.
const reg = await import('./src/registers/lges-flex-bsc-jf1.js');
const pcs = await import('./src/registers/wattox-mpcs.js');
const map = await import('./src/registers/default-mapping.js');
const hv = await import('./src/registers/hvac-mc90.js');
const ax = await import('./src/registers/aux-devices.js');
const vc = await import('./src/registers/vendor-catalog.js');
writeStatic('dist/registers.json', JSON.stringify({
  bsc: { device: reg.BSC_DEVICE, registers: reg.BSC_REGISTERS, rack: { base: reg.BSC_RACK_BASE, stride: reg.BSC_RACK_STRIDE, registers: reg.BSC_RACK_REGISTERS }, commands: reg.BSC_COMMAND, pollPlan: reg.BSC_POLL_PLAN },
  pcs: { device: pcs.PCS_DEVICE, registers: pcs.PCS_REGISTERS, faultBits: pcs.PCS_FAULT_BITS, pollPlan: pcs.PCS_POLL_PLAN },
  hvac: { device: hv.HVAC_DEVICE, registers: hv.HVAC_REGISTERS, alarms: hv.HVAC_ALARMS, pollPlan: hv.HVAC_POLL_PLAN, powerEstimate: hv.HVAC_POWER },
  aux: { devices: ax.AUX_DEVICES, registers: ax.AUX_REGISTERS },
  mapping: map.DEFAULT_MAPPING, devices: map.defaultDevices(9),
  vendorCatalog: { docs: vc.VENDOR_DOCS, registers: vc.VENDOR_REGISTERS, note: 'every non-reserved register of the vendor documents (GD-EMS/data); the maps above are the PMS poll set' },
}, null, 2));
console.log('registers.json written');

// EMS konteyner konsolu artık apps/container'da derlenir (KONTEYNER-EMS-UI-MIMARISI K1/T-2).
