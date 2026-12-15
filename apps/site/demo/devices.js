/**
 * Devices view: MV station cells, AUX transformer + panel, and per group Battery (2 busbars × 8 racks), PCS, HVAC, RMU & TR.
 * Targets (also produced by mimic clicks): 'st:H01'…'st:H05' · 'aux' · 'u3' · 'u3:battery[:A|B]' · 'u3:pcs[:A|B]' · 'u3:hvac' · 'u3:mv'
 */
import { cellSvg } from '../src/sg-svg.js';
import { SITE_TOPOLOGY as TOPO } from '../src/topology.js';
import { tempFill, rackSeverity, PCS_TEXT, POS_TEXT } from '../src/mimic.js';
import { RACK_STATE, BSC_RACK_REGISTERS, rackAddr } from '../src/registers/lges-flex-bsc-jf1.js';
import { buildBessSvg, updateBessSvg, bessKey, packFill } from './bess-scada.js';
import { unitPcsText, pcsLabel, trText } from '../src/topology.js';
import { containerSvg } from './container-view.js';
import * as RS from '../src/regsrc.js';
import { AUX_DEVICES } from '../src/registers/aux-devices.js';
const { rv } = RS;
import { decodePcsFaults, PCS_REGISTERS, PCS_OP_STATUS, hex } from '../src/registers/wattox-mpcs.js';
import { HVAC_POWER } from '../src/registers/hvac-mc90.js';
import { JF1_TEST } from '../src/thermal.js';
import { createTrendChart } from '../src/charts.js';
import { icon } from '../src/icons.js';

const L = TOPO.limits, UN = TOPO.unit, AUX = TOPO.aux;
const f = (v, d = 1) => Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toFixed(d) : '—';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const setHTML = (el, html) => { if (el && el._h !== html) { el.innerHTML = html; el._h = html; } };
const tag = (sev, txt) => `<span class="tag ${sev ? 'c-' + sev : 'c-muted'}">${esc(txt)}</span>`;
const isRun = p => !!p && (p.state === 'chg' || p.state === 'dis');
/** Module map colour: blue below the band, red above, and a light warm tint inside the band so the JF1 spread stays visible. */
const modFill = t => (t < L.tempMin ? `rgba(var(--cold-rgb),${Math.min(0.85, 0.35 + (L.tempMin - t) * 0.12).toFixed(2)})` : t > L.tempMax ? `rgba(var(--hot-rgb),${Math.min(0.9, 0.4 + (t - L.tempMax) * 0.1).toFixed(2)})`
  : `rgba(var(--hot-rgb),${(0.04 + 0.26 * (t - L.tempMin) / (L.tempMax - L.tempMin)).toFixed(2)})`);
const tsev = t => (t > L.tempMax ? 'alarm' : t < L.tempMin ? 'cold' : '');
const sgnP = p => (isRun(p) ? (p.state === 'chg' ? -1 : 1) * Math.abs(p.pMW) : 0);
/** Unit pages in two groups: the battery container (reached through its own EMS – tunnel) and the power conversion / MV equipment. */
const CONT_TABS = [['battery', 'Electrical system'], ['hvac', 'Thermal management'], ['fss', 'Safety systems']];
/** PE PCSK 4390 + BCI: konteyner başına tek PCS (iki DC girişi) — tek sekme. */
const isPe = u => u?.pcs?.[0]?.kind === 'pe-bci';
const PWR_TABS = (n, u) => (isPe(u) ? [['pcs:A', `${pcsLabel(UN, n)} · PE 4390`], ['mv', 'RMU & TR']] : [['pcs:A', `PCS-${n}A`], ['pcs:B', `PCS-${n}B`], ['mv', 'RMU & TR']]);
const UNIT_TABS = (n, u) => [...CONT_TABS, ...PWR_TABS(n, u)];
const tabOn = (sel, k) => (k.includes(':') ? `${sel.tab}:${sel.bank}` === k : sel.tab === k);

/** Parse a target string into the Devices selection. */
export function parseTarget(t) {
  if (!t) return null;
  if (t === 'aux' || t === 'st:H02') return { kind: 'aux' };
  if (t.startsWith('st:')) return { kind: 'st', id: t.slice(3) };
  if (t === 'pcsfleet') return { kind: 'fleet' };
  const m = /^u(\d+)(?::(\w+))?(?::([AB]))?$/.exec(t);
  return m ? { kind: 'unit', n: +m[1], tab: m[2] ?? 'battery', bank: m[3] ?? (m[2] === 'pcs' ? 'A' : null) } : null;
}

export function createDevicesView({ $, sim, ems = false, gate = null }) {   // ems: container console – no tunnel / MV pages / duplicate controls; navigation is the equipment tree
  const D = { sel: { kind: 'unit', n: 3, tab: 'battery', bank: null }, thBank: 'A', rack: null, pack: null };
  const chart = createTrendChart($('chTherm'), {
    title: 'Container · cell temperature, room air and ambient', unit: '°C', yMin: 5, yMax: 35, yTicks: [5, 10, 15, 20, 25, 30, 35], decimals: 1, height: 220,
    shade: ['cool', 'heat'], shadeLabel: { cool: 'HVAC cooling', heat: 'HVAC heating' },
    limits: [{ value: L.tempMax, label: `Upper ${L.tempMax} °C`, cls: 'hot' }, { value: L.tempMin, label: `Lower ${L.tempMin} °C`, cls: 'cold' }],
    series: [{ band: ['tmin', 'tmax'], label: 'Cells min–max (32 racks)', cls: 'c-thot' }, { key: 'tavg', label: 'Cell average', cls: 'c-soc' },
      { key: 'air', label: 'Room air (avg)', cls: 'c-sp', dash: true }, { key: 'amb', label: 'Ambient', cls: 'c-tcold', dash: true }],
  });


  const pcsPCfg = {}, mtPCfg = {};                 // chart settings that follow the ratings of the active station
  const pcsCh = {
    p: createTrendChart($('chPcsP'), Object.assign(pcsPCfg, { title: 'Active / reactive power (+ discharge / − charge)', unit: 'MW', yMin: -2, yMax: 2, yTicks: [-2, -1, 0, 1, 2], decimals: 3, height: 170,
      limits: [{ value: UN.pcsMaxMW, label: `${UN.pcsKVA} kVA`, cls: 'hot' }, { value: -UN.pcsMaxMW, label: `−${UN.pcsKVA} kVA`, cls: 'hot' }],
      series: [{ key: 'p', label: 'P measured', cls: 'c-pow', area: true }, { key: 'sp', label: 'Setpoint', cls: 'c-sp', dash: true }, { key: 'q', label: 'Q (Mvar)', cls: 'c-soc' }] })),
    t: createTrendChart($('chPcsT'), { title: 'Temperatures', unit: '°C', yMin: 10, yMax: 90, yTicks: [10, 30, 50, 70, 90], decimals: 1, height: 170,
      limits: [{ value: 80, label: 'IGBT / module 80 °C', cls: 'hot' }], series: [{ key: 'igbt', label: 'IGBT / module max', cls: 'c-thot' }, { key: 'reactor', label: 'Reactor', cls: 'c-soc' }] }),
  };
  const mtCh = {
    p: createTrendChart($('chMtP'), Object.assign(mtPCfg, { title: 'Active & reactive power at H03 (+ export / − import)', unit: 'MW · Mvar', yMin: -32, yMax: 32, yTicks: [-30, -15, 0, 15, 30], decimals: 2, height: 190, shade: ['rest'], shadeLabel: { rest: 'Rest' },
      series: [{ key: 'p', label: 'P (MW)', cls: 'c-pow', area: true }, { key: 'sp', label: 'P setpoint', cls: 'c-sp', dash: true }, { key: 'q', label: 'Q (Mvar)', cls: 'c-soc' }] })),
    v: createTrendChart($('chMtV'), { title: 'Line voltage', unit: 'kV', yMin: 33.5, yMax: 35.5, yTicks: [33.5, 34, 34.5, 35, 35.5], tickDecimals: 1, decimals: 2, height: 150,
      limits: [{ value: TOPO.station.nominalKV, label: `${TOPO.station.nominalKV} kV` }], series: [{ key: 'kv', label: 'U L-L', cls: 'c-thot' }] }),
    f: createTrendChart($('chMtF'), { title: 'Frequency', unit: 'Hz', yMin: 49.9, yMax: 50.1, yTicks: [49.9, 49.95, 50, 50.05, 50.1], tickDecimals: 2, decimals: 3, height: 150,
      limits: [{ value: 50.01, label: '+10 mHz' }, { value: 49.99, label: '−10 mHz' }], series: [{ key: 'hz', label: 'f', cls: 'c-soc' }] }),
    pf: createTrendChart($('chMtPF'), { title: 'Power factor', unit: '', yMin: 0.9, yMax: 1.0, yTicks: [0.9, 0.925, 0.95, 0.975, 1], tickDecimals: 3, decimals: 3, height: 150, series: [{ key: 'pf', label: 'PF', cls: 'c-pow' }] }),
  };

  function open(target) {
    const p = parseTarget(target); if (!p) return;
    if (p.kind === 'unit' && (D.sel.kind !== 'unit' || D.sel.n !== p.n)) D.rack = null;
    D.sel = p; if (p.kind === 'unit' && p.bank) D.thBank = p.bank;
    if (p.kind === 'unit' && p.tab === 'battery' && p.bank) D.rack = { bank: p.bank, r: 0 };
    D.scrollTo = p.kind === 'unit' && p.bank && p.tab === 'battery' ? 'bxSvg' : null;
  }

  /* ── tree ── */
  function tree(s) {
    const sel = D.sel, st = s.station;
    const item = (t, label, sub, active, extra = '') => `<button type="button" class="ti ${active ? 'on' : ''}" data-dnav="${t}" aria-current="${active ? 'true' : 'false'}">${label}${sub ? `<small>${sub}</small>` : ''}${extra}</button>`;
    let h = `<div class="tg"><h4>${TOPO.station.name}</h4>`;
    for (const c of TOPO.station.cells) {
      if (c.kind === 'cb') continue;   // incomer and feeder breakers: shown and operated in Site layout only
      if (c.role === 'aux') { h += item('aux', `${c.id} · AUX TR & panel`, `${AUX.trKVA} kVA · ${f(s.aux.kW, 1)} kW`, sel.kind === 'aux'); continue; }
      const pos = c.kind === 'cb' ? `CB ${POS_TEXT[st[c.id]].toLowerCase()}${st.es[c.id] ? ' · earthed' : ''}` : `${f(s.meter.pMW, 2)} MW`;
      h += item('st:' + c.id, `${c.id} · ${c.label}`, pos, sel.kind === 'st' && sel.id === c.id, c.kind === 'cb' && st[c.id] !== 'closed' ? '<i class="dot w"></i>' : '');
    }
    const nRun = s.units.reduce((a, u) => a + u.pcs.filter(isRun).length, 0), nF = s.units.reduce((a, u) => a + u.pcs.filter(p => p.state === 'fault').length, 0);
    h += `</div><div class="tg"><h4>Power conversion</h4>${item('pcsfleet', `PCS fleet · ${s.units.reduce((a, x) => a + (x.pcs?.length || 2), 0)} × ${s.units.some(isPe) ? 'PE 4390' : '1725'} kVA`, `${nRun} running${nF ? ` · ${nF} fault` : ''}`, sel.kind === 'fleet', nF ? '<i class="dot a"></i>' : '')}`;
    h += `</div><div class="tg"><h4>Battery groups</h4>`;
    for (const u of s.units) {
      const on = sel.kind === 'unit' && sel.n === u.n;
      h += item('u' + u.n, `BESS#${u.n}`, `Feeder ${u.feeder} · ${esc(u.status.text.toLowerCase())}`, on, u.status.sev ? `<i class="dot ${u.status.sev === 'alarm' ? 'a' : u.status.sev === 'maint' ? 'm' : 'w'}"></i>` : '');
      if (on) { const b = ([k, l]) => `<button type="button" class="ts ${tabOn(sel, k) ? 'on' : ''}" data-dnav="u${u.n}:${k}">${l}</button>`;
        h += `<div class="tsub"><small>Container</small>${[['battery', 'Electrical'], ['hvac', 'Thermal'], ['fss', 'Safety']].map(b).join('')}<small>Power &amp; MV</small>${PWR_TABS(u.n, u).map(b).join('')}</div>`; }
    }
    return h + '</div>';
  }

  /* ── MV station cell ── */
  function stationCell(s, id) {
    const c = TOPO.station.cells.find(x => x.id === id), st = s.station, m = s.meter;
    let h = `<div class="dh2"><div><h2>${c.id} · ${c.label}</h2><p class="dsub">${TOPO.station.name} · ${TOPO.station.rating}${c.ct ? ' · CT ' + c.ct : ''}</p></div>
      ${c.kind === 'cb' ? '<span class="dsub">Switching: Site layout › click the cell › Operate MV Cell</span>' : ''}</div>`;
    if (c.kind === 'vt') {
      h += `<div class="mgrid g4"><div><small>Active power</small><b class="num">${rv(`${f(m.pMW, 2)} MW`, RS.nomap(`${c.id} ${c.kind === 'vt' ? 'metering · energy meter' : 'protection relay'}`, 'Active power'))}</b><em>${m.pMW >= 0 ? 'Export to grid' : 'Import from grid'}</em></div><div><small>Reactive power</small><b class="num">${rv(`${f(m.qMvar, 2)} Mvar`, RS.nomap(`${c.id} ${c.kind === 'vt' ? 'metering · energy meter' : 'protection relay'}`, 'Reactive power'))}</b></div><div><small>Power factor</small><b class="num">${rv(`${f(m.pf, 3)}`, RS.nomap(`${c.id} ${c.kind === 'vt' ? 'metering · energy meter' : 'protection relay'}`, 'Power factor'))}</b></div><div><small>Frequency</small><b class="num">${rv(`${f(m.hz, 2)} Hz`, RS.nomap(`${c.id} ${c.kind === 'vt' ? 'metering · energy meter' : 'protection relay'}`, 'Frequency'))}</b></div>
        <div><small>Energy exported</small><b class="num">${rv(`${f(m.eExpMWh, 1)} MWh`, RS.nomap(`${c.id} ${c.kind === 'vt' ? 'metering · energy meter' : 'protection relay'}`, 'Energy exported'))}</b></div><div><small>Energy imported</small><b class="num">${rv(`${f(m.eImpMWh, 1)} MWh`, RS.nomap(`${c.id} ${c.kind === 'vt' ? 'metering · energy meter' : 'protection relay'}`, 'Energy imported'))}</b></div><div><small>POI closed-loop trim</small><b class="num">${rv(`${f((s.trim ?? 0) * 1000, 0)} kW`, RS.nomap(`${c.id} ${c.kind === 'vt' ? 'metering · energy meter' : 'protection relay'}`, 'POI closed-loop trim'))}</b><em>H03 residual integrator</em></div><div><small>AUX load (in POI)</small><b class="num">${rv(`${f(s.aux.kW, 1)} kW`, RS.nomap(`${c.id} ${c.kind === 'vt' ? 'metering · energy meter' : 'protection relay'}`, 'AUX load (in POI)'))}</b></div></div>
        <table class="dt meter"><thead><tr><th>CT ${c.ct} · VT ${c.vt}</th><th>L1</th><th>L2</th><th>L3</th></tr></thead><tbody>
        <tr><td>Current</td>${m.iA.map(v => `<td>${f(v, 1)} A</td>`).join('')}</tr><tr><td>Voltage (line-line)</td>${m.vkV.map(v => `<td>${f(v, 2)} kV</td>`).join('')}</tr><tr><td>CT secondary</td>${m.iA.map(v => `<td>${f(v * 5 / c.ctPrimary, 3)} A</td>`).join('')}</tr></tbody></table>`;
      return h;
    }
    const cb = st[c.id], es = st.es[c.id], fd = c.feeder ? TOPO.feeders[c.feeder] : null, i = st.iA[c.id] ?? 0, inc = TOPO.station.cells.find(x => x.role === 'incomer');
    h += `<div class="sgrow"><div class="sgwrap sgcard">${cellSvg({ id: c.id, label: c.label, cb, es, i, busLive: c.role === 'incomer' || !inc || st[inc.id] === 'closed', ctLabel: c.ct, downLabel: c.role === 'incomer' ? 'from POI' : fd ? `Feeder ${c.feeder} cable` : c.label })}</div>
    <div class="mgrid g2"><div><small>Breaker${c.motor ? ' · motorised' : ''}</small><b class="${cb === 'closed' ? '' : 'c-warn'}">${POS_TEXT[cb]}</b></div><div><small>Earthing switch · ${c.esMotor ? 'motorised' : 'manual'}</small><b class="${es ? 'c-maint' : ''}">${es ? 'Closed' : 'Open'}</b></div>
      <div><small>Current (CT)</small><b class="num">${rv(`${f(i, 1)} A`, RS.nomap(`${c.id} ${c.kind === 'vt' ? 'metering · energy meter' : 'protection relay'}`, 'Current (CT)'))}</b><em>${f(i * 5 / c.ctPrimary, 3)} A secondary · ${c.ctPrimary}/5</em></div><div><small>${fd ? `Feeder ${c.feeder} power` : 'Site power'}</small><b class="num">${f(fd ? s.feederMW[c.feeder] ?? 0 : s.poiMW, 2)} MW</b><em>${f(st.kV, 2)} kV · ${f(st.hz, 2)} Hz</em></div></div></div>`;
    if (fd) h += `<h4>Groups on Feeder ${c.feeder}</h4><table class="dt"><thead><tr><th>Group</th><th>Status</th><th>RMU H02</th><th>P MW</th><th>SOC</th></tr></thead><tbody>${fd.units.map(n => { const u = s.units.find(x => x.n === n); return `<tr><td><button type="button" class="link" data-dnav="u${n}">BESS#${n}</button></td><td class="txt">${tag(u.status.sev, u.status.text)}</td><td>${POS_TEXT[u.rmu.H02]}</td><td>${f(u.pcs.reduce((a, p) => a + sgnP(p), 0), 2)}</td><td>${f((u.banks[0].soc + u.banks[1].soc) / 2)} %</td></tr>`; }).join('')}</tbody></table>`;
    return h;
  }

  /* ── AUX transformer + panel ── */
  /** EMS: the container AUX panel (PM5340 on the container feeder) – the station AUX transformer belongs to the PMS. */
  function auxPanelEms(s) {
    const u = s.units[0], k = u.auxKW, a = s.aux, live = a.live, M = id => RS.aux('AUXM', `PM5340-${u.n}`, id);
    const pf = 0.95, kvar = k.total * Math.tan(Math.acos(pf)), iA = k.total * 1000 / (Math.sqrt(3) * (a.v || 400) * pf);
    const nc = u.hvac.filter(h => h.comp).length, nh = u.hvac.filter(h => h.heater).length;
    const row = (l, v, sub = '') => `<tr><td class="txt">${l}${sub ? `<small>${sub}</small>` : ''}</td><td>${f(v, 2)}</td><td class="barh"><i style="width:${f(v / Math.max(0.1, k.total) * 100, 0)}%"></i></td></tr>`;
    return `<div class="dh2"><div><h2>AUX panel · container C01</h2><p class="dsub">400 V / 230 V auxiliary supply of the container (fed from the station AUX panel) · network analyser ${esc(AUX_DEVICES.AUXM?.model ?? 'PM5340')} on the incomer</p></div>${live ? tag('ok', 'SUPPLIED') : tag('alarm', 'NO SUPPLY')}</div>
      <div class="mgrid g4"><div><small>Active power</small><b class="num">${rv(`${f(k.total, 2)} kW`, M('auxm.active_power_total'))}</b><em>${f(u.auxKWh, 1)} kWh today</em></div><div><small>Reactive power</small><b class="num">${rv(`${f(kvar, 2)} kvar`, M('auxm.reactive_power_total'))}</b><em>PF ${rv(f(pf, 2), M('auxm.power_factor_total'))}</em></div>
        <div><small>Voltage L-L</small><b class="num">${rv(`${f(a.v, 0)} V`, M('auxm.voltage_l_l_avg'))}</b><em>${rv(`${f(a.hz, 2)} Hz`, M('auxm.frequency'))}</em></div><div><small>Current (avg)</small><b class="num">${rv(`${f(iA, 1)} A`, M('auxm.current_avg'))}</b><em>3-phase</em></div></div>
      <h4>Loads <small>split is an estimate – the analyser measures the total</small></h4>
      <div class="tblwrap"><table class="dt aux"><thead><tr><th class="tl">Load</th><th>kW</th><th class="barh">Share</th></tr></thead><tbody>
      ${row('HVAC', k.hvac, `${nc} cooling · ${nh} heating / ${u.hvac.length}`)}${row('Rack fans', k.fans)}${row('Control (UPS)', k.ctl)}${row('DC switches', k.dccb)}${row('Lighting', k.light)}
      <tr class="sum"><td>Total</td><td><b>${f(k.total, 2)}</b></td><td></td></tr></tbody></table></div>
      <p class="dsub">The MC90 Modbus map has no power register, so HVAC kW is estimated from compressor / fan / heater status (${HVAC_POWER.ratedKW} kW @L35/L35, heater ${HVAC_POWER.heaterKW} kW). The total is the PM5340 Active Power Total (register 3060 → PDU 3059, FC03).</p>`;
  }
  function auxPanel(s) {
    if (ems) return auxPanelEms(s);
    const a = s.aux, live = a.live, kva = Math.hypot(a.kW, a.kvar), ld = kva / AUX.trKVA * 100;
    const lbl = Object.fromEntries(UN.auxLoads.map(x => [x.key, x]));
    const max = Math.max(1, ...s.units.map(u => u.auxKW.total));
    let h = `<div class="dh2"><div><h2>AUX transformer & LV panel</h2><p class="dsub">Fed from station cell H02 (aux disconnector) · ${AUX.trKVA} kVA · ${AUX.trRatio} · ${AUX.trVector} · ${AUX.lvV} V / 230 V · one feeder per container + station auxiliaries</p></div>${live ? tag('ok', 'SUPPLIED') : tag('alarm', 'NO SUPPLY')}</div>
      <div class="mgrid g4"><div><small>Active power</small><b class="num">${rv(`${f(a.kW, 1)} kW`, RS.nomap('AUX panel network analyzer (400 V)', 'Active power'))}</b><em>${f(a.eKWh, 0)} kWh total</em></div><div><small>Reactive power</small><b class="num">${rv(`${f(a.kvar, 1)} kvar`, RS.nomap('AUX panel network analyzer (400 V)', 'Reactive power'))}</b><em>PF ${f(a.pf ?? 1, 3)}</em></div>
        <div><small>Voltage · current</small><b class="num">${rv(`${f(a.v, 0)} V`, RS.nomap('AUX panel network analyzer (400 V)', 'Voltage · current'))}</b><em>${f(a.iA ?? 0, 0)} A · ${f(a.hz, 2)} Hz</em></div><div><small>Transformer loading</small><b class="num ${ld > 90 ? 'c-alarm' : ld > 75 ? 'c-warn' : ''}">${rv(`${f(ld, 0)} %`, RS.nomap('AUX panel network analyzer (400 V)', 'Transformer loading'))}</b><em>${f(kva, 1)} / ${AUX.trKVA} kVA</em></div></div>
      <p class="dsub">The POI closed loop includes this load: the PCS setpoint is corrected so the H03 meter reads exactly the requested power (discharge: PCS = (P + AUX) / η, charge: PCS = (P − AUX) · η).</p>
      <div class="tblwrap"><table class="dt aux"><thead><tr><th>Feeder</th><th>HVAC</th><th>Rack fans</th><th>Control (UPS)</th><th>DC CB</th><th>Light</th><th>Total kW</th><th>Today kWh</th><th class="barh">Share</th></tr></thead><tbody>
      ${s.units.map(u => { const k = u.auxKW, nc = u.hvac.filter(h => h.comp).length, nh = u.hvac.filter(h => h.heater).length;
        return `<tr><td><button type="button" class="link" data-dnav="u${u.n}:hvac">BESS#${u.n}</button><small>${nc} cooling · ${nh} heating / ${u.hvac.length}</small></td><td>${f(k.hvac, 2)}</td><td>${f(k.fans, 2)}</td><td>${f(k.ctl, 2)}</td><td>${f(k.dccb, 2)}</td><td>${f(k.light, 2)}</td><td><b>${rv(f(k.total, 2), RS.aux('AUXM', `PM5340-${u.n}`, 'auxm.active_power_total'))}</b></td><td>${f(u.auxKWh, 1)}</td><td class="barh"><i style="width:${f(k.total / max * 100, 0)}%"></i></td></tr>`; }).join('')}
      <tr><td>Station<small>${esc(AUX.station)}</small></td><td colspan="5"></td><td><b>${f(a.stationKW, 2)}</b></td><td></td><td></td></tr>
      <tr class="sum"><td>Total</td><td>${f(s.units.reduce((x, u) => x + u.auxKW.hvac, 0), 1)}</td><td>${f(s.units.reduce((x, u) => x + u.auxKW.fans, 0), 1)}</td><td>${f(s.units.reduce((x, u) => x + u.auxKW.ctl, 0), 1)}</td><td>${f(s.units.reduce((x, u) => x + u.auxKW.dccb, 0), 2)}</td><td>${f(s.units.reduce((x, u) => x + u.auxKW.light, 0), 2)}</td><td><b>${f(a.kW, 1)}</b></td><td>${f(s.units.reduce((x, u) => x + u.auxKWh, 0), 0)}</td><td></td></tr>
      </tbody></table></div>
      <p class="dsub">Source: GDESS Calculation_BESS_03.02.2026 › AUX Power Requirement. The MC90 Modbus map has no power register, so HVAC kW is estimated from compressor / fan / heater status (${HVAC_POWER.ratedKW} kW @L35/L35, heater ${HVAC_POWER.heaterKW} kW); the container feeder total (Total kW) is read from the container PM5340 (Active Power Total, register 3060 → PDU 3059, FC03); the split per load is an estimate.</p>`;
    void lbl;
    return h;
  }

  /* ── unit pages ── */
  function unitHead(u) {
    const cont = ['battery', 'hvac', 'fss'].includes(D.sel.tab ?? 'battery');
    const seg = (tabs, label, extra = '') => `<div class="ug"><small>${label}</small><div class="seg" role="group" aria-label="${label}">${tabs.map(([k, l]) => `<button type="button" data-dnav="u${u.n}:${k}" aria-pressed="${tabOn(D.sel, k)}">${l}</button>`).join('')}</div>${extra}</div>`;
    if (ems) return `<div class="dh2"><div><h2>Container C01</h2><p class="dsub">${UN.container} · 2 galvanically separate DC systems × ${UN.racksPerBank} racks · ${UN.rackKWh} kWh/rack · ${f(UN.containerMWh * 1000, 0)} kWh · DC side of 2 × PCS ${UN.pcsKVA} kVA</p></div></div>`;
    const gk = 'elec:' + u.n, gOn = !gate || gate.on(gk), tb = D.sel.tab ?? 'battery';
    const op = tb === 'battery' ? `<span class="eop-g">${gate ? gate.html(gk, `BESS#${u.n} DC switches and rack contactors`) : ''}<button type="button" class="btn sm eop-btn" data-dlg="E${u.n}" ${gOn ? 'title="DC switches and rack contactors"' : 'disabled title=\'Switch "Manual operation" on first\''}>Operate · electrical</button></span>`
      : tb === 'hvac' && gate ? `<span class="eop-g">${gate.html('hvac:' + u.n, `BESS#${u.n} HVAC units`)}</span>` : '';
    return `<div class="dh2"><div><h2>BESS#${u.n} ${tag(u.status.sev, u.status.text)}${cont ? ` <button type="button" class="btn sm tunbtn" data-tunnel="BESS#${u.n}" title="Open the battery container's EMS through the tunnel service">⇄ Use tunnel</button>` : ''}</h2><p class="dsub">Feeder ${u.feeder} · ${UN.container} · 2 galvanically separate DC systems × ${UN.racksPerBank} racks · ${UN.rackKWh} kWh/rack · ${f(UN.containerMWh * 1000, 0)} kWh · ${unitPcsText(UN)} · TR ${trText(UN)} ${UN.trRatio}</p></div>
      <div class="ugs">${seg(CONT_TABS, 'Battery container', op)}${seg(PWR_TABS(u.n, u), 'Power conversion & MV')}</div></div>`;
  }

  /* ── battery: SCADA container drawing + rack / pack detail ── */
  const BATTERY_SKELETON = n => `<div id="bxHead"></div><div class="bsum" id="bxSum"></div>
    <div class="bx-wrap"><svg class="bx" id="bxSvg" role="img" aria-label="BESS#${n} container single-line"></svg></div>
    <p class="dsub">Click a rack for its detail. ▶ red / blue = pack with the rack max / min temperature.</p>
    <div id="bxRack"></div><div id="bxTable"></div>`;

  function busSummary(u) {
    const pc = u.pcs;
    return u.banks.map((b, i) => { const B = id => RS.bsc(u.n, b.id, id), Pq = id => RS.pcs(u.n, b.id, id);
      return `<div class="${D.sel.bank === b.id ? 'focus' : ''}"><h4>DC BUS#${i + 1} · BSC-${u.n}${b.id}${ems ? '' : ` · ${isPe(u) ? `${pcsLabel(UN, u.n)} DC input ${i + 1}` : `PCS-${u.n}${b.id}`}`}</h4><dl class="kv2">
      <dt>BSC state</dt><dd>${rv(esc(b.bscStateText ?? '—'), B('bank.state'))}</dd><dt>Racks online</dt><dd>${rv(`${b.online ?? '—'} / ${UN.racksPerBank}`, B('bank.online'))}</dd><dt>SOC · SOH</dt><dd>${b.online ? `${rv(`${f(b.soc)} %`, B('bank.soc'))} · ${rv(`${f(b.soh)} %`, B('bank.soh'))}` : `${rv('—', B('bank.soc'))} · ${rv('—', B('bank.soh'))} <small class="c-muted">no online rack</small>`}</dd>
      <dt>DC</dt><dd>${b.online ? `${rv(`${f(b.vdc, 0)} V`, B('bank.vdc'))} · ${rv(`${f(b.idc, 0)} A`, B('bank.idc'))}` : `${rv(`${f(b.vdc, 0)} V`, B('bsc.vAnticipated'))} <small class="c-muted">anticipated · contactors open</small>`}</dd>${ems ? `<dt>DC power</dt><dd>${rv(`${f(b.vdc * b.idc / 1e6, 2)} MW`, RS.calc('DC voltage × DC current of the BSC (+ discharge)', [B('bank.vdc'), B('bank.idc')]))}</dd>` : `${isPe(u) ? `<dt>P (${pcsLabel(UN, u.n)} DC ${i + 1})</dt><dd>${rv(`${f(pc[0].bus[i].pKw, 0)} kW`, RS.raw(pcsLabel(UN, u.n), String(3123 + 5 * i), `Busbar ${i + 1} Power`))}</dd>` : `<dt>P (PCS-${u.n}${b.id})</dt><dd>${rv(`${f(sgnP(pc[i]), 2)} MW`, Pq('pcs.p'))}</dd>`}`}<dt>Chg / dis limit</dt><dd>${rv(f(b.chgLimit * 1000, 0), B('bank.chgLimit'))} / ${rv(`${f(b.disLimit * 1000, 0)} kW`, B('bank.disLimit'))}</dd>
      <dt>Cell T max · min</dt><dd class="${tsev(b.tmax) ? 'c-' + tsev(b.tmax) : ''}">${rv(f(b.tmax), B('bank.tmax'))} · ${rv(`${f(b.tmin)} °C`, B('bank.tmin'))}</dd><dt>Cell V max · min</dt><dd>${rv(f(Math.max(...b.rk.map(r => r.cvmax)), 3), B('bank.cellVmax'))} · ${rv(`${f(Math.min(...b.rk.map(r => r.cvmin)), 3)} V`, B('bank.cellVmin'))}</dd>
      <dt>Insulation · Bender IMD</dt><dd>${rv(b.online ? f(b.imdK / 1000, 2) + ' MΩ' : '—', RS.aux('IMD', `IMD-${u.n}${b.id}`, 'imd.insulation_resistance'))} <small class="c-muted">(IMD, not BSC)</small></dd></dl></div>`; }).join('');
  }

  /** LGES diagnosis thresholds, JF1 1CP Turkey rack system (Diagnosis_GDE_JF1 v1.1.0). */
  const DIAG = [['Cell over-voltage', 'W 3.70 V · F1 3.80 V · F2 4.00 V'], ['Cell under-voltage', 'W 2.40 V · F1 2.30 V'], ['Cell ΔV in a pack (SOC > 98 %)', 'W 290 mV · F1 319 mV'], ['Cell ΔV in a pack (SOC < 20 %)', 'W 480 mV · F1 528 mV'],
    ['Pack avg cell ΔV in a rack', 'W 332 mV'], ['Rack over-temperature', 'W 49 °C · F1 58 °C'], ['Rack under-temperature', 'W 0 °C · F1 −10 °C'], ['Rack temperature deviation', 'W 10 °C'], ['Rack current (charge / discharge)', 'W 210 A · F1 231 A'], ['Min pack SOH', 'Alarm 56 % · F1 55 %']];

  /* ── pack model: LGES Grid JF1 1CP Pack EP077170PCB2 (Product Specification Rev AE) ── */
  const PK = UN.pack, pn = k => `P${String(k + 1).padStart(2, '0')}`;
  /** Schematic top view of one pack: front (fan, PBMS, fuse, terminals) + 4 × CMA 3P6S → 24 series groups of 3 cells. Only register data is overlaid. */
  function packSvg(rk, k) {
    const W = 1000, H = 330, X0 = 40, X1 = 960, Y0 = 26, Y1 = 300, FX = X0 + 92, cmaW = (X1 - FX - 12 - 3 * 14) / 4;
    const vx = rk.cvLoc.max.pack === k + 1 ? rk.cvLoc.max.cell : 0, vn = rk.cvLoc.min.pack === k + 1 ? rk.cvLoc.min.cell : 0;
    let g = `<svg class="pk" viewBox="0 0 ${W} ${H}" role="img" aria-label="${PK.name} ${pn(k)} schematic">`;
    g += `<rect class="pk-case" x="${X0}" y="${Y0}" width="${X1 - X0}" height="${Y1 - Y0}" rx="6"/>`;
    g += `<text class="pk-t b" x="${X0}" y="16">${pn(k)} · ${PK.name} ${PK.model} · ${PK.config} · ${PK.cells} cells · ${PK.dimMM.depth} × ${PK.dimMM.width} × ${PK.dimMM.height} mm · ${PK.kg} kg</text>`;
    // front end: fan, PBMS + comm port, fuse, (+)/(−) terminals
    g += `<rect class="pk-front" x="${X0 + 4}" y="${Y0 + 4}" width="84" height="${Y1 - Y0 - 8}" rx="3"/><text class="pk-t" x="${X0 + 46}" y="${Y0 + 18}" text-anchor="middle">FRONT</text>`;
    g += `<circle class="pk-fan" cx="${X0 + 46}" cy="${Y0 + 54}" r="24"/><path class="pk-fanb" d="M${X0 + 46} ${Y0 + 54}m-16 0a16 16 0 0 1 32 0M${X0 + 46} ${Y0 + 54}m0 -16a16 16 0 0 1 0 32"/><text class="pk-t" x="${X0 + 46}" y="${Y0 + 92}" text-anchor="middle">Fan</text>`;
    g += `<rect class="pk-pbms" x="${X0 + 14}" y="${Y0 + 104}" width="64" height="60" rx="2"/><text class="pk-t b" x="${X0 + 46}" y="${Y0 + 128}" text-anchor="middle">PBMS</text><text class="pk-t" x="${X0 + 46}" y="${Y0 + 142}" text-anchor="middle">${PK.bms}</text><rect class="pk-port" x="${X0 + 36}" y="${Y0 + 148}" width="20" height="10"/><text class="pk-t" x="${X0 + 46}" y="${Y0 + 176}" text-anchor="middle">comm port</text>`;
    g += `<rect class="pk-tp" x="${X0 + 16}" y="${Y0 + 192}" width="60" height="14" rx="2"/><text class="pk-t w" x="${X0 + 46}" y="${Y0 + 203}" text-anchor="middle">(+)</text>`;
    g += `<rect class="pk-fuse" x="${X0 + 26}" y="${Y0 + 214}" width="40" height="14" rx="7"/><text class="pk-t" x="${X0 + 46}" y="${Y0 + 225}" text-anchor="middle">fuse</text>`;
    g += `<rect class="pk-tn" x="${X0 + 16}" y="${Y0 + 236}" width="60" height="14" rx="2"/><text class="pk-t w" x="${X0 + 46}" y="${Y0 + 247}" text-anchor="middle">(−)</text>`;
    // CMAs
    for (let m = 0; m < PK.cma.count; m++) {
      const x = FX + 6 + (PK.cma.count - 1 - m) * (cmaW + 14), y = Y0 + 34, h = Y1 - Y0 - 68;   // CMA#1 at the rear, CMA#4 at the front (pack EOL cell numbering)
      g += `<rect class="pk-cma" x="${x}" y="${y}" width="${cmaW}" height="${h}" rx="3"/><text class="pk-t b" x="${x + 6}" y="${y - 8}">CMA ${m + 1} · ${PK.cma.config} · S${m * 6 + 1}–S${m * 6 + 6}</text>`;
      g += `<rect class="pk-bb" x="${x}" y="${y + 2}" width="${cmaW}" height="6"/><rect class="pk-bb" x="${x}" y="${y + h - 8}" width="${cmaW}" height="6"/>`;   // busbar HSG LD / RD
      const gw = (cmaW - 14) / 6;
      for (let q = 0; q < 6; q++) {
        const S = m * 6 + q + 1, gx = x + 7 + (5 - q) * gw, cls = S === vx ? 'mx' : S === vn ? 'mn' : '';   // cell 1 at the rear end
        for (let c = 0; c < 3; c++) g += `<rect class="pk-cell ${cls}" x="${(gx + 3 + c * (gw - 6) / 3).toFixed(1)}" y="${y + 14}" width="${((gw - 6) / 3 - 2).toFixed(1)}" height="${h - 44}" rx="1"><title>S${S} · cell ${c + 1} of 3 (3P)</title></rect>`;
        g += `<text class="pk-t ${cls ? 'b ' + cls : ''}" x="${(gx + gw / 2).toFixed(1)}" y="${y + h - 16}" text-anchor="middle">S${S}</text>`;
        if (cls) g += `<text class="pk-v ${cls}" x="${(gx + gw / 2).toFixed(1)}" y="${y + h / 2}" text-anchor="middle">${cls === 'mx' ? 'V max' : 'V min'}</text>`;
      }
      const thx = x + 7 + (5 - 2) * gw + gw / 2, thk = rk.tLoc.max === k + 1 && rk.tLoc.smax === m + 1 ? 'mx' : rk.tLoc.min === k + 1 && rk.tLoc.smin === m + 1 ? 'mn' : '';
      g += `<g class="pk-th ${thk}"><circle cx="${thx.toFixed(1)}" cy="${y + h / 2 + 30}" r="9"/><text class="pk-t b" x="${thx.toFixed(1)}" y="${y + h / 2 + 34}" text-anchor="middle">TH${m + 1}</text></g>`;   // film NTC on the middle cell group of the CMA (cell ${m * 6 + 3})
      if (thk) g += `<text class="pk-v ${thk}" x="${(thx + 16).toFixed(1)}" y="${y + h / 2 + 30}" style="writing-mode:horizontal-tb">${thk === 'mx' ? f(rk.tmax) : f(rk.tmin)} °C</text>`;
      g += `<path class="pk-sense" d="M${x + 8} ${y + h + 8}V${Y1 - 10}H${X0 + 78}"/>`;
      if (m < 3) g += `<rect class="pk-ib" x="${x + cmaW + 1}" y="${y + h / 2 - 22}" width="12" height="44" rx="2"><title>Inter busbar ${m + 1}</title></rect>`;
    }
    g += `<path class="pk-neg" d="M${X1 - 10} ${Y0 + 40}V${Y0 + 16}H${X0 + 88}"/><text class="pk-t" x="${X1 - 14}" y="${Y0 + 12}" text-anchor="end">negative busbar → (−)</text>`;
    g += `<text class="pk-t" x="${X1 - 4}" y="${H - 6}" text-anchor="end">schematic, not to scale · cell 1 at the rear, cell 24 at the front (LGES pack EOL definition) · TH1–TH4 = one film NTC per CMA</text>`;
    return g + '</svg>';
  }
  function packDetail(rk, b, u) {
    const k = D.pack, no = k + 1;
    const hasVx = rk.cvLoc.max.pack === no, hasVn = rk.cvLoc.min.pack === no, hasTx = rk.tLoc.max === no, hasTn = rk.tLoc.min === no;
    const live = [];
    if (hasVx) live.push(['Max cell voltage in this pack (rack max)', `${f(rk.cvmax, 4)} V · cell S${rk.cvLoc.max.cell}`, '84 / 87']);
    if (hasVn) live.push(['Min cell voltage in this pack (rack min)', `${f(rk.cvmin, 4)} V · cell S${rk.cvLoc.min.cell}`, '85 / 88']);
    if (hasTx) live.push(['Max pack temperature (rack max)', `${f(rk.tmax)} °C · sensor TH${rk.tLoc.smax}`, '89 / 92']);
    if (hasTn) live.push(['Min pack temperature (rack min)', `${f(rk.tmin)} °C · sensor TH${rk.tLoc.smin}`, '90 / 93']);
    const C = PK.cell, sp = [['Model', `${PK.name} · ${PK.model}`], ['Configuration', `${PK.config} = ${PK.cells} cells · ${PK.cma.count} × CMA ${PK.cma.config} (${PK.cma.cells} cells each)`], ['Cell', `${C.name} · ${C.capAh[0]}–${C.capAh[1]} Ah · ${C.vNom} V nom · ${C.vRange[0]}–${C.vRange[1]} V · ≥ ${C.wh} Wh · DCIR ${C.dcirMOhm[0]}–${C.dcirMOhm[1]} mΩ · ${C.g} g`],
      ['Capacity · voltage · energy', `${PK.capAh} Ah (min) · ${PK.vNom} V · ${PK.kWh} kWh`], ['Standard charge', `CC-CV 0.25C · ${PK.iStd} A to ${PK.vChgEnd} V · end current ${PK.iEnd} A`], ['Standard discharge', `CC 0.25C · ${PK.iStd} A to ${PK.vDisEnd} V`],
      ['Max charge / discharge', `${PK.pMaxKW} kW (1.0CP) · peak ${PK.iPeak} A · rest ≥ ${PK.restAfterChgH} h after charge, ≥ ${PK.restAfterDisH} h after discharge`], ['Insulation · class', `dielectric ${PK.dielectricKV} kV · pollution degree 3 · OVC 2 · ${PK.ip}`],
      ['Environment', `operating ${PK.opAmbC[0]}–${PK.opAmbC[1]} °C ambient · recommended ${PK.recC} °C · 5–85 % RH`], ['Mechanical', `${PK.dimMM.depth} × ${PK.dimMM.widthMtg} × ${PK.dimMM.height} mm (${PK.dimMM.width} mm without bracket) · ${PK.kg} kg · ${PK.cooling}`]];
    return `<div class="packdet"><div class="dh2"><h4>Pack ${pn(k)} · Rack#${rk.no} · position ${no} of ${UN.rack.packs} above the BPU</h4><span class="dsub">click another pack in the rack column</span></div>
      <div class="pk-wrap">${packSvg(rk, k)}</div>
      <div class="pkrow"><div><h4>Live · BSC registers that point to this pack</h4>${live.length ? `<table class="dt"><thead><tr><th class="tl">Value</th><th>Reading</th><th>Rack offset</th></tr></thead><tbody>${live.map(r => `<tr><td class="txt">${r[0]}</td><td>${r[1]}</td><td><code>+${r[2]}</code></td></tr>`).join('')}</tbody></table>` : '<p class="dsub">This pack is not the location of a rack extreme. The Modbus map (Rev AF) has no other pack-level data – nothing is shown rather than invented.</p>'}
        <p class="dsub">Rack context: avg cell ${f(rk.cvavg ?? (rk.v / UN.cellsSeries), 4)} V · avg pack temperature ${f(rk.tavg)} °C · max ΔT in a pack ${f(rk.dTpack ?? 0)} °C (+95) · PBMS awake ${b.online ? UN.rack.packs : 0} / ${UN.rack.packs} (+55) · pack fans ${fanOn(b, rk) ? 'running' : 'idle'} (+52 b9–8)</p>
        <h4>Not in the BSC Modbus map</h4><p class="dsub">Not readable over Modbus Rev AF: pack SOC/SOH, the 24 cell voltages, the 4 thermistor and 2 PCB temperatures, per-cell balancing, BMIC errors (BSC HMI and 1 s pack log only); pack voltage is not available at all. Sensor counts per pack are read once from rack +24…+29.</p></div>
        <div><details><summary>Pack specification · LGES Rev AE</summary><table class="dt"><tbody>${sp.map(r => `<tr><td class="txt">${r[0]}</td><td class="txt">${r[1]}</td></tr>`).join('')}</tbody></table></details>
        <details><summary>LGES diagnosis thresholds · JF1 1CP Turkey (v1.1.0)</summary><table class="dt"><tbody>${DIAG.map(r => `<tr><td class="txt">${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</tbody></table></details></div></div></div>`;
  }
  const fanOn = (b, rk) => b.loadF > 0.15 || rk.tmax > 24;

  function rackDetail(u) {
    const sel = D.rack; if (!sel) return '';
    const bi = UN.banks.indexOf(sel.bank), b = u.banks[bi], rk = b.rk[sel.r], N = sel.r + 1, on = b.online > 0, p = u.pcs[bi];
    const fo = fanOn(b, rk), RK = UN.rack, P = UN.pack;
    const vals = {
      'rack.packCount': `${RK.packs}`, 'rack.bmicCount': '2', 'rack.tSensorCount': '4 (TH1–TH4)', 'rack.pcbTCount': '2', 'rack.cellVCount': '24', 'rack.state': `${rk.state} · ${RACK_STATE[rk.state] ?? ''}`,
      'rack.statusFlags': `${Math.abs(rk.soc - b.soc) > 0.15 ? 'b0 balancing · ' : ''}b4–3 ${p.state === 'chg' ? '10 charge' : p.state === 'dis' ? '01 discharge' : '00 idle'} · b6–5 00 normal · b7 DC line ${on ? 'closed' : 'open'} · b8 ${on ? 'ready' : 'not ready'}`,
      'rack.componentSt': `PC 00 no use · MC+ ${on ? '11 closed' : '10 open'} · MC− ${on ? '11 closed' : '10 open'} · CB 00 no use · pack fans ${fo ? '11 running' : '10 idle'} · BPU fan ${fo ? '11 running' : '10 idle'}`,
      'rack.componentFb': `fuse 11 closed · MC+/MC− ${on ? '11 closed' : '10 open'} · fans ${fo ? '11 running' : '10 idle'}`, 'rack.heartbeat': 'counting',
      'rack.liveUnits': `${on ? RK.packs : 0}`, 'rack.balTime': Math.abs(rk.soc - b.soc) > 0.15 ? `${Math.round(Math.abs(rk.soc - b.soc) * 9000)} s` : '0 s',
      'rack.soc': `${f(rk.soc, 2)} %`, 'rack.soh': `${f(rk.soh, 2)} %`, 'rack.chgLimit': `${f(b.chgLimit * 1000 / UN.racksPerBank, 1)} kW`, 'rack.disLimit': `${f(b.disLimit * 1000 / UN.racksPerBank, 1)} kW`,
      'rack.v': `${f(rk.v, 1)} V`, 'rack.i': `${f(rk.i, 1)} A`, 'rack.diagVoltage': '0x0000', 'rack.diagTemp': rk.tmax > 58 ? '0x0600 · OT fault1 (> 58 °C)' : rk.tmax > 49 ? '0x0200 · OT warning (> 49 °C)' : '0x0000',
      'rack.diag69': '0x0000', 'rack.diag71': rk.tmax - rk.tmin > 10 ? '0x0002 · ΔT warning (> 10 °C)' : '0x0000', 'rack.diag72': '0x0000', 'rack.diag73': '0x0000', 'rack.diag76': '0x0000', 'rack.diag77': '0x0000', 'rack.diag81': '0x0000', 'rack.diagBsc': '0x0000', 'rack.nonBalDays': '0 day',
      'rack.cellVmax': `${f(rk.cvmax, 4)} V`, 'rack.cellVmin': `${f(rk.cvmin, 4)} V`, 'rack.cellVavg': `${f(rk.v / UN.cellsSeries, 4)} V`,
      'rack.cellVmaxLoc': `pack ${rk.cvLoc.max.pack} · cell ${rk.cvLoc.max.cell}`, 'rack.cellVminLoc': `pack ${rk.cvLoc.min.pack} · cell ${rk.cvLoc.min.cell}`,
      'rack.tMax': `${f(rk.tmax)} °C`, 'rack.tMin': `${f(rk.tmin)} °C`, 'rack.tAvg': `${f(rk.tavg)} °C`, 'rack.tMaxLoc': `pack ${rk.tLoc.max} · sensor TH${rk.tLoc.smax}`, 'rack.tMinLoc': `pack ${rk.tLoc.min} · sensor TH${rk.tLoc.smin}`,
      'rack.dTrack': `${f(rk.tmax - rk.tmin)} °C`, 'rack.dTpack': `${f(Math.max(...rk.mods) - Math.min(...rk.mods))} °C`, 'rack.mcOpenCount': `${38 + rk.no * 3}`, 'rack.calInfo': `${b.recal ? '0x0001 · request: full charge for SOC recalibration' : '0x0000'}`,
    };
    rk.dTpack = Math.max(...rk.mods) - Math.min(...rk.mods);
    // rack column: 17 packs stacked on the BPU (bottom). Packs are neutral – only the locations given by the BSC are marked.
    const ph = 15, top = 10, yB = top + RK.packs * ph + 2, H = yB + 44, sel_ = D.pack ?? -1;
    let col = `<svg class="pkcol" viewBox="0 0 300 ${H}" role="img" aria-label="Rack ${rk.no}: 17 packs on the BPU">`;
    for (let k = RK.packs - 1; k >= 0; k--) {
      const y = top + (RK.packs - 1 - k) * ph, mx = rk.tLoc.max === k + 1, mn = rk.tLoc.min === k + 1, vx = rk.cvLoc.max.pack === k + 1, vn = rk.cvLoc.min.pack === k + 1;
      col += `<g class="pkclk ${sel_ === k ? 'sel' : ''}" data-pack="${k}" role="button" tabindex="0" aria-label="Pack ${pn(k)}"><rect class="bx-pk" x="58" y="${y}" width="96" height="${ph - 3}" ${mx ? `style="fill:${packFill(rk.tmax)}"` : mn ? `style="fill:${packFill(rk.tmin)}"` : ''}/><text class="bx-t8" x="50" y="${y + 10}" text-anchor="end">${pn(k)}</text>
        <rect class="pk-fanm" x="61" y="${y + 3}" width="6" height="6" rx="3"/><text class="bx-t7" x="106" y="${y + 9.5}" text-anchor="middle">${P.config}</text></g>`;
      const tags = [mx && `▲ ${f(rk.tmax)} °C`, mn && `▼ ${f(rk.tmin)} °C`, vx && `V max S${rk.cvLoc.max.cell}`, vn && `V min S${rk.cvLoc.min.cell}`].filter(Boolean).join(' · ');
      if (tags) col += `<text class="bx-t8 ${mx ? 'hot' : mn ? 'cold' : vx ? 'hot' : 'cold'}" x="160" y="${y + 10}">${tags}</text>`;
    }
    col += `<rect class="bx-bpu" x="58" y="${yB}" width="96" height="22" rx="2"/><text class="bx-t8" x="106" y="${yB + 10}" text-anchor="middle">BPU</text><text class="bx-t7" x="106" y="${yB + 19}" text-anchor="middle">RBMS · 2 × 265 A fuse · MC+ / MC− · CS · fan</text>`;
    col += `<text class="bx-t8" x="106" y="${H - 6}" text-anchor="middle">${RK.packs} × ${P.config} = 408S3P · ${f(RK.packs * P.kWh, 2)} kWh</text></svg>`;
    const R = id => RS.rack(u.n, b.id, rk.no, id), kv = (l, v, id, cls = '') => `<dt>${l}</dt><dd class="${cls}">${id ? rv(v, R(id)) : v}</dd>`;
    const bal = Math.abs(rk.soc - b.soc) > 0.15, opm = p.state === 'chg' ? 'Charging' : p.state === 'dis' ? 'Discharging' : 'Idle';
    const dTpack = Math.max(...rk.mods) - Math.min(...rk.mods);
    // diagnosis words decoded per group (Rev AF rack +68…+81 and BSC +130); OK when no bit is set
    const dg = [
      ['Voltage (cell / pack deviation, under / over voltage)', 'rack.diagVoltage', []],
      ['Current (over charge / discharge, sudden voltage drop)', 'rack.diag69', Math.abs(rk.i) > 210 ? ['Rack current warning (> 210 A)'] : []],
      ['Temperature (under / over, deviation)', 'rack.diagTemp', [rk.tmax > 58 && 'Over-temperature fault (> 58 °C)', rk.tmax > 49 && rk.tmax <= 58 && 'Over-temperature warning (> 49 °C)', rk.tmax - rk.tmin > 10 && 'Temperature deviation warning (> 10 °C)'].filter(Boolean)],
      ['Power · SOC · SOH limits', 'rack.diag72', rk.soh < 56 ? ['Under SOH alarm (< 56 %)'] : []],
      ['Communication (rack–BSC, rack–pack)', 'rack.diag73', on ? [] : []],
      ['Contactor · PBMS · pack fan', 'rack.diag77', []],
      ['Sensors (MC feedback, temperature, current)', 'rack.diag76', []],
      ['BSC view (rack connection, current imbalance)', 'rack.diagBsc', []],
    ];
    return `<div class="rackdet"><div class="dh2"><div><h3>Rack#${rk.no} · BSC-${u.n}${b.id} rack ${N}</h3><p class="dsub">${RK.packs} packs on the BPU · ${f(RK.packs * P.kWh, 1)} kWh · hover a value for its register</p></div><button type="button" class="btn sm" data-rackclose="1">Close</button></div>
      <div class="rackgrid"><div>${col}<p class="dsub">Coloured packs hold the rack max / min temperature. Click a pack for its drawing.</p></div>
      <div class="rk-cards">
        <div><h4>Status</h4><dl class="kv2">${kv('State', esc(RACK_STATE[rk.state] ?? String(rk.state)), 'rack.state')}${kv('Operation', opm, 'rack.statusFlags')}${kv('DC line', on ? 'Connected · ready' : 'Disconnected', 'rack.statusFlags', on ? '' : 'c-warn')}
          ${kv('MC+ / MC−', on ? 'Closed / Closed' : 'Open / Open', 'rack.componentFb', on ? '' : 'c-warn')}${kv('Rack fuse', 'Intact', 'rack.componentFb')}${kv('Pack fans · BPU fan', fo ? 'Running · running' : 'Idle · idle', 'rack.componentSt')}
          ${kv('PBMS awake', `${on ? RK.packs : 0} / ${RK.packs}`, 'rack.liveUnits', on ? '' : 'c-warn')}${kv('Balancing', bal ? `Active · ${Math.round(Math.abs(rk.soc - b.soc) * 9000)} s left` : 'No', 'rack.balTime')}</dl></div>
        <div><h4>Energy</h4><dl class="kv2">${kv('SOC', `${f(rk.soc, 1)} %`, 'rack.soc')}${kv('SOH', `${f(rk.soh, 1)} %`, 'rack.soh')}${kv('Charge limit', `${f(b.chgLimit * 1000 / UN.racksPerBank, 1)} kW`, 'rack.chgLimit')}${kv('Discharge limit', `${f(b.disLimit * 1000 / UN.racksPerBank, 1)} kW`, 'rack.disLimit')}
          ${kv('SOC calibration', b.recal ? 'Requested · full charge' : 'Not needed', 'rack.calInfo', b.recal ? 'c-warn' : '')}${kv('Days without balancing', '0', 'rack.nonBalDays')}</dl></div>
        <div><h4>Electrical</h4><dl class="kv2">${kv('Voltage', `${f(rk.v, 1)} V`, 'rack.v')}${kv('Current', `${f(rk.i, 1)} A`, 'rack.i')}${kv('Cell max', `${f(rk.cvmax, 3)} V · P${rk.cvLoc.max.pack} S${rk.cvLoc.max.cell}`, 'rack.cellVmax')}${kv('Cell min', `${f(rk.cvmin, 3)} V · P${rk.cvLoc.min.pack} S${rk.cvLoc.min.cell}`, 'rack.cellVmin')}${kv('Cell average', `${f(rk.v / UN.cellsSeries, 3)} V`, 'rack.cellVavg')}${kv('Cell spread', `${f((rk.cvmax - rk.cvmin) * 1000, 0)} mV`, null)}</dl></div>
        <div><h4>Thermal</h4><dl class="kv2">${kv('Max', `${f(rk.tmax)} °C · P${rk.tLoc.max} TH${rk.tLoc.smax}`, 'rack.tMax', tsev(rk.tmax) ? 'c-' + tsev(rk.tmax) : '')}${kv('Min', `${f(rk.tmin)} °C · P${rk.tLoc.min} TH${rk.tLoc.smin}`, 'rack.tMin', tsev(rk.tmin) ? 'c-' + tsev(rk.tmin) : '')}${kv('Average', `${f(rk.tavg)} °C`, 'rack.tAvg')}${kv('Spread in rack', `${f(rk.tmax - rk.tmin)} °C`, 'rack.dTrack')}${kv('Spread in a pack', `${f(dTpack)} °C`, 'rack.dTpack')}</dl></div>
        <div class="rk-diag"><h4>Diagnostics</h4><dl class="kv2">${dg.map(([l, id, al]) => kv(l, al.length ? al.map(esc).join('<br>') : 'OK', id, al.length ? 'c-warn' : 'c-ok')).join('')}</dl></div>
      </div></div>${D.pack == null ? '' : packDetail(rk, b, u)}</div>`;
  }

  function rackTable(u) {
    return `<h4>Racks · register base 30170 + 150·(rack−1) per BSC</h4><div class="tblwrap"><table class="dt racks16"><thead><tr><th>Rack</th><th>Bus</th><th>State</th><th>SOC %</th><th>SOH %</th><th>V</th><th>I A</th><th>Cell max V</th><th>Cell min V</th><th>T max</th><th>T avg</th><th>T min</th><th>Tmax pack</th></tr></thead><tbody>
      ${u.banks.map((b, i) => b.rk.map((rk, r) => { const X = id => RS.rack(u.n, b.id, r + 1, id);
        return `<tr class="${D.rack && D.rack.bank === b.id && D.rack.r === r ? 'focus' : ''}"><td><button type="button" class="link" data-rack="${b.id}:${r}">Rack#${rk.no}</button></td><td>#${i + 1}</td><td class="txt">${rv(esc(RACK_STATE[rk.state] ?? rk.state), X('rack.state'))}</td><td>${rv(f(rk.soc), X('rack.soc'))}</td><td>${rv(f(rk.soh), X('rack.soh'))}</td><td>${rv(f(rk.v, 0), X('rack.v'))}</td><td>${rv(f(rk.i, 1), X('rack.i'))}</td><td>${rv(f(rk.cvmax, 3), X('rack.cellVmax'))}</td><td>${rv(f(rk.cvmin, 3), X('rack.cellVmin'))}</td><td class="${tsev(rk.tmax) ? 'sev-' + tsev(rk.tmax) : ''}">${rv(f(rk.tmax), X('rack.tMax'))}</td><td>${rv(f(rk.tavg), X('rack.tAvg'))}</td><td class="${tsev(rk.tmin) ? 'sev-' + tsev(rk.tmin) : ''}">${rv(f(rk.tmin), X('rack.tMin'))}</td><td>${rv(`P${rk.tLoc.max}`, X('rack.tMaxLoc'))}</td></tr>`; }).join('')).join('')}</tbody></table></div>`;
  }

  function batteryRender(s, u) {
    setHTML($('bxHead'), unitHead(u));
    setHTML($('bxSum'), busSummary(u));
    const svg = $('bxSvg');
    if (svg.dataset.key !== bessKey(u.n)) buildBessSvg(svg, u, { electrical: true });
    updateBessSvg(svg, u, s, D.rack);
    setHTML($('bxRack'), rackDetail(u));
  }

  /* ── PCS: one page per Wattox MPCS-1725-S, all data with register address and parameter code ── */
  const PCSR = Object.fromEntries(PCS_REGISTERS.map(r => [r.id, r]));
  const OPS = { stop: 0, off: 0, stby: 1, rest: 1, chg: 2, dis: 3, fault: 6 };
  function pcsVals(s, u, p, b) {
    const run = isRun(p), P = sgnP(p), S = Math.hypot(P, p.q), V = p.vac || 0, I = V ? S * 1e6 / (Math.sqrt(3) * V) : 0, open = p.state === 'off' || p.state === 'fault';
    const pdc = b.vdc * b.idc / 1000;
    return {
      'pcs.ratedPower': `${UN.pcsKVA} kW`, 'pcs.ratedVoltage': `${UN.pcsAcV} V`, 'pcs.maxChgP': `−${UN.pcsKVA} kW`, 'pcs.maxDisP': `${UN.pcsKVA} kW`, 'pcs.qMin': `−${Math.round(UN.pcsKVA * 0.4)} kVar`, 'pcs.qMax': `${Math.round(UN.pcsKVA * 0.4)} kVar`,
      'pcs.allowDisP': `${f(Math.min(UN.pcsMaxMW, b.disLimit) * 1000, 0)} kW`, 'pcs.allowChgP': `${f(Math.min(UN.pcsMaxMW, b.chgLimit) * 1000, 0)} kW`,
      'pcs.opStatus': `${OPS[p.state]} · ${PCS_OP_STATUS[OPS[p.state]]}`, 'pcs.opBits': `0x${(1 << OPS[p.state] | (p.alarm ? 0x80 : 0)).toString(16).padStart(4, '0')}`,
      'pcs.fault': p.state === 'fault' ? '1 · Fault' : '0 · Normal', 'pcs.alarm': p.limited && run ? '1 · Alarm' : '0 · Normal', 'pcs.derating': p.limited && run ? 'b3 reactor temperature' : '0x0000',
      'pcs.acCB': open ? '1 · Open' : '0 · Closed', 'pcs.acPrechg': open ? '1 · Open' : '0 · Closed', 'pcs.dcCB1': b.online && !open ? '0 · Closed' : '1 · Open', 'pcs.dcCB2': b.online && !open ? '0 · Closed' : '1 · Open',
      'pcs.estop': p.estop ? '0x0001 · Local E-stop' : '0x0000',
      'pcs.vdc': `${f(b.vdc, 1)} V`, 'pcs.idc': `${f(b.idc, 0)} A`, 'pcs.pdc': `${f(pdc, 0)} kW`, 'pcs.p': `${f(P * 1000, 0)} kW`, 'pcs.q': `${f(p.q * 1000, 0)} kVar`, 'pcs.s': `${f(S * 1000, 0)} kVA`,
      'pcs.pf': S > 0.01 ? f(Math.abs(P) / S, 3) : '—', 'pcs.freq': `${f(s.station.hz, 2)} Hz`, 'pcs.vab': `${f(V, 1)} V`, 'pcs.vbc': `${f(V * 1.0012, 1)} V`, 'pcs.vca': `${f(V * 0.9991, 1)} V`,
      'pcs.ia': `${f(I, 0)} A`, 'pcs.ib': `${f(I * 1.004, 0)} A`, 'pcs.ic': `${f(I * 0.997, 0)} A`,
      'pcs.igbtA1': `${f(p.igbt[0])} °C`, 'pcs.igbtB1': `${f(p.igbt[1])} °C`, 'pcs.igbtC1': `${f(p.igbt[2])} °C`, 'pcs.igbtA2': `${f(p.igbt[3])} °C`, 'pcs.reactorT1': `${f(p.reactorT)} °C`, 'pcs.cavityT': `${f(p.cavityT)} °C`, 'pcs.ambientT': `${f(s.amb + 1.5)} °C`,
      'pcs.insulation1': `${f(p.insulK, 0)} kΩ`, 'pcs.dailyDis': `${f(p.eDis, 0)} kWh`, 'pcs.dailyChg': `${f(p.eChg, 0)} kWh`,
      'pcs.bmsStatus': b.online ? (b.soc >= L.socMax - 0.01 ? '0x0010 · charge prohibited' : b.soc <= L.socMin + 0.01 ? '0x0020 · discharge prohibited' : '0x0000') : '0x0110 · prohibited', 'pcs.bmsSoc': `${f(b.soc, 1)} %`,
      'pcs.bmsMaxChgP': `${f(b.chgLimit * 1000, 1)} kW`, 'pcs.bmsMaxDisP': `${f(b.disLimit * 1000, 1)} kW`, 'pcs.emsTimeout': '10 s', 'pcs.ethTimeout': '0 · Normal',
    };
  }
  const PCS_GROUPS = [['Status', ['pcs.opStatus', 'pcs.opBits', 'pcs.fault', 'pcs.alarm', 'pcs.derating', 'pcs.estop']], ['Breakers', ['pcs.acCB', 'pcs.acPrechg', 'pcs.dcCB1', 'pcs.dcCB2']],
    ['AC side (grid)', ['pcs.p', 'pcs.q', 'pcs.s', 'pcs.pf', 'pcs.freq', 'pcs.vab', 'pcs.vbc', 'pcs.vca', 'pcs.ia', 'pcs.ib', 'pcs.ic']], ['DC side (battery)', ['pcs.vdc', 'pcs.idc', 'pcs.pdc']],
    ['Temperatures', ['pcs.igbtA1', 'pcs.igbtB1', 'pcs.igbtC1', 'pcs.igbtA2', 'pcs.reactorT1', 'pcs.cavityT', 'pcs.ambientT', 'pcs.insulation1']],
    ['Limits', ['pcs.ratedPower', 'pcs.ratedVoltage', 'pcs.maxChgP', 'pcs.maxDisP', 'pcs.qMin', 'pcs.qMax', 'pcs.allowChgP', 'pcs.allowDisP']],
    ['BMS as seen by the PCS', ['pcs.bmsStatus', 'pcs.bmsSoc', 'pcs.bmsMaxChgP', 'pcs.bmsMaxDisP']], ['Energy & communication', ['pcs.dailyDis', 'pcs.dailyChg', 'pcs.emsTimeout', 'pcs.ethTimeout']]];

  /* ── PE PCSK 4390 + BCI (SPEC SIMULATOR-PE-BCI) — tek PCS, iki DC girişi ── */
  function pePcsPage(s, u) {
    const p = u.pcs[0], c = p.bci, dev = `PCS-${2 * u.n - 1}`, R = (a, l) => RS.raw(dev, String(a), l);
    const P = p.pMW ?? 0, run = p.state === 'chg' || p.state === 'dis';
    const k = (l, val, sub, src, cls = '') => `<div class="${cls}"><small>${l}</small><b class="num">${rv(val, src)}</b>${sub ? `<em>${sub}</em>` : ''}</div>`;
    const yes = (v, okVal, okT, badT) => (v === undefined ? '—' : v === okVal ? okT : badT);
    let h = unitHead(u);
    h += `<div class="pcshead ${p.state ?? ''}"><div><h3>${dev} · PE PCSK 4390 kVA + BCI</h3><p class="dsub">${esc(p.model)} · 2 DC inputs: BUS#1 ← BSC-${u.n}A, BUS#2 ← BSC-${u.n}B · every command goes PMS → BCI (BCI drives the BSCs) · 77 P Ref ${f(c.pRefPct, 2)} % (+ = charge)</p></div>${tag(p.state === 'fault' ? 'alarm' : null, p.state === 'fault' ? (p.faultText ?? 'FAULT') : (p.stateText ?? '—'))}</div>`;
    h += `<div class="mgrid g4">${k('Active power', `${f(P * 1000, 0)} kW`, P > 0.001 ? 'discharge → grid' : P < -0.001 ? 'charge ← grid' : 'no flow', R(3159, 'Grid P'), P > 0.001 ? 'dis' : P < -0.001 ? 'chg' : '')}
      ${k('Reactive power', `${f((p.q ?? 0) * 1000, 0)} kVar`, `Q ref ${f(c.qRefKvar, 0)} kVar`, R(3160, 'Grid Q'))}
      ${k('Apparent power', `${f(p.sKva, 0)} kVA`, p.sKva > 5 ? `PF ${f(Math.abs(P * 1000) / p.sKva, 3)}` : 'no load', R(3161, 'Grid S'))}
      ${k('Loading', `${f(Math.max(p.sKva ?? 0, Math.abs(P * 1000)) / 4390 * 100, 1)} %`, 'of 4390 kVA @40 °C · 4075 kVA @50 °C', R(3161, 'Grid S'))}
      ${k('Inverter (3003)', `${p.operationStatus ?? '—'} · ${esc(p.stateText ?? '—')}`, `modules on ${p.modulesOn ?? '—'} / 4`, R(3003, 'Inverter status'), p.state === 'fault' ? 'alarm' : '')}
      ${k('Station SoC', `${f(c.stationSoc, 1)} %`, `E av. ${f(c.eAvChgKwh, 0)} / ${f(c.eAvDisKwh, 0)} kWh chg / dis`, R(86, 'Station SoC'))}
      ${k('P available', `${f(c.pMaxChgKw, 0)} / ${f(c.pMaxDisKw, 0)} kW`, `chg / dis · ${f(c.pAvChgPct, 1)} / ${f(c.pAvDisPct, 1)} %`, R(250, 'P available'))}
      ${k('DC power', `${f(p.pDcKw, 0)} kW`, run && p.eff !== undefined ? `efficiency ${f(p.eff * 100, 1)} %` : 'idle', R(3123, 'Busbar power'))}</div>`;
    const chk = (v, ok, okT, badT) => `<b class="${v === undefined ? '' : v === ok ? 'c-ok' : 'c-warn'}">${yes(v, ok, okT, badT)}</b>`;
    h += `<div class="pcsgrid"><section><h4>Start permissives</h4><table class="dt"><tbody>
      <tr><td class="txt">All start conditions</td><td class="txt"><code>3005</code></td><td>${rv(chk(c.startAll, 1, 'met', 'not met'), R(3005, 'Start Conditions All'))}</td></tr>
      <tr><td class="txt">DC voltage condition</td><td class="txt"><code>3008</code></td><td>${rv(chk(c.startVdc, 1, 'met', 'not met'), R(3008, 'Start Condition Vdc'))}</td></tr>
      <tr><td class="txt">DC voltage window 976–1500 V</td><td class="txt">calc</td><td>${p.bus.map(b => (Number.isFinite(b.vBess) ? `<b class="${b.vBess >= 976 && b.vBess <= 1500 ? 'c-ok' : 'c-warn'}">${f(b.vBess, 0)} V</b>` : '—')).join(' · ')}</td></tr>
      <tr><td class="txt">BESS 1 / 2 enabled</td><td class="txt"><code>419 / 519</code></td><td>${p.bus.map(b => yes(b.enable, 1, 'yes', 'no')).join(' / ')}</td></tr>
      <tr><td class="txt">Auto / manual (commissioning)</td><td class="txt"><code>75</code></td><td>${rv(yes(c.manual, 0, '0 · auto', '1 · manual'), R(75, 'Manual Mode'))}</td></tr>
      <tr><td class="txt">Control source</td><td class="txt"><code>92 b9</code></td><td>${c.localWord === undefined ? '—' : (c.localWord >> 9) & 1 ? '1 · web page' : '0 · Modbus'}</td></tr>
      <tr><td class="txt">Idle mode · inverter idle</td><td class="txt"><code>85 / 386</code></td><td>${yes(c.idleMode, 0, 'off', 'on')} · ${yes(c.invIdle, 0, 'no', 'yes')} (limit ${f(c.idleLimitH, 0)} h)</td></tr></tbody></table></section>
      <section><h4>Limits and ramps</h4><table class="dt"><tbody>
      <tr><td class="txt">P · S power limit</td><td class="txt"><code>171 / 173</code></td><td>${f(c.pLimitPct, 1)} % · ${f(c.sLimitPct, 1)} %</td></tr>
      <tr><td class="txt">P available charge</td><td class="txt"><code>250</code></td><td>${rv(`${f(c.pAvChgPct, 1)} % · ${f(c.pMaxChgKw, 0)} kW`, R(250, 'P Available Charge'))}</td></tr>
      <tr><td class="txt">P available discharge</td><td class="txt"><code>251</code></td><td>${rv(`${f(c.pAvDisPct, 1)} % · ${f(c.pMaxDisKw, 0)} kW`, R(251, 'P Available Discharge'))}</td></tr>
      <tr><td class="txt">E available charge · discharge</td><td class="txt"><code>252 / 254</code></td><td>${f(c.eAvChgKwh, 0)} · ${f(c.eAvDisKwh, 0)} kWh</td></tr>
      <tr><td class="txt">Current safety margin chg · dis</td><td class="txt"><code>116 / 117</code></td><td>${f(c.chgSafetyPct, 0)} · ${f(c.disSafetyPct, 0)} %</td></tr>
      <tr><td class="txt">Slope ramp</td><td class="txt"><code>206</code></td><td>${rv(yes(c.slopeOn, 1, 'enabled', 'disabled'), R(206, 'Enable Slope Ramp'))}</td></tr>
      <tr><td class="txt">Ramp up · down</td><td class="txt"><code>207 / 208</code></td><td>${f(c.rampUp, 1)} · ${f(c.rampDown, 1)} %/s (${f(c.rampUp * 43.9, 0)} · ${f(c.rampDown * 43.9, 0)} kW/s)</td></tr></tbody></table></section></div>`;
    h += `<div class="pcsgrid"><section><h4>BCI control (PMS → BCI)</h4><table class="dt"><tbody>
      <tr><td class="txt">Enable SCADA comms</td><td class="txt"><code>84</code></td><td>${rv(yes(c.scadaEnabled, 1, '1 · SCADA', '0 · local'), R(84, 'Enable SCADA'))}</td></tr>
      <tr><td class="txt">SCADA comms</td><td class="txt"><code>73</code></td><td>${rv(yes(c.scadaCommsFailed, 0, 'OK', 'LOST'), R(73, 'SCADA comms'))}</td></tr>
      <tr><td class="txt">Start System</td><td class="txt"><code>76</code></td><td>${rv(yes(c.startSystem, 1, '1 · start', '0 · stop'), R(76, 'Start System'))}</td></tr>
      <tr><td class="txt">P Ref / setpoint</td><td class="txt"><code>77</code></td><td>${rv(`${f(c.pRefPct, 2)} % · ${f(c.setpointKw, 0)} kW`, R(77, 'P Ref'))}</td></tr>
      <tr><td class="txt">Multi P mode</td><td class="txt"><code>101</code></td><td>${rv(yes(c.multiP, 1, 'per busbar (78/79)', 'single (77)'), R(101, 'Multi P'))}</td></tr>
      <tr><td class="txt">Inverter start delay · battery stop delay</td><td class="txt"><code>210 / 211</code></td><td>${f(c.startDelayS, 0)} s · ${f(c.stopDelayMin, 0)} min</td></tr>
      <tr><td class="txt">SCADA timeout</td><td class="txt"><code>137</code></td><td>${f(c.scadaTimeoutS, 0)} s</td></tr>
      <tr><td class="txt">Inverter comms</td><td class="txt"><code>168</code></td><td>${rv(yes(c.invCommsFailed, 0, 'OK', 'LOST'), R(168, 'Inverter comms'))}</td></tr>
      <tr><td class="txt">Emergency stop</td><td class="txt"><code>2501</code></td><td>${rv(p.estop ? 'ACTIVE' : 'released', R(2501, 'Emergency Stop'))}</td></tr>
      <tr><td class="txt">Fault · warning</td><td class="txt"><code>3000 / 3002</code></td><td>${esc(p.faultText ?? (p.fault === 0 ? 'none' : '—'))} · ${p.warning ?? '—'}</td></tr></tbody></table></section>
      <section><h4>AC side (grid)</h4><table class="dt"><tbody>
      <tr><td class="txt">V RS / ST / TR</td><td class="txt"><code>3153–3155</code></td><td>${f(p.vac, 0)} / ${f(p.vst, 0)} / ${f(p.vtr, 0)} V</td></tr>
      <tr><td class="txt">I L1 / L2 / L3</td><td class="txt"><code>3156–3158</code></td><td>${p.iac.map(x => f(x, 0)).join(' / ')} A</td></tr>
      <tr><td class="txt">Frequency</td><td class="txt"><code>3162*</code></td><td>${f(p.hz, 2)} Hz</td></tr>
      <tr><td class="txt">Admission temperature</td><td class="txt"><code>3104</code></td><td>${f(p.ambientC, 1)} °C</td></tr>
      <tr><td class="txt">DC → AC efficiency</td><td class="txt">calc</td><td>${run && p.eff !== undefined ? `${f(p.eff * 100, 1)} %` : '—'}</td></tr></tbody></table></section></div>`;
    const bt = (l, a, fn) => `<tr><td class="txt">${l}</td><td class="txt"><code>${a}</code></td>${p.bus.map(b => `<td>${fn(b)}</td>`).join('')}</tr>`;
    h += `<h4>DC inputs (busbars) and BESS mirror — BCI ↔ BSC</h4><div class="tblwrap"><table class="dt"><thead><tr><th class="tl">Value</th><th class="tl">Addr</th>${p.bus.map(b => `<th>BUS#${b.m} · BSC-${u.n}${b.m === 1 ? 'A' : 'B'}</th>`).join('')}</tr></thead><tbody>
      ${bt('Busbar power (+ discharge)', '3123+5(m−1)', b => `${f(b.pKw, 0)} kW`)}${bt('Busbar current (+ discharge)', '3124+5(m−1)', b => `${f(b.iA, 0)} A`)}
      ${bt('Power reference set (Multi P)', '78 + m−1', b => `${f(b.pRefSetPct, 2)} %`)}${bt('Max current at the busbar chg / dis', '184 / 188 + m−1', b => `${f(b.chgMaxA, 0)} / ${f(b.disMaxA, 0)} A`)}${bt('Current limit setting chg / dis', '108 / 109 + 2(m−1)', b => `${f(b.chgSetA, 0)} / ${f(b.disSetA, 0)} A`)}
      ${bt('Busbar / BESS voltage', '3126 / 3125', b => `${f(b.vBus, 0)} / ${f(b.vBess, 0)} V`)}${bt('Power reference', '180+m−1', b => `${f(b.pRefPct, 2)} %`)}
      ${bt('BESS comms', '423+100(m−1)', b => (b.comms === 1 ? 'OK' : b.comms === 0 ? '<b class="c-alarm">LOST</b>' : '—'))}${bt('Strings connected', '8037+1000(m−1)', b => `${f(b.strings, 0)}`)}
      ${bt('Battery V · I · P (BSC)', '8059–8061', b => `${f(b.vBat, 0)} V · ${f(b.iBat, 0)} A · ${f(b.pBat, 0)} kW`)}${bt('BSC status', '8038', b => `${f(b.bessStatus, 0)}`)}${bt('SoC', '8043', b => `${f(b.soc, 1)} %`)}
      ${bt('Cell V max / min', '8046 / 8047', b => `${f(b.vCellMax, 3)} / ${f(b.vCellMin, 3)} V`)}${bt('Cell T max / min', '8053 / 8054', b => `${f(b.tCellMax, 1)} / ${f(b.tCellMin, 1)} °C`)}
      ${bt('Current limit chg / dis', '8062 / 8063', b => `${f(b.chgLimitA, 0)} / ${f(b.disLimitA, 0)} A`)}</tbody></table></div>`;
    h += `<h4>Power modules (3897 + 43n)</h4><div class="tblwrap"><table class="dt"><thead><tr><th class="tl">Module</th>${p.modules.map(m => `<th>M${m.n}</th>`).join('')}</tr></thead><tbody>
      <tr><td class="txt">Status</td>${p.modules.map(m => `<td>${f(m.status, 0)}</td>`).join('')}</tr><tr><td class="txt">Max temperature</td>${p.modules.map(m => `<td>${f(m.tMax, 1)} °C</td>`).join('')}</tr></tbody></table></div>
      <p class="dsub">* 3162 is a simulator-only address. Scales are assumptions from the BCI web-server tables (SPEC SIMULATOR-PE-BCI A-2).</p>`;
    return h;
  }

  function pcsPage(s, u) {
    if (isPe(u)) return pePcsPage(s, u);
    const bank = D.sel.bank ?? 'A', i = UN.banks.indexOf(bank), p = u.pcs[i], b = u.banks[i], v = pcsVals(s, u, p, b), run = isRun(p), P = sgnP(p);
    const KS = { 'Active power': RS.pcs(u.n, bank, 'pcs.p'), 'Reactive power': RS.pcs(u.n, bank, 'pcs.q'), 'IGBT max': RS.calc('max of the IGBT temperatures', [RS.pcs(u.n, bank, 'pcs.igbtA1'), RS.pcs(u.n, bank, 'pcs.igbtB1'), RS.pcs(u.n, bank, 'pcs.igbtC1'), RS.pcs(u.n, bank, 'pcs.igbtA2')]),
      'Efficiency (AC/DC)': RS.calc('P AC / P DC', [RS.pcs(u.n, bank, 'pcs.p'), RS.pcs(u.n, bank, 'pcs.pdc')]), Loading: RS.calc('S / rated power', [RS.pcs(u.n, bank, 'pcs.s'), RS.pcs(u.n, bank, 'pcs.ratedPower')]), Today: RS.calc('daily discharge / charge energy', [RS.pcs(u.n, bank, 'pcs.dailyDis'), RS.pcs(u.n, bank, 'pcs.dailyChg')]) };
    const k = (l, val, sub, cls = '') => `<div class="${cls}"><small>${l}</small><b class="num">${rv(val, KS[l])}</b>${sub ? `<em>${sub}</em>` : ''}</div>`;
    let h = unitHead(u);
    h += `<div class="pcshead ${p.state}"><div><h3>PCS-${u.n}${bank} · PCS 1725 kVA</h3><p class="dsub">DC BUS#${i + 1} (BSC-${u.n}${bank}) ↔ ${UN.trKVA} kVA TR LV winding ${i + 1} · Modbus TCP 10.10.${u.n}.${21 + i}:502 · unit 1 · S06 setpoint ${f((p.state === 'chg' ? -1 : 1) * (run ? p.ptMW : 0) * 1000, 0)} kW</p></div>${tag(p.state === 'fault' ? 'alarm' : p.limited && run ? 'warn' : null, p.limited && run ? 'LIMITED 50 %' : PCS_TEXT[p.state])}</div>`;
    h += `<div class="mgrid g6">${k('Active power', `${f(P * 1000, 0)} kW`, P > 0 ? 'discharge → grid' : P < 0 ? 'charge ← grid' : 'no flow', P > 0 ? 'dis' : P < 0 ? 'chg' : '')}${k('Reactive power', `${f(p.q * 1000, 0)} kVar`, 'Q control · Q = 0')}
      ${k('Loading', `${f(Math.abs(P) / UN.pcsMaxMW * 100, 0)} %`, `of ${UN.pcsKVA} kVA`)}${k('Efficiency (AC/DC)', run ? `${f(p.eff * 100, 1)} %` : '—', run ? `${f(Math.abs(b.vdc * b.idc / 1000), 0)} kW DC` : 'idle')}
      ${k('IGBT max', `${f(Math.max(...p.igbt))} °C`, `reactor ${f(p.reactorT)} °C`, Math.max(...p.igbt) >= 80 ? 'alarm' : '')}${k('Today', `${f(p.eDis / 1000, 2)} / ${f(p.eChg / 1000, 2)}`, 'MWh discharged / charged')}</div>`;
    // one-line: DC bus → DC CB → inverter → AC CB → LV 690 V
    const cbo = (c, t) => `<span class="pl-cb ${c ? 'cl' : 'op'}" title="${t}"><i></i><small>${t}</small><em>${c ? 'closed' : 'open'}</em></span>`;
    const open = p.state === 'off' || p.state === 'fault';
    h += `<div class="pcsline ${run ? (p.state === 'chg' ? 'chg' : 'dis') : ''}"><span class="pl-n"><b>DC BUS#${i + 1}</b><em>${f(b.vdc, 0)} V · ${f(b.idc, 0)} A</em></span><i class="pl-w"></i>${cbo(b.online && !open, 'DC CB 1/2')}<i class="pl-w"></i>
      <span class="pl-inv"><svg viewBox="0 0 40 40"><rect x="1" y="1" width="38" height="38"/><line x1="1" y1="39" x2="39" y2="1"/><text x="9" y="15">=</text><text x="24" y="33">~</text></svg><em>${f(p.eff * 100, 1)} %</em></span><i class="pl-w"></i>
      ${cbo(!open, 'AC CB')}<i class="pl-w"></i><span class="pl-n"><b>${UN.lvLabel} · TR LV ${i + 1}</b><em>${f(p.vac, 0)} V · ${f(s.station.hz, 2)} Hz</em></span></div>`;
    h += `<div class="pcsgrid">${PCS_GROUPS.map(([g, ids]) => `<section><h4>${g}</h4><table class="dt"><tbody>${ids.map(id => { const r = PCSR[id]; return r ? `<tr><td class="txt">${esc(r.name)}<small>${r.param}</small></td><td class="txt"><code>${hex(r.addr)}</code></td><td>${rv(esc(v[id] ?? '—'), RS.pcs(u.n, p.id, id))}</td></tr>` : ''; }).join('')}</tbody></table></section>`).join('')}
      <section><h4>Cooling</h4><table class="dt"><tbody><tr><td class="txt">Water pump<small>A38</small></td><td class="txt"><code>0x2F61</code></td><td>${p.pump ? 'Running' : 'Stopped'}</td></tr><tr><td class="txt">Cabinet fans<small>A39</small></td><td class="txt"><code>0x2F62/63</code></td><td>${p.fans ? `${p.fans} running` : 'Stopped'}</td></tr></tbody></table></section></div>`;
    const fl = decodePcsFaults(p.faultWords ?? []);
    h += `<h4>Fault words 0x2FB5–0x2FBE · alarm words 0x2FBF–0x2FC6</h4><ul class="mon">${fl.length ? fl.map(x => `<li class="c-alarm">${esc(x.name)} <code>${hex(x.addr)} b${x.bit}</code></li>`).join('') : '<li>No active fault bits</li>'}${p.limited && run ? '<li class="c-warn">PMS temperature derate 50 % active (hot rack)</li>' : ''}</ul>`;
    return h;
  }

  /* ── PCS fleet (all 18) ── */
  /** Fleet of PE PCSK 4390 + BCI: one PCS per container, values straight from the BCI map. */
  function peFleetPage(s) {
    const rows = s.units.map(u => ({ u, p: u.pcs[0] })).filter(x => x.p), tot = rows.reduce((a, x) => a + sgnP(x.p), 0), kva = rows.length * UN.pcsKVA;
    const sumOf = fn => rows.reduce((a, x) => a + (fn(x.p) ?? 0), 0), dc = (p, i) => `${f(p.bus?.[i]?.pKw, 0)} kW<small>${f(p.bus?.[i]?.vBus, 0)} V · ${f(p.bus?.[i]?.iA, 0)} A</small>`;
    return `<div class="dh2"><div><h2>PCS fleet · ${rows.length} × ${UN.pcsName}</h2><p class="dsub">${rows.filter(x => isRun(x.p)).length} running · installed ${f(kva / 1000, 2)} MVA · licensed connection ${f(TOPO.powerMW, 0)} MWe · click a row for the PCS page</p></div></div>
      <div class="mgrid g4"><div><small>Σ active power</small><b class="num">${f(tot, 2)} MW</b><em>at the PCS terminals · ${f(s.poiMW, 2)} MW at H03</em></div>
        <div><small>Σ P available chg / dis</small><b class="num">${f(sumOf(p => p.bci.pMaxChgKw) / 1000, 2)} / ${f(sumOf(p => p.bci.pMaxDisKw) / 1000, 2)} MW</b><em>BCI 250 / 251</em></div>
        <div><small>Σ E available chg / dis</small><b class="num">${f(sumOf(p => p.bci.eAvChgKwh) / 1000, 2)} / ${f(sumOf(p => p.bci.eAvDisKwh) / 1000, 2)} MWh</b><em>BCI 252 / 254</em></div>
        <div><small>Loading</small><b class="num">${f(Math.abs(tot) * 1000 / kva * 100, 1)} %</b><em>of ${f(kva, 0)} kVA</em></div></div>
      <div class="tblwrap"><table class="dt fleet"><thead><tr><th>PCS</th><th class="tl">State</th><th>P kW</th><th>P ref kW</th><th>Q kVar</th><th>S kVA</th><th>DC input 1</th><th>DC input 2</th><th>AC V · Hz</th><th>Modules</th><th>Module max °C</th><th>Eff. %</th><th>Station SoC</th><th>P av. chg / dis kW</th><th>BCI comms</th></tr></thead><tbody>
      ${rows.map(({ u, p }) => { const c = p.bci, dev = pcsLabel(UN, u.n), R = (a, l) => RS.raw(dev, String(a), l), ok = c.scadaCommsFailed === 0 && c.invCommsFailed === 0;
        return `<tr class="${p.state === 'fault' ? 'flt' : ''}"><td><button type="button" class="link" data-dnav="u${u.n}:pcs:A">${dev}</button><small>BESS#${u.n}</small></td><td class="txt">${tag(p.state === 'fault' ? 'alarm' : null, p.state === 'fault' ? p.faultText ?? 'FAULT' : p.stateText ?? '—')}</td>
          <td>${rv(f(sgnP(p) * 1000, 0), R(3159, 'Grid P'))}</td><td>${rv(f(c.setpointKw, 0), R(77, 'P Ref'))}</td><td>${rv(f((p.q ?? NaN) * 1000, 0), R(3160, 'Grid Q'))}</td><td>${rv(f(p.sKva, 0), R(3161, 'Grid S'))}</td><td>${dc(p, 0)}</td><td>${dc(p, 1)}</td><td>${f(p.vac, 0)} · ${f(p.hz, 2)}</td><td>${rv(`${p.modulesOn ?? '—'} / ${UN.pcsModules}`, R(3017, 'Modules ON'))}</td><td class="${p.igbtC >= 80 ? 'sev-alarm' : ''}">${f(p.igbtC)}</td><td>${isRun(p) && p.eff !== undefined ? f(p.eff * 100, 1) : '—'}</td><td>${rv(`${f(c.stationSoc)} %`, R(86, 'Station SoC'))}</td><td>${f(c.pMaxChgKw, 0)} / ${f(c.pMaxDisKw, 0)}</td><td>${c.scadaCommsFailed === undefined ? '—' : ok ? 'OK' : '<b class="c-alarm">LOST</b>'}</td></tr>`; }).join('')}
      </tbody></table></div>`;
  }

  function fleetPage(s) {
    if (s.units.some(isPe)) return peFleetPage(s);
    const rows = s.units.flatMap(u => u.pcs.map((p, i) => ({ u, p, b: u.banks[i] })));
    const tot = rows.reduce((a, x) => a + sgnP(x.p), 0);
    let h = `<div class="dh2"><div><h2>PCS fleet · ${rows.length} × ${rows.some(x => x.p.kind === 'pe-bci') ? 'PE PCSK 4390 kVA + BCI' : 'PCS 1725 kVA'}</h2><p class="dsub">${rows.filter(x => isRun(x.p)).length} running · total ${f(tot, 2)} MW at the PCS terminals · ${f(s.poiMW, 2)} MW at H03 · click a row for the PCS page</p></div></div>
      <div class="tblwrap"><table class="dt fleet"><thead><tr><th>PCS</th><th class="tl">State</th><th>P kW</th><th>Setpoint kW</th><th>Q kVar</th><th>DC V</th><th>DC A</th><th>AC V</th><th>IGBT max °C</th><th>Reactor °C</th><th>Eff. %</th><th>Today out / in kWh</th><th class="tl">CB AC / DC</th></tr></thead><tbody>
      ${rows.map(({ u, p, b }) => { const run = isRun(p), open = p.state === 'off' || p.state === 'fault', ig = Math.max(...p.igbt);
        return `<tr class="${p.state === 'fault' ? 'flt' : ''}"><td><button type="button" class="link" data-dnav="u${u.n}:pcs:${p.id}">${p.kind === 'pe-bci' ? `PCS-${2 * u.n - 1}` : `PCS-${u.n}${p.id}`}</button></td><td class="txt">${tag(p.state === 'fault' ? 'alarm' : p.limited && run ? 'warn' : null, p.limited && run ? 'LIMITED' : PCS_TEXT[p.state])}</td>
          <td>${rv(f(sgnP(p) * 1000, 0), RS.pcs(u.n, p.id, 'pcs.p'))}</td><td>${rv(f((p.state === 'chg' ? -1 : 1) * (run ? p.ptMW : 0) * 1000, 0), RS.pcs(u.n, p.id, 'pcs.pSet'))}</td><td>${rv(f(p.q * 1000, 0), RS.pcs(u.n, p.id, 'pcs.q'))}</td><td>${rv(f(b.vdc, 0), RS.pcs(u.n, p.id, 'pcs.vdc'))}</td><td>${rv(f(b.idc, 0), RS.pcs(u.n, p.id, 'pcs.idc'))}</td><td>${rv(f(p.vac, 0), RS.pcs(u.n, p.id, 'pcs.vab'))}</td><td class="${ig >= 80 ? 'sev-alarm' : ''}">${rv(f(ig), RS.calc('max of IGBT A1/B1/C1/A2', [RS.pcs(u.n, p.id, 'pcs.igbtA1')]))}</td><td>${rv(f(p.reactorT), RS.pcs(u.n, p.id, 'pcs.reactorT1'))}</td><td>${rv(run ? f(p.eff * 100, 1) : '—', RS.calc('P AC / P DC', [RS.pcs(u.n, p.id, 'pcs.p'), RS.pcs(u.n, p.id, 'pcs.pdc')]))}</td><td>${rv(f(p.eDis, 0), RS.pcs(u.n, p.id, 'pcs.dailyDis'))} / ${rv(f(p.eChg, 0), RS.pcs(u.n, p.id, 'pcs.dailyChg'))}</td><td class="txt">${open ? 'open' : 'closed'} / ${b.online && !open ? 'closed' : 'open'}</td></tr>`; }).join('')}
      </tbody></table></div>`;
    return h;
  }

  function hvacPage(s, u) {
    const hv = u.hvac, c = u.ctrl, C = UN.hvac.control, st = h => (h.status === 3 ? 'Fault' : h.forced ? 'Forced standby' : h.status === 1 ? 'Standby' : 'Running');
    const mode = h => (h.status === 3 ? 'fault' : h.forced ? 'standby' : !h.on ? 'off' : h.comp ? 'cool' : h.heater ? 'heat' : 'fan');
    const MODE = { fault: 'FAULT', standby: 'FORCED STANDBY', off: 'OFF', cool: 'COOLING', heat: 'HEATING', fan: 'FAN ONLY' };
    const card = h => { const m = mode(h); return `<div class="hvc ${m}"><div class="hvc-h"><b>HVAC-${u.n}.${h.id}</b></div>
      <div class="hvc-g">
        <div><small>Status</small><b>${rv(`${st(h)}`, RS.raw(`HVAC-${u.n}.${h.id}`, '0x1000', 'Status'))}</b></div><div><small>Heater</small><b>${rv(`${h.heater ? 'On' : 'Off'}`, RS.raw(`HVAC-${u.n}.${h.id}`, '0x1001', 'Heater'))}</b></div><div><small>Humidity</small><b class="num">${rv(`${f(h.rh, 0)} %`, RS.raw(`HVAC-${u.n}.${h.id}`, '0x1005', 'Humidity'))}</b></div>
        <div><small>In-fan</small><b class="num">${rv(`${h.inFan ? h.inRpm + ' rpm' : 'off'}`, RS.raw(`HVAC-${u.n}.${h.id}`, '0x1012', 'In-fan'))}</b></div><div><small>Out-fan</small><b class="num">${rv(`${h.outFan ? h.outRpm + ' rpm' : 'off'}`, RS.raw(`HVAC-${u.n}.${h.id}`, '0x1014', 'Out-fan'))}</b></div><div><small>AC input</small><b class="num">${rv(`${f(h.acV, 0)} V`, RS.raw(`HVAC-${u.n}.${h.id}`, '0x1016', 'AC input'))}</b></div>
        <div><small>Condenser</small><b class="num">${rv(`${f(h.condT)} °C`, RS.raw(`HVAC-${u.n}.${h.id}`, '0x100E', 'Condenser'))}</b></div><div><small>Evaporator</small><b class="num">${rv(`${f(h.evapT)} °C`, RS.raw(`HVAC-${u.n}.${h.id}`, '0x1010', 'Evaporator'))}</b></div>
        <div><small>Cooling (model)</small><b class="num">${rv(`${f(h.qc ?? 0, 1)} kW`, RS.model('thermal model – no MC90 register'))}</b></div><div><small>Electric (est.)</small><b class="num">${rv(`${f(h.kW, 2)} kW`, RS.calc('estimate from compressor %, fans, heater (MC90 has no power register)'))}</b></div><div><small>Run / comp. h</small><b class="num">${f(h.runH, 0)} / ${f(h.compH, 0)}</b></div>
      </div>
      <div class="hvc-f"><span>${h.alarms.length ? `<b class="c-alarm">${h.alarms.map(esc).join(', ')}</b>` : 'No alarms (0x0300–0x0327)'}</span>${ems ? '' : `<button type="button" class="btn sm" data-dlg="H${u.n}:${h.id - 1}" ${!gate || gate.on('hvac:' + u.n) ? 'title="On / off, mode and setpoints"' : 'disabled title=\'Switch "Manual operation" on first\''}>Operate</button>`}</div></div>`; };
    let h = unitHead(u) + containerSvg(u, s, 'thermal', { UN, L });
    h += `<div class="mgrid g4">
      <div><small>Control</small><b>${c.comp ? `Cooling ${f(c.pct * 100, 0)} %` : c.heat ? 'Heating' : 'Idle (fans)'}</b><em>All ${hv.length} units synchronised · same command</em></div>
      <div><small>Room max · min</small><b class="num">${f(c.room)} · ${f(c.roomMin)} °C</b><em>Target band ${L.tempMin}–${L.tempMax} °C</em></div>
      <div><small>Cells max · min → 0x2000 / 0x2001</small><b class="num">${f(Math.max(...u.banks.map(b => b.tmax)))} · ${f(Math.min(...u.banks.map(b => b.tmin)))} °C</b><em>Control mode 4 (monitoring temperature)</em></div>
      <div><small>Heat gen · cooling · HVAC el.</small><b class="num">${f(u.banks.reduce((a, b) => a + b.qGen, 0), 1)} · ${f(u.banks.reduce((a, b) => a + b.qCool, 0), 1)} · ${f(u.auxKW.hvac, 1)} kW</b><em>Capacity ${f(s.params.coolKW, 0)} kW · max heat ${f(s.params.qGenMaxKW, 0)} kW</em></div></div>
      <p class="dsub">Control law: cooling starts at ${C.coolStartC} °C (cells or room) and reaches 100 % at ${C.coolFullC} °C, stops below ${C.coolStopC} °C, never cools below ${L.tempMin} °C; heating starts below ${C.heatStartC} °C, full at ${C.heatFullC} °C, stops above ${C.heatStopC} °C. Inverter compressors modulate ${C.minPct * 100}–100 %, minimum 180 s between switchings. ${UN.hvac.model}: ${UN.hvac.coolKW} kW cooling, ${UN.hvac.heatKW} kW heating, ${UN.hvac.airflow} m³/h, ${UN.hvac.supply} · ${UN.hvac.protocol}, slave 1–8.</p>`;
    h += `<div class="hvsecs">${UN.sections.map(sc => { const b = u.banks.find(x => x.id === sc.bank), sa = b.sec[(sc.id - 1) % 2].air;
      void sa; return `<section class="hvsec"><header><b>Section ${sc.id}</b><span>Rack#${sc.racks[0]}–${sc.racks.at(-1)} · DC BUS#${UN.banks.indexOf(sc.bank) + 1}</span><span class="dsub">mode, compressor, return / supply air: see the drawing</span></header><div class="hvpair">${sc.hvac.map(id => card(hv[id - 1])).join('')}</div></section>`; }).join('')}</div>`;
    const rows = [['Compressor starts', '0x1028', x => `${x.compStarts}`], ['Internal fan run time', '0x1024', x => `${f(x.runH, 0)} h`], ['Equipment runtime', '0x101C', x => `${f(x.runH, 0)} h`], ['Compressor run time', '0x1020', x => `${f(x.compH, 0)} h`],
      ['Temperature control mode', '0x0009', () => '4 · Monitoring'], ['Cooling set', '0x000A', () => `${f(UN.hvac.coolSetC)} °C`], ['Heating set', '0x001C', () => `${f(UN.hvac.heatSetC)} °C`], ['High temp. alarm', '0x000E', () => '40.0 °C'], ['Low temp. alarm', '0x0010', () => '0.0 °C']];
    h += `<h4>Counters and settings</h4><div class="tblwrap"><table class="dt hvac"><thead><tr><th>MC90 register</th><th class="tl">Addr</th>${hv.map(x => `<th>${u.n}.${x.id}</th>`).join('')}</tr></thead><tbody>
      ${rows.map(([l, a, fn]) => `<tr><td class="txt">${l}</td><td class="txt"><code>${a}</code></td>${hv.map(x => `<td>${rv(fn(x), RS.raw(`HVAC-${u.n}.${x.id}`, a, l))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    return h;
  }

  /* ── FSS: Sigma XT extinguishant control panel + gas detection ── */
  function fssPage(s, u) {
    const F = u.fss, FS = UN.fss;
    const led = (on, label, cls) => `<span class="led ${on ? 'on ' + cls : ''}"><i></i>${label}</span>`;
    const disTxt = { dE: 'Extinguishant control', dt: 'Manual release', dc: 'Extract fan', dP: '1st stage relay output', dA: '2nd stage relay output', db: '1st stage sounders' };
    const disp = F.released ? 'EEE' : F.imminent ? String(F.countdown ?? 0).padStart(2, '0') : '--';
    // backend: only the EP203 / Sigma XT dry contacts reach the PMS (control-panel I/O DI2–DI7); the rest has no register
    const DI = id => RS.aux('CPIO', `CP-IO-${u.n}`, id), NM = what => RS.nomap(`${FS.panel} (no Modbus map)`, what), DT = what => RS.nomap(`${FS.detector} (map not supplied)`, what);
    let h = unitHead(u) + containerSvg(u, s, 'safety', { UN, L });
    h += `<div class="fsshead ${F.status}"><div class="seg7">${disp}</div><div><h3>${F.released ? 'EXTINGUISHANT RELEASED' : F.imminent ? `RELEASE IMMINENT · ${F.countdown ?? 0} s` : F.status === 'fire' ? 'FIRE ALARM' : F.status.toUpperCase()}</h3>
      <p class="dsub">${FS.panel} · ${F.mode === 'auto' ? 'Automatic and manual mode – extinguishant released by automatic detection' : 'Manual only mode – extinguishant will NOT be released by automatic detection'} · power ${F.power}</p></div></div>
      <div class="leds">${rv(led(F.status === 'fire', 'Fire', 'alarm'), DI('cpio.fire'))}${rv(led(F.status === 'fault', 'Fault', 'warn'), DI('cpio.fault'))}${rv(led(F.status === 'disabled', 'Disabled', 'warn'), NM('disabled'))}${rv(led(F.status === 'test', 'Test', 'warn'), NM('test'))}
        ${rv(led(F.mode === 'manual', 'Manual only', 'warn'), NM('mode'))}${rv(led(F.mode === 'auto', 'Automatic & manual', 'ok'), NM('mode'))}${rv(led(F.firstStage, '1st stage activated', 'alarm'), DI('cpio.first_stage'))}${rv(led(F.imminent, 'Release imminent', 'alarm'), DI('cpio.2nd_stage'))}${rv(led(F.released, 'Released', 'alarm'), DI('cpio.discharged'))}${rv(led(F.extract, 'Extract fan', 'info'), NM('extract fan'))}${rv(led(F.vent, 'Ventilation fans', 'info'), NM('ventilation'))}${rv(led(F.buzzer, 'Buzzer', 'warn'), NM('buzzer'))}</div>
      <div class="fssgrid"><div><h4>Detection zones</h4><table class="dt"><thead><tr><th>Zone</th><th class="tl">Detection</th><th>State</th></tr></thead><tbody>${F.zones.map(z => `<tr><td>${z.id}</td><td class="txt">${esc(z.name)}</td><td class="${z.state === 'fire' ? 'sev-alarm' : z.state === 'normal' ? '' : 'sev-warn'}">${rv(z.state.toUpperCase(), NM(`zone ${z.id} state`))}</td></tr>`).join('')}</tbody></table>
        <h4>Disablements (mode menu)</h4><table class="dt"><tbody>${Object.entries(F.dis).map(([k, v]) => `<tr><td class="txt"><code>${k}</code> ${disTxt[k]}</td><td class="${v ? 'sev-warn' : ''}">${v ? 'DISABLED' : 'Enabled'}</td></tr>`).join('')}</tbody></table></div>
      <div><h4>Gas detectors · ${FS.detector} (Modbus RTU, 19200 8N1)</h4><table class="dt"><thead><tr><th>#</th><th>H₂ %LEL</th><th>VOC index</th><th>RH %</th><th>T °C</th><th>State</th></tr></thead><tbody>${F.det.map(d => `<tr><td>${d.id}</td><td class="${d.alarm ? 'sev-alarm' : ''}">${rv(f(d.lel, 2), DT('H₂ %LEL'))}</td><td>${rv(f(d.voc, 0), DT('VOC index'))}</td><td>${rv(f(d.rh, 0), DT('RH'))}</td><td>${rv(f(d.t), DT('temperature'))}</td><td class="${d.alarm ? 'sev-alarm' : d.fault ? 'sev-warn' : ''}">${d.alarm ? 'ALARM' : d.fault ? 'FAULT' : 'Normal'}</td></tr>`).join('')}</tbody></table>
        <p class="dsub">H₂ alarm threshold ${FS.h2AlarmLEL} %LEL (settable 5–25 %LEL) · range 0–100 %LEL · response &lt; 20 s.</p>
        <h4>Explosion vents</h4><p>${FS.vents}: <b>${F.vents}</b></p>
        <h4>PMS actions</h4><ul class="mon"><li>Fire (2 zones / 1st stage): Emergency stop emergency stop of the group – PCS stop, BSC Emergency, RMU H02 open, earthing switch; HVAC forced standby (0x2103) to hold the agent concentration</li><li>Gas alarm: group stop and isolation, ventilation fans on</li><li>Panel fault / disabled / manual only: warning; charge/discharge allowed</li><li>Reset on the panel → mark the fault resolved → Recovery recovery</li></ul></div></div>
      <p class="dsub">Signals: the Sigma XT wired relay outputs (fire, fault, disabled, 1st stage, release, mode) are taken into the container controller as digital inputs (confirmed). The VIGI-DT1 detectors are read over Modbus RTU.</p>`;
    return h;
  }

  function mvPage(s, u) {
    const pos = (k, l, v, motor) => (v == null ? `<div class="na"><small>${k} · ${l}</small><b>None (end of feeder)</b></div>` : `<div><small>${k} · ${l}${motor ? ' · M' : ''}</small><b class="${v === 'closed' ? '' : 'c-warn'}">${POS_TEXT[v]}</b></div>`);
    const pMW = u.pcs.reduce((a, p) => a + sgnP(p), 0), iHV = Math.abs(pMW) * 1e3 / (Math.sqrt(3) * (s.station.kV || TOPO.station.nominalKV)), iLV = Math.abs(pMW) / UN.pcsPerUnit * 1e6 / (Math.sqrt(3) * UN.pcsAcV);
    return unitHead(u) + `<div class="dh2"><p class="dsub">Loop-in/loop-out RMU on Feeder ${u.feeder}, position ${u.row + 1}. H01/H03 manual load-break switches, H02 motorised transformer CB, earthing switch manual.</p><span class="dsub">Switching: Site layout › click the RMU › Operate MV Cell</span></div>
      <div class="mgrid g4">${pos('H01', 'LBS in', u.rmu.H01)}${pos('H02', 'Transformer CB', u.rmu.H02, true)}${pos('H03', 'LBS out', u.rmu.H03)}<div><small>Earthing switch</small><b class="${u.rmu.es ? 'c-maint' : ''}">${u.rmu.es ? 'Closed' : 'Open'}</b></div></div>
      <h4>Transformer</h4><div class="mgrid g4"><div><small>Rating</small><b>${trText(UN)}</b><em>${UN.trRatio} · ${UN.trVector}${UN.trTbc ? ' · rating for the PE unit not confirmed' : ''}</em></div><div><small>State</small><b>${u.trLive ? 'Energised' : 'De-energised'}</b></div>
        <div><small>HV current (calc.)</small><b class="num">${f(iHV, 1)} A</b><em>${f(pMW, 2)} MW</em></div><div><small>LV current per PCS (calc.)</small><b class="num">${f(iLV, 0)} A</b><em>${UN.lvLabel}</em></div><div><small>Loading</small><b class="num">${f(Math.abs(pMW) * 1000 / UN.trKVA * 100, 0)} %</b></div></div>`;
  }

  function thermalChart(s, u) {
    const samples = (u.th ?? []).map(x => ({ t: x.t, tmax: Math.max(...x.b.map(b => b.tmax)), tmin: Math.min(...x.b.map(b => b.tmin)), tavg: x.b.reduce((a, b) => a + b.tavg, 0) / x.b.length,
      air: x.b.reduce((a, b) => a + b.air, 0) / x.b.length, amb: x.amb ?? s.amb, cool: Math.max(...x.b.map(b => b.cool)), heat: Math.max(...x.b.map(b => b.heat)) }));
    const phases = []; let cur = null;
    for (const x of samples) { const k = x.cool > 0.05 ? 'cool' : x.heat > 0.1 ? 'heat' : null; if (k !== cur?.kind) { if (cur) cur.t1 = x.t; cur = k ? { kind: k, t0: x.t, t1: null } : null; if (cur) phases.push(cur); } }
    const t0 = Math.max(s.t - 4 * 3600, samples[0]?.t ?? s.t - 3600);
    chart.render({ samples, phases, t0, t1: Math.max(s.t, t0 + 600) });
  }

  function render(s) {
    setHTML($('dTree'), tree(s));
    const sel = D.sel; let body = '';
    const u = sel.kind === 'unit' ? s.units.find(x => x.n === sel.n) : null;
    if (sel.kind === 'st') body = stationCell(s, sel.id);
    else if (sel.kind === 'aux') body = auxPanel(s);
    else if (sel.kind === 'fleet') body = fleetPage(s);
    else if (u) body = sel.tab === 'battery' ? BATTERY_SKELETON(u.n) : { pcs: pcsPage, hvac: hvacPage, fss: fssPage, mv: mvPage }[sel.tab]?.(s, u) ?? BATTERY_SKELETON(u.n);
    setHTML($('dBody'), body);
    if (u && (sel.tab === 'battery' || !{ pcs: 1, hvac: 1, fss: 1, mv: 1 }[sel.tab])) batteryRender(s, u);
    const showPcs = !!u && sel.tab === 'pcs', showMt = sel.kind === 'st' && sel.id === 'H03';
    $('dPcsCard').hidden = !showPcs; $('dMeterCard').hidden = !showMt;
    if (showPcs) {
      const p = u.pcs[UN.banks.indexOf(sel.bank ?? 'A')] ?? {};
      const hs = p.h ?? [];                       // canlı modda PCS geçmişi henüz bağlı değil
      const t0 = Math.max(s.t - 4 * 3600, hs[0]?.t ?? s.t - 3600), d = { samples: hs, phases: [], t0, t1: Math.max(s.t, t0 + 600) };
      const top = Math.ceil(UN.pcsMaxMW + 0.1), lim = `${UN.pcsKVA} kVA`;
      Object.assign(pcsPCfg, { yMin: -top, yMax: top, yTicks: [-top, -top / 2, 0, top / 2, top], limits: [{ value: UN.pcsMaxMW, label: lim, cls: 'hot' }, { value: -UN.pcsMaxMW, label: `−${lim}`, cls: 'hot' }] });
      pcsCh.p.render(d); pcsCh.t.render(d); setHTML($('pcsChTitle'), `${pcsLabel(UN, u.n, p.id)} · last 4 h`);
    }
    if (showMt) { const pn = TOPO.powerMW; Object.assign(mtPCfg, { yMin: -pn * 1.07, yMax: pn * 1.07, yTicks: [-pn, -pn / 2, 0, pn / 2, pn] });
      const t0 = Math.max(s.t - 4 * 3600, s.hist[0]?.t ?? s.t - 3600), d = { samples: s.hist, phases: s.phases, t0, t1: Math.max(s.t, t0 + 600) }; Object.values(mtCh).forEach(c => c.render(d)); }
    const showTh = !!u && sel.tab === 'hvac';
    $('dThermCard').hidden = !showTh;
    if (showTh) thermalChart(s, u);
    if (D.scrollTo) { const el = $(D.scrollTo); D.scrollTo = null; el?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  }

  return { open, render, state: D, setThBank: b => { D.thBank = b; }, setRack: (bank, r) => { D.rack = bank ? { bank, r } : null; D.pack = null; }, setPack: k => { D.pack = k; } };
}
