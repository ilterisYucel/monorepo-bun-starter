/**
 * Plant overview (Site layout, top):
 *   hybrid / multi-station: grid ← collector (Metal Clad or MV station) ← BESS MV stations + main-source MV stations,
 *   standalone: grid ← BESS MV station (connection point) ← feeders A / B ← containers.
 * Live power, current and flow direction on every feeder, the plant controller, plant trend, PV production & peak-shaving chart,
 * source unit table, and the main-source MV station view (single line: arrays → inverters → MV transformers → busbar → collector).
 *
 * Flow animation convention: every line is drawn from the grid side towards the equipment; the dash pattern moves towards the
 * line start for power flowing to the grid (export / generation) and away from it for power taken from the grid (charging).
 */
import { createTrendChart } from '../src/charts.js';
import { SITE_TOPOLOGY } from '../src/topology.js';
import { SOURCE_TYPES, COLLECTOR_LIMIT_MW } from '../src/projects.js';
import { icon } from '../src/icons.js';
import * as RS from '../src/regsrc.js';

const topoAux = () => SITE_TOPOLOGY.auxDeviceId;
/** Source of each plant-level value (register mode). */
function plantSrc(l, ps) {
  const T = SOURCE_TYPES[ps.layout.src.type], inv = `${T.short} ${T.unit ? T.unit.toLowerCase() + 's' : 'units'} ${T.prefix ?? ''}-01…${String(ps.layout.src.units).padStart(2, '0')}`, n = ps.stations[0].first;
  const poiDev = ps.layout.collector ? `${ps.layout.collector} Q02 metering · energy meter` : 'H03 metering · energy meter';
  const m = {
    available: RS.nomap(inv, 'available active power (inverter register map not given)'), output: RS.nomap(inv, 'active power output'),
    BESS: RS.calc('Σ BESS MV station H03 meters', [RS.nomap('H03 metering', 'active power')]), 'POI · grid': RS.nomap(poiDev, 'active power at the POI'),
    'BESS SOC': RS.calc('average of BSC SOC over all BSCs', [RS.bsc(n, 'A', 'bank.soc')]), Available: RS.calc('Σ min(PCS max, BSC limits) of available groups', [RS.bsc(n, 'A', 'bank.disLimit'), RS.bsc(n, 'A', 'bank.chgLimit')]),
    Groups: RS.calc('PMS permissives per group'), SOH: RS.calc('average of BSC SOH', [RS.bsc(n, 'A', 'bank.soh')]), today: RS.calc('integrated from the inverter outputs'),
    'Exported today': RS.calc('energy register of the POI meter (daily delta)', [RS.nomap(poiDev, 'energy export / import')]), 'BESS today': RS.calc('Σ PCS daily energy', [RS.pcs(n, 'A', 'pcs.dailyDis'), RS.pcs(n, 'A', 'pcs.dailyChg')]),
    'Chargeable now': RS.calc('Σ BSC charge power limit (30063) over every container BSC', [RS.bsc(n, 'A', 'bank.chgLimit')]),
    'Dischargeable now': RS.calc('Σ BSC discharge power limit (30065) over every container BSC', [RS.bsc(n, 'A', 'bank.disLimit')]),
    'RTE · last cycle': RS.calc('Σ H03 export of the last discharge ÷ Σ H03 import of the charge before it', [RS.nomap('H03 metering · energy meter', 'active energy export / import')]),
    'AUX energy today': RS.calc('H02 AUX TR energy analyzer · energy register, increase since midnight', [RS.stationAux(topoAux(), 'active_energy_delivered')]),
    Output: RS.nomap(inv, 'Σ active power of the station'), Irradiance: RS.nomap('PV weather station / pyranometer', 'plane-of-array irradiance, module temperature'), Wind: RS.nomap('WTG controller', 'wind speed'), Flow: RS.nomap('Hydro controller', 'flow'),
    'Energy today': RS.nomap(inv, 'daily energy'), 'Units running': RS.nomap(inv, 'operating state'),
  };
  return m[l] ?? m[Object.keys(m).find(k => l.endsWith(k))];
}

const f = (v, d = 1) => Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toFixed(d) : '—';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const setHTML = (el, html) => { if (el && el._h !== html) { el.innerHTML = html; el._h = html; } };
/** Update a block of tile grids in place: the tile elements stay (hover / focus keep working), only their content changes. */
function patchTiles(box, html) {
  if (!box) return;
  const tpl = document.createElement('template'); tpl.innerHTML = html.trim();
  const sig = n => [...n.children].map(g => g.className + ':' + g.children.length).join('|');
  if (box._sig !== sig(tpl.content)) { box.innerHTML = ''; box.append(tpl.content.cloneNode(true)); box._sig = sig(tpl.content); [...box.querySelectorAll('.mgrid>div')].forEach(d => (d._h = d.innerHTML)); return; }
  [...tpl.content.children].forEach((g, gi) => [...g.children].forEach((t, ti) => {
    const d = box.children[gi].children[ti]; if (d.className !== t.className) d.className = t.className; setHTML(d, t.innerHTML);
  }));
}
const dirCls = p => (p > 0.05 ? 'dis' : p < -0.05 ? 'chg' : '');
const amps = (mw, kv) => (kv > 0.1 ? Math.abs(mw) * 1e3 / (Math.sqrt(3) * kv) : 0);
const MODE_SEV = { normal: 'ok', maintenance: 'maint', 'maint-pending': 'maint', 'maint-exit': 'maint', isolated: 'alarm', estop: 'alarm', calibration: 'info' };
const DAY = 86400, CONT_MWH = 3.568;

/* ───────── hybrid / multi-station overview ───────── */
function collectorSvg(ps, activeK) {
  const lay = ps.layout, src = ps.src, srcLay = lay.src, W = 1000;
  const feeders = lay.cells.filter(c => c.role === 'feeder');
  const nf = feeders.length, bx0 = 30, bx1 = W - 30, slot = (bx1 - bx0) / nf, boxW = Math.min(230, slot - 14);
  const yBus = 150, yBox = yBus + 92, boxH = 168, H = yBox + boxH + 12;
  let g = `<svg class="po" viewBox="0 0 ${W} ${H}" role="img" aria-label="Plant single-line overview">`;
  g += gridSym(W / 2, 26) + `<text class="po-t b" x="${W / 2 + 24}" y="22">GRID · TEİAŞ · POI 34.5 kV</text><text class="po-v" id="poPoi" x="${W / 2 + 24}" y="37"></text>`;
  g += `<line class="po-ln" id="poLnPoi" x1="${W / 2}" y1="41" x2="${W / 2}" y2="${yBus}"/>`;
  g += `<rect class="po-cb" x="${W / 2 - 8}" y="70" width="16" height="16"/><text class="po-t" x="${W / 2 - 14}" y="82" text-anchor="end">Q01 · incomer</text>`;
  g += `<circle class="po-vt" cx="${W / 2 + 34}" cy="112" r="8"/><circle class="po-vt" cx="${W / 2 + 34}" cy="122" r="8"/><line class="po-ln thin" x1="${W / 2}" y1="112" x2="${W / 2 + 26}" y2="112"/>`;
  g += `<text class="po-t b" x="${W / 2 + 50}" y="108">Q02 · metering</text><text class="po-v" id="poQ02" x="${W / 2 + 50}" y="123"></text><text class="po-v" id="poQ02b" x="${W / 2 + 50}" y="137"></text>`;
  g += `<line class="po-bus" x1="${bx0}" y1="${yBus}" x2="${bx1}" y2="${yBus}"/>`;
  g += `<text class="po-t b" x="${bx0}" y="${yBus - 10}">${lay.collector.toUpperCase()} · 34.5 kV</text>`;
  g += `<text class="po-t" x="${bx1}" y="${yBus - 10}" text-anchor="end">installed ${f(lay.installedMW, 1)} MW ${lay.installedMW > COLLECTOR_LIMIT_MW ? '>' : '≤'} ${COLLECTOR_LIMIT_MW} MW → ${lay.collector}</text>`;
  feeders.forEach((c, i) => {
    const cx = bx0 + slot * (i + 0.5), x = cx - boxW / 2, k = c.fkind === 'bess' ? +c.target.slice(4) - 1 : -1, id = c.target;
    g += `<line class="po-ln" id="poLn_${id}" x1="${cx}" y1="${yBus}" x2="${cx}" y2="${yBox}"/>`;
    g += `<rect class="po-cb" x="${cx - 8}" y="${yBus + 22}" width="16" height="16"/><text class="po-t" x="${cx + 13}" y="${yBus + 34}">${c.id}</text>`;
    g += `<text class="po-v" id="poF_${id}" x="${cx + 13}" y="${yBus + 58}"></text><text class="po-v" id="poFa_${id}" x="${cx + 13}" y="${yBus + 72}"></text>`;
    if (c.fkind === 'bess') {
      const st = ps.stations[k];
      g += `<g class="po-st po-bess ${k === activeK ? 'act' : ''}" data-st="${k}" role="button" tabindex="0" aria-label="Show ${esc(st.name)}"><rect class="po-box" x="${x}" y="${yBox}" width="${boxW}" height="${boxH}" rx="6"/>
        <text class="po-t b" x="${x + 10}" y="${yBox + 18}">${esc(st.name)}</text><text class="po-t" x="${x + 10}" y="${yBox + 33}">BESS#${st.first}–${st.last} · ${st.n} × ${CONT_MWH} MWh</text>
        <text class="po-big" id="poP_${id}" x="${x + 10}" y="${yBox + 60}"></text><text class="po-t" id="poS_${id}" x="${x + 10}" y="${yBox + 77}"></text>
        <rect class="po-socb" x="${x + 10}" y="${yBox + 86}" width="${boxW - 20}" height="8" rx="2"/><rect class="po-soc" id="poSoc_${id}" x="${x + 10}" y="${yBox + 86}" width="0" height="8" rx="2"/>`;
      const cw = (boxW - 20 - (st.n - 1) * 3) / st.n;
      st.us.forEach((u, j) => { g += `<rect class="po-u" id="poU_${u.n}" x="${(x + 10 + j * (cw + 3)).toFixed(1)}" y="${yBox + 104}" width="${cw.toFixed(1)}" height="22" rx="2"><title>BESS#${u.n}</title></rect><text class="po-un" x="${(x + 10 + j * (cw + 3) + cw / 2).toFixed(1)}" y="${yBox + 119}" text-anchor="middle">${u.n}</text>`; });
      g += `<text class="po-t" id="poM_${id}" x="${x + 10}" y="${yBox + 145}"></text><text class="po-link" x="${x + boxW - 10}" y="${yBox + 160}" text-anchor="end">Site layout →</text></g>`;
    } else {
      const ss = srcLay.stations.find(s => s.key === id), T = SOURCE_TYPES[srcLay.type];
      g += `<g class="po-st po-src" data-srcst="${id}" role="button" tabindex="0" aria-label="Show ${esc(ss.name)}"><rect class="po-box" x="${x}" y="${yBox}" width="${boxW}" height="${boxH}" rx="6"/>
        <text class="po-t b" x="${x + 10}" y="${yBox + 18}">${esc(ss.name)}</text><text class="po-t" x="${x + 10}" y="${yBox + 33}">${ss.units.length} × ${T.unit.toLowerCase()} ${f(srcLay.unitMVA, 1)} MVA</text>
        <text class="po-big" id="poP_${id}" x="${x + 10}" y="${yBox + 60}"></text><text class="po-t" id="poS_${id}" x="${x + 10}" y="${yBox + 77}"></text>`;
      const n = ss.units.length, cw = (boxW - 20 - (n - 1) * 3) / n;
      ss.units.forEach((ui, j) => {
        const u = src.units[ui], ux = x + 10 + j * (cw + 3);
        g += `<rect class="po-ib" x="${ux.toFixed(1)}" y="${yBox + 88}" width="${cw.toFixed(1)}" height="46" rx="2"><title>${u.id}</title></rect><rect class="po-if" id="poI_${ui}" x="${ux.toFixed(1)}" y="${yBox + 134}" width="${cw.toFixed(1)}" height="0" rx="2"/>
          <text class="po-un" x="${(ux + cw / 2).toFixed(1)}" y="${yBox + 148}" text-anchor="middle">${String(ui + 1).padStart(2, '0')}</text>`;
      });
      g += `<text class="po-link" x="${x + boxW - 10}" y="${yBox + 162}" text-anchor="end">open ↓</text></g>`;
    }
  });
  return g + '</svg>';
}

/* ───────── standalone overview: grid ← MV station (POI) ← feeders A / B ← containers ───────── */
function standaloneSvg(ps, topo) {
  // SVG aktif istasyonun topolojisiyle çizilir; adı da o istasyondan gelmeli.
  const st = ps.stations.find((candidate) => candidate.key === topo?.id) ?? ps.stations[0], W = 1000, fd = topo.feeders, A = fd.A.units, B = fd.B.units;
  const yBus = 132, rowY = 214, tileW = 88, tileH = 92, gap = 10, x0A = 50, x0B = 572;
  const H = rowY + tileH * 2 - 20 + 44;
  let g = `<svg class="po" viewBox="0 0 ${W} ${H}" role="img" aria-label="Standalone BESS overview">`;
  g += gridSym(160, 30) + `<text class="po-t b" x="184" y="26">GRID · TEİAŞ · MV POI 34.5 kV</text><text class="po-v" id="poPoi" x="184" y="41"></text>`;
  g += `<line class="po-ln" id="poLnPoi" x1="160" y1="45" x2="160" y2="${yBus}"/>`;
  g += `<rect class="po-cb" x="152" y="70" width="16" height="16"/><text class="po-t" x="146" y="82" text-anchor="end">H01 · incomer</text>`;
  g += `<circle class="po-vt" cx="194" cy="102" r="8"/><circle class="po-vt" cx="194" cy="112" r="8"/><line class="po-ln thin" x1="160" y1="102" x2="186" y2="102"/>`;
  g += `<text class="po-t b" x="210" y="98">H03 · metering</text><text class="po-v" id="poQ02" x="210" y="113"></text><text class="po-v" id="poQ02b" x="210" y="127"></text>`;
  g += `<rect class="po-stn" x="40" y="58" width="${W - 80}" height="${yBus - 58 + 46}" rx="8"/><text class="po-t b" x="${W - 52}" y="76" text-anchor="end">${esc(st.name)} · connection point</text><text class="po-t" x="${W - 52}" y="91" text-anchor="end">36 kV · 630 A · SF6 · 5 cells</text>`;
  g += `<line class="po-bus" x1="70" y1="${yBus}" x2="${W - 70}" y2="${yBus}"/><text class="po-t" x="${W - 72}" y="${yBus - 8}" text-anchor="end">34.5 kV</text>`;
  // aux branch (H02)
  g += `<line class="po-ln thin" x1="300" y1="${yBus}" x2="300" y2="${yBus + 38}"/><rect class="po-cb lbs" x="294" y="${yBus + 10}" width="12" height="12"/><text class="po-t" x="310" y="${yBus + 20}">H02 · AUX TR 400 kVA</text><text class="po-v" id="poAux" x="310" y="${yBus + 35}"></text>`;
  // feeders
  const pos = []; A.forEach((n, i) => pos.push({ n, x: x0A + i * (tileW + gap), y: rowY, fd: 'A' })); B.forEach((n, i) => pos.push({ n, x: x0B + i * (tileW + gap), y: rowY, fd: 'B' }));
  const fx = { A: x0A + 2 * (tileW + gap) + tileW / 2 + 40, B: x0B + (tileW + gap) + tileW / 2 + 40 };
  [['A', A, 'H04'], ['B', B, 'H05']].forEach(([k, list, cell]) => {
    const x0 = k === 'A' ? 500 : 760, cs = pos.filter(p => p.fd === k).map(p => p.x + tileW / 2);
    g += `<line class="po-ln" id="poLn_fd${k}" x1="${x0}" y1="${yBus}" x2="${x0}" y2="${rowY - 30}"/><rect class="po-cb" x="${x0 - 8}" y="${yBus + 10}" width="16" height="16"/>`;
    g += `<text class="po-t b" x="${x0 + 14}" y="${yBus + 22}">${cell} · feeder ${k}</text><text class="po-v" id="poF_fd${k}" x="${x0 + 14}" y="${yBus + 37}"></text>`;
    g += `<line class="po-ln" id="poLnH_fd${k}" x1="${Math.min(cs[0], x0)}" y1="${rowY - 30}" x2="${Math.max(cs.at(-1), x0)}" y2="${rowY - 30}"/>`;
  });
  pos.forEach(p => {
    g += `<line class="po-ln thin" id="poLnU_${p.n}" x1="${p.x + tileW / 2}" y1="${rowY - 30}" x2="${p.x + tileW / 2}" y2="${p.y}"/>`;
    g += `<g class="po-cont" data-dnav="u${p.n}:battery" role="button" tabindex="0" aria-label="BESS#${p.n} devices"><rect class="po-u big" id="poU_${p.n}" x="${p.x}" y="${p.y}" width="${tileW}" height="${tileH * 2 - 20}" rx="5"/>
      <text class="po-t b" x="${p.x + 8}" y="${p.y + 16}">BESS#${p.n}</text><text class="po-big sm" id="poUP_${p.n}" x="${p.x + 8}" y="${p.y + 40}"></text><text class="po-t" id="poUS_${p.n}" x="${p.x + 8}" y="${p.y + 56}"></text><text class="po-t" id="poUT_${p.n}" x="${p.x + 8}" y="${p.y + 70}"></text>
      <rect class="po-socb" x="${p.x + 8}" y="${p.y + 78}" width="${tileW - 16}" height="82" rx="2"/><rect class="po-soc v" id="poUSoc_${p.n}" x="${p.x + 8}" y="${p.y + 160}" width="${tileW - 16}" height="0" rx="2"/>
      <text class="po-un" id="poUSt_${p.n}" x="${p.x + tileW / 2}" y="${p.y + 116}" text-anchor="middle"></text></g>`;
  });
  g += `<text class="po-t" x="${x0A}" y="${H - 12}">Feeder A · BESS#${A[0]}–${A.at(-1)} (loop-in / loop-out RMU)</text><text class="po-t" x="${x0B}" y="${H - 12}">Feeder B · BESS#${B[0]}–${B.at(-1)}</text>`;
  g += `<text class="po-t" x="${W - 40}" y="${H - 12}" text-anchor="end">click a container for its devices</text>`;
  return g + '</svg>';
}

const gridSym = (x, y) => `<g class="po-grid"><circle cx="${x}" cy="${y}" r="15"/><path d="M${x - 8} ${y}h16M${x} ${y - 8}v16M${x - 5} ${y - 6}l10 12M${x + 5} ${y - 6}l-10 12"/></g>`;

/* ───────── main-source MV station (rough site view) ───────── */
function srcStationSvg(ps, key) {
  const sl = ps.layout.src, ss = sl.stations.find(s => s.key === key), T = SOURCE_TYPES[sl.type], cell = ps.layout.cells.find(c => c.target === key);
  const n = ss.units.length, W = 1240, colW = (W - 230) / n, yBus = 150, H = 640, solar = sl.type === 'solar';
  let g = `<svg class="po psv" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(ss.name)} single line">`;
  // outgoing feeder to the collector
  g += `<text class="po-t b" x="40" y="24">TO ${ps.layout.collector?.toUpperCase() ?? 'POI'} ${cell?.id ?? ''}</text><text class="po-v" id="psOut" x="40" y="40"></text><text class="po-v" id="psOut2" x="40" y="54"></text>`;
  g += `<line class="po-ln" id="psLnOut" x1="90" y1="62" x2="90" y2="${yBus}"/><rect class="po-cb" x="82" y="84" width="16" height="16"/><text class="po-t" x="104" y="96">Q1 · outgoing CB</text>`;
  g += `<circle class="po-vt" cx="128" cy="122" r="7"/><circle class="po-vt" cx="128" cy="131" r="7"/><line class="po-ln thin" x1="90" y1="122" x2="121" y2="122"/><text class="po-t" x="142" y="126">metering</text>`;
  g += `<line class="po-bus" x1="60" y1="${yBus}" x2="${W - 40}" y2="${yBus}"/><text class="po-t b" x="${W - 40}" y="${yBus - 10}" text-anchor="end">${esc(ss.name)} · 34.5 kV</text>`;
  ss.units.forEach((ui, j) => {
    const u = ps.src.units[ui], cx = 150 + colW * (j + 0.5), id = `ps${ui}`;
    g += `<line class="po-ln" id="${id}ln" x1="${cx}" y1="${yBus}" x2="${cx}" y2="${yBus + 300}"/>`;
    g += `<rect class="po-cb" x="${cx - 7}" y="${yBus + 16}" width="14" height="14"/><text class="po-t" x="${cx + 10}" y="${yBus + 27}">Q${j + 2}</text>`;
    g += `<text class="po-v" id="${id}mv" x="${cx + 10}" y="${yBus + 48}"></text>`;
    g += `<circle class="po-tr" cx="${cx}" cy="${yBus + 74}" r="12"/><circle class="po-tr" cx="${cx}" cy="${yBus + 90}" r="12"/><text class="po-t" x="${cx + 16}" y="${yBus + 80}">${f(sl.unitMVA, 1)} MVA</text><text class="po-t" x="${cx + 16}" y="${yBus + 93}">34.5/0.63 kV</text>`;
    g += `<text class="po-v" id="${id}ac" x="${cx + 10}" y="${yBus + 124}"></text>`;
    g += `<rect class="po-inv" id="${id}inv" x="${cx - 26}" y="${yBus + 138}" width="52" height="52" rx="3"/><line class="po-invl" x1="${cx - 26}" y1="${yBus + 190}" x2="${cx + 26}" y2="${yBus + 138}"/><text class="po-t" x="${cx - 20}" y="${yBus + 154}">${solar ? '=' : '~'}</text><text class="po-t" x="${cx + 12}" y="${yBus + 184}">~</text>`;
    g += `<text class="po-t b" x="${cx + 32}" y="${yBus + 158}">${u.id}</text><text class="po-t" id="${id}st" x="${cx + 32}" y="${yBus + 172}"></text>`;
    g += `<text class="po-v" id="${id}dc" x="${cx + 10}" y="${yBus + 244}"></text><text class="po-v" id="${id}dc2" x="${cx + 10}" y="${yBus + 258}"></text>`;
    if (solar) {
      for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) g += `<rect class="po-pv" x="${(cx - 34 + c * 17).toFixed(1)}" y="${yBus + 300 + r * 14}" width="15" height="12"/>`;
      g += `<text class="po-t" x="${cx}" y="${yBus + 358}" text-anchor="middle">${f(sl.unitCap, 2)} MWp array</text>`;
    } else g += `<circle class="po-tr" cx="${cx}" cy="${yBus + 318}" r="16"/><text class="po-t" x="${cx}" y="${yBus + 322}" text-anchor="middle">G</text><text class="po-t" x="${cx}" y="${yBus + 350}" text-anchor="middle">${f(sl.unitCap, 1)} MW</text>`;
    g += `<rect class="po-ib" x="${cx - 30}" y="${yBus + 372}" width="60" height="8" rx="2"/><rect class="po-if" id="${id}bar" x="${cx - 30}" y="${yBus + 372}" width="0" height="8" rx="2"/>`;
  });
  g += `<text class="po-t" x="${W - 40}" y="${H - 14}" text-anchor="end">${T.unit}s ${T.prefix}-${String(ss.units[0] + 1).padStart(2, '0')}…${String(ss.units.at(-1) + 1).padStart(2, '0')} · energy flows from the ${solar ? 'arrays' : 'generators'} up to the busbar and out to the collector · indicative values</text>`;
  return g + '</svg>';
}

export function createPlantView({ $ }) {
  const V = { key: null, charts: {}, peak: {}, srcKey: null };
  function chartFor(ps) {
    if (V.charts[ps.id]) return V.charts[ps.id];
    const top = Math.max(ps.connMW, ps.layout.src.acMW) + 5, bot = -Math.min(ps.layout.bessMW, ps.connMW, 40) - 2;
    const t = Math.ceil(top / 10) * 10, b = Math.floor(bot / 10) * 10, step = (t - b) > 80 ? 20 : 10, ticks = []; for (let v = b; v <= t; v += step) ticks.push(v);
    const series = [{ key: 'poi', label: 'POI (grid)', cls: 'c-pow', area: true }, { key: 'bess', label: 'BESS (+ dis / − chg)', cls: 'c-soc' }];
    if (ps.layout.src.type !== 'none') series.unshift({ key: 'srcAvail', label: 'Source available', cls: 'c-tcold', dash: true }, { key: 'src', label: `${SOURCE_TYPES[ps.layout.src.type].short} output`, cls: 'c-thot' }), series.push({ key: 'peak', label: 'Peak threshold', cls: 'c-sp', dash: true });
    V.charts[ps.id] = createTrendChart($('chPlant'), { title: `Plant power · ${ps.name} · last 6 h`, unit: 'MW', yMin: b, yMax: t, yTicks: ticks, decimals: 1, height: 190,
      limits: [{ value: ps.connMW, label: `Connection ${ps.connMW} MWe`, cls: 'hot' }], series });
    return V.charts[ps.id];
  }
  /** Production & peak shaving: source output, the part above the threshold stored in the BESS, the part released from the BESS, POI. */
  function peakChartFor(ps) {
    if (V.peak[ps.id]) return V.peak[ps.id];
    const t = Math.ceil((Math.max(ps.connMW, ps.layout.src.acMW) + 5) / 10) * 10, ticks = []; for (let v = 0; v <= t; v += 10) ticks.push(v);
    const S = SOURCE_TYPES[ps.layout.src.type].short;
    V.peak[ps.id] = createTrendChart($('chPeak'), { title: `${S} production · today`, unit: 'MW', yMin: 0, yMax: t, yTicks: ticks, decimals: 1, height: 210,
      limits: [{ value: ps.connMW, label: `Connection ${ps.connMW} MWe`, cls: 'hot' }],
      series: [{ key: 'src', label: `${S} production`, cls: 'c-pv', area: true }, { band: ['pk', 'src2'], label: 'Shaved → stored in BESS', cls: 'c-shave' },
        { band: ['src3', 'rel'], label: 'Released from BESS', cls: 'c-rel' }, { key: 'poi', label: 'POI (grid)', cls: 'c-pow' }, { key: 'peak', label: 'Peak threshold', cls: 'c-sp', dash: true }] });
    return V.peak[ps.id];
  }

  function render(ps, activeK, topo) {
    const lay = ps.layout, sl = lay.src, T = SOURCE_TYPES[sl.type], C = ps.control, hasSrc = sl.type !== 'none', solo = !lay.collector;
    const key = `${ps.id}|${activeK}|${sl.type}|${sl.units}|${lay.collector}|${topo?.feeders?.A?.units?.join(',')}|${topo?.feeders?.B?.units?.join(',')}`;
    if (V.key !== key) {
      V.key = key; $('poSvg').innerHTML = solo ? standaloneSvg(ps, topo) : collectorSvg(ps, activeK);
      for (const id of ['chPlant', 'chPeak']) { $(id).innerHTML = ''; $(id)._h = null; }
      delete V.charts[ps.id]; delete V.peak[ps.id];
      $('poSvg').classList.toggle('solo', solo);
    }
    const svg = $('poSvg'), el = id => svg.querySelector('#' + id), txt = (id, v) => { const e = el(id); if (e && e.textContent !== v) e.textContent = v; };
    const flow = (id, p, src = false) => { const e = el(id); if (e) e.setAttribute('class', `${e.getAttribute('class').includes('thin') ? 'po-ln thin' : 'po-ln'} ${Math.abs(p) > 0.05 ? 'on ' + (src && p > 0 ? 'src' : dirCls(p)) : ''}`); };
    const kv = ps.kV || 34.5;
    txt('poPoi', `${ps.poi >= 0 ? 'export →' : 'import ←'} ${f(Math.abs(ps.poi), 2)} MW · Q ${f(ps.q, 2)} Mvar`); flow('poLnPoi', ps.poi);
    txt('poQ02', `${f(amps(Math.hypot(ps.poi, ps.q), kv), 0)} A · ${f(kv, 2)} kV`);
    txt('poQ02b', `${f(ps.poi, 2)} MW · ${f(ps.hz || 50, 2)} Hz · PF ${f(Math.abs(ps.poi) > 0.3 ? Math.abs(ps.poi) / Math.hypot(ps.poi, ps.q) : 1, 2)}`);
    if (solo) {
      const st = ps.stations[activeK] ?? ps.stations[0];
      txt('poAux', `${f(st.auxKW, 1)} kW · PM5340`);
      ['A', 'B'].forEach(k => { const p = st.feederMW[k] ?? 0; txt(`poF_fd${k}`, `${f(p, 2)} MW · ${f(st.iA[k === 'A' ? 'H04' : 'H05'] ?? amps(p, kv), 0)} A`); flow(`poLn_fd${k}`, p); const hl = el(`poLnH_fd${k}`); if (hl) hl.setAttribute('class', `po-ln ${Math.abs(p) > 0.05 ? 'lit ' + dirCls(p) : ''}`); });
      st.us.forEach(u => {
        const sev = u.fault ? 'alarm' : MODE_SEV[u.mode] ?? '';
        el(`poU_${u.n}`)?.setAttribute('class', `po-u big ${sev} ${dirCls(u.p)}`);
        txt(`poUP_${u.n}`, `${u.p < 0 ? '−' : ''}${f(Math.abs(u.p), 2)} MW`); el(`poUP_${u.n}`)?.setAttribute('class', `po-big sm ${dirCls(u.p)}`);
        txt(`poUS_${u.n}`, `SOC ${f(u.soc, 1)} %`); txt(`poUT_${u.n}`, `T max ${f(u.tmax, 1)} °C`);
        const b = el(`poUSoc_${u.n}`); if (b) { const h = 82 * u.soc / 100; b.setAttribute('y', (+b.previousElementSibling.getAttribute('y') + 82 - h).toFixed(1)); b.setAttribute('height', h.toFixed(1)); }
        txt(`poUSt_${u.n}`, u.fault ? 'FAULT' : u.mode.startsWith('maint') ? 'MAINT.' : u.mode === 'calibration' ? 'CALIB.' : !u.live ? 'OFF' : u.p > 0.05 ? 'DIS' : u.p < -0.05 ? 'CHG' : u.rest ? 'REST' : 'STBY');
        flow(`poLnU_${u.n}`, u.p);
      });
    }
    ps.stations.forEach(st => {
      txt(`poP_${st.key}`, `${st.poi >= 0 ? '' : '−'}${f(Math.abs(st.poi), 2)} MW`); el(`poP_${st.key}`)?.setAttribute('class', `po-big ${dirCls(st.poi)}`);
      txt(`poS_${st.key}`, `SOC ${f(st.soc)} % · ${st.prog ? (st.prog.type === 'plant' ? 'plant setpoint' : st.prog.phase === 'rest' ? 'rest' : st.prog.label) : 'standby'}`);
      const sb = el(`poSoc_${st.key}`); if (sb) sb.setAttribute('width', ((sb.previousElementSibling?.getAttribute('width') ?? 0) * st.soc / 100).toFixed(1));
      if (!solo) st.us.forEach(u => el(`poU_${u.n}`)?.setAttribute('class', `po-u ${u.fault ? 'alarm' : MODE_SEV[u.mode] ?? ''}`));
      const mt = st.us.filter(u => u.mode.startsWith('maint')).map(u => '#' + u.n), ft = st.us.filter(u => u.fault).map(u => '#' + u.n);
      txt(`poM_${st.key}`, [mt.length ? `maint. ${mt.join(' ')}` : '', ft.length ? `fault ${ft.join(' ')}` : '', `${st.eligible}/${st.n} available`].filter(Boolean).join(' · '));
      txt(`poF_${st.key}`, `${f(Math.abs(st.poi), 1)} MW`); txt(`poFa_${st.key}`, `${f(amps(st.poi, st.kV || kv), 0)} A`); flow(`poLn_${st.key}`, st.poi);
    });
    if (hasSrc) sl.stations.forEach(ss => {
      const p = ss.units.reduce((a, i) => a + ps.src.units[i].p, 0), pa = ss.units.reduce((a, i) => a + ps.src.units[i].pAvail, 0);
      txt(`poP_${ss.key}`, `${f(p, 2)} MW`); el(`poP_${ss.key}`)?.setAttribute('class', `po-big ${p > 0.05 ? 'src' : ''}`);
      txt(`poS_${ss.key}`, `${pa - p > 0.05 ? `curtailed ${f(pa - p, 1)} MW` : `${f(p / (ss.units.length * sl.unitMVA) * 100, 0)} % of ${f(ss.units.length * sl.unitMVA, 1)} MVA`}`);
      txt(`poF_${ss.key}`, `${f(p, 1)} MW`); txt(`poFa_${ss.key}`, `${f(amps(p, kv), 0)} A`); flow(`poLn_${ss.key}`, p, true);
      ss.units.forEach(i => { const u = ps.src.units[i], b = el(`poI_${i}`); if (!b) return; const h = 46 * Math.min(1, u.p / sl.unitMVA); b.setAttribute('y', (+b.previousElementSibling.getAttribute('y') + 46 - h).toFixed(1)); b.setAttribute('height', h.toFixed(1)); b.setAttribute('class', `po-if ${u.limited ? 'lim' : ''} ${u.derate < 1 ? 'der' : ''}`); });
    });

    // side panel: controls (rebuilt only when they change) + live values
    const E = ps.energy, it = (l, v, sub = '', cls = '') => `<div class="${cls}"><small>${l}</small><b class="num">${RS.rv(v, plantSrc(l, ps))}</b>${sub ? `<em>${sub}</em>` : ''}</div>`;
    const resv = hasSrc ? (T === SOURCE_TYPES.solar ? `${f(ps.src.irr, 0)} W/m² · module ${f(ps.src.tMod, 0)} °C` : T === SOURCE_TYPES.wind ? `wind ${f(ps.src.wind, 1)} m/s` : `flow ${f(ps.src.flow * 100, 0)} %`) : '';
    const side = $('poSide'); if (!side.querySelector('#poCtl')) side.innerHTML = '<div id="poCtl"></div><div id="poLive"></div>';
    const efc = E.dis / (ps.groups * CONT_MWH * 0.935);
    setHTML($('poCtl'), solo && !hasSrc ? '' : `
      <div class="po-src-h"><span class="ki">${icon(hasSrc ? 'bolt' : 'battery', { size: 18 })}</span><div><b>Main source · ${T.label}</b><small>${hasSrc ? `${f(sl.cap, 0)} ${sl.capUnit} · ${sl.units} × ${sl.unitName.toLowerCase()} ${f(sl.unitMVA, 1)} MVA${sl.type === 'solar' ? ` (DC/AC ${f(sl.unitCap / sl.unitMVA, 2)})` : ''} · ${sl.stations.length} MV station${sl.stations.length > 1 ? 's' : ''} (${sl.stations.map(s => s.units.length).join(' + ')})` : 'No main source – the BESS charges and discharges from the grid'}</small></div></div>
      <p class="dsub">Connection ${ps.connMW} MWe · BESS ${ps.stations.length} × ${f(lay.bessMW / ps.stations.length, 2)} MW / ${f(lay.energyMWh, 1)} MWh · collector ${lay.collector ? `<b>${lay.collector}</b> (installed ${f(lay.installedMW, 1)} MW ${lay.installedMW > COLLECTOR_LIMIT_MW ? '>' : '≤'} ${COLLECTOR_LIMIT_MW} MW)` : 'none – the BESS MV station is the connection point'}</p>
      <div class="fld"><span>Plant mode</span><b>${C.mode === 'arb' ? `Arbitrage · ${C.arbN} h × ${C.arbMW} MW` : C.mode === 'peak' ? `Peak shaving · threshold ${C.peakMW} MW` : 'Manual · Charge / Discharge per station'}</b>
        <small>Switched on in Operations › Charge-Discharge · conditions in Market Operations.</small></div>`);
    const hm = t => { const d = ((t % DAY) + DAY) % DAY; return `${String(Math.floor(d / 3600)).padStart(2, '0')}:${String(Math.floor(d % 3600 / 60)).padStart(2, '0')}`; };
    const dayTxt = t => (Math.floor(t / DAY) === Math.floor(ps.t / DAY) ? 'today' : Math.floor(t / DAY) === Math.floor(ps.t / DAY) - 1 ? 'yesterday' : 'earlier');
    const per = p => `${dayTxt(p.t0)} ${hm(p.t0)}–${hm(p.t1)}`;
    const R = ps.cyc.rte, cur = ps.cyc.cur, lc = ps.cyc.lastChg;
    const rteTip = `<b>Round-trip efficiency at the H03 meter</b>
      <span>RTE = E<sub>export</sub> ÷ E<sub>import</sub> × 100 %</span>
      <span>E<sub>import</sub>: H03 energy taken from the grid during the last charge · E<sub>export</sub>: H03 energy sent to the grid during the discharge after it. Ideal is 100 %; the difference (E<sub>import</sub> − E<sub>export</sub>, and 100 % − RTE) is the loss of the whole station: cells, PCS, transformer, cables and AUX supply.</span>
      ${R ? `<span>Last pair: charge ${per(R.chg)} · <b>${f(R.in, 2)} MWh in</b> → discharge ${per(R.dis)} · <b>${f(R.out, 2)} MWh out</b>${R.seed ? ' (demo start value)' : ''}</span>` : '<span>No complete charge → discharge pair yet.</span>'}
      ${cur ? `<span>Now: ${cur.dir === 'dis' ? 'discharging' : 'charging'} since ${hm(cur.t0)} · ${f(cur.e, 2)} MWh ${cur.dir === 'dis' ? 'out' : 'in'}${cur.dir === 'dis' && lc ? ` of ${f(lc.e, 2)} MWh charged (${per(lc)})` : ''}${cur.dir === 'dis' ? ' – the RTE updates when the next charge starts.' : ' – the next RTE follows after the discharge that comes after this charge.'}</span>` : ''}
      <span>A period ends when the opposite direction has moved at least 5 % of the plant energy; standby and short opposite bursts (e.g. peak-shaving release) do not end it and are netted out. Power threshold ±0.2 MW.</span>`;
    const rte = R ? R.out / R.in * 100 : null;
    const tipIt = (l, v, sub, sub2, tip, cls = '') => `<div class="po-tipw ${cls}" tabindex="0"><small>${l}<i class="po-i" aria-hidden="true">i</i></small><b class="num">${RS.rv(v, plantSrc(l, ps))}</b><em>${sub}</em>${sub2 ? `<em>${sub2}</em>` : ''}<span class="po-tip" role="tooltip">${tip}</span></div>`;
    patchTiles($('poLive'), `
      <div class="mgrid g3 po-live">
        ${hasSrc ? it(`${T.short} available`, `${f(ps.src.pAvail, 1)} MW`, resv) + it(`${T.short} output`, `${f(ps.src.p, 1)} MW`, ps.src.curtail > 0.05 ? `curtailed ${f(ps.src.curtail, 1)} MW` : 'no curtailment', ps.src.curtail > 0.05 ? 'warn' : '') + '<div class="po-gap"></div>' : ''}
        ${it('Chargeable now', `${f(ps.bscChg, 1)} MW`, `Σ 30063 · ${ps.bscN} BSC`, 'chg')}
        ${it('Dischargeable now', `${f(ps.bscDis, 1)} MW`, `Σ 30065 · ${ps.bscN} BSC`, 'dis')}
        ${tipIt('RTE · last cycle', rte != null ? `${f(rte, 1)} %` : '—', R ? `Δ ${f(100 - rte, 1)} % · ${f(R.in - R.out, 2)} MWh lost` : 'waiting for a charge → discharge pair', R ? `${f(R.in, 1)} MWh in → ${f(R.out, 1)} MWh out` : '', rteTip, rte != null && rte < 85 ? 'warn' : '')}</div>
      <div class="mgrid g3 po-day">
        ${hasSrc ? it(`${T.short} today`, `${f(E.src, 1)} MWh`, `curtailed ${f(E.curt, 1)} MWh`) : ''}${it('AUX energy today', `${f(E.aux, 2)} MWh`, `now ${f(ps.auxKW, 1)} kW · H02 AUX TR analyzer`)}${it('Exported today', `${f(E.exp, 1)} MWh`, `imported ${f(E.imp, 1)} MWh`)}${it('BESS today', `${f(E.chg, 1)} MWh in`, `${f(E.dis, 1)} MWh out · ${f(efc, 2)} cycles`)}</div>`);

    // source table
    $('poSrcWrap').hidden = !hasSrc;
    if (hasSrc) {
      setHTML($('poSrcSum'), `${sl.unitName}s · ${sl.units} × ${f(sl.unitMVA, 1)} MVA · ${f(ps.src.p, 1)} MW now`);
      setHTML($('poSrcTbl'), `<thead><tr><th>Unit</th><th>MV station</th>${sl.type === 'solar' ? '<th>DC MWp</th><th>P DC MW</th>' : ''}<th>Available MW</th><th>P AC MW</th><th>Load</th><th>Today MWh</th><th class="tl">Status</th></tr></thead><tbody>${ps.src.units.map(u => `<tr>
        <td>${u.id}</td><td class="txt">${esc(sl.stations[u.station]?.name ?? '')}</td>${sl.type === 'solar' ? `<td>${f(sl.unitCap, 2)}</td><td>${f(u.pDc, 2)}</td>` : ''}<td>${f(u.pAvail, 2)}</td><td>${f(u.p, 2)}</td><td>${f(u.p / sl.unitMVA * 100, 0)} %</td><td>${f(u.eDay, 1)}</td>
        <td class="txt ${u.derate < 1 ? 'sev-warn' : u.limited ? 'sev-info' : ''}">${u.note ? esc(u.note) : u.limited ? 'Curtailed (plant limit)' : u.p > 0.01 ? 'Running' : 'Standby'}</td></tr>`).join('')}</tbody>`);
    }
    // charts
    const ch = chartFor(ps), t0 = Math.max(ps.t - 6 * 3600, ps.hist[0]?.t ?? ps.t - 3600);
    ch.render({ samples: ps.hist, phases: [], t0, t1: Math.max(ps.t, t0 + 600) });
    renderMinis(ps, t0);
    $('chPeakWrap').hidden = !hasSrc;
    if (hasSrc) {
      const d0 = Math.floor(ps.t / DAY) * DAY, pk = C.mode === 'peak' ? C.peakMW : null;
      const smp = ps.hist.filter(x => x.t >= d0).map(x => { const p = x.peak ?? pk ?? x.src, s = x.src, b = x.bess;
        return { t: x.t, src: s, poi: x.poi, peak: x.peak, pk: Math.min(s, p), src2: s, src3: s, rel: s + Math.max(0, b) }; });
      peakChartFor(ps).render({ samples: smp, phases: [], t0: d0, t1: d0 + DAY });
      let eS = 0, eSh = 0, eR = 0; for (let i = 1; i < smp.length; i++) { const dt = (smp[i].t - smp[i - 1].t) / 3600; eS += smp[i].src * dt; eSh += (smp[i].src2 - smp[i].pk) * dt; eR += (smp[i].rel - smp[i].src3) * dt; }
      setHTML($('peakSum'), `<span><b>${f(eS, 1)} MWh</b> ${T.short.toLowerCase()} production</span><span class="c-shave"><b>${f(eSh, 1)} MWh</b> shaved → stored</span><span class="c-rel"><b>${f(eR, 1)} MWh</b> released from the BESS</span><span><b>${f(E.curt, 1)} MWh</b> curtailed</span><span>${C.mode === 'peak' ? `threshold ${C.peakMW} MW` : 'plant in Manual – no peak shaving'}</span>`);
    }
  }

  /** Small trends under the plant power chart (last 6 h, same window): H03 frequency, AUX load. */
  const MINIS = [
    { k: 'hz', l: 'Grid frequency · H03', u: 'Hz', d: 3, cls: 'c-sp', src: 'H03 metering', fix: null, band: [49.8, 50.2] },
    { k: 'aux', l: 'AUX load · H02 AUX TR', u: 'kW', d: 1, cls: 'c-pow', src: 'Σ H02 AUX TR energy analyzers (PM5340 Active Power Total)', fix: null },
  ];
  function renderMinis(ps, t0) {
    const box = $('poMinis'); if (!box) return;
    const W = 240, H = 46, sm = ps.hist.filter(x => x.t >= t0), t1 = Math.max(ps.t, t0 + 600);
    setHTML(box, MINIS.map(m => {
      const pts = sm.filter(x => x[m.k] != null && Number.isFinite(x[m.k]));
      if (!pts.length) return `<div class="po-mini"><header><small>${m.l}</small><b class="num">—</b></header><p class="po-mini-ft">no data</p></div>`;
      const vs = pts.map(x => x[m.k]), lo = Math.min(...vs), hi = Math.max(...vs), last = vs.at(-1);
      let y0 = m.fix ? m.fix[0] : lo, y1 = m.fix ? m.fix[1] : hi; if (y1 - y0 < 1e-6) { y0 -= 1; y1 += 1; } const pad = (y1 - y0) * 0.12; if (!m.fix) { y0 -= pad; y1 += pad; }
      const X = t => ((t - t0) / (t1 - t0) * W).toFixed(1), Y = v => (H - 3 - (v - y0) / (y1 - y0) * (H - 6)).toFixed(1);
      const line = pts.map(x => `${X(x.t)},${Y(x[m.k])}`).join(' ');
      const band = m.band && m.band[1] > y0 && m.band[0] < y1 ? `<rect class="po-mini-band" x="0" width="${W}" y="${Y(Math.min(m.band[1], y1))}" height="${(Y(Math.max(m.band[0], y0)) - Y(Math.min(m.band[1], y1))).toFixed(1)}"/>` : '';
      const val = `${f(last, m.d)} ${m.u}`;
      return `<div class="po-mini ${m.cls}"><header><small>${m.l}</small><b class="num">${RS.rv(val, RS.calc(m.src))}</b></header>
        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${band}<polyline points="${line}"/><circle cx="${X(pts.at(-1).t)}" cy="${Y(last)}" r="2.6"/></svg>
        <p class="po-mini-ft num">min ${f(lo, m.d)} · max ${f(hi, m.d)}</p></div>`;
    }).join(''));
  }

  /** Main-source MV station view (Site layout when a PV / wind / hydro MV station is selected). */
  function renderSrc(ps, key) {
    const sl = ps.layout.src, ss = sl.stations.find(s => s.key === key); if (!ss) return;
    if (V.srcKey !== ps.id + key + sl.units) { V.srcKey = ps.id + key + sl.units; $('srcSvg').innerHTML = srcStationSvg(ps, key); }
    const svg = $('srcSvg'), el = id => svg.querySelector('#' + id), txt = (id, v) => { const e = el(id); if (e && e.textContent !== v) e.textContent = v; };
    const flow = (id, p) => { const e = el(id); if (e) e.setAttribute('class', `po-ln ${p > 0.05 ? 'on src' : ''}`); };
    const kv = ps.kV || 34.5, solar = sl.type === 'solar';
    let P = 0, Pa = 0;
    ss.units.forEach(ui => {
      const u = ps.src.units[ui], id = `ps${ui}`; P += u.p; Pa += u.pAvail;
      const vdc = solar ? (u.p > 0.01 ? 1180 - 2.6 * (ps.src.tMod - 25) + ((ui * 13) % 7) : 1390 - 2.6 * (ps.src.tMod - 25)) : 0;
      txt(`${id}mv`, `${f(u.p, 2)} MW · ${f(amps(u.p, kv), 0)} A`);
      txt(`${id}ac`, `${f(amps(u.p, 0.63), 0)} A · 630 V`);
      txt(`${id}st`, u.note ? 'derated 50 %' : u.limited ? 'curtailed' : u.p > 0.01 ? 'running' : 'standby');
      el(`${id}st`)?.setAttribute('class', `po-t ${u.derate < 1 ? 'warn' : u.limited ? 'info' : ''}`); txt(`${id}ac`, `${f(amps(u.p, 0.63), 0)} A · 630 V`);
      txt(`${id}dc`, solar ? `${f(u.pDc, 2)} MW DC` : `${f(u.pAvail, 2)} MW avail.`);
      txt(`${id}dc2`, solar ? `${f(vdc, 0)} V · ${f(u.pDc > 0.01 ? u.pDc * 1e6 / vdc : 0, 0)} A` : '');
      const bar = el(`${id}bar`); if (bar) bar.setAttribute('width', (60 * Math.min(1, u.p / sl.unitMVA)).toFixed(1));
      flow(`${id}ln`, u.p); el(`${id}inv`)?.setAttribute('class', `po-inv ${u.p > 0.01 ? 'on' : ''} ${u.derate < 1 ? 'der' : ''}`);
    });
    txt('psOut', `${f(P, 2)} MW · ${f(amps(P, kv), 0)} A · ${f(kv, 2)} kV`);
    txt('psOut2', Pa - P > 0.05 ? `curtailed ${f(Pa - P, 2)} MW (connection limit)` : `${f(P / (ss.units.length * sl.unitMVA) * 100, 0)} % of ${f(ss.units.length * sl.unitMVA, 1)} MVA`);
    flow('psLnOut', P);
    const it = (l, v, sub = '') => `<div><small>${l}</small><b class="num">${RS.rv(v, plantSrc(l, ps))}</b>${sub ? `<em>${sub}</em>` : ''}</div>`;
    setHTML($('srcKpi'), it('Output', `${f(P, 2)} MW`, `${f(amps(P, kv), 0)} A at ${f(kv, 2)} kV`) + it('Available', `${f(Pa, 2)} MW`, Pa - P > 0.05 ? `curtailed ${f(Pa - P, 2)} MW` : 'no curtailment') +
      (solar ? it('Irradiance', `${f(ps.src.irr, 0)} W/m²`, `module ${f(ps.src.tMod, 0)} °C`) : sl.type === 'wind' ? it('Wind', `${f(ps.src.wind, 1)} m/s`, 'hub height') : it('Flow', `${f(ps.src.flow * 100, 0)} %`, 'of design')) +
      it('Energy today', `${f(ss.units.reduce((a, i) => a + ps.src.units[i].eDay, 0), 1)} MWh`, `${ss.units.length} units`) + it('Units running', `${ss.units.filter(i => ps.src.units[i].p > 0.01).length} / ${ss.units.length}`, ss.units.some(i => ps.src.units[i].derate < 1) ? '1 derated' : 'all available'));
  }
  return { render, renderSrc };
}
