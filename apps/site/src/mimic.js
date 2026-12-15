/**
 * Site layout × single-line mimic (framework-free SVG) with live power-flow direction.
 *
 *   const mimic = createSiteMimic(svgEl, SITE_TOPOLOGY, { onSelect: n => …, onCellSelect: id => … });
 *   mimic.update(state);           // every scan cycle
 *   mimic.setOverlay('soc');       // 'status' | 'soc' | 'soh' | 'temp'
 *   mimic.setSelected(3);
 *
 * state = {
 *   station: { H01:'closed'|'open'|'tripped', H02, H04, H05, es:{H01,H04,H05}, iA:{H01,H03,H04,H05}, kV, hz },
 *   poiMW,                       // + export (discharge) / − import (charge)
 *   feederMW: { A, B },          // signed like poiMW
 *   units: [{ n, rmu:{H01,H02,H03,es}, status?:{text,sev},
 *             banks:[{ id, soc, soh, vdc, tmax, tmin, dTdt10, dvmV, racks:[], dcb }],
 *             pcs:[{ id, state:'chg'|'dis'|'stby'|'rest'|'fault'|'off', pMW, igbtC, limited }] }],
 * }
 * Power flow: animated strokes follow the real path battery → DC → PCS → 690 V → TR → RMU → feeder → MV bus → H01 → POI.
 * Discharge runs towards the grid, charge runs towards the batteries (and uses a different colour).
 */
import { listUnits, pcsLabel, trText } from './topology.js';

const W = 1240, H = 950;

/* ───────── pure helpers ───────── */
export function computeEnergization(topo, state) {
  const st = state.station;
  const bus = st.H01 === 'closed';
  const feeders = {}, units = {};
  for (const [f, fd] of Object.entries(topo.feeders)) {
    feeders[f] = bus && st[fd.cell] === 'closed';
    let up = feeders[f];
    for (const n of fd.units) {
      const u = state.units.find(x => x.n === n);
      if (!u) { units[n] = { inLive: false, busLive: false, trLive: false, outLive: false }; up = false; continue; }
      const inLive = up, busLive = inLive && u.rmu.H01 === 'closed';
      units[n] = { inLive, busLive, trLive: busLive && u.rmu.H02 === 'closed', outLive: busLive && u.rmu.H03 === 'closed' };
      up = units[n].outLive;
    }
  }
  return { bus, aux: bus && st.H02 === 'closed', feeders, units };
}

/** Earthed conductors: a closed feeder earthing switch earths the cable and everything reached through closed RMU switches. */
export function computeEarthing(topo, state) {
  const out = { feeders: {}, units: {} };
  for (const [f, fd] of Object.entries(topo.feeders)) {
    let on = !!state.station.es?.[fd.cell];
    out.feeders[f] = on;
    for (const n of fd.units) {
      const u = state.units.find(x => x.n === n);
      if (!u) { out.units[n] = { inE: on, busE: false, outE: false, trE: false }; on = false; continue; }
      const busE = on && u.rmu.H01 === 'closed';
      out.units[n] = { inE: on, busE, outE: busE && u.rmu.H03 === 'closed', trE: (busE && u.rmu.H02 === 'closed') || !!u.rmu.es };
      on = out.units[n].outE;
    }
  }
  return out;
}

export function bankSeverity(b, L) {
  if (b.tmax > L.tempMax) return 'alarm';
  if ((b.tmin ?? b.tmax) < L.tempMin) return 'cold';
  if (b.dTdt10 >= L.dTdtWarn || b.dvmV >= L.dvWarn) return 'warn';
  return null;
}
export const rackSeverity = (t, L) => (t > L.tempMax ? 'alarm' : t < L.tempMin ? 'cold' : null);
export const PCS_TEXT = { dis: 'DISCHARGE', chg: 'CHARGE', stby: 'STANDBY', rest: 'REST', fault: 'FAULT', off: 'OFF', stop: 'STOPPED' };
export const POS_TEXT = { closed: 'Closed', open: 'Open', tripped: 'Tripped' };

export function defaultUnitStatus(u, L) {
  if (u.rmu.H02 !== 'closed' && u.rmu.es) return { text: 'MAINTENANCE · EARTHED', sev: 'maint' };
  const f = u.pcs.find(p => p.state === 'fault');
  if (f) return { text: `${f.kind === 'pe-bci' ? `PCS-${2 * u.n - 1}` : `PCS-${u.n}${f.id}`} FAULT`, sev: 'alarm' };
  const sv = u.banks.map(b => bankSeverity(b, L));
  if (sv.includes('alarm')) return { text: `TEMP HIGH · ${fmt(Math.max(...u.banks.map(b => b.tmax)))} °C`, sev: 'alarm' };
  if (sv.includes('cold')) return { text: `TEMP LOW · ${fmt(Math.min(...u.banks.map(b => b.tmin ?? b.tmax)))} °C`, sev: 'cold' };
  if (u.banks.some(b => b.dTdt10 >= L.dTdtWarn)) return { text: 'TEMP RISING', sev: 'warn' };
  if (sv.includes('warn')) return { text: 'CELL DEVIATION', sev: 'warn' };
  const run = u.pcs.filter(p => p.state === 'chg' || p.state === 'dis');
  if (run.length) return { text: `${PCS_TEXT[run[0].state]} · ${run.length}/${u.pcs.length} PCS`, sev: null };
  return { text: u.pcs.some(p => p.state === 'rest') ? 'REST' : 'STANDBY', sev: null };
}

const fmt = (v, d = 1) => Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toFixed(d) : '—';
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const tempFill = (t, L = { tempMin: 19, tempMax: 25 }) =>
  t > L.tempMax ? `rgba(var(--nm-hot-rgb),${(0.3 + clamp((t - L.tempMax) / 6, 0, 1) * 0.55).toFixed(3)})`
  : t < L.tempMin ? `rgba(var(--nm-cold-rgb),${(0.3 + clamp((L.tempMin - t) / 5, 0, 1) * 0.55).toFixed(3)})`
  : 'rgba(var(--nm-mid-rgb),0.16)';
const signedPcs = p => (p.state === 'dis' ? Math.abs(p.pMW) : p.state === 'chg' ? -Math.abs(p.pMW) : 0);   // the live adapter delivers a signed pMW, the simulator an absolute one

/* ───────── SVG primitives ───────── */
const X = (s, x) => (s === 'L' ? x : W - x);
const RX = (s, x, w) => (s === 'L' ? x : W - x - w);
const seg = (id, x1, y1, x2, y2, c = '') => `<line id="${id}" class="nm-cond ${c}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
const flow = (id, d) => `<path id="${id}" class="nm-fl" d="${d}"/>`;
const motor = (x, y) => `<g class="nm-motor"><circle cx="${x}" cy="${y}" r="5.2"/><text x="${x}" y="${y + 3}" text-anchor="middle">M</text></g>`;
const cbH = (id, cx, y) => `<g id="${id}" class="nm-sw nm-cb"><line class="nm-tm" x1="${cx - 10}" y1="${y}" x2="${cx - 5}" y2="${y}"/><line class="nm-tm" x1="${cx + 5}" y1="${y}" x2="${cx + 10}" y2="${y}"/><rect class="nm-bd" x="${cx - 5}" y="${y - 5}" width="10" height="10" rx="1"/></g>`;
const cbV = (id, x, cy) => `<g id="${id}" class="nm-sw nm-cb"><line class="nm-tm" x1="${x}" y1="${cy - 12}" x2="${x}" y2="${cy - 6}"/><line class="nm-tm" x1="${x}" y1="${cy + 6}" x2="${x}" y2="${cy + 12}"/><rect class="nm-bd" x="${x - 6}" y="${cy - 6}" width="12" height="12" rx="1"/></g>`;
const lbsH = (id, cx, y, s) => {
  const d = s === 'R' ? -1 : 1, a = cx - 11 * d, b = cx + 11 * d;
  return `<g id="${id}" class="nm-sw nm-lbs"><circle class="nm-dot" cx="${a}" cy="${y}" r="2.6"/><line class="nm-bl" x1="${b}" y1="${y - 5}" x2="${b}" y2="${y + 5}"/><line class="nm-bl nm-bc" x1="${a}" y1="${y}" x2="${b}" y2="${y}"/><line class="nm-bl nm-bo" x1="${a}" y1="${y}" x2="${b - 3 * d}" y2="${y - 10}"/></g>`;
};
const lbsV = (id, x, cy) => `<g id="${id}" class="nm-sw nm-lbs"><circle class="nm-dot" cx="${x}" cy="${cy + 12}" r="2.6"/><line class="nm-bl" x1="${x - 5}" y1="${cy - 12}" x2="${x + 5}" y2="${cy - 12}"/><line class="nm-bl nm-bc" x1="${x}" y1="${cy - 12}" x2="${x}" y2="${cy + 12}"/><line class="nm-bl nm-bo" x1="${x}" y1="${cy - 12}" x2="${x + 9}" y2="${cy + 9}"/></g>`;
/** Earthing switch: branch from conductor point (x,y) to the side (dir ±1), blade + earth symbol. Closed = blade down onto earth. */
const esw = (id, x, y, dir = -1, label = true) => {
  const bx = x + 16 * dir;
  return `<g id="${id}" class="nm-esw"><line class="nm-esl" x1="${x}" y1="${y}" x2="${bx}" y2="${y}"/><circle class="nm-esd" cx="${bx}" cy="${y}" r="2.2"/>`
    + `<line class="nm-esl nm-bc" x1="${bx}" y1="${y}" x2="${bx}" y2="${y + 11}"/><line class="nm-esl nm-bo" x1="${bx}" y1="${y}" x2="${bx + 8 * (dir || 1)}" y2="${y + 9}"/>`
    + `<line class="nm-esl" x1="${bx - 7}" y1="${y + 12}" x2="${bx + 7}" y2="${y + 12}"/><line class="nm-esl" x1="${bx - 4.5}" y1="${y + 15}" x2="${bx + 4.5}" y2="${y + 15}"/><line class="nm-esl" x1="${bx - 2}" y1="${y + 18}" x2="${bx + 2}" y2="${y + 18}"/>`
    + (label ? `<text class="nm-t8 nm-esx" x="${bx + 10 * dir}" y="${y + 4}" text-anchor="${dir < 0 ? 'end' : 'start'}">ES</text>` : '') + `</g>`;
};

/* ───────── builders ───────── */
function buildStation(topo, p) {
  const st = topo.station;
  let h = `<text class="nm-th" x="358" y="58" text-anchor="end">${st.name}</text><text class="nm-t" x="358" y="72" text-anchor="end">${st.rating}</text>`;
  const cx = i => 420 + i * 100;
  st.cells.forEach((c, i) => {
    const x = 370 + i * 100;
    h += `<rect class="nm-cell" x="${x}" y="40" width="100" height="134"/><text class="nm-th" x="${cx(i)}" y="20" text-anchor="middle" style="font-size:11px">${c.id}</text><text class="nm-t" x="${cx(i)}" y="32" text-anchor="middle">${c.label}</text>`;
  });
  h += seg(`${p}sbus`, 370, 62, 370 + st.cells.length * 100, 62, 'nm-mv nm-bus') + `<text class="nm-t8" x="374" y="56">${st.busLabel}</text>`;
  st.cells.forEach((c, i) => {
    const x = cx(i), id = `${p}st${c.id}`;
    if (c.kind === 'cb') {
      h += seg(id + 'a', x, 62, x, 88, 'nm-mv') + cbV(id, x, 100) + seg(id + 'b', x, 112, x, 174, 'nm-mv');
      if (c.motor) h += motor(x + 16, 100);
      if (c.ct) h += `<circle class="nm-ct" cx="${x}" cy="126" r="5.5"/><text class="nm-tv" id="${id}I" x="${x + 9}" y="129"></text>`;
      if (c.es) h += esw(id + 'es', x, 146, -1);
    }
    if (c.kind === 'lbs') {
      h += seg(id + 'a', x, 62, x, 88, 'nm-mv') + lbsV(id, x, 100) + seg(id + 'b', x, 112, x, 192, 'nm-mv');
      if (c.auxTr && topo.aux) {
        // AUX transformer below the cell → LV AUX panel (container + station auxiliaries)
        h += `<circle class="nm-trc" id="${p}atr1" cx="${x}" cy="200" r="8"/><circle class="nm-trc" id="${p}atr2" cx="${x}" cy="212" r="8"/>`;
        h += `<text class="nm-t8" x="${x - 13}" y="203" text-anchor="end">AUX TR ${topo.aux.trKVA} kVA</text><text class="nm-t8" x="${x - 13}" y="214" text-anchor="end">${topo.aux.trRatio}</text>`;
        h += `<path class="nm-cond" id="${id}lv" d="M${x} 220V245H470"/>` + flow(`${p}flAux`, `M${x} 62V245H470`);
        h += `<g class="nm-auxp" data-target="aux" tabindex="0" role="button" aria-label="AUX panel"><rect class="nm-auxbox" x="372" y="228" width="98" height="34" rx="2"/>`
          + `<text class="nm-t8" x="421" y="241" text-anchor="middle">AUX PANEL ${topo.aux.lvV} V</text><text class="nm-tv" id="${p}auxTxt" x="421" y="255" text-anchor="middle"></text></g>`;
      }
    }
    if (c.kind === 'vt') {
      h += seg(id + 'a', x, 62, x, 84, 'nm-mv') + `<rect x="${x - 3}" y="84" width="6" height="11" class="nm-vt"/>` + seg(id + 'b', x, 95, x, 102, 'nm-mv');
      h += `<circle class="nm-vt" cx="${x}" cy="109" r="7"/><circle class="nm-vt" cx="${x}" cy="119" r="7"/>`;
      h += `<text class="nm-tv" id="${id}I" x="${x}" y="141" text-anchor="middle"></text><text class="nm-tv" id="${p}vtTxt" x="${x}" y="153" text-anchor="middle"></text><text class="nm-tvm" id="${p}hzTxt" x="${x}" y="165" text-anchor="middle"></text>`;
      h += `<circle class="nm-ct" cx="${x - 30}" cy="62" r="5.5"/><text class="nm-t8" x="${x - 30}" y="80" text-anchor="middle">CT</text>`;
    }
  });
  // POI
  const inc = st.cells.findIndex(c => c.role === 'incomer'), icx = cx(inc);
  h += `<path id="${p}poiL" class="nm-cond nm-mv nm-live" d="M${icx} 174V204H196"/><circle cx="192" cy="204" r="4" class="nm-poi"/>`;
  h += `<text class="nm-th" x="182" y="200" text-anchor="end">${st.poiLabel}</text><text class="nm-tv" id="${p}poiTxt" x="182" y="215" text-anchor="end"></text>`;
  h += `<text class="nm-flowtag" id="${p}poiDir" x="182" y="230" text-anchor="end"></text>`;
  h += `<text class="nm-t8" x="${(icx + 196) / 2}" y="198" text-anchor="middle">${st.poiCable}</text>`;
  h += flow(`${p}flInc`, `M${icx} 62V174V204H196`);
  // feeders
  const lanes = { L: 604, R: 636 };
  const fs = Object.entries(topo.feeders).map(([f, fd]) => ({ f, fd, x: cx(st.cells.findIndex(c => c.id === fd.cell)) }));
  // the feeder whose cell is nearer the lanes turns first (upper run) so the two cables never cross
  const byX = fs.slice().sort((a, b) => a.x - b.x);
  fs.forEach(({ f, fd, x }) => {
    const lane = lanes[fd.side], y = byX[0].f === f ? 200 : 236;
    h += `<path id="${p}fd${f}" class="nm-cond nm-mv" d="M${x} 174V${y}H${lane}V254"/>`;
    // grid-direction flow: lane → feeder cable → feeder CB → bus → incomer column
    h += flow(`${p}flFd${f}`, `M${lane} 254V${y}H${x}V62H${icx}`);
    const Lft = fd.side === 'L', tx = Lft ? 596 : 644, a = Lft ? 'end' : 'start';
    h += `<text class="nm-t8" x="${tx}" y="254" text-anchor="${a}">${fd.cell} · BESS#${fd.units[0]}–${fd.units.at(-1)}</text>`;
    h += `<text class="nm-th" x="${tx}" y="266" text-anchor="${a}" style="font-size:11px">FEEDER ${f}</text><text class="nm-tvm" id="${p}fd${f}txt" x="${tx}" y="278" text-anchor="${a}"></text>`;
  });
  h += st.cells.map((c, i) => (c.kind === 'lbs' && !c.auxTr ? '' : `<rect class="nm-cellhit" tabindex="0" role="button" aria-label="${c.id} ${c.label}" data-cell="${c.id}" x="${371 + i * 100}" y="41" width="98" height="132" rx="2"/>`)).join('');
  return h;
}

/** One PE PCSK 4390 per container: DC input 1 ← BUS#1 (A), DC input 2 ← BUS#2 (B), one 690 V output → two-winding transformer. */
function buildPeBlock(U, u, p, { s, n, top, m, yA, yB }) {
  const k = `${p}${n}P`, px = RX(s, 318, 108), py = top + 20, inX = s === 'L' ? px + 5 : px + 103, inA = s === 'L' ? 'start' : 'end';
  let h = `<g id="${k}pc" class="nm-pcs" data-target="u${n}:pcs:A"><rect class="nm-pcsbox" x="${px}" y="${py}" width="108" height="96" rx="2"/>`;
  h += `<text class="nm-t8" x="${px + 54}" y="${py + 11}" text-anchor="middle">${pcsLabel(U, n)} · PE ${U.pcsKVA} kVA</text>`;
  [[yA, 'DC1'], [yB, 'DC2']].forEach(([y, l], i) => { h += `<text class="nm-t8" x="${inX}" y="${y + (i ? 1 : 4)}" text-anchor="${inA}">${l} <tspan class="nm-tvm" id="${k}i${i}"></tspan></text>`; });
  h += `<rect class="nm-isym" x="${px + 5}" y="${m - 12}" width="24" height="24"/><line class="nm-isym" x1="${px + 5}" y1="${m + 12}" x2="${px + 29}" y2="${m - 12}"/>`;
  h += `<text class="nm-t8" x="${px + 8}" y="${m - 3}" style="font-size:8px">=</text><text class="nm-t8" x="${px + 20}" y="${m + 10}" style="font-size:9px">~</text>`;
  h += `<text class="nm-tst" id="${k}ps" x="${px + 35}" y="${m - 1}"></text><text class="nm-tv" id="${k}pp" x="${px + 35}" y="${m + 12}"></text>`;
  h += `<text class="nm-tvm" id="${k}pt" x="${px + 54}" y="${py + 92}" text-anchor="middle"></text></g>`;
  h += seg(`${p}la${n}`, X(s, 426), m, X(s, 455), m) + flow(`${k}flAc`, `M${X(s, 426)} ${m}H${X(s, 455)}`);
  h += `<text class="nm-t8" x="${X(s, 440)}" y="${m + 14}" text-anchor="middle">${U.lvLabel}</text>`;
  h += `<circle class="nm-trc" id="${p}tr1${n}" cx="${X(s, 465)}" cy="${m}" r="10"/><circle class="nm-trc" id="${p}tr2${n}" cx="${X(s, 479)}" cy="${m}" r="10"/>`;
  h += `<text class="nm-t8" x="${X(s, 472)}" y="${m - 27}" text-anchor="middle">TR</text><text class="nm-t8" x="${X(s, 472)}" y="${m - 17}" text-anchor="middle">${trText(U)}</text>`;
  return h;
}

function buildUnit(topo, u, p) {
  const s = u.side, n = u.n, U = topo.unit;
  const top = 294 + u.row * 130, m = top + 68, yA = top + 42, yB = top + 94;
  const cx0 = RX(s, 20, 260), lane = X(s, 604), hx = s === 'L' ? 10 : 642;
  let h = `<g id="${p}u${n}" class="nm-unit" tabindex="0" role="button" aria-label="BESS#${n} details" data-unit="${n}">`;
  h += `<rect class="nm-hit" data-target="u${n}" x="${hx}" y="${top - 4}" width="588" height="128"/><rect class="nm-selbox" x="${hx}" y="${top - 4}" width="588" height="128" rx="6"/>`;
  h += `<text class="nm-th" x="${cx0}" y="${top + 11}">BESS#${n}</text><text class="nm-ust" id="${p}ust${n}" x="${cx0 + 56}" y="${top + 11}"></text>`;
  h += `<rect class="nm-cont" x="${cx0}" y="${top + 18}" width="260" height="100" rx="2"/>`;
  [[0, 0], [254, 0], [0, 94], [254, 94]].forEach(([dx, dy]) => (h += `<rect class="nm-cast" x="${cx0 + dx}" y="${top + 18 + dy}" width="6" height="6" rx="1"/>`));
  h += `<rect class="nm-hatch" x="${cx0 + 1}" y="${top + 19}" width="258" height="98"/>`;
  U.banks.forEach((b, i) => {
    const hy = top + 18 + i * 50, k = `${p}${n}${b}`;
    h += `<g data-target="u${n}:battery:${b}"><rect class="nm-bankfill" id="${k}bk" x="${cx0 + 1}" y="${hy + 1}" width="258" height="48"/>`;
    h += `<text class="nm-th" x="${cx0 + 11}" y="${hy + 30}" style="font-size:13px">${b}</text>`;
    h += `<text class="nm-tv" id="${k}t1" x="${cx0 + 28}" y="${hy + 19}"></text><text class="nm-tvm" id="${k}t2" x="${cx0 + 28}" y="${hy + 33}"></text>`;
    h += `<rect class="nm-socbg" x="${cx0 + 28}" y="${hy + 40}" width="145" height="3"/><rect class="nm-socfg" id="${k}sb" x="${cx0 + 28}" y="${hy + 40}" width="0" height="3"/>`;
    const rw = Math.min(10, (76 - 2.5 * (U.racksPerBank - 1)) / U.racksPerBank);
    for (let r = 0; r < U.racksPerBank; r++) h += `<rect class="nm-rack" id="${k}r${r}" x="${cx0 + 182 + r * (rw + 2.5)}" y="${hy + 10}" width="${rw}" height="30" rx="1.5"/>`;
    h += `<rect class="nm-bo" id="${k}bo" x="${cx0 + 2}" y="${hy + 2}" width="256" height="46" rx="1"/></g>`;
  });
  h += `<line class="nm-div" x1="${cx0}" y1="${top + 68}" x2="${cx0 + 260}" y2="${top + 68}"/>`;
  const onePcs = U.pcsPerUnit === 1;             // PE PCSK 4390: one PCS with two DC inputs
  U.banks.forEach((b, i) => {
    const y = i ? yB : yA, k = `${p}${n}${b}`;
    h += seg(`${k}dc1`, X(s, 280), y, X(s, 289), y, 'nm-live') + seg(`${k}dc2`, X(s, 309), y, X(s, 318), y) + cbH(`${k}qf`, X(s, 299), y);
    h += `<text class="nm-t8" x="${X(s, 299)}" y="${y - 9}" text-anchor="middle">DC</text>`;
    h += flow(`${k}flDc`, `M${X(s, 280)} ${y}H${X(s, 318)}`);
    if (onePcs) return;
    const px = RX(s, 318, 108), py = top + 20 + i * 52;
    h += `<g id="${k}pc" class="nm-pcs" data-target="u${n}:pcs:${b}"><rect class="nm-pcsbox" x="${px}" y="${py}" width="108" height="44" rx="2"/>`;
    h += `<rect class="nm-isym" x="${px + 5}" y="${py + 9}" width="24" height="24"/><line class="nm-isym" x1="${px + 5}" y1="${py + 33}" x2="${px + 29}" y2="${py + 9}"/>`;
    h += `<text class="nm-t8" x="${px + 8}" y="${py + 18}" style="font-size:8px">=</text><text class="nm-t8" x="${px + 20}" y="${py + 31}" style="font-size:9px">~</text>`;
    h += `<text class="nm-tst" id="${k}ps" x="${px + 35}" y="${py + 13}"></text><text class="nm-tv" id="${k}pp" x="${px + 35}" y="${py + 26}"></text><text class="nm-tvm" id="${k}pt" x="${px + 35}" y="${py + 39}"></text>`;
    h += `<text class="nm-t8" x="${px + 104}" y="${py + 26}" text-anchor="end">${n}${b}</text></g>`;
    h += flow(`${k}flAc`, `M${X(s, 426)} ${y}H${X(s, 446)}V${m + (i ? 8 : -8)}H${X(s, 455)}`);
  });
  if (onePcs) {
    h += buildPeBlock(U, u, p, { s, n, top, m, yA, yB });
  } else {
  // double-secondary transformer Dy11y11: one LV winding per PCS (no common LV bus)
  h += seg(`${p}la${n}`, X(s, 426), yA, X(s, 446), yA) + seg(`${p}lv${n}`, X(s, 446), yA, X(s, 446), m - 8) + seg(`${p}lt${n}`, X(s, 446), m - 8, X(s, 455), m - 8);
  h += seg(`${p}lb${n}`, X(s, 426), yB, X(s, 446), yB) + seg(`${p}lvb${n}`, X(s, 446), yB, X(s, 446), m + 8) + seg(`${p}ltb${n}`, X(s, 446), m + 8, X(s, 455), m + 8);
  h += `<text class="nm-t8" x="${X(s, 446)}" y="${yB + 15}" text-anchor="middle">2 × ${U.lvLabel}</text>`;
  h += `<circle class="nm-trc" id="${p}tr1${n}" cx="${X(s, 464)}" cy="${m - 8}" r="9"/><circle class="nm-trc" id="${p}tr3${n}" cx="${X(s, 464)}" cy="${m + 8}" r="9"/><circle class="nm-trc" id="${p}tr2${n}" cx="${X(s, 478)}" cy="${m}" r="11"/>`;
  h += `<text class="nm-t8" x="${X(s, 474)}" y="${m - 31}" text-anchor="middle">${U.trKVA} kVA</text><text class="nm-t8" x="${X(s, 474)}" y="${m - 21}" text-anchor="middle">${U.trVector}</text>`;
  }
  h += seg(`${p}hv${n}`, X(s, 489), m, X(s, 530), m, 'nm-mv');
  h += flow(`${p}flHv${n}`, `M${X(s, 489)} ${m}H${X(s, 560)}`);
  // RMU
  h += `<rect class="nm-rmubox" x="${RX(s, 512, 76)}" y="${top + 14}" width="76" height="108" rx="3"/><text class="nm-t8" x="${X(s, 550)}" y="${top + 129}" text-anchor="middle">RMU</text>`;
  const by = u.last ? m : top + 102;
  h += seg(`${p}rb${n}`, X(s, 560), top + 34, X(s, 560), by, 'nm-mv nm-bus');
  h += cbH(`${p}h2${n}`, X(s, 540), m) + seg(`${p}h2b${n}`, X(s, 550), m, X(s, 560), m, 'nm-mv') + motor(X(s, 540), m - 15);
  h += esw(`${p}es${n}`, X(s, 523), m, 0, false).replace('nm-esw"', 'nm-esw nm-esv"');
  h += seg(`${p}h1a${n}`, X(s, 560), top + 34, X(s, 571), top + 34, 'nm-mv') + lbsH(`${p}h1${n}`, X(s, 582), top + 34, s) + seg(`${p}h1b${n}`, X(s, 593), top + 34, lane, top + 34, 'nm-mv');
  h += flow(`${p}flUp${n}`, `M${X(s, 560)} ${m}V${top + 34}H${lane}`);
  if (!u.last) {
    h += seg(`${p}h3a${n}`, X(s, 560), top + 102, X(s, 571), top + 102, 'nm-mv') + lbsH(`${p}h3${n}`, X(s, 582), top + 102, s) + seg(`${p}h3b${n}`, X(s, 593), top + 102, lane, top + 102, 'nm-mv');
    h += flow(`${p}flDn${n}`, `M${lane} ${top + 102}H${X(s, 560)}V${m}`);
  }
  const lx = s === 'L' ? 562 : 648;
  h += `<text class="nm-t8" x="${lx}" y="${top + 25}">H01</text><text class="nm-t8" x="${X(s, 547)}" y="${m + 18}" text-anchor="middle">H02</text>`;
  if (!u.last) h += `<text class="nm-t8" x="${lx}" y="${top + 118}">H03</text>`;
  h += `<rect class="nm-hit" data-target="u${n}:mv" x="${RX(s, 455, 140)}" y="${top + 10}" width="140" height="118"/>`;
  h += `</g>`;
  const prev = u.row === 0 ? 254 : 294 + (u.row - 1) * 130 + 102;
  h += seg(`${p}ln${n}`, lane, prev, lane, top + 34, 'nm-mv');
  h += flow(`${p}flLn${n}`, `M${lane} ${top + 34}V${prev}`);
  return h;
}

/* ───────── factory ───────── */
let instance = 0;
export function createSiteMimic(svg, topo, opts = {}) {
  const p = `nm${++instance}_`;
  const L = { ...topo.limits, ...opts.limits };
  const units = listUnits(topo);
  let overlay = opts.overlay || 'status', selected = opts.selected ?? null, last = null;

  const rows = Math.max(...Object.values(topo.feeders).map(fd => fd.units.length), 1);
  svg.setAttribute('viewBox', `0 0 ${W} ${Math.min(H, 300 + rows * 130)}`);      // as tall as the longest feeder
  svg.classList.add('nm');
  svg.innerHTML = `<defs><pattern id="${p}hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" class="nm-hatchline"/></pattern></defs>`
    + buildStation(topo, p) + units.map(u => buildUnit(topo, u, p)).join('');
  svg.querySelectorAll('.nm-hatch').forEach(el => el.setAttribute('fill', `url(#${p}hatch)`));

  const el = id => svg.querySelector('#' + p + id);
  const live = (id, on) => el(id)?.classList.toggle('nm-live', !!on);
  const earth = (id, on) => el(id)?.classList.toggle('nm-earthed', !!on);
  const sw = (id, pos) => { const e = el(id); if (!e) return; e.classList.toggle('nm-open', pos !== 'closed'); e.classList.toggle('nm-tripped', pos === 'tripped'); };
  const cls = (e, base, extra) => e && e.setAttribute('class', base + (extra ? ' ' + extra : ''));
  const fl = (id, mw) => { const e = el(id); if (!e) return; const on = Math.abs(mw) > 0.02; e.setAttribute('class', 'nm-fl' + (on ? (mw > 0 ? ' nm-on nm-dis' : ' nm-on nm-chg') : '')); };

  const pick = e => {
    const c = e.target.closest('.nm-cellhit'); if (c) { opts.onCellSelect?.(c.dataset.cell); return; }
    const tg = e.target.closest('[data-target]')?.dataset.target ?? (e.target.closest('.nm-unit') ? 'u' + e.target.closest('.nm-unit').dataset.unit : null);
    if (tg && opts.onTarget) { const m = /^u(\d+)/.exec(tg); if (m) setSelected(+m[1]); opts.onTarget(tg); return; }
    const g = e.target.closest('.nm-unit'); if (g) { setSelected(+g.dataset.unit); opts.onSelect?.(+g.dataset.unit); }
  };
  const onKey = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(e); } };
  svg.addEventListener('click', pick); svg.addEventListener('keydown', onKey);

  function setSelected(n) { selected = n; svg.querySelectorAll('.nm-unit').forEach(g => g.classList.toggle('nm-sel', +g.dataset.unit === n)); }
  function setOverlay(mode) { overlay = mode; if (last) update(last); }
  function overlayFill(b) {
    if (overlay === 'soc') return `rgba(var(--nm-seq-rgb),${(0.05 + clamp(b.soc / 100, 0, 1) * 0.7).toFixed(3)})`;
    if (overlay === 'soh') return `rgba(var(--nm-seq-rgb),${(0.05 + clamp((b.soh - 90) / 10, 0, 1) * 0.7).toFixed(3)})`;
    if (overlay === 'temp') return tempFill(b.tmax > L.tempMax ? b.tmax : (b.tmin ?? b.tmax) < L.tempMin ? b.tmin : b.tmax, L);
    return '';
  }

  /** PE PCSK 4390: one block, the two DC inputs from the BCI busbar values (3123 + 5(m−1), + = discharge). */
  function updatePe(n, pc) {
    const k = `${n}P`, run = pc.state === 'chg' || pc.state === 'dis', sp = signedPcs(pc);
    if (!el(k + 'pc')) return;
    fl(k + 'flAc', sp);
    ['A', 'B'].forEach((b, i) => {
      const kw = pc.bus?.[i]?.pKw;
      fl(`${n}${b}flDc`, run ? (Number.isFinite(kw) ? kw / 1000 : sp / 2) : 0);
      el(`${k}i${i}`).textContent = Number.isFinite(kw) ? `${fmt(Math.abs(kw), 0)} kW` : '—';
    });
    cls(el(k + 'pc'), 'nm-pcs', pc.state === 'fault' ? 'nm-fault' : pc.state === 'off' || pc.state === 'stop' ? 'nm-off' : '');
    el(k + 'ps').textContent = pc.state === 'stby' && pc.stateText ? pc.stateText.toUpperCase() : PCS_TEXT[pc.state] ?? '—';
    el(k + 'pp').textContent = run ? `${fmt(Math.abs(pc.pMW), 2)} MW` : '— MW';
    el(k + 'pt').textContent = `${Number.isFinite(pc.modulesOn) ? `MOD ${pc.modulesOn}/4 · ` : ''}${fmt(pc.igbtC, 0)} °C`;
  }

  function update(state) {
    last = state;
    const E = computeEnergization(topo, state), G = computeEarthing(topo, state), st = state.station;
    live('sbus', E.bus);
    for (const c of topo.station.cells) {
      const id = 'st' + c.id;
      live(id + 'a', E.bus);
      if (c.kind === 'cb' || c.kind === 'lbs') sw(id, st[c.id]);
      if (c.kind === 'vt') live(id + 'b', E.bus);
      if (c.role === 'incomer') { live(id + 'a', true); live(id + 'b', true); }
      if (c.role === 'feeder') { live(id + 'b', E.feeders[c.feeder]); earth(id + 'b', G.feeders[c.feeder]); }
      if (c.role === 'aux') live(id + 'b', E.aux);
      if (c.es) el(id + 'es').classList.toggle('nm-closed', !!st.es?.[c.id]);
      const it = el(id + 'I'); if (it) it.textContent = st.iA ? `${c.kind === 'vt' ? 'I ' : ''}${fmt(st.iA[c.id] ?? 0, 0)} A` : '';
    }
    const poi = state.poiMW ?? 0;
    el('poiTxt').textContent = `${fmt(st.kV, 2)} kV · ${fmt(Math.abs(poi))} MW`;
    const dir = el('poiDir'); dir.textContent = Math.abs(poi) < 0.05 ? 'NO POWER FLOW' : poi > 0 ? 'EXPORT → GRID' : 'IMPORT ← GRID';
    dir.setAttribute('class', 'nm-flowtag' + (Math.abs(poi) < 0.05 ? '' : poi > 0 ? ' nm-dis' : ' nm-chg'));
    const vt = el('vtTxt'); if (vt) { vt.textContent = `${fmt(st.kV, 2)} kV`; el('hzTxt').textContent = `${fmt(st.hz, 2)} Hz`; }
    fl('flInc', poi);
    if (el('auxTxt')) {
      const a = state.aux ?? {}, on = E.aux && a.live !== false;
      el('auxTxt').textContent = !on ? 'NO SUPPLY' : Number.isFinite(a.kW) ? `${fmt(a.kW, 1)} kW` : '—';
      ['atr1', 'atr2', 'stH02lv'].forEach(k => live(k, on));
      el('flAux').setAttribute('class', 'nm-fl' + (on && (a.kW ?? 0) > 0.5 ? ' nm-on nm-aux' : ''));
    }

    for (const [f, fd] of Object.entries(topo.feeders)) {
      live('fd' + f, E.feeders[f]); earth('fd' + f, G.feeders[f]);
      const fmw = state.feederMW?.[f] ?? 0;
      el(`fd${f}txt`).textContent = `${fmt(Math.abs(fmw))} MW`;
      fl('flFd' + f, fmw);
      // cumulative power from the end of the feeder towards the station
      let cum = 0;
      for (const n of [...fd.units].reverse()) {
        const u = state.units.find(x => x.n === n);
        if (!u) continue;                       // drawing still has the template units, the state already the real ones
        const own = u.pcs.reduce((a, q) => a + signedPcs(q), 0);
        fl('flDn' + n, cum);
        cum += own;
        fl('flUp' + n, cum); fl('flLn' + n, cum); fl('flHv' + n, own);
      }
    }

    for (const meta of units) {
      const n = meta.n, u = state.units.find(x => x.n === n), e = E.units[n], g = el('u' + n), q = G.units[n];
      if (!u || !e || !q) continue;
      const status = u.status || defaultUnitStatus(u, L);
      const ust = el('ust' + n); ust.textContent = status.text; cls(ust, 'nm-ust', status.sev ? 'nm-sev-' + status.sev : '');
      g.classList.toggle('nm-maint', status.sev === 'maint' || !!u.rmu.es);
      g.classList.toggle('nm-isolated', u.rmu.H02 === 'tripped');
      g.classList.toggle('nm-sel', selected === n);
      live('ln' + n, e.inLive); live('h1b' + n, e.inLive); live('h1a' + n, e.busLive); live('rb' + n, e.busLive); live('h2b' + n, e.busLive);
      live('h3a' + n, e.busLive); live('h3b' + n, e.outLive);
      ['hv', 'tr1', 'tr2', 'tr3', 'lv', 'lt', 'la', 'lb', 'lvb', 'ltb'].forEach(k => live(k + n, e.trLive));
      earth('ln' + n, q.inE); earth('h1b' + n, q.inE); earth('h1a' + n, q.busE); earth('rb' + n, q.busE); earth('h2b' + n, q.busE); earth('h3a' + n, q.busE); earth('h3b' + n, q.outE);
      ['hv', 'tr1', 'tr2', 'tr3'].forEach(k => earth(k + n, q.trE));
      sw('h1' + n, u.rmu.H01); sw('h2' + n, u.rmu.H02); if (!meta.last) sw('h3' + n, u.rmu.H03);
      el('es' + n).classList.toggle('nm-closed', !!u.rmu.es);
      if (topo.unit.pcsPerUnit === 1) updatePe(n, u.pcs[0] ?? {});
      u.banks.forEach((b, i) => {
        const k = `${n}${b.id}`, pc = u.pcs[i] ?? {}, bs = bankSeverity(b, L), bf = el(k + 'bk');
        if (!bf || !el(k + 'bo')) return;
        if (overlay === 'status') { bf.style.fill = ''; cls(bf, 'nm-bankfill', bs ? 'nm-sev-' + bs : ''); }
        else { cls(bf, 'nm-bankfill'); bf.style.fill = overlayFill(b); }
        cls(el(k + 'bo'), 'nm-bo', bs ? 'nm-sev-' + bs : '');
        el(k + 't1').textContent = `SOC ${fmt(b.soc)}%   SOH ${fmt(b.soh)}%`;
        el(k + 't2').textContent = `${fmt(b.vdc, 0)} V   Tmax ${fmt(b.tmax)} °C`;
        el(k + 'sb').setAttribute('width', (145 * clamp(b.soc || 0, 0, 100) / 100).toFixed(1));
        b.racks.forEach((t, r) => { const rk = el(`${k}r${r}`); if (!rk) return; rk.style.fill = tempFill(t, L); const rs = rackSeverity(t, L); cls(rk, 'nm-rack', rs ? 'nm-sev-' + rs : ''); });
        sw(k + 'qf', b.dcb); live(k + 'dc2', b.dcb === 'closed');
        if (topo.unit.pcsPerUnit === 1) return;
        const run = pc.state === 'chg' || pc.state === 'dis', sp = signedPcs(pc);
        fl(k + 'flDc', sp); fl(k + 'flAc', sp);
        cls(el(k + 'pc'), 'nm-pcs', pc.state === 'fault' ? 'nm-fault' : pc.state === 'off' ? 'nm-off' : pc.limited && run ? 'nm-lim' : '');
        el(k + 'ps').textContent = pc.limited && run ? `LIMITED · ${PCS_TEXT[pc.state]}` : PCS_TEXT[pc.state];
        el(k + 'pp').textContent = run ? `${fmt(Math.abs(pc.pMW), 2)} MW` : '— MW';
        el(k + 'pt').textContent = `IGBT ${fmt(pc.igbtC, 0)} °C`;
      });
    }
  }

  return { el: svg, update, setSelected, setOverlay, getOverlay: () => overlay,
    destroy() { svg.removeEventListener('click', pick); svg.removeEventListener('keydown', onKey); svg.innerHTML = ''; } };
}
