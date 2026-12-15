/**
 * BESS container single-line in SCADA style (GD-ESS 40 ft, drawings S-001 / E-001):
 *   three-winding TR → PCS#1 / PCS#2 → DC CB → DC BUS#1 / DC BUS#2 (2000 A, IMD) → per rack: fuse 210 A · rack CB · MC(+) → rack (17 packs + BPU)
 *   4 HVAC sections (2 × MC90 per 4 racks) · BSC-A / BSC-B (galvanically separate systems) · control panel · FSS.
 * Built once per container; update() only changes text, classes and fills so the flow animation runs smoothly.
 */
import { SITE_TOPOLOGY as TOPO, pcsLabel, trText } from '../src/topology.js';
import { PCS_TEXT } from '../src/mimic.js';

const UN = TOPO.unit, L = TOPO.limits, NS = 'http://www.w3.org/2000/svg';
const W = 1400, H = 790, SLOT = 76, X0 = [70, 730], BUSY = 268, RACK_T = 384, RACK_B = 560;
const PK_Y = p => RACK_B - 22 - (p + 1) * 7.6;          // pack p (0 = P01) above the BPU
const f = (v, d = 1) => Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toFixed(d) : '—';
const cx = (i, k) => X0[i] + 38 + k * SLOT;
const pcsX = i => X0[i] + 304;
const isRun = p => !!p && (p.state === 'chg' || p.state === 'dis');
export const packFill = t => (t < L.tempMin ? `rgba(var(--cold-rgb),${Math.min(0.9, 0.4 + (L.tempMin - t) * 0.12).toFixed(2)})` : t > L.tempMax ? `rgba(var(--hot-rgb),${Math.min(0.95, 0.45 + (t - L.tempMax) * 0.1).toFixed(2)})`
  : `rgba(var(--hot-rgb),${(0.06 + 0.3 * (t - L.tempMin) / (L.tempMax - L.tempMin)).toFixed(2)})`);

/** IEC switching device, vertical between y1 (top) and y2 (bottom). kind: 'cb' (× on the fixed contact) | 'mc' (contactor, ◡) | 'sw'. */
function swSym(id, x, y1, y2, kind) {
  let h = `<g id="${id}" class="bx-sw">`;
  h += `<line class="bx-c" x1="${x}" y1="${y1 - 6}" x2="${x}" y2="${y1}"/><line class="bx-c" x1="${x}" y1="${y2}" x2="${x}" y2="${y2 + 6}"/>`;
  h += `<line class="bx-blade bx-cl" x1="${x}" y1="${y2}" x2="${x}" y2="${y1}"/><line class="bx-blade bx-op" x1="${x}" y1="${y2}" x2="${x + (y2 - y1) * 0.5}" y2="${y1 + 3}"/>`;
  if (kind === 'cb') h += `<path class="bx-mark" d="M${x - 4} ${y1 - 4}l8 8M${x + 4} ${y1 - 4}l-8 8"/>`;
  if (kind === 'mc') h += `<path class="bx-mark" d="M${x - 4.5} ${y1}a4.5 4.5 0 0 0 9 0"/>`;
  return h + `<circle class="bx-piv" cx="${x}" cy="${y2}" r="1.8"/></g>`;
}
const fuse = (x, y) => `<rect class="bx-fuse" x="${x - 4}" y="${y}" width="8" height="20" rx="1"/><line class="bx-c" x1="${x}" y1="${y - 2}" x2="${x}" y2="${y + 22}"/>`;

/** Identity of a drawing: container + PCS type (the drawing is rebuilt when the station topology changes the PCS type). */
export const bessKey = n => `u${n}${UN.pcsPerUnit === 1 ? ':pe' : ''}`;

/** PE PCSK 4390: two-winding TR → one 690 V feeder → one PCS with two DC inputs (DC1 → BUS#1, DC2 → BUS#2). */
const PEB = { x: 520, w: 360, y: 92, h: 88, dcY: 152 };
function peHead(n) {
  const B = PEB, cxm = 700, inner = i => (i ? B.x + B.w : B.x);
  let h = `<line id="bx-hv" class="bx-cond" x1="${cxm}" y1="0" x2="${cxm}" y2="12"/><circle id="bx-tr0" class="bx-trc" cx="${cxm}" cy="26" r="14"/><circle id="bx-tr1" class="bx-trc" cx="${cxm}" cy="46" r="14"/>`;
  h += `<text class="bx-t9" x="724" y="22">TR ${trText(UN)} · ${UN.trRatio} · ${UN.trVector}</text><text class="bx-t8" x="724" y="34">from RMU H02 · 34.5 kV</text>`;
  h += `<line id="bx-lv0" class="bx-cond" x1="${cxm}" y1="60" x2="${cxm}" y2="${B.y}"/><text class="bx-t8" x="${cxm + 10}" y="80">${UN.lvLabel}</text><path id="bx-flac" class="bx-fl" d="M${cxm} ${B.y}V60"/>`;
  h += `<g id="bx-pcs0" class="bx-pcs" data-dnav="u${n}:pcs:A" role="button" tabindex="0"><rect class="bx-pbox" x="${B.x}" y="${B.y}" width="${B.w}" height="${B.h}" rx="3"/>
    <rect class="bx-isym" x="${cxm - 22}" y="${B.y + 34}" width="44" height="44"/><line class="bx-isym" x1="${cxm - 22}" y1="${B.y + 78}" x2="${cxm + 22}" y2="${B.y + 34}"/>
    <text class="bx-t8" x="${cxm - 14}" y="${B.y + 72}" transform="translate(16 -2)">=</text><text class="bx-t8" x="${cxm - 14}" y="${B.y + 48}">~</text>
    <text class="bx-t10b" x="${B.x + 10}" y="${B.y + 16}">${pcsLabel(UN, n)} · ${UN.pcsName}</text><text class="bx-tvm" x="${B.x + B.w - 10}" y="${B.y + 16}" text-anchor="end">${UN.pcsDcV.join('–')} V DC</text>
    <text class="bx-st" id="bx-ps0" x="${B.x + 10}" y="${B.y + 31}"></text><text class="bx-tv" id="bx-pv0" x="${B.x + B.w - 10}" y="${B.y + 31}" text-anchor="end"></text></g>`;
  [0, 1].forEach(i => { const tx = i ? B.x + B.w - 10 : B.x + 10, an = i ? 'end' : 'start';
    h += `<text class="bx-t8" x="${tx}" y="${B.dcY - 8}" text-anchor="${an}">DC input ${i + 1}</text><text class="bx-tv" id="bx-pdc${i}" x="${tx}" y="${B.dcY + 5}" text-anchor="${an}"></text><text class="bx-tvm" id="bx-pdcv${i}" x="${tx}" y="${B.dcY + 18}" text-anchor="${an}"></text>`;
    h += `<path class="bx-cond" id="bx-dc${i}" d="M${inner(i)} ${B.dcY}H${pcsX(i)}V198"/>`; });
  return h;
}

export function buildBessSvg(svg, u, opts = {}) {
  const E = !!opts.electrical;   // PMS Electrical system page: no HVAC sections / panels (shown in Thermal management and Safety systems)
  svg.setAttribute('viewBox', `0 0 ${W} ${E ? H - 108 : H}`);
  const n = u.n;
  let h = `<defs><marker id="bxAr" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0L8 4L0 8z" class="bx-arrow"/></marker></defs>`;
  // container outline + galvanic separation
  h += `<rect class="bx-ctr" x="30" y="188" width="${W - 60}" height="${H - 198}" rx="6"/><text class="bx-t8" x="${W - 42}" y="204" text-anchor="end">GD-ESS 40 ft · ${UN.containerMWh * 1000} kWh · 16 × ${UN.rackKWh} kWh</text>`;
  h += `<line class="bx-sep" x1="700" y1="212" x2="700" y2="${H - 14}"/><text class="bx-t8 bx-sept" transform="translate(712 ${H - 120}) rotate(-90)">GALVANIC SEPARATION</text>`;
  const pe = UN.pcsPerUnit === 1;
  if (pe) h += peHead(n);
  // transformer (three-winding, one LV winding per PCS)
  else h += `<line id="bx-hv" class="bx-cond" x1="704" y1="0" x2="704" y2="26"/><circle id="bx-tr0" class="bx-trc" cx="704" cy="40" r="15"/><circle id="bx-tr1" class="bx-trc" cx="690" cy="64" r="14"/><circle id="bx-tr2" class="bx-trc" cx="718" cy="64" r="14"/>`;
  if (!pe) h += `<text class="bx-t9" x="726" y="22">TR ${UN.trKVA} kVA · ${UN.trRatio} · ${UN.trVector}</text><text class="bx-t8" x="726" y="34">from RMU H02 · 34.5 kV</text>`;
  [0, 1].forEach(i => {
    const px = pcsX(i), lx = i ? 732 : 676, k = UN.banks[i];
    if (!pe) h += `<path id="bx-lv${i}" class="bx-cond" d="M${lx} 64H${px}V110"/><text class="bx-t8" x="${px + 8}" y="${i ? 60 : 60}">${UN.lvLabel}</text>`;
    // PCS
    if (!pe) h += `<g id="bx-pcs${i}" class="bx-pcs" data-dnav="u${n}:pcs:${k}" role="button" tabindex="0"><rect class="bx-pbox" x="${px - 86}" y="110" width="172" height="60" rx="3"/>
      <rect class="bx-isym" x="${px - 78}" y="118" width="40" height="40"/><line class="bx-isym" x1="${px - 78}" y1="158" x2="${px - 38}" y2="118"/>
      <text class="bx-t8" x="${px - 70}" y="131">=</text><text class="bx-t8" x="${px - 50}" y="153">~</text>
      <text class="bx-t10b" x="${px - 30}" y="126">PCS-${n}${k}</text><text class="bx-st" id="bx-ps${i}" x="${px - 30}" y="141"></text><text class="bx-tv" id="bx-pv${i}" x="${px - 30}" y="156"></text><text class="bx-tvm" id="bx-pr${i}" x="${px - 30}" y="167">${UN.pcsKVA} kVA</text></g>`;
    // DC CB
    h += `${pe ? '' : `<line class="bx-cond" id="bx-dc${i}" x1="${px}" y1="170" x2="${px}" y2="198"/>`}${swSym('bx-cb' + i, px, 204, 236, 'cb')}<line class="bx-cond" id="bx-dd${i}" x1="${px}" y1="242" x2="${px}" y2="${BUSY}"/>`;
    h += `<text class="bx-t8" x="${px - 14}" y="214" text-anchor="end">DC CB · ${UN.bus.dcCB}</text><text class="bx-st" id="bx-cbt${i}" x="${px - 14}" y="227" text-anchor="end"></text>`;
    h += `<text class="bx-tv" id="bx-dcv${i}" x="${px + 14}" y="222"></text><text class="bx-tvm" id="bx-dci${i}" x="${px + 14}" y="235"></text>`;
    // bus + IMD
    h += `<line id="bx-bus${i}" class="bx-bus" x1="${X0[i] + 6}" y1="${BUSY}" x2="${X0[i] + 602}" y2="${BUSY}"/>`;
    h += `<text class="bx-t10b" x="${X0[i] + 8}" y="${BUSY - 9}">DC BUS#${i + 1} · ${UN.bus.ratingA} A · BSC-${n}${k}</text>`;
    h += `<line class="bx-c" x1="${X0[i] + 570}" y1="${BUSY}" x2="${X0[i] + 570}" y2="${BUSY - 22}"/><rect class="bx-imd" x="${X0[i] + 538}" y="${BUSY - 44}" width="64" height="22" rx="11"/><text class="bx-t8" x="${X0[i] + 570}" y="${BUSY - 35}" text-anchor="middle">IMD</text><text class="bx-tv" id="bx-imd${i}" x="${X0[i] + 570}" y="${BUSY - 25}" text-anchor="middle" style="font-size:8px"></text>`;
    // flow along the bus towards the PCS and up
    h += `<path id="bx-fa${i}" class="bx-fl" d="M${X0[i] + 10} ${BUSY}H${px}V${pe ? `${PEB.dcY}H${i ? PEB.x + PEB.w : PEB.x}` : 170}"/><path id="bx-fb${i}" class="bx-fl" d="M${X0[i] + 598} ${BUSY}H${px}"/>`;
    // racks
    for (let r = 0; r < UN.racksPerBank; r++) {
      const x = cx(i, r), no = i * UN.racksPerBank + r + 1, id = `bx-r${i}-${r}`;
      h += `<line class="bx-cond bx-drop" id="${id}d" x1="${x}" y1="${BUSY}" x2="${x}" y2="284"/>${fuse(x, 286)}<line class="bx-c" x1="${x}" y1="306" x2="${x}" y2="312"/>`;
      h += swSym(id + 'cb', x, 318, 338, 'cb') + swSym(id + 'mc', x, 352, 370, 'mc') + `<line class="bx-c" x1="${x}" y1="376" x2="${x}" y2="${RACK_T}"/>`;
      if (r === 0) h += `<text class="bx-t7" x="${x + 8}" y="300">${UN.bus.rackFuseA} A</text><text class="bx-t7" x="${x + 13}" y="331">CB</text><text class="bx-t7" x="${x + 13}" y="364">MC+</text>`;
      h += `<g class="bx-rack" id="${id}" data-rack="${UN.banks[i]}:${r}" role="button" tabindex="0"><rect class="bx-rbox" id="${id}b" x="${x - 31}" y="${RACK_T}" width="62" height="${RACK_B - RACK_T}" rx="3"/>
        <text class="bx-t10b" x="${x}" y="${RACK_T + 12}" text-anchor="middle">Rack#${no}</text>`;
      // 17 packs stacked on the BPU (BPU at the bottom); P01 directly above the BPU
      for (let p = 0; p < UN.rack.packs; p++) { const y = PK_Y(p); h += `<rect class="bx-pk" id="${id}p${p}" x="${x - 22}" y="${y.toFixed(1)}" width="44" height="6.6"/>`; }
      h += `<rect class="bx-bpu" x="${x - 22}" y="${RACK_B - 20}" width="44" height="9"/><text class="bx-t6" x="${x}" y="${RACK_B - 13}" text-anchor="middle">BPU</text>`;
      h += `<path class="bx-mx" id="${id}mx" d="M0 0l6 -3.5v7z"/><path class="bx-mn" id="${id}mn" d="M0 0l6 -3.5v7z"/>`;
      h += `<rect class="bx-socbg" x="${x - 22}" y="${RACK_B - 8}" width="44" height="4"/><rect class="bx-socfg" id="${id}soc" x="${x - 22}" y="${RACK_B - 8}" width="0" height="4"/></g>`;
      h += `<text class="bx-tv b" id="${id}t1" x="${x}" y="${RACK_B + 13}" text-anchor="middle"></text><text class="bx-tvm" id="${id}t2" x="${x}" y="${RACK_B + 25}" text-anchor="middle"></text><text class="bx-tvm" id="${id}t3" x="${x}" y="${RACK_B + 37}" text-anchor="middle"></text><text class="bx-tv" id="${id}t4" x="${x}" y="${RACK_B + 49}" text-anchor="middle"></text>`;
    }
    // HVAC sections: 2 × MC90 serve 4 racks
    for (let j = 0; j < (E ? 0 : 2); j++) {
      const sx = X0[i] + j * 304, sec = i * 2 + j, sid = `bx-s${sec}`;
      h += `<rect class="bx-sec" x="${sx + 2}" y="622" width="${304 - 6}" height="96" rx="4"/><text class="bx-t9" x="${sx + 10}" y="637">SECTION ${sec + 1} · Rack#${sec * 4 + 1}–${sec * 4 + 4}</text><text class="bx-tv" id="${sid}air" x="${sx + 294}" y="637" text-anchor="end"></text>`;
      for (let q = 0; q < 2; q++) {
        const hv = sec * 2 + q + 1, tx = sx + 8 + q * 148, tid = `bx-h${hv}`;
        h += `<g class="bx-hv" id="${tid}" data-dnav="u${n}:hvac" role="button" tabindex="0"><rect class="bx-hbox" x="${tx}" y="644" width="140" height="68" rx="3"/>
          <text class="bx-t10b" x="${tx + 8}" y="659">HVAC-${hv}</text><text class="bx-st" id="${tid}m" x="${tx + 132}" y="659" text-anchor="end"></text>
          <text class="bx-tvm" id="${tid}a" x="${tx + 8}" y="674"></text><text class="bx-tvm" id="${tid}b" x="${tx + 8}" y="688"></text><text class="bx-tvm" id="${tid}c" x="${tx + 8}" y="702"></text></g>`;
        h += `<path class="bx-air" id="${tid}f" d="M${tx + 70} 621V${RACK_B + 52}" marker-end="url(#bxAr)"/>`;
      }
    }
    // BSC + panels
    h += `<g class="bx-bsc"${E ? ' transform="translate(0 -108)"' : ''}><rect class="bx-box" x="${X0[i] + 6}" y="730" width="290" height="46" rx="3"/><text class="bx-t10b" x="${X0[i] + 16}" y="746">BSC-${n}${k} · LGES Flex BSC</text><text class="bx-tvm" id="bx-bsc${i}" x="${X0[i] + 16}" y="761"></text><text class="bx-tvm" id="bx-bsc${i}b" x="${X0[i] + 16}" y="772"></text></g>`;
    if (!E) h += `<path class="bx-com" d="M${X0[i] + 150} 730V722"/>`;
  });
  if (!E) {
  h += `<g class="bx-panel" data-dnav="u${n}:mv" role="button" tabindex="0"><rect class="bx-box" x="${X0[0] + 310}" y="730" width="292" height="46" rx="3"/><text class="bx-t10b" x="${X0[0] + 320}" y="746">Control panel · GD-EMS</text><text class="bx-tvm" id="bx-cp" x="${X0[0] + 320}" y="761"></text><text class="bx-tvm" id="bx-cp2" x="${X0[0] + 320}" y="772"></text></g>`;
  h += `<g class="bx-panel" id="bx-fssg" data-dnav="u${n}:fss" role="button" tabindex="0"><rect class="bx-box" id="bx-fssb" x="${X0[1] + 310}" y="730" width="292" height="46" rx="3"/><text class="bx-t10b" x="${X0[1] + 320}" y="746">FSS · ${TOPO.unit.fss.panel}</text><text class="bx-st" id="bx-fss" x="${X0[1] + 320}" y="761"></text><text class="bx-tvm" id="bx-fss2" x="${X0[1] + 320}" y="772"></text></g>`;
  }
  svg.innerHTML = h;
  svg.dataset.key = bessKey(n);
}

export function updateBessSvg(svg, u, s, sel) {
  const $ = id => svg.querySelector('#' + id);
  const T = (id, t) => { const e = $(id); if (e && e.textContent !== t) e.textContent = t; };
  const C = (id, c) => { const e = $(id); if (e && e.getAttribute('class') !== c) e.setAttribute('class', c); };
  const A = (id, a, v) => { const e = $(id); if (e && e.getAttribute(a) !== String(v)) e.setAttribute(a, v); };
  const live = u.trLive;
  ['bx-hv', 'bx-lv0', 'bx-lv1'].forEach(k => C(k, 'bx-cond' + (live ? ' on' : '')));
  ['bx-tr0', 'bx-tr1', 'bx-tr2'].forEach(k => C(k, 'bx-trc' + (live ? ' on' : '')));
  const pe = UN.pcsPerUnit === 1;
  if (pe) {
    const p = u.pcs[0] ?? {}, run = isRun(p);
    C('bx-pcs0', `bx-pcs ${p.state ?? ''}`);
    T('bx-ps0', p.state === 'stby' && p.stateText ? p.stateText.toUpperCase() : PCS_TEXT[p.state] ?? '—');
    T('bx-pv0', `${f(Math.abs(p.pMW ?? NaN) * 1000, 0)} kW · ${f((p.q ?? NaN) * 1000, 0)} kVar · ${f(p.vac, 0)} V`);
    C('bx-flac', 'bx-fl' + (run && live ? ' on ' + p.state : ''));
    [0, 1].forEach(i => { const x = p.bus?.[i] ?? {}; T('bx-pdc' + i, `${f(Math.abs(x.pKw ?? NaN), 0)} kW`); T('bx-pdcv' + i, `${f(x.vBus, 0)} V · ${f(Math.abs(x.iA ?? NaN), 0)} A`); });
  }
  u.banks.forEach((b, i) => {
    const p = u.pcs[pe ? 0 : i] ?? {}, run = isRun(p), dir = p.state === 'dis' ? 'dis' : p.state === 'chg' ? 'chg' : '';
    if (!pe) {
      C('bx-pcs' + i, `bx-pcs ${p.state}${p.limited && run ? ' lim' : ''}`);
      T('bx-ps' + i, p.limited && run ? 'LIMITED 50 %' : PCS_TEXT[p.state]);
      T('bx-pv' + i, '');
    }
    const cbc = (b.dcb ? b.dcb === 'closed' : b.online > 0) && p.state !== 'fault';
    C('bx-cb' + i, 'bx-sw ' + (cbc ? 'closed' : 'open'));
    T('bx-cbt' + i, cbc ? 'CLOSED' : 'OPEN'); C('bx-cbt' + i, 'bx-st ' + (cbc ? '' : 'warn'));
    const busOn = b.online > 0;
    C('bx-bus' + i, 'bx-bus' + (busOn ? ' on' : '')); C('bx-dc' + i, 'bx-cond' + (cbc && live ? ' on' : '')); C('bx-dd' + i, 'bx-cond' + (busOn ? ' on' : ''));
    T('bx-dcv' + i, ''); T('bx-dci' + i, '');
    T('bx-imd' + i, busOn ? `${f(b.imdK / 1000, 2)} MΩ` : '—');
    C('bx-fa' + i, 'bx-fl' + (run && cbc ? ' on ' + dir : '')); C('bx-fb' + i, 'bx-fl' + (run && cbc ? ' on ' + dir : ''));
    b.rk.forEach((rk, r) => {
      const id = `bx-r${i}-${r}`, x = cx(i, r), on = rk.mc ?? b.online > 0;
      C(id + 'cb', 'bx-sw closed'); C(id + 'mc', 'bx-sw ' + (on ? 'closed' : 'open')); C(id + 'd', 'bx-cond bx-drop' + (on ? ' on' : ''));
      // only BSC register data: the packs holding the rack max / min temperature (30170+92/93) are coloured with 30170+89/90, the rest stay neutral
      for (let k = 0; k < UN.rack.packs; k++) A(`${id}p${k}`, 'style', k === rk.tLoc.max - 1 ? `fill:${packFill(rk.tmax)}` : k === rk.tLoc.min - 1 ? `fill:${packFill(rk.tmin)}` : '');
      const yOf = k => PK_Y(k) + 3.3;
      A(id + 'mx', 'transform', `translate(${x + 23} ${yOf(rk.tLoc.max - 1).toFixed(1)})`); A(id + 'mn', 'transform', `translate(${x + 23} ${yOf(rk.tLoc.min - 1).toFixed(1)})`);
      A(id + 'soc', 'width', (44 * rk.soc / 100).toFixed(1));
      const sv = rk.tmax > L.tempMax ? ' alarm' : rk.tmin < L.tempMin ? ' cold' : '', isSel = sel && sel.bank === b.id && sel.r === r;
      C(id + 'b', 'bx-rbox' + sv + (isSel ? ' sel' : '') + (r === b.hot && rk.tmax > L.tempMax - 1 ? ' hot' : ''));
      T(id + 't1', `${f(rk.soc)} %`); T(id + 't2', `${f(rk.v, 0)} V`); T(id + 't3', `${f(rk.i, 0)} A`); T(id + 't4', `${f(rk.tmax)} °C`);
      C(id + 't4', 'bx-tv' + (rk.tmax > L.tempMax ? ' alarm' : rk.tmin < L.tempMin ? ' cold' : ''));
    });
    T('bx-bsc' + i, b.online > 0 ? 'ONLINE' : 'OFFLINE'); C('bx-bsc' + i, 'bx-st ' + (b.online > 0 ? 'ok' : 'warn'));
    T('bx-bsc' + i + 'b', '');
    b.sec.forEach((sc, j) => { const k = i * 2 + j; T(`bx-s${k}air`, `room ${f(sc.air)} °C`); C(`bx-s${k}air`, 'bx-tv' + (sc.air > L.tempMax ? ' alarm' : sc.air < L.tempMin ? ' cold' : '')); });
  });
  u.hvac.forEach(hv => {
    const id = `bx-h${hv.id}`, mode = hv.status === 3 ? 'fault' : hv.forced ? 'standby' : !hv.on ? 'off' : hv.comp ? 'cool' : hv.heater ? 'heat' : 'fan';
    C(id, 'bx-hv ' + mode);
    T(id + 'm', { fault: 'FAULT', standby: 'FORCED STBY', off: 'OFF', cool: `COOL ${f(hv.pct * 100, 0)} %`, heat: 'HEAT', fan: 'FAN' }[mode]);
    T(id + 'a', `Ret ${f(hv.returnT)} · Sup ${f(hv.supplyT)} °C`);
    T(id + 'b', `Comp ${hv.comp ? f(hv.pct * 100, 0) + ' %' : 'off'}`);
    T(id + 'c', '');
    C(id + 'f', 'bx-air' + (mode === 'cool' ? ' cool' : mode === 'heat' ? ' heat' : mode === 'fan' ? ' fan' : ''));
  });
  T('bx-cp', '');
  T('bx-cp2', '');
  const F = u.fss, fst = F.released ? 'RELEASED' : F.imminent ? `RELEASE IN ${F.countdown ?? 0} s` : F.status.toUpperCase();
  T('bx-fss', `${fst} · ${F.mode === 'auto' ? 'Automatic & manual' : 'Manual only'}`); C('bx-fss', 'bx-st ' + (F.status === 'fire' ? 'alarm' : F.status === 'normal' ? 'ok' : 'warn'));
  T('bx-fss2', '');
  C('bx-fssb', 'bx-box' + (F.status === 'fire' ? ' alarm' : ''));
}
