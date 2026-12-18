/**
 * History & Data (project tab after Faults): register-based trends with selectable resolution, export to Excel / CSV.
 *
 * Product: values come from TimescaleDB – table device_<id>, row name = telemetry name, resolution → view:
 *   raw → the hypertable · 1 min → <table>_1m · 15 min → <table>_15m · 1 h → <table>_1h · 1 day → time_bucket('1 day') over <table>_1h
 * Registers are listed per equipment: the selector, the code search and the suggestions only hold the registers of the selected one.
 * The same register can be shown for any device of that equipment (BSC-A / BSC-B, every BESS group, every HVAC …) side by side.
 */
import { BSC_REGISTERS, BSC_RACK_REGISTERS } from '../src/registers/lges-flex-bsc-jf1.js';
import { PCS_REGISTERS } from '../src/registers/wattox-mpcs.js';
import { HVAC_REGISTERS } from '../src/registers/hvac-mc90.js';
import { EQUIPMENT } from '../src/registers/equipment.js';
import { withCatalog } from '../src/registers/catalog.js';
import { lineage, rowLineage } from '../src/tsdb-lineage.js';
import { fetchSeries, bucketTs } from '../src/adapter/history.js';
import * as RS from '../src/regsrc.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const SKIP = /heartbeat|swVersion|Version|Count$|mcOpenCount|addr$|faultWord|alarmWord|ethTimeout/;
// PMS poll registers first, then every other register of the vendor document (group "Vendor map" – not polled, listed so nothing is missing)
const keep = r => r.prio !== 'command' && (r.doc || !SKIP.test(r.id)) && !/uint128|string/i.test(r.type ?? '');
export const FAMILIES = {
  bsc: { label: 'Battery · BSC level', regs: withCatalog('bsc', BSC_REGISTERS).filter(keep) },
  rack: { label: 'Battery · rack level', regs: withCatalog('rack', BSC_RACK_REGISTERS).filter(r => keep(r) && (r.doc || !/Count/.test(r.name))) },
  pcs: { label: 'PCS', regs: withCatalog('pcs', PCS_REGISTERS).filter(keep) },
  hvac: { label: 'HVAC', regs: withCatalog('hvac', HVAC_REGISTERS).filter(keep) },
  ...EQUIPMENT,
};
/** Equipment selector, in plant order. `pcs` stands for the PCS type of the open station (Wattox map or PE BCI map). */
const SELECTOR = ['bsc', 'pcs', 'mv', 'auxst', 'hvac', 'auxm', 'imd', 'dcsw', 'dcm', 'fss', 'dco', 'cpio'];
const COLS = { bsc: ['A', 'B'], rack: ['A', 'B'], pcs: ['A', 'B'], hvac: ['1', '2', '3', '4', '5', '6', '7', '8'] };
const colsOf = fam => COLS[fam] ?? EQUIPMENT[fam].cols;
const FIRST = { bsc: 'bsc.soc', rack: 'rack.tMax', pcs: 'pcs.p', hvac: 'hvac.returnT' };
/** Families one code search may look in: only the selected equipment (a BSC holds its own and its racks' registers). */
export const searchScope = fam => (fam === 'bsc' || fam === 'rack' ? ['bsc', 'rack'] : [fam]);
export const RANGES = [['1h', 'Last hour', 3600], ['6h', '6 hours', 6 * 3600], ['24h', '24 hours', 86400], ['7d', '7 days', 7 * 86400], ['30d', '30 days', 30 * 86400], ['90d', '90 days', 90 * 86400], ['1y', '1 year', 365 * 86400]];
export const RES = [['raw', 'Raw (5 s)', 5, 'hypertable'], ['1m', '1 minute', 60, '_1m'], ['15m', '15 minutes', 900, '_15m'], ['1h', '1 hour', 3600, '_1h'], ['1d', '1 day', 86400, '_1h → 1 day']];
const MAXPTS = 3000, MAXSER = 12;
const COLORS = ['#2563eb', '#d97706', '#059669', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#a16207'];

/* ── veri: gerçek TimescaleDB sorguları (adapter/history.js) ── */

/* ── minimal .xlsx writer (stored zip, inline strings) ── */
const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const enc = new TextEncoder(), parts = [], cen = []; let off = 0;
  for (const [name, text] of files) {
    const nb = enc.encode(name), db = enc.encode(text), crc = crc32(db), lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint32(14, crc, true); lh.setUint32(18, db.length, true); lh.setUint32(22, db.length, true); lh.setUint16(26, nb.length, true);
    parts.push(new Uint8Array(lh.buffer), nb, db);
    const ch = new DataView(new ArrayBuffer(46)); ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint32(16, crc, true); ch.setUint32(20, db.length, true); ch.setUint32(24, db.length, true); ch.setUint16(28, nb.length, true); ch.setUint32(42, off, true);
    cen.push(new Uint8Array(ch.buffer), nb); off += 30 + nb.length + db.length;
  }
  const cs = cen.reduce((a, b) => a + b.length, 0), end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true); end.setUint32(12, cs, true); end.setUint32(16, off, true);
  return new Blob([...parts, ...cen, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const xe = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function xlsx(rows, sheet = 'History') {
  const col = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const data = rows.map((r, ri) => `<row r="${ri + 1}">${r.map((v, ci) => typeof v === 'number' && Number.isFinite(v) ? `<c r="${col(ci)}${ri + 1}"><v>${v}</v></c>` : `<c r="${col(ci)}${ri + 1}" t="inlineStr"${ri === 0 ? ' s="1"' : ''}><is><t>${xe(v ?? '')}</t></is></c>`).join('')}</row>`).join('');
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${xe(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>'],
    ['xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="20" customWidth="1"/></cols><sheetData>${data}</sheetData></worksheet>`],
  ]);
}
const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); };

/** Code shown / typed for a register: absolute address (BSC dec, PCS / HVAC hex) or rack offset, plus the parameter code when there is one. */
const hex4 = a => '0x' + a.toString(16).toUpperCase().padStart(4, '0');
export const codeOf = (fam, r) => r.code ?? (fam === 'rack' ? `+${r.offset}` : fam === 'bsc' ? String(r.addr) : `${hex4(r.addr)}${r.param ? ' ' + r.param : ''}`);
/** Find a register from a typed code: decimal / hex address, rack offset (+58 or 30228…), parameter code (A26, S06), id or part of the name. */
export function findRegister(q, prefer, allowed = Object.keys(FAMILIES)) {
  const t = String(q ?? '').trim(); if (!t) return null;
  const low = t.toLowerCase(), num = /^0x[0-9a-f]+$/i.test(t) ? parseInt(t, 16) : /^\d+$/.test(t) ? +t : null, off = /^\+\d+$/.test(t) ? +t.slice(1) : null;
  const order = [prefer, ...allowed.filter(k => k !== prefer)];
  const tests = [
    (k, r) => codeOf(k, r).toLowerCase() === low,
    (k, r) => off != null && k === 'rack' && r.offset === off,
    // decimal → BSC / DC meter addresses first, 0x… → PCS / HVAC first (both maps share small numbers, e.g. 19 / 0x13)
    (k, r) => num != null && k !== 'rack' && r.addr === num && (/^0x/i.test(t) ? k === 'pcs' || k === 'hvac' : k !== 'pcs' && k !== 'hvac'),
    (k, r) => num != null && k !== 'rack' && r.addr === num,
    (k, r) => num != null && k === 'rack' && num >= 30170 && (num - 30170) % 150 === r.offset,
    (k, r) => r.param && r.param.toLowerCase() === low.split(/\s+/).pop(),
    (k, r) => r.id.toLowerCase() === low || codeOf(k, r).toLowerCase() === low,
    (k, r) => low.length > 2 && r.name.toLowerCase().includes(low),
  ];
  for (const test of tests) for (const k of order) { const r = FAMILIES[k].regs.find(x => test(k, x)); if (r) return { fam: k, reg: r, rack: k === 'rack' && num >= 30170 ? Math.floor((num - 30170) / 150) % 8 + 1 : null }; }
  return null;
}

/**
 * opts (PMS defaults; the EMS console passes its own):
 *   types     equipment offered in the selector (keys of SELECTOR; rack comes with bsc)
 *   pcsFam    → 'pe' | 'pcs': register map of the PCS of the open station      mvId  → backend id of its MV switchgear
 *   unitName  n → row label of the device chips          sys  name of the polling system in the texts
 *   devName   (fam, n, x) → series / chip label (optional)
 */
export function createHistoryView({ $, fmtT, project, types = SELECTOR, pcsFam = () => 'pcs', mvId = () => 'DEMO-MV-1', unitName = n => `BESS#${n}`, devName = null, sys = 'PMS' }) {
  const H = { fam: 'bsc', reg: 'bsc.soc', devs: new Set(['1:A']), rack: 1, range: '24h', res: '15m', key: '', data: null };
  const famOf = () => FAMILIES[H.fam], regOf = () => famOf().regs.find(r => r.id === H.reg) ?? famOf().regs[0];
  const devLabel = d => { const [n, x] = d.split(':'); if (devName) { const v = devName(H.fam, n, x, H.rack); if (v) return v; } const E = EQUIPMENT[H.fam]; return E ? E.name(+n, x, mvId()) : H.fam === 'hvac' ? `HVAC-${n}.${x}` : H.fam === 'pcs' ? `PCS-${n}${x}` : H.fam === 'rack' ? `BSC-${n}${x} · rack ${H.rack} (Rack#${(x === 'A' ? 0 : 8) + H.rack})` : `BSC-${n}${x}`; };
  const srcOf = d => { const [ns, x] = d.split(':'), n = +ns; const r = regOf(); return H.fam === 'hvac' ? RS.hvac(n, +x - 1, r.id) : H.fam === 'pcs' ? RS.pcs(n, x, r.id) : H.fam === 'rack' ? RS.rack(n, x, (x === 'A' ? 0 : 8) + H.rack, r.id) : RS.bsc(n, x, r.id); };
  /** Stored row behind a device chip: equipment lists are the poll config itself, the others go through the register source. */
  const linOf = d => { const E = EQUIPMENT[H.fam], [n, x] = d.split(':'); return E ? rowLineage(E.dev(+n, x, mvId()), regOf().name) : lineage(srcOf(d)); };
  const resOk = (rg, rs) => RANGES.find(x => x[0] === rg)[2] / RES.find(x => x[0] === rs)[2] <= MAXPTS && RES.find(x => x[0] === rs)[2] < RANGES.find(x => x[0] === rg)[2];

  let loadSeq = 0;
  /** Async veri yükleme — gerçek TimescaleDB sorguları (sentetik veri yok, K3). */
  function load(now, key) {
    const seq = ++loadSeq;
    const r = regOf(), span = RANGES.find(x => x[0] === H.range)[2], step = RES.find(x => x[0] === H.res)[2];
    const t1 = Math.floor(now / step) * step, t0 = t1 - span;
    const points = Math.min(MAXPTS, Math.max(10, Math.round(span / step)));
    const devs = [...H.devs].slice(0, MAXSER);
    Promise.all(devs.map(d => {
      const lin = linOf(d);
      if (!lin?.name) return Promise.resolve([]);
      return fetchSeries({ lineage: lin, from: new Date(t0 * 1000).toISOString(), to: new Date(t1 * 1000).toISOString(), points }).catch(() => []);
    })).then(all => {
      if (seq !== loadSeq) return;
      const tsSet = new Set();
      all.forEach(rows => rows.forEach(x => { const b = bucketTs(x.timestamp, step); if (b != null) tsSet.add(b); }));
      const ts = [...tsSet].sort((a, b) => a - b);
      const series = all.map((rows, i) => {
        const m = new Map(rows.map(x => [bucketTs(x.timestamp, step), Number(x.value)]).filter(([b]) => b != null));
        let last = null;
        return { d: devs[i], label: devLabel(devs[i]), color: COLORS[i % COLORS.length], v: ts.map(t => { if (m.has(t)) last = m.get(t); return last; }) };
      });
      H.data = { r, ts, series, step, key };
      H.key = '';   // sonraki render çizsin
    });
  }
  function chart(D) {
    const W = 1100, Hh = 300, M = { l: 62, r: 14, t: 14, b: 28 }, iw = W - M.l - M.r, ih = Hh - M.t - M.b;
    if (!H.data) return '<p class="dsub">Loading…</p>';
    const all = D.series.flatMap(s => s.v).filter(v => v != null); if (!all.length || !D.ts.length) return '<p class="dsub">No stored data for this register in the selected range.</p>';
    let lo = Math.min(...all), hi = Math.max(...all); if (hi - lo < 1e-9) { lo -= 1; hi += 1; } const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const t0 = D.ts[0], t1 = D.ts.at(-1) || t0 + 1, X = t => M.l + (t - t0) / Math.max(1, t1 - t0) * iw, Y = v => M.t + ih - (v - lo) / (hi - lo) * ih;
    const ticks = 5, dec = Math.abs(hi - lo) < 1 ? 3 : Math.abs(hi - lo) < 20 ? 1 : 0;
    let g = `<svg class="hs-chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="History chart">`;
    for (let i = 0; i <= ticks; i++) { const v = lo + (hi - lo) * i / ticks; g += `<line class="tc-grid" x1="${M.l}" x2="${W - M.r}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tc-ax" x="${M.l - 6}" y="${Y(v) + 3}" text-anchor="end">${v.toFixed(dec)}</text>`; }
    const span = t1 - t0, lab = span > 2 * 86400 ? t => fmtT(t).slice(0, 5) : t => fmtT(t).slice(-5);
    for (let i = 0; i <= 6; i++) { const t = t0 + span * i / 6; g += `<text class="tc-ax" x="${X(t)}" y="${Hh - 8}" text-anchor="middle">${lab(t)}</text>`; }
    D.series.forEach(s => { g += `<path d="${s.v.map((v, i) => (v == null ? '' : `${i && s.v[i - 1] != null ? 'L' : 'M'}${X(D.ts[i]).toFixed(1)} ${Y(v).toFixed(1)}`)).join('')}" fill="none" stroke="${s.color}" stroke-width="1.8"/>`; });
    g += `<line class="hs-x" x1="0" x2="0" y1="${M.t}" y2="${M.t + ih}" visibility="hidden"/><rect class="hs-hit" x="${M.l}" y="${M.t}" width="${iw}" height="${ih}" data-x0="${M.l}" data-iw="${iw}" fill="transparent"/></svg>`;
    return g;
  }
  function render(s) {
    if ((H.fam === 'pe' || H.fam === 'pcs') && H.fam !== pcsFam()) setFam('pcs');   // another station with the other PCS type
    const fam = famOf(), r = regOf(), E = EQUIPMENT[H.fam], units = E?.single ? [0] : s.units.map(u => u.n); H.unit0 = s.units[0]?.n ?? 1;
    const key = [H.fam, H.reg, [...H.devs].join(','), H.rack, H.range, H.res, Math.floor(s.t / 60)].join('|');
    if (key === H.key) return; H.key = key;
    if (H.dataKey !== key || !H.data) { H.dataKey = key; H.data = null; load(s.t, key); }
    const D = H.data ?? { r: regOf(), ts: [], series: [], step: RES.find(x => x[0] === H.res)[2] };
    const L = linOf([...H.devs][0] ?? `${units[0]}:${colsOf(H.fam)[0]}`), rs = RES.find(x => x[0] === H.res);
    const devCols = colsOf(H.fam), firstDev = devLabel([...H.devs][0] ?? `${units[0]}:${devCols[0]}`).split(' · ')[0];
    const chips = units.map(n => `<div class="hs-dr"><b>${esc(E?.single ? 'Station' : unitName(n))}</b>${devCols.map(x => `<button type="button" class="chipb sm" data-hsdev="${n}:${x}" aria-pressed="${H.devs.has(n + ':' + x)}">${esc(E ? E.name(n, x, mvId()) : x)}</button>`).join('')}</div>`).join('');
    const groups = [...new Set(fam.regs.map(x => x.prio ?? 'register'))];  // poll groups first, 'vendor map' / 'vendor setting' last (catalog order)
    const opt = groups.map(g => `<optgroup label="${esc(g.charAt(0).toUpperCase() + g.slice(1))}">${fam.regs.filter(x => (x.prio ?? 'register') === g).map(x => `<option value="${x.id}" ${x.id === r.id ? 'selected' : ''}>${esc(codeOf(H.fam, x))} · ${esc(x.name)}${x.unit ? ' · ' + esc(x.unit) : ''}</option>`).join('')}</optgroup>`).join('');
    const sql = L?.name && !r.doc ? `SELECT ${H.res === 'raw' ? 'timestamp, value' : `bucket, avg_value`}\n  FROM ${L.table}${H.res === 'raw' ? '' : H.res === '1d' ? '_1h' : '_' + H.res}\n WHERE name = '${L.name}' AND ${H.res === 'raw' ? 'timestamp' : 'bucket'} > now() - interval '${H.range.replace('h', ' hours').replace('d', ' days').replace('y', ' years')}'${H.res === '1d' ? "\n -- re-bucketed: time_bucket('1 day', bucket)" : ''};` : '';
    // side panel (selectors) is rebuilt only when the selection changes – never while a dropdown may be open; the chart refreshes every minute
    if (!$('hsSide')) $('hsBody').innerHTML = '<div class="hs-grid"><div id="hsSide"></div><div id="hsMain"></div></div>';
    const sideKey = [H.fam, H.reg, [...H.devs].join(','), H.rack, H.codeMsg ?? '', units.join(',')].join('|');
    if (sideKey !== H.sideKey) { H.sideKey = sideKey; $('hsSide').innerHTML = `
      <aside class="hs-side">
        <label class="fld"><span>Equipment</span><select id="hsFam">${SELECTOR.filter(k => types.includes(k)).map(k => { const f = k === 'pcs' ? pcsFam() : k; return `<option value="${k}" ${(H.fam === 'rack' ? 'bsc' : H.fam) === f ? 'selected' : ''}>${esc(k === 'bsc' ? 'Battery (BSC)' : FAMILIES[f].label)}</option>`; }).join('')}</select></label>
        ${H.fam === 'bsc' || H.fam === 'rack' ? `<div class="fld"><span>Battery data level</span><div class="seg" role="group" aria-label="Battery data level"><button type="button" data-hslevel="bsc" aria-pressed="${H.fam === 'bsc'}">BSC (DC bus)</button><button type="button" data-hslevel="rack" aria-pressed="${H.fam === 'rack'}">Rack</button></div><small>Rack registers are read from the same BSC (block 30170 + 150·(rack−1))</small></div>` : ''}
        <label class="fld"><span>Register code <small>(${esc(firstDev)} only)</small></span><span class="hs-code"><input id="hsCode" type="search" list="hsCodes" placeholder="address or name · e.g. ${esc(codeOf(H.fam, fam.regs.find(x => x.id === FIRST[H.fam] || x.id === E?.first) ?? fam.regs[0]))}" value="${esc(H.code ?? '')}" autocomplete="off"><button type="button" class="btn sm" data-hscode>Go</button></span>
          <datalist id="hsCodes">${fam.regs.map(x => `<option value="${esc(codeOf(H.fam, x))}">${esc(x.name)}${x.unit ? ' · ' + esc(x.unit) : ''}</option>`).join('')}</datalist>${H.codeMsg ? `<small class="c-warn">${esc(H.codeMsg)}</small>` : ''}</label>
        <label class="fld"><span>Register</span><select id="hsReg">${opt}</select><small>Code <b>${esc(codeOf(H.fam, r))}</b> · ${esc(r.name)} · ${r.offset != null ? `rack offset +${r.offset}` : `address ${r.addr}`}${r.type ? ' · ' + esc(r.type) : ''}${r.scale ? ' × ' + r.scale : ''}${r.vdoc?.where ? ` · vendor map ${esc(r.vdoc.where)}` : ''}</small>${r.doc ? `<small class="c-warn">Vendor map only – not in the ${sys} poll plan, so there is no stored history until it is added.</small>` : ''}${E && r.note ? `<small>${esc(r.note)}</small>` : ''}</label>
        <p class="dsub hs-cov">${fam.regs.filter(x => !x.doc).length} polled${fam.regs.some(x => x.doc) ? ` · ${fam.regs.filter(x => x.doc).length} more in the vendor map` : ''}</p>
        ${H.fam === 'rack' ? `<label class="fld"><span>Rack position on the BSC</span><select id="hsRack">${[1, 2, 3, 4, 5, 6, 7, 8].map(k => `<option ${k === H.rack ? 'selected' : ''}>${k}</option>`).join('')}</select><small>BSC-A rack k = Rack#k · BSC-B rack k = Rack#(8+k)</small></label>` : ''}
        <div class="fld"><span>Devices <small>(max ${MAXSER})</small></span><div class="hs-quick">${devCols.slice(0, 2).map(x => `<button type="button" class="link" data-hsall="${x}">All${H.fam === 'hvac' ? ' HVAC-' + x : x ? ' ' + x : ''}</button>`).join(' · ')} · <button type="button" class="link" data-hsclr>Clear</button></div><div class="hs-devs">${chips}</div></div>
      </aside>
`; }
    $('hsMain').innerHTML = `
      <div class="hs-main">
        <div class="hs-tools"><div class="seg" role="group" aria-label="Range">${RANGES.map(([k, l]) => `<button type="button" data-hsrange="${k}" aria-pressed="${H.range === k}">${l}</button>`).join('')}</div>
          <div class="seg" role="group" aria-label="Resolution">${RES.map(([k, l]) => `<button type="button" data-hsres="${k}" aria-pressed="${H.res === k}" ${resOk(H.range, k) ? '' : 'disabled title="Too many / too few points for this range"'}>${l}</button>`).join('')}</div>
          <span class="row"><button type="button" class="btn sm btn-primary" data-hsx="xlsx">Export Excel</button><button type="button" class="btn sm" data-hsx="csv">CSV</button></span></div>
        <h4>${esc(r.name)}${r.unit ? ` <small>${esc(r.unit)}</small>` : ''} · ${RANGES.find(x => x[0] === H.range)[1]} · ${rs[1]} average · ${D.ts.length} points</h4>
        <div class="hs-cw">${chart(D)}<div class="hs-tip" hidden></div></div>
        <div class="hs-leg">${D.series.map(x => `<span><i style="background:${x.color}"></i>${esc(x.label)}</span>`).join('') || '<span class="dsub">Select at least one device.</span>'}</div>
        ${r.doc ? `<p class="dsub c-warn">Vendor map register (${esc(r.vdoc?.where ?? '')}) – not in the poll plan, so there is no TimescaleDB row yet.</p>` : ''}<p class="dsub"${r.doc ? ' hidden' : ''}>Source: TimescaleDB · table <code>${esc(L?.table ?? 'device_<id>')}</code> (one per device) · row name <code>${esc(L?.name ?? r.name)}</code> · resolution ${rs[1]} → ${esc(rs[3])}.</p>
        ${sql ? `<details class="hs-sql"><summary>Query</summary><pre>${esc(sql)}</pre></details>` : ''}
        <details class="hs-tbl"><summary>Table (${D.ts.length} rows)</summary><div class="tblwrap"><table class="dt"><thead><tr><th class="tl">Time</th>${D.series.map(x => `<th>${esc(x.label)}</th>`).join('')}</tr></thead><tbody>${D.ts.slice(-300).map((t, i0) => { const i = D.ts.length - Math.min(300, D.ts.length) + i0; return `<tr><td class="txt">${fmtT(t)}</td>${D.series.map(x => `<td>${x.v[i]}</td>`).join('')}</tr>`; }).join('')}</tbody></table></div>${D.ts.length > 300 ? '<p class="dsub">Last 300 rows shown – the export contains all rows.</p>' : ''}</details>
      </div>`;
  }
  function rows() { const D = H.data, r = regOf(); return [['Time', ...D.series.map(x => `${x.label} · ${r.name}${r.unit ? ' [' + r.unit + ']' : ''}`)], ...D.ts.map((t, i) => [fmtT(t), ...D.series.map(x => x.v[i])])]; }
  function exportData(kind) {
    if (!H.data?.series.length) return;
    const base = `${project()}_${regOf().id}_${H.range}_${H.res}`.replace(/[^\w.-]+/g, '_');
    if (kind === 'csv') download(new Blob(['﻿' + rows().map(r => r.map(v => typeof v === 'number' ? v : `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n')], { type: 'text/csv' }), base + '.csv');
    else download(xlsx(rows(), 'History'), base + '.xlsx');
  }
  function click(T) {
    const fm = T.closest('[data-hsfam]'); if (fm) { setFam(fm.dataset.hsfam); H.key = ''; return true; }
    const dv = T.closest('[data-hsdev]'); if (dv) { const d = dv.dataset.hsdev; H.devs.has(d) ? H.devs.delete(d) : H.devs.size < MAXSER && H.devs.add(d); H.key = ''; return true; }
    const al = T.closest('[data-hsall]'); if (al) { document.querySelectorAll('[data-hsdev]').forEach(b => { if (b.dataset.hsdev.split(':')[1] === al.dataset.hsall && H.devs.size < MAXSER) H.devs.add(b.dataset.hsdev); }); H.key = ''; return true; }
    if (T.closest('[data-hsclr]')) { H.devs.clear(); H.key = ''; return true; }
    const rg = T.closest('[data-hsrange]'); if (rg) { H.range = rg.dataset.hsrange; if (!resOk(H.range, H.res)) H.res = RES.find(x => resOk(H.range, x[0]))[0]; H.key = ''; return true; }
    const rs = T.closest('[data-hsres]'); if (rs && !rs.disabled) { H.res = rs.dataset.hsres; H.key = ''; return true; }
    const lv = T.closest('[data-hslevel]'); if (lv) { if (lv.dataset.hslevel !== H.fam) { const devs = H.devs; setFam(lv.dataset.hslevel); H.devs = devs; } H.key = ''; return true; }
    if (T.closest('[data-hscode]')) return applyCode(document.getElementById('hsCode')?.value ?? '');
    const ex = T.closest('[data-hsx]'); if (ex) { exportData(ex.dataset.hsx); return true; }
    return false;
  }
  function applyCode(q) {
    const m = findRegister(q, H.fam, searchScope(H.fam)); H.code = q;
    if (!m) { H.codeMsg = `No register "${q}" in ${famOf().label}. For another device, change Equipment first.`; H.key = ''; return true; }
    if (m.fam !== H.fam) { const keep = ['bsc', 'rack'].includes(m.fam) && ['bsc', 'rack'].includes(H.fam), devs = H.devs; setFam(m.fam); if (keep) H.devs = devs; }
    H.reg = m.reg.id; if (m.rack) H.rack = m.rack; H.codeMsg = ''; H.code = ''; H.key = ''; return true;
  }
  function setFam(k) { H.codeMsg = ''; H.code = ''; const n0 = +([...H.devs][0] ?? '0').split(':')[0] || H.unit0 || 1; H.fam = k === 'pcs' ? pcsFam() : k; const E = EQUIPMENT[H.fam]; H.devs = new Set([`${E?.single ? 0 : n0}:${colsOf(H.fam)[0]}`]); H.reg = FIRST[H.fam] ?? E.first; }
  function change(T) {
    if (T.id === 'hsFam') { setFam(T.value); H.key = ''; return true; }
    if (T.id === 'hsCode') return applyCode(T.value);
    if (T.id === 'hsReg') { H.reg = T.value; H.key = ''; return true; }
    if (T.id === 'hsRack') { H.rack = +T.value; H.key = ''; return true; }
    return false;
  }
  /** crosshair tooltip */
  function move(e) {
    const hit = e.target.closest?.('.hs-hit'); const wrap = document.querySelector('.hs-cw'); if (!wrap) return;
    const tip = wrap.querySelector('.hs-tip'), xl = wrap.querySelector('.hs-x');
    if (!hit || !H.data?.ts.length) { if (tip) tip.hidden = true; if (xl) xl.setAttribute('visibility', 'hidden'); return; }
    const svg = hit.ownerSVGElement, pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; const p = pt.matrixTransform(svg.getScreenCTM().inverse());
    const x0 = +hit.dataset.x0, iw = +hit.dataset.iw, n = H.data.ts.length, i = Math.max(0, Math.min(n - 1, Math.round((p.x - x0) / iw * (n - 1))));
    const X = x0 + i / Math.max(1, n - 1) * iw; xl.setAttribute('x1', X); xl.setAttribute('x2', X); xl.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${fmtT(H.data.ts[i])}</b>${H.data.series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.label)}<em>${s.v[i]}${regOf().unit ? ' ' + esc(regOf().unit) : ''}</em></span>`).join('')}`;
    tip.hidden = false; const wr = wrap.getBoundingClientRect(); tip.style.left = `${Math.min(wr.width - 240, e.clientX - wr.left + 14)}px`; tip.style.top = `${Math.max(0, e.clientY - wr.top - 20)}px`;
  }
  document.addEventListener('pointermove', move);
  return { render, click, change, state: H };
}
