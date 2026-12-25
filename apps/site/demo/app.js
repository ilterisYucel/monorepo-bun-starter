/**
 * GD-PMS demo console: home → project (Site layout · Devices · Operations · Grid · TEİAŞ · Faults).
 * Replace `sim` with the EMS backend API (getState / command / operate / resolveFault / confirmManual).
 */
import { SITE_TOPOLOGY as TOPO } from '../src/topology.js';
import { unitPcsText, pcsLabel, trText } from '../src/topology.js';
import { PROJECTS, activateTopology, SOURCE_TYPES, sourceLayout, plantLayout, COLLECTOR_LIMIT_MW } from '../src/projects.js';
import { createPlant } from './plant.js';
import { createLivePlant } from '../src/adapter/live-plant.js';
import { pcsBankGroups, pcsReady, pcsGroupCap, pcsGroupEnergy } from '../src/adapter/pcs-groups.js';
import * as RS from '../src/regsrc.js';
const { rv } = RS;
import { createPlantView } from './plant-view.js';
import { createSiteMimic, rackSeverity, tempFill, PCS_TEXT, POS_TEXT } from '../src/mimic.js';
import { cellSvg, rmuSvg } from '../src/sg-svg.js';
import { createTrendChart } from '../src/charts.js';
import { icon } from '../src/icons.js';
import { MANEUVERS, RULES, OP_TABS } from '../src/maneuvers.js';
import { hhmm, timeOfDay } from '../src/clock.js';
import { getMarketDay, dirText, lastPublishedHour, hourOf, hourRange } from '../src/market.js';
import { BSC_REGISTERS, BSC_RACK_REGISTERS, BSC_POLL_PLAN, rackAddr, BSC_DEVICE } from '../src/registers/lges-flex-bsc-jf1.js';
import { PCS_REGISTERS, PCS_POLL_PLAN, PCS_DEVICE, hex } from '../src/registers/wattox-mpcs.js';
import { DEFAULT_MAPPING, defaultDevices } from '../src/registers/default-mapping.js';
import { HVAC_REGISTERS, HVAC_ALARMS, HVAC_POLL_PLAN, HVAC_DEVICE } from '../src/registers/hvac-mc90.js';
import { mmss } from './sim.js';
import { createDevicesView } from './devices.js';
import { createManualGate, GATE_TITLE } from '../src/manual-gate.js';
import { createMarketView, pqChart, hourBars } from './market-view.js';
import { createHomeView } from './home-view.js';
import { createHistoryView } from './history-view.js';
import { login as backendLogin, logout as backendLogout, session as backendSession } from '../src/adapter/auth.js';
import { setUnauthorizedHandler } from '../src/adapter/api.js';
import { primeMarket } from '../src/adapter/market.js';

const L = TOPO.limits;
const $ = id => document.getElementById(id);
const f = (v, d = 1) => Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toFixed(d) : '—';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const setHTML = (el, html) => { if (el && el._h !== html) { el.innerHTML = html; el._h = html; } };
const store = { get(k, d) { try { const v = localStorage.getItem('gdpms.' + k); return v ? JSON.parse(v) : d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('gdpms.' + k, JSON.stringify(v)); } catch {} } };

/* ════════ portfolio: one plant per project; the console works on the ACTIVE project + BESS MV station ════════ */
/* ════════ access control: roles, permissions, sign-in ════════ */
/* Developer = Admin + geliştirici araçları (register kaynağı Tooltip/Inline, konteyner konsolu tüneli). */
const ROLES = ['Viewer', 'Operator', 'Engineer', 'Admin', 'Developer'];const PERMS = { Viewer: ['view'], Operator: ['view', 'operate'], Engineer: ['view', 'operate', 'configure'], Admin: ['view', 'operate', 'configure', 'users'], Developer: ['view', 'operate', 'configure', 'users', 'develop'] };
const PERM_TXT = { view: 'See all screens, trends, faults and the event log', operate: 'Maneuvers, E-stop, MV switching, acknowledge / resolve faults', configure: 'Advanced Operations, market modes, rest time, fault simulation', users: 'Users & roles', develop: 'Developer tools: register source (Tooltip / Inline), container console through the tunnel' };
const DEFAULT_USERS = [{ name: 'developer', role: 'Developer' }, { name: 'admin', role: 'Admin' },{ name: 'engineer', role: 'Engineer' }, { name: 'operator', role: 'Operator' }, { name: 'viewer', role: 'Viewer' }];
let USERS = (u => (Array.isArray(u) && u.length && u.every(x => x && x.name && ROLES.includes(x.role)) ? u : DEFAULT_USERS))(store.get('users', null));
let USER = { name: '—', role: 'Viewer' };   // nobody signed in until the sign-in dialog is completed
const can = p => (PERMS[USER.role] ?? []).includes(p);
const OPERATE_SEL = '[data-mg],[data-hvop],[data-hvmode],[data-run],[data-act="yes"],[data-qa],[data-estop],[data-esyes],[data-resolve],[data-ack],[data-dact],[data-dok],[data-eop],[data-eok],[data-unsched],[data-confirm],[data-pmode],[data-mkmode],[data-scen],[data-rule],[data-ruleadd],[data-ruledel],[data-advrun],#progStop,#injBtn';
const LIVE = !new URLSearchParams(location.search).has('demo');
/* Canlı topoloji ilk turda gelir: geldiğinde global TOPO'yu (SITE_TOPOLOGY) ve
   mimic'i tazele — yoksa Plant Overview / site layout statik 9-üniteli şablonla çizilir. */
let topoSynced = null;
const plants = LIVE
  ? PROJECTS.map(p => createLivePlant(p, TOPO, () => {
      const t = A.st?.topo;
      if (t && t !== topoSynced) { topoSynced = t; activateTopology(t); buildMimic(); }
      if (ui.page === 'project' && !document.activeElement?.matches('input,textarea,select')) render();
    }))
  : PROJECTS.map(createPlant);
/* audit: every operator action on a station simulator is stamped with the signed-in user */
const AUDITED = ['command', 'operate', 'confirmManual', 'resolveFault', 'ackFault', 'injectFault', 'setParams'];
plants.forEach(pl => pl.stations.forEach(st => { const o = st.sim; AUDITED.forEach(k => { const fn = o[k]; if (typeof fn !== 'function') return; o[k] = (...a) => { o.setActor?.(`${USER.name} (${USER.role})`); try { return fn(...a); } finally { o.setActor?.(null); } }; }); }));
/* calendar date for simulation time: day 0 = the day the console was opened */
const DAY0 = LIVE ? 0 : (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
const pad2 = v => String(v).padStart(2, '0');
const dateOf = t => LIVE ? new Date((t ?? 0) * 1000) : new Date(DAY0 + Math.floor((t ?? 0) / 86400) * 86400000);
const toLocalDT = t => { const d = dateOf(t); if (LIVE) return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`; const x = ((t % 86400) + 86400) % 86400; return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(Math.floor(x / 3600))}:${pad2(Math.floor(x % 3600 / 60))}`; };
const fromLocalDT = v => { if (LIVE) { const d = new Date(v); return Number.isNaN(d.getTime()) ? null : Math.floor(d.getTime() / 1000); } const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(v ?? ''); if (!m) return null; const days = Math.round((new Date(+m[1], +m[2] - 1, +m[3]).getTime() - DAY0) / 86400000); return days * 86400 + +m[4] * 3600 + +m[5] * 60; };
const dmy = t => { const d = dateOf(t); return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`; };
const dm = t => { const d = dateOf(t); return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`; };
const TZ = (() => { const m = -new Date().getTimezoneOffset(); return `UTC${m >= 0 ? '+' : '−'}${Math.floor(Math.abs(m) / 60)}${m % 60 ? ':' + pad2(Math.abs(m) % 60) : ''}`; })();
const hms3 = t => `${hhmm(t)}:${pad2(Math.floor(t) % 60)}`;
const A = { pi: 0, k: 0, get plant() { return plants[this.pi]; }, get st() { return plants[this.pi].stations[this.k]; } };
activateTopology(A.st.topo);
/** `sim` always points at the active station simulator (all views call sim.xxx at use time). */
const sim = new Proxy({}, { get: (_, k) => A.st.sim[k] });
const ui = {
  page: 'home', view: 'plant', sel: 3, overlay: 'status', op: 'FL-02', opTab: 'chgdis', ff: 'active', fsel: null, at: 'map', dlg: null, dlgConfirm: null, dlgMsg: '',
  tunOpen: null,   // açık tünel konsolu (tek konteyner): 'container-1' | null
  form: { scope: new Set(), start: 'now', stDay: 1, stT: '13:00', stop: 'soc', endDay: 1, endT: '15:00', mwh: 25, rq: 'none', qMvar: 0, qSide: 'cap', pf: 0.95, pfSide: 'lag', prio: 1, ramp: '', es: new Set(), esConfirm: false, esMsg: '', dir: 'dis', sp: 10, target: '', confirm: false, msg: '', standby: new Set(), adv: new Set(), advV: {}, cal: new Set(), calWhen: 'now', calTime: '16:00', unit: 1 },
  mapping: Object.assign(Object.fromEntries(DEFAULT_MAPPING.map(m => [m.key, m.register])), store.get('mapping', {})),
  devices: null, mapDev: 'bsc', prevUnit: 3, prevBank: 'B', catQ: '', lf: 'all',
};
ui.srcType = null; ui.srcMsg = ''; ui.srcSt = null;
const devKey = () => `devices.${TOPO.id}.${A.k}`;
const loadDevices = () => { const n = sim.unitNumbers(); ui.devices = (d => (d && d.some(x => x.kind === 'hvac') && d[0]?.unit === n[0] ? d : null))(store.get(devKey(), null)) || defaultDevices(n.length, n[0], 10 + A.pi * 10 + A.k); };
loadDevices();
Object.defineProperty(RS.ctx, 'mapping', { get: () => ui.mapping }); Object.defineProperty(RS.ctx, 'devices', { get: () => ui.devices });

/* ════════ register view (Values | Registers flip-flop) ════════ */
function srcForId(id) {
  let m;
  const B = (n, b, k) => RS.bsc(n, b, k), Pc = (n, b, k) => RS.pcs(n, b, k);
  if ((m = /^nm\d+_(\d+)([AB])(t1|t2|ps|pp|pt|bk)$/.exec(id))) { const [, n, b, k] = m;
    return { t1: RS.calc('SOC · SOH', [B(n, b, 'bank.soc'), B(n, b, 'bank.soh')]), t2: RS.calc('DC voltage · max pack temperature', [B(n, b, 'bank.vdc'), B(n, b, 'bank.tmax')]), ps: Pc(n, b, 'pcs.state'), pp: Pc(n, b, 'pcs.p'), pt: Pc(n, b, 'pcs.igbt') }[k]; }
  if ((m = /^nm\d+_ust(\d+)$/.exec(id))) return RS.calc('PMS group status', [B(m[1], 'A', 'bank.state'), Pc(m[1], 'A', 'pcs.state')]);
  if (/^nm\d+_(poiTxt|vtTxt|hzTxt)$/.test(id)) return RS.nomap('H03 metering · energy meter', 'voltage, frequency, active power');
  if (/^nm\d+_auxTxt$/.test(id)) return RS.stationAux(TOPO.auxDeviceId, 'active_power_total');
  if ((m = /^nm\d+_fd([AB])txt$/.exec(id))) return RS.nomap(`${TOPO.feeders[m[1]].cell} protection relay`, 'feeder active power');
  if ((m = /^nm\d+_(H\d\d)I$/.exec(id))) return RS.nomap(`${m[1]} protection relay · CT`, 'phase current');
  const un = parseInt(($('bxSvg')?.dataset.key ?? 'u0').slice(1), 10);
  if ((m = /^bx-r(\d)-(\d)t([1-4])$/.exec(id))) { const b = ['A', 'B'][+m[1]], r = +m[2] + 1; return RS.rack(un, b, r, { 1: 'rack.soc', 2: 'rack.v', 3: 'rack.i', 4: 'rack.tMax' }[m[3]]); }
  if ((m = /^bx-(dcv|dci|pv|cbt|imd)(\d)$/.exec(id))) { const b = ['A', 'B'][+m[2]]; return { dcv: B(un, b, 'bank.vdc'), dci: B(un, b, 'bank.idc'), pv: Pc(un, b, 'pcs.p'), cbt: Pc(un, b, 'pcs.dcCB'), imd: RS.aux('IMD', `IMD-${un}${b}`, 'imd.insulation_resistance') }[m[1]]; }
  const n0 = A.plant.stations[A.k].sim.unitNumbers()[0], poiDev = A.plant.layout.collector ? `${A.plant.layout.collector} Q02 metering · energy meter` : 'H03 metering · energy meter';
  if (/^(poPoi|poQ02|poQ02b)$/.test(id)) return RS.nomap(poiDev, 'current, voltage, P, Q, f, PF at the POI');
  if ((m = /^poF[a]?_(bess\d|src\d|fd[AB])$/.exec(id))) return RS.nomap(m[1].startsWith('fd') ? `${m[1] === 'fdA' ? 'H04' : 'H05'} protection relay` : `${A.plant.layout.collector ?? 'collector'} feeder relay (${m[1]})`, 'feeder power and current');
  if ((m = /^po[PSM]_bess(\d)$/.exec(id))) return RS.calc('station H03 meter and BSC SOC', [RS.nomap(`BESS MV St. #${m[1]} H03 metering`, 'active power'), B(n0, 'A', 'bank.soc')]);
  if (/^po[PS]_src\d$/.test(id) || /^ps\d+(mv|ac|dc|dc2|st)$/.test(id) || /^psOut2?$/.test(id)) return RS.nomap('PV central inverter / PV MV station relay', 'AC / DC power, voltage, current, state (map not given)');
  if ((m = /^poU(P|S|T|St)_(\d+)$/.exec(id))) return { P: RS.calc('Σ PCS active power of the group', [Pc(m[2], 'A', 'pcs.p'), Pc(m[2], 'B', 'pcs.p')]), S: RS.calc('average of the 2 BSC SOC', [B(m[2], 'A', 'bank.soc'), B(m[2], 'B', 'bank.soc')]), T: RS.calc('max of the 2 BSC max pack temperatures', [B(m[2], 'A', 'bank.tmax'), B(m[2], 'B', 'bank.tmax')]), St: RS.calc('PMS group status') }[m[1]];
  if (/^poAux$/.test(id)) return RS.stationAux(TOPO.auxDeviceId, 'active_power_total');
  return null;
}
function annotateSvgs() {
  if (!ui.regTip && !ui.regInline) return;
  document.querySelectorAll('#mimic text[id]:not([data-rsk]), #bxSvg text[id]:not([data-rsk]), #poSvg text[id]:not([data-rsk]), #srcSvg text[id]:not([data-rsk])').forEach(t => { const x = srcForId(t.id); t.setAttribute('data-rsk', x ? RS.key(x) : ''); });
}
/** Values are always shown. Tooltip ✓ = hovering a value shows its source card · Inline ✓ = the register is printed next to each value. */
function applyReg(o, persist = true) {   // persist=false: rol değişiminde zorla kapatma/geri yükleme — kayıtlı tercih korunur
  ui.regTip = !!o.tip; ui.regInline = !!o.inline; ui.reg = ui.regTip; if (persist) store.set('regsrc', { tip: ui.regTip, inline: ui.regInline });
  document.body.classList.toggle('regmode', ui.regTip || ui.regInline); document.body.classList.toggle('regtip', ui.regTip); document.body.classList.toggle('reginline', ui.regInline);
  document.querySelectorAll('[data-regt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.regt === 'tip' ? ui.regTip : ui.regInline)));
  if (ui.regTip || ui.regInline) annotateSvgs();
}
{ const tip = document.createElement('div'); tip.id = 'rsTip'; tip.hidden = true; document.body.appendChild(tip);
  let lastK = '';
  document.addEventListener('pointermove', e => {
    const t = ui.reg && e.target.closest ? e.target.closest('[data-rsk]') : null, k = t ? t.getAttribute('data-rsk') : '', src = k ? RS.byKey(k) : null;
    if (!src) { tip.hidden = true; lastK = ''; return; }
    const shown = (t.querySelector?.('.rvv') ?? t).textContent;
    if (k + shown !== lastK) { tip.innerHTML = RS.tipHtml(src, shown); lastK = k + shown; }
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.max(8, e.clientX + 16 + w > innerWidth - 8 ? e.clientX - w - 12 : e.clientX + 16)}px`;
    tip.style.top = `${Math.max(8, e.clientY + 18 + h > innerHeight - 8 ? e.clientY - h - 12 : e.clientY + 18)}px`;
  });
  document.addEventListener('pointerleave', () => { tip.hidden = true; });
}

/* ════════ theme ════════ */
function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  document.querySelectorAll('[data-theme-set]').forEach(b => b.setAttribute('aria-pressed', b.dataset.themeSet === t));
  store.set('theme', t);
}
document.querySelectorAll('[data-theme-set]').forEach(b => { b.innerHTML = icon(b.dataset.themeSet === 'light' ? 'sun' : 'moon', { size: 15 }) + b.textContent; });
applyTheme(store.get('theme', null) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

/* ════════ mimic + charts ════════ */
const gate = createManualGate({ esc: v => esc(v), onChange: (k, on, what) => { sim.note('maint', `${what}: ${on ? 'operate manually – automatic mode off, under user control' : 'back to automatic mode'}`); render(); } });
const gated = key => (gate.on(key) ? '' : `disabled title='${GATE_TITLE}'`);
const devices = createDevicesView({ $, sim, gate, dev: () => can('develop') });
const market = createMarketView({ $ });
const hist = createHistoryView({ $, fmtT: t => `${dmy(t)} ${hhmm(t)}`, project: () => A.plant?.P?.id ?? 'GD',
  pcsFam: () => (TOPO.unit.pcsType === 'pe-bci' ? 'pe' : 'pcs'), mvId: () => TOPO.mvDeviceId ?? 'DEMO-MV-1' });
const home = createHomeView({ $, plants, market, open: pi => { activate(pi, 0); go('plant'); } });
const plantView = createPlantView({ $ });
document.querySelector('.pnew-sm .ki').innerHTML = icon('plus', { size: 18 });
function openDevice(target) { devices.open(target); const m = /^u(\d+)/.exec(target); if (m) { ui.sel = +m[1]; mimic.setSelected(ui.sel); } go('devices'); }
let mimic = null;
function buildMimic() {
  const old = $('mimic'), fresh = old.cloneNode(false); old.replaceWith(fresh);     // fresh element: no listeners from the previous station
  mimic = createSiteMimic(fresh, A.st.topo, { selected: ui.sel, onSelect: n => { ui.sel = n; ui.siteSel = 'u' + n; render(); }, onCellSelect: id => { ui.siteSel = 'st:' + id; render(); },
    onTarget: t => { const m = /^u(\d+)/.exec(t); if (m) ui.sel = +m[1]; ui.siteSel = t; render(); } });
  mimic.setOverlay?.(ui.overlay);
}
/** Select project pi and its BESS MV station k (every project view then works on that station). */
function activate(pi, k = 0) {
  pi = Math.max(0, Math.min(plants.length - 1, pi | 0)); k = Math.max(0, Math.min(plants[pi].stations.length - 1, k | 0));
  if (mimic && A.pi === pi && A.k === k) return;
  if (A.pi !== pi) ui.srcSt = null;
  A.pi = pi; A.k = k;
  activateTopology(A.st.topo);
  const ns = sim.unitNumbers();
  ui.sel = ns.includes(ui.sel) ? ui.sel : ns[Math.min(2, ns.length - 1)];
  Object.assign(ui.form, { scope: new Set(), standby: new Set(), cal: new Set(), unit: ns.includes(ui.form.unit) ? ui.form.unit : ns[0], confirm: false, msg: '' });
  ui.prevUnit = ns.includes(ui.prevUnit) ? ui.prevUnit : ns[2]; ui.fsel = null; formFor = null;
  document.querySelectorAll('[data-key]').forEach(e => delete e.dataset.key);
  loadDevices(); buildMimic(); devices.open(`u${ui.sel}`);
  store.set('active', { pi, k });
}
const shade = { shade: ['rest'], shadeLabel: { rest: 'Rest' }, height: 136 };
const charts = {
  soc: createTrendChart($('chSoc'), { title: 'SOC · site', unit: '%', yMin: 0, yMax: 100, yTicks: [0, 25, 50, 75, 100], decimals: 1, ...shade,
    limits: [{ value: L.socMax, label: `Upper limit ${L.socMax} %` }, { value: L.socMin, label: `Lower limit ${L.socMin} %` }],
    series: [{ band: ['socMin', 'socMax'], label: 'BSC min–max', cls: 'c-soc', src: { kind: 'calc', text: 'min / max of BSC 30055 over BSCs with online racks (30038 > 0)' } },
      { key: 'socAvg', label: 'Average', cls: 'c-soc', src: { kind: 'calc', text: 'mean of BSC 30055 (FC04, ×0.01 %) · gap when no rack is online' } }] }),
  pow: createTrendChart($('chPow'), { title: 'Power at POI (+ discharge / − charge)', unit: 'MW', yMin: -32, yMax: 32, yTicks: [-30, -15, 0, 15, 30], decimals: 2, ...shade,
    series: [{ key: 'p', label: 'POI', cls: 'c-pow', area: true, src: { kind: 'calc', text: 'ΣPCS active power × η − AUX (PM5340 per container); H03 meter map not supplied' } },
      { key: 'pcs', label: 'ΣPCS', cls: 'c-soc', src: { kind: 'calc', text: 'Σ PCS active power (FC03) of all PCS' } },
      { key: 'sp', label: 'Setpoint', cls: 'c-sp', dash: true, step: true, src: { kind: 'model', text: 'operator setpoint' } },
      { key: 'limDis', label: 'Dis. limit', cls: 'c-thot', dash: true, src: { kind: 'calc', text: 'Σ BSC 30065 discharge power limit (online BSCs)' } },
      { key: 'limChg', label: 'Chg. limit', cls: 'c-tcold', dash: true, src: { kind: 'calc', text: '−Σ BSC 30063 charge power limit (online BSCs)' } }] }),
  temp: createTrendChart($('chTemp'), { title: 'Cell temperature', unit: '°C', yMin: 10, yMax: 35, yTicks: [10, 15, 20, 25, 30, 35], decimals: 1, ...shade,
    limits: [{ value: L.tempMax, label: `Upper ${L.tempMax} °C`, cls: 'hot' }, { value: L.tempMin, label: `Lower ${L.tempMin} °C`, cls: 'cold' }, { value: L.derateC, label: `Limit PCS ${L.derateC} °C`, cls: 'hot' }],
    series: [{ key: 'tmax', label: 'Highest', cls: 'c-thot', src: { kind: 'calc', text: 'max of BSC 30149 max pack temperature (×0.1 °C)' } },
      { key: 'tmin', label: 'Lowest', cls: 'c-tcold', src: { kind: 'calc', text: 'min of BSC 30151 min pack temperature (×0.1 °C)' } }] }),
};

/* ════════ shared bits ════════ */
const SEV_RANK = { alarm: 0, warn: 1, cold: 2, maint: 3, info: 4 };
const isRun = p => !!p && (p.state === 'chg' || p.state === 'dis');
const tag = (sev, txt) => `<span class="tag ${sev ? 'c-' + sev : 'c-muted'}">${esc(txt)}</span>`;
const unitsOf = s => s.units;

/* ════════ top bar + home ════════ */
function renderTop(s) {
  $('clock').textContent = `${dmy(s.t)} ${s.clock}`; $('tz').textContent = TZ;
  $('userName').textContent = `${USER.name} · ${USER.role}`;
  document.body.classList.toggle('ro', !can('operate')); document.body.classList.toggle('inproj', ui.page === 'project');
  $('usrBtn').hidden = !can('users');
  /* Geliştirici araçları (Source Tooltip/Inline, tünel) yalnız Developer rolünde; diğer rollerde kaynak modu kapalı tutulur. */
  const dev = can('develop');
  if (ui.devOn !== dev) { ui.devOn = dev; $('regSeg').hidden = !dev; applyReg(dev ? store.get('regsrc', { tip: false, inline: false }) : { tip: false, inline: false }, false); }
  const inProj = ui.page === 'project';
  $('tabs').hidden = !inProj;
  document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-selected', inProj && b.dataset.view === ui.view));
  setHTML($('crumbs'), ui.page === 'home' ? '<span>Projects</span>' : ui.page === 'new' ? '<button type="button" class="link" data-go="home">Projects</button><span>/</span><span>New project</span>'
    : `<button type="button" class="link" data-go="home">Projects</button><span>/</span><b>${TOPO.name}</b>${A.plant.stations.length > 1 ? `<span>/</span><span>${esc(TOPO.station.name)}</span>` : ''}`);
  const act = ui.page === 'project' ? A.plant.stations.reduce((a, st) => a + st.sim.summary().faults, 0) : 0;
  const fb = $('faultBadge'); fb.hidden = !act; fb.textContent = act;
}

/* ════════ compact status (sticky header) ════════ */
/** Highest Σ PCS power an operator can enter: installed PCS power, never above the licensed connection power. */
const maxSp = () => (LIVE ? Math.min(A.plant.P.connMW, A.plant.layout.bessMW) : 31);
function renderTopStat(s) {
  const sum = sim.summary(), P = s.program, mode = s.site.status !== 'Ready' ? s.site.status : !P ? 'Standby' : P.phase === 'rest' ? 'Rest' : P.dir === 'chg' ? 'Charging' : 'Discharging';
  const act = s.faults.filter(x => x.state === 'active');
  setHTML($('topStat'), `<span class="${P?.dir === 'dis' && P.phase === 'run' ? 'ts-dis' : P?.dir === 'chg' && P.phase === 'run' ? 'ts-chg' : ''}">Mode<b>${mode}</b></span><span>POI<b>${f(s.poiMW)} MW</b></span><span>SOC<b>${f(sum.soc)} %</b></span>
    <span>Available<b>${f(sum.avD, 1)} / ${f(sum.avC, 1)} MW</b></span><span>Groups<b>${sum.eligible} / ${sum.n}</b></span><span class="${act.length ? 'ts-alarm' : ''}">Faults<b>${act.length}</b></span>
    ${gate.chipHtml()}<button type="button" class="btn btn-danger es-btn" data-estop>■ Stop</button>`);
}
/* ════════ project data strip ════════ */
function renderPinfo(s, ps) {
  const lay = ps.layout, sl = lay.src;
  const it = (l, v, sub = '', src) => `<div><small>${l}</small><b>${src ? rv(v, src) : v}</b>${sub ? `<em>${sub}</em>` : ''}</div>`, u0 = s.units[0].n;
  const source = sl.type === 'none' ? 'Standalone BESS' : `${SOURCE_TYPES[sl.type].short} ${f(sl.cap, 0)} ${sl.capUnit} · ${sl.units} × ${f(sl.unitMVA, 1)} MVA · ${f(ps.src.p, 1)} MW now`;
  setHTML($('pinfo'), `<div class="pi-name"><b>${TOPO.name}</b><small>${TOPO.id} · ${TOPO.location}</small><span class="pi-tags"><em title="Connection">${ps.connMW} MWe · POI 34.5 kV${lay.collector ? ` · ${lay.collector}` : ''}</em><em title="Main source">${rv(source, RS.model('project configuration (site config)'))}</em></span></div>` +
    it('Plant POI', `${f(ps.poi, 1)} MW`, ps.layout.src.type !== 'none' && ps.control.mode === 'peak' ? `peak shaving ${ps.control.peakMW} MW` : 'manual · Charge / Discharge', (ps.layout.collector ? RS.nomap(`${ps.layout.collector} Q02 metering`, 'active power at the POI meter') : RS.calc('POI = ΣPCS active power × η − AUX (H03 meter map not supplied)', [RS.pcs(u0, 'A', 'pcs.p'), RS.aux('AUXM', `PM5340-${u0}`, 'auxm.active_power_total')]))) +
    it('Available now', `${f(ps.avD, 1)} / ${f(ps.avC, 1)} MW`, 'dis / chg at POI · groups in service', RS.calc('Σ min(PCS max, BSC limit) of available groups, minus losses and AUX', [RS.bsc(u0, 'A', 'bank.disLimit'), RS.bsc(u0, 'A', 'bank.chgLimit'), RS.pcs(u0, 'A', 'pcs.allowDis')])) + it('Dischargeable', `${f(ps.eDis, 1)} MWh`, `to SOC ${L.socMin} %`, RS.calc('Σ (SOC − 3.5 %) × bank energy × SOH', [RS.bsc(u0, 'A', 'bank.soc'), RS.bsc(u0, 'A', 'bank.soh')])) +
    it('AUX load', `${f(s.aux.kW, 1)} kW`, `${esc(TOPO.station.name.toLowerCase())}`, RS.stationAux(TOPO.auxDeviceId, 'active_power_total')) +
    it('Ambient', `${f(s.amb)} °C`, `${s.params.ambMode === 'fixed' ? 'fixed' : 'daily profile'} · HVAC outdoor sensor`, RS.hvac(u0, 0, 'hvac.outsideT')));
}
/** MV station navigation inside Site layout: every BESS MV station and every main-source MV station of the project. */
function renderStNav(ps) {
  const items = ps.stations.map((st, k) => `<button type="button" data-st="${k}" aria-pressed="${!ui.srcSt && k === A.k}">${esc(st.name.replace('BESS MV STATION', 'BESS MV St.').replace('MV STATION', 'MV St.'))}</button>`)
    .concat(ps.layout.src.stations.map(x => `<button type="button" data-srcst="${x.key}" aria-pressed="${ui.srcSt === x.key}">${esc(x.name.replace('MV STATION', 'MV St.'))}</button>`));
  const h = items.length > 1 ? items.join('') : '';
  setHTML($('stNav'), h); setHTML($('stNav2'), h); $('stNav').hidden = $('stNav2').hidden = !h;
}
/** Station bar: which BESS MV station the views below show (selector when there is more than one). */
function renderStBar(s, ps) {
  const multi = ps.stations.length > 1;
  setHTML($('stBar'), `<span class="stb-l">${icon('units', { size: 16 })}<b>${esc(TOPO.station.name)}</b><small>BESS#${s.units[0].n}–${s.units.at(-1).n} · ${multi ? 'Site layout, Devices, Operations and Faults show this station' : 'connection point of the project'}</small></span>` +
    (multi ? `<div class="seg" role="group" aria-label="BESS MV station">${ps.stations.map((st, k) => `<button type="button" data-st="${k}" aria-pressed="${k === A.k}">${esc(st.name.replace('BESS MV STATION', 'BESS MV St.'))}<small>${st.faults ? ` · ${st.faults} fault${st.faults > 1 ? 's' : ''}` : ''}</small></button>`).join('')}</div>` : '') +
'');
}

/* ════════ KPIs ════════ */
function kpis(s) {
  const fv = v => Number.isFinite(v) ? f(v) : '—';
  const P = s.program, live = s.units.filter(u => u.trLive && !u.rmu?.es), banks = live.flatMap(u => u.banks), all = s.units.flatMap(u => u.banks);
  const sohVals = all.map(b => b.soh).filter(Number.isFinite), tmpVals = all.map(b => b.tmax).filter(Number.isFinite), tmnVals = all.map(b => b.tmin).filter(Number.isFinite);
  const SUM = sim.summary(), soc = SUM.soc, sohAvg = sohVals.length ? sohVals.reduce((a, b) => a + b, 0) / sohVals.length : NaN, sohMin = sohVals.length ? Math.min(...sohVals) : NaN;
  const sohU = all.length ? s.units.find(u => u.banks.some(b => b.soh === sohMin)) : undefined;
  const tmax = tmpVals.length ? Math.max(...tmpVals) : NaN, tmin = tmnVals.length ? Math.min(...tmnVals) : NaN;
  const tmaxU = all.length ? s.units.find(u => u.banks.some(b => b.tmax === tmax)) : undefined, tminU = all.length ? s.units.find(u => u.banks.some(b => b.tmin === tmin)) : undefined;
  const run = s.units.reduce((a, u) => a + u.pcs.filter(isRun).length, 0), avail = sim.eligibleGroups().length;
  const act = s.faults.filter(x => x.state === 'active'), crit = act.filter(x => x.sev === 'alarm').length;
  const mode = s.site.status !== 'Ready' ? 'site' : !P ? 'stby' : P.phase === 'rest' ? 'rest' : P.dir;
  const R = siteRest(s);
  const mval = { site: s.site.status, stby: 'Standby', rest: `Rest ${hms2(P?.phaseElapsed ?? 0)}`, chg: 'Charging', dis: 'Discharging' }[mode];
  const msub = mode === 'site' ? (s.site.reasons?.length ? s.site.reasons.slice(0, 2).join(' · ') : 'Start-Up / Shut-Down') : mode === 'rest' && R ? (R.done ? `Rest time complete · ${f(s.params.restH, 1)} h` : `Rest time not complete · ${f(s.params.restH, 1)} h`) : P ? `${P.label} · ${P.scope.length} groups${P.phase === 'run' ? ` → ${f(P.target)} %` : ''}` : 'No active program';
  const tile = (ic, l, v, e, sev = '', src) => `<div class="kpi ${sev}"><span class="ki">${ic}</span><div class="kt"><small>${l}</small><b>${src ? rv(v, src) : v}</b><em>${e}</em></div></div>`;
  const u0 = s.units[0].n, all2 = (id, txt) => RS.calc(`${txt} over ${s.units.length * 2} BSC`, [RS.bsc(u0, 'A', id)]);
  setHTML($('kpis'),
    tile(icon(mode === 'rest' ? 'rest' : mode === 'chg' ? 'chg' : mode === 'dis' ? 'dis' : mode === 'site' ? 'power' : 'stby'), 'Operating mode', mval, msub, mode === 'rest' ? (R && R.done ? 'k-rest k-restok' : 'k-rest k-restno') : mode === 'chg' ? 'k-chg' : mode === 'dis' ? 'k-dis' : '', RS.calc('PMS program state (/ Charge / Discharge / rest timer)', [RS.pcs(u0, 'A', 'pcs.state')])) +
    tile(icon('bolt'), A.plant.stations.length > 1 || A.plant.layout.collector ? 'Station power · H03' : 'Site power · POI', `${f(Math.abs(s.poiMW))} MW`, `${s.poiMW > 0.05 ? 'Export → grid' : s.poiMW < -0.05 ? 'Import ← grid' : 'No flow'}${P && P.phase === 'run' ? ` · SP ${f(P.sp)}` : ''}`, s.poiMW > 0.05 ? 'k-dis' : s.poiMW < -0.05 ? 'k-chg' : '', RS.calc('station power = ΣPCS active power × η − AUX (H03 meter map not supplied)', [RS.pcs(s.units[0].n, 'A', 'pcs.p'), RS.aux('AUXM', `PM5340-${s.units[0].n}`, 'auxm.active_power_total')])) +
    tile(icon('battery', { level: soc / 100 }), 'Average SOC', `${f(soc)} %`, `${f(SUM.eNow)} MWh · ${live.length} / ${s.units.length} groups in service`, '', RS.calc('average of BSC SOC over the groups in service (energised, not earthed) – isolated / maintenance groups excluded', [RS.bsc(u0, 'A', 'bank.soc')])) +
    tile(icon('health'), 'SOH', `${fv(sohAvg)} %`, `Min ${fv(sohMin)} % · BESS#${sohU?.n ?? '—'}`, '', all2('bank.soh', 'average of BSC SOH')) +
    tile(icon('thermo'), 'Cell temperature', `${fv(tmax)} °C`, tmin < L.tempMin ? `Min ${fv(tmin)} °C · BESS#${tminU?.n ?? '—'}` : `BESS#${tmaxU?.n ?? '—'} · band ${L.tempMin}–${L.tempMax} °C`, tmax > L.tempMax ? 'k-alarm' : tmin < L.tempMin ? 'k-cold' : '', all2('bank.tmax', 'max of BSC max pack temperature')) +
    tile(icon('units'), 'Availability', `${avail} / ${s.units.length} groups`, `${run} / ${s.units.reduce((a, x) => a + (x.pcs?.length || 2), 0)} PCS running`, '', RS.calc('PMS permissives per group (BSC state, PCS state, MV path, faults, temperature)', [RS.bsc(u0, 'A', 'bank.state'), RS.pcs(u0, 'A', 'pcs.state')])) +
    tile(icon('bell'), 'Active faults', `${act.length}`, act.length ? `${crit} critical · ${act.length - crit} other` : 'None', crit ? 'k-alarm' : act.length ? 'k-warn' : '', RS.calc('PMS fault list from BSC diagnosis, PCS fault words, FSS / gas inputs', [RS.bsc(u0, 'A', 'bank.info'), RS.pcs(u0, 'A', 'pcs.faultWord')])));
}

/* ════════ site view ════════ */
const PART_TXT = { battery: 'Battery', pcs: 'PCS', hvac: 'HVAC', mv: 'RMU & transformer' };
const detBtn = t => `<button type="button" class="btn sm btn-primary" data-dnav="${t}">Details →</button>`;
function renderDetail(s) {
  const tg = ui.siteSel ?? 'u' + ui.sel;
  if (tg === 'aux' || tg.startsWith('st:')) {
    const id = tg === 'aux' ? 'H02' : tg.slice(3), c = TOPO.station.cells.find(x => x.id === id), st = s.station, m = s.meter;
    let h = `<div class="dh"><h3>${c ? `${esc(c.id)} · ${esc(c.label)}` : 'AUX panel'}</h3>${c?.kind === 'cb' ? '' : detBtn(tg)}</div>`;
    if (tg === 'aux' || c?.auxTr) h += `<p class="dsub">AUX transformer and panel · feeds HVAC, FSS, lighting and control of the station.</p><div class="mgrid">${[['AUX load', `${f(s.aux.kW, 1)} kW`, 'active_power_total'], ['Reactive power', `${f(s.aux.kvar, 1)} kvar`, 'reactive_power_total'], ['Voltage', `${f(s.aux.v, 0)} V`, 'voltage_l_l_avg'], ['Current', `${f(s.aux.iA, 0)} A`, 'current_avg'], ['Frequency', `${f(s.aux.hz, 2)} Hz`, 'frequency'], ['Power factor', f(s.aux.pf, 2), 'power_factor_total']].map(([l, v, id]) => `<div><small>${l}</small><b>${rv(v, RS.stationAux(TOPO.auxDeviceId, id))}</b></div>`).join('')}<div><small>Transformer loading</small><b>${rv(`${f(s.aux.kva / TOPO.aux.trKVA * 100, 0)} %`, RS.calc(`apparent power ÷ ${TOPO.aux.trKVA} kVA`, [RS.stationAux(TOPO.auxDeviceId, 'apparent_power_total')]))}</b></div></div>`;
    else if (c?.kind === 'vt') h += `<p class="dsub">Metering cell · CT ${esc(c.ct)} · revenue / control metering of the station.</p><div class="mgrid"><div><small>Current</small><b>${f(m.iA[0], 0)} A</b></div><div><small>Voltage</small><b>${f(st.kV, 2)} kV</b></div><div><small>Active power</small><b>${f(m.pMW, 2)} MW</b></div><div><small>Frequency</small><b>${f(st.hz, 2)} Hz</b></div></div>`;
    else if (c) h += `<p class="dsub">CT ${esc(c.ct)}${c.motor ? ' · motorised breaker' : ' · manual'}${c.feeder ? ` · Feeder ${c.feeder}` : ''}</p><div class="mgrid"><div><small>Breaker</small><b class="${st[c.id] !== 'closed' ? 'c-warn' : ''}">${POS_TEXT[st[c.id]] ?? '—'}</b></div><div><small>Earthing switch</small><b>${st.es?.[c.id] ? 'Closed' : 'Open'}</b></div><div><small>Current</small><b>${f(st.iA?.[c.id] ?? 0, 0)} A</b></div></div>`;
    if (c?.kind === 'cb') h += `<div class="qa">${gate.html('mv:' + c.id, `${c.id} ${c.label}`)}<button type="button" class="btn sm" data-dlg="${c.id}" ${gated('mv:' + c.id)}>${icon('breaker', { size: 16 })}Operate MV Cell</button></div>`;
    setHTML($('detail'), h); return;
  }
  const u = s.units.find(x => x.n === ui.sel) ?? s.units[0];
  if (!u) { setHTML($('detail'), '<p class="dsub">No data.</p>'); return; }
  const st = u.status ?? { text: '—', sev: null };
  const pos = (k, label, v, motor) => u.noData ? `<div class="na"><small>${k} · ${label}</small><b>—</b></div>` : v == null ? `<div class="na"><small>${k} · ${label}</small><b>None</b></div>` : `<div class="${v === 'closed' ? '' : 'open'}"><small>${k} · ${label}${motor ? ' · M' : ''}</small><b>${POS_TEXT[v]}</b></div>`;
  const td = (v, sev) => `<td class="${sev ? 'sev-' + sev : ''}">${v}</td>`;
  const row = (l, fn, sf, src) => `<tr><td>${l}</td>${u.banks.map(b => td(src ? rv(fn(b), src(b)) : fn(b), sf ? sf(b) : '')).join('')}</tr>`;
  const bs = id => b => RS.bsc(u.n, b.id, id);
  const tsv = t => (t > L.tempMax ? 'alarm' : t < L.tempMin ? 'cold' : '');
  setHTML($('detail'), `
    <div class="dh"><h3>BESS#${u.n}${(() => { const pm = /^u\d+:(\w+)(?::(\w))?/.exec(tg); return pm ? ` · ${PART_TXT[pm[1]] ?? pm[1]}${pm[2] ? ' ' + pm[2] : ''}` : ''; })()}</h3>${tag(st.sev, st.text)}${detBtn(/^u\d+/.test(tg) ? tg : 'u' + u.n)}</div>
    <p class="dsub">Feeder ${u.feeder ?? '—'} · position ${Number.isInteger(u.row) ? u.row + 1 : '—'} · ${TOPO.unit.container} ${f(TOPO.unit.containerMWh, 3)} MWh · ${unitPcsText(TOPO.unit)} · TR ${trText(TOPO.unit)} ${TOPO.unit.trRatio}</p>
    <div><div class="fh"><h4>RMU positions</h4><button type="button" class="btn sm" data-dlg="U${u.n}" ${gated('rmu:' + u.n)}>${icon('breaker', { size: 16 })}Operate MV Cell</button></div><div class="mgate-row">${gate.html('rmu:' + u.n, `BESS#${u.n} RMU`)}</div><div class="pos">${pos('H01', 'LBS', u.rmu.H01)}${pos('H02', 'CB', u.rmu.H02, true)}${pos('H03', 'LBS', u.rmu.H03)}<div class="${u.rmu.es ? 'earth' : ''}"><small>ES · Earth</small><b>${u.noData ? '—' : u.rmu.es ? 'Closed' : 'Open'}</b></div></div></div>
    <div><h4>${TOPO.unit.pcsName}</h4><table class="dt"><thead><tr><th></th><th>State</th><th>P MW</th><th>AC V</th><th>${TOPO.unit.pcsPerUnit === 1 ? 'Module' : 'IGBT'} °C</th></tr></thead><tbody>
      ${u.pcs.map(p => `<tr><td>${pcsLabel(TOPO.unit, u.n, p.id)}</td>${td(rv(p.limited && isRun(p) ? 'Limited 50 %' : (PCS_TEXT[p.state] ?? '—').charAt(0) + (PCS_TEXT[p.state] ?? '').slice(1).toLowerCase(), RS.pcs(u.n, p.id, 'pcs.state')), p.state === 'fault' ? 'alarm' : p.limited && isRun(p) ? 'warn' : '')}<td>${rv(isRun(p) ? (p.state === 'chg' ? '−' : '') + f(Math.abs(p.pMW), 2) : '0.00', RS.pcs(u.n, p.id, 'pcs.p'))}</td><td>${rv(f(p.vac, 0), RS.pcs(u.n, p.id, 'pcs.vac'))}</td>${td(rv(f(p.igbtC, 0), RS.pcs(u.n, p.id, 'pcs.igbt')), p.igbtC >= 80 ? 'alarm' : '')}</tr>`).join('')}
    </tbody></table></div>
    <div><h4>Battery sections · Flex BSC</h4><table class="dt"><thead><tr><th></th><th>Bank A</th><th>Bank B</th></tr></thead><tbody>
      ${row('BSC state (30036)', b => b.bscStateText ?? '—', b => (b.bscState !== 3 ? 'warn' : ''), bs('bank.state'))}
      ${row('Racks online (30038)', b => `${b.online ?? '—'} / ${TOPO.unit.racksPerBank}`, b => (b.online ? '' : 'warn'), bs('bank.online'))}
      ${row('SOC', b => f(b.soc) + ' %', null, bs('bank.soc'))}
      ${row('Rest time', b => (b.restSince != null ? mmss(s.t - b.restSince) : '—'), null, b => RS.calc('PMS rest timer from full charge / discharge', [RS.bsc(u.n, b.id, 'bank.soc')]))}
      ${row('SOH', b => f(b.soh) + ' %', b => (b.soh < L.sohInfo ? 'warn' : ''), bs('bank.soh'))}
      ${row('DC voltage', b => f(b.vdc, 0) + ' V', null, bs('bank.vdc'))}
      ${row('DC current', b => f(b.idc, 0) + ' A', null, bs('bank.idc'))}
      ${row('Charge limit (30063)', b => f(b.chgLimit * 1000, 0) + ' kW', null, bs('bank.chgLimit'))}
      ${row('Discharge limit (30065)', b => f(b.disLimit * 1000, 0) + ' kW', null, bs('bank.disLimit'))}
      ${row('Cell ΔV', b => f(b.dvmV, 0) + ' mV', b => (b.dvmV >= L.dvWarn ? 'warn' : ''), b => RS.calc('max − min cell voltage', [RS.bsc(u.n, b.id, 'bank.cellVmax'), RS.bsc(u.n, b.id, 'bank.cellVmin')]))}
      ${row('Temperature max', b => f(b.tmax) + ' °C', b => tsv(b.tmax), bs('bank.tmax'))}
      ${row('Temperature min', b => f(b.tmin) + ' °C', b => tsv(b.tmin), bs('bank.tmin'))}
      ${row('ΔT / 10 min', b => (b.dTdt10 >= 0 ? '+' : '') + f(b.dTdt10) + ' °C', b => (b.dTdt10 >= L.dTdtWarn ? 'warn' : ''), b => RS.calc('PMS: change of max pack temperature over 10 min', [RS.bsc(u.n, b.id, 'bank.tmax')]))}
    </tbody></table></div>
    <div><h4>Rack temperatures · max pack °C</h4><div class="racks">
      ${u.banks.map(b => `<div class="row" style="--n:${b.racks.length}"><span>${b.id}</span>${b.racks.map((t, r) => `<span class="rc ${rackSeverity(t, L) ? 'sev-' + rackSeverity(t, L) : ''}" style="background:${tempFill(t, L)}">${rv(f(t), RS.rack(u.n, b.id, r + 1, 'rack.tmax'))}</span>`).join('')}</div>`).join('')}
      <div class="cap"><span>Rack 1</span><span>Band ${L.tempMin}–${L.tempMax} °C · above red, below blue</span><span>Rack ${TOPO.unit.racksPerBank}</span></div></div></div>
    <p class="dsub">Calibration: last ${f(u.cal.daysSince, 0)} days ago · ${u.cal.status === 'running' ? esc(u.cal.step) : u.cal.request ? 'requested – ' + esc(u.cal.request) : `next due in ${f(Math.max(0, u.cal.dueIn), 1)} days`}</p>`);
}
function exportLogCsv() {   // Event & Fault › Export event log CSV: every PMS and plant event (not the Site layout filter)
  const st = sim.getState(), pst = A.plant.getState(), all = st.log.concat((pst.log ?? []).map(e => ({ ...e, msg: `Plant · ${e.msg}` }))).sort((a, b) => b.t - a.t);
  const rows = [['date', 'time', 'severity', 'user', 'message']].concat(all.map(e => [dmy(e.t), hms3(e.t), e.sev, e.by ?? 'PMS', e.msg]));
  const csv = '\ufeff' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = `${TOPO.name}-events-${dmy(sim.getState().t).split('.').reverse().join('-')}.csv`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function renderLog(s, ps) {
  const all = ps ? s.log.concat(ps.log.map(e => ({ ...e, msg: `Plant · ${e.msg}` }))).sort((a, b) => b.t - a.t) : s.log;
  const q = (ui.logQ ?? '').trim().toLowerCase();
  const list = all.filter(e => (ui.lf === 'all' || e.sev === ui.lf || (ui.lf === 'info' && e.sev === 'maint')) && (!q || e.msg.toLowerCase().includes(q) || (e.by ?? 'PMS').toLowerCase().includes(q)));
  ui.logList = list;
  $('logCount').textContent = `${list.length} of ${all.length} events`;
  setHTML($('log'), list.length ? list.slice(0, 500).map(e => `<li><time>${dm(e.t)} ${hms3(e.t)}</time><span class="tag c-${e.sev}">${{ alarm: 'ALARM', warn: 'WARNING', info: 'INFO', maint: 'MAINT.' }[e.sev] ?? e.sev}</span><span class="m sev-${e.sev}">${esc(e.msg)}<span class="by">· ${esc(e.by ?? 'PMS')}</span></span></li>`).join('') : '<li class="empty">No events.</li>');
}

/* ════════ operations ════════ */
function renderMList() {
  const tab = OP_TABS.find(t => t.id === ui.opTab) ?? OP_TABS[0];
  setHTML($('opTabs'), OP_TABS.map(t => `<button type="button" role="tab" data-optab="${t.id}" aria-selected="${t.id === tab.id}">${esc(t.title)}</button>`).join(''));
  setHTML($('mlTitle'), `${esc(tab.title)}<small>${tab.id === 'mgmt' ? 'site start / stop, calibration, maintenance' : tab.id === 'chgdis' ? 'per branch / group' : tab.id === 'market' ? 'plant-controller modes · EPİAŞ prices' : 'PCS functions · grid forming'}</small>`);
  setHTML($('mList'), tab.ids.map(id => MANEUVERS.find(m => m.id === id)).filter(Boolean).map(m => {
    const on = m.market && A.plant.control.mode === m.market;
    return `<button type="button" class="mv ${m.pending ? 'pending' : ''} ${m.soon ? 'soon' : ''}" data-op="${m.id}" aria-pressed="${ui.op === m.id}">
    ${icon(m.icon, { size: 22 })}<span><b>${esc(m.title)}${on ? ' <em class="tag c-ok">active</em>' : ''}${m.soon ? ' <em class="tag">soon</em>' : ''}</b><small>${m.soon ? 'Coming soon' : m.pending ? 'Procedure pending in REV.01' : esc(m.summary.split('.')[0])}</small></span></button>`; }).join(''));
  $('mList')._h = 1;
}
const scopeChips = (s, set, name, filter = () => true) => s.units.map(u => {
  const blk = u.blockers, dis = !filter(u);
  return `<button type="button" class="chipb ${blk.length ? 'blk' : ''}" data-chip="${name}" data-n="${u.n}" aria-pressed="${set.has(u.n)}" ${dis ? 'disabled' : ''}><b>BESS#${u.n}</b><small>${blk.length ? esc(blk[0]) : `SOC ${f((u.banks[0].soc + u.banks[1].soc) / 2, 0)} %`}</small></button>`;
}).join('');
/* ── branch (feeder) dispatch: MV station → feeder (H04 / H05 …) → BESS groups → PCS ──
 * Shared by FL-02 charge / discharge and FL-03 standby; other maneuvers reuse branchModel / branchPicker. */
function branchModel(dir = 'dis') {
  const PMAX = TOPO.unit.pcsMaxMW;
  return A.plant.stations.map((st, k) => {
    const ss = k === A.k ? sim.getState() : st.sim.getState(), elig = new Set(st.sim.eligibleGroups());
    return { k, st, name: ss.stationName ?? st.topo.station.name, feeders: Object.entries(st.topo.feeders).map(([f, fd]) => {
      const units = fd.units.map(n => ss.units.find(u => u.n === n)).filter(Boolean).map(u => ({ u, n: u.n, ok: elig.has(u.n),
        pcs: pcsBankGroups(u).map(g => ({ id: pcsLabel(TOPO.unit, u.n, g.pcs.id), ready: pcsReady(u, g), cap: pcsGroupCap(g, PMAX, dir), ...pcsGroupEnergy(g) })) }));
      return { key: `${k}:${f}`, f, cell: fd.cell, units };
    }) };
  });
}
const stationOf = n => A.plant.stations.findIndex(st => Object.values(st.topo.feeders).some(fd => fd.units.includes(n)));
/** Equal split of a Σ PCS total over the selected, available PCS (each capped by min(PCS max, BSC limit)). */
function branchSplit(model, set, total) {
  const pcs = [];
  model.forEach(S => S.feeders.forEach(F => F.units.forEach(x => { if (set.has(x.n) && x.ok) x.pcs.forEach(p => p.ready && pcs.push({ ...p, k: S.k, f: F.key, n: x.n })); })));
  const each = pcs.length ? total / pcs.length : 0, capped = pcs.filter(p => p.cap < each - 1e-6);
  return { pcs, each, capped, avail: pcs.reduce((a, p) => a + p.cap, 0) };
}
/* ── FL-02 timing: start (now / scheduled) and stop (target SOC / end time / energy) ── */
const DAYS = 86400;
const tod = v => { const [h, m] = String(v || '0:0').split(':').map(Number); return (h || 0) * 3600 + (m || 0) * 60; };
const dayTxt = (t, now) => { const d = Math.floor(t / DAYS) - Math.floor(now / DAYS); return `${d === 0 ? 'today' : d === 1 ? 'tomorrow' : d > 1 ? `D+${d}` : 'past'} ${dm(t)}`; };
function fl02Times(F, now) {
  // LIVE: `now` gerçek epoch (UTC tabanlı); gün/saat seçimleri YEREL saattir.
  // UTC gün başlangıcı + yerel HH:MM karışımı 3 saatlik kayma üretiyordu
  // (End time → timer 3 saat sonra). Yerel Date ile hesapla.
  if (LIVE) {
    const hm = v => { const [h, m] = String(v || '0:0').split(':').map(Number); return [h || 0, m || 0]; };
    let startAt = Math.floor(now);
    if (F.start === 'at') {
      const st = new Date(now * 1000);
      st.setDate(st.getDate() + (F.stDay || 0));
      const [sh, sm] = hm(F.stT);
      st.setHours(sh, sm, 0, 0);
      startAt = Math.floor(st.getTime() / 1000);
    }
    const en = new Date(now * 1000);
    en.setDate(en.getDate() + (F.endDay || 0));
    const [eh, em] = hm(F.endT);
    en.setHours(eh, em, 0, 0);
    const endAt = Math.floor(en.getTime() / 1000);
    return { startAt, endAt, startOk: F.start === 'now' || startAt > now + 30, endOk: F.stop !== 'time' || endAt > startAt + 60 };
  }
  const d0 = Math.floor(now / DAYS) * DAYS;
  const startAt = F.start === 'now' ? now : d0 + F.stDay * DAYS + tod(F.stT);
  const endAt = d0 + F.endDay * DAYS + tod(F.endT);
  return { startAt, endAt, startOk: F.start === 'now' || startAt > now + 30, endOk: F.stop !== 'time' || endAt > startAt + 60 };
}
/** Expected result of a FL-02 program: duration, energy and the SOC of every selected battery section afterwards.
 *  Equal Σ PCS split, each PCS capped by min(PCS max, BSC limit); efficiency 0.975 each way; the SOC limit is a hard stop. */
function fl02Estimate(F, s) {
  const model = branchModel(F.dir), sp = branchSplit(model, F.scope, F.sp), { startAt, endAt } = fl02Times(F, s.t);
  const chg = F.dir === 'chg', lim = chg ? L.socMax : L.socMin, tgt = F.stop === 'soc' && F.target !== '' ? +F.target : lim, sg = chg ? 1 : -1;
  const rows = sp.pcs.map(p => { const pw = Math.min(sp.each, p.cap), rate = p.mwh > 0 ? pw / p.mwh * 100 * (chg ? 0.975 : 1 / 0.975) : 0; return { ...p, pw, rate }; });
  const hTo = (r, x) => (r.rate > 0 ? Math.max(0, (x - r.soc) * sg) / r.rate : Infinity);
  let dur;
  if (F.stop === 'soc') dur = Math.max(0, ...rows.map(r => (Number.isFinite(hTo(r, tgt)) ? hTo(r, tgt) : 0)));
  else if (F.stop === 'time') dur = Math.max(0, (endAt - startAt) / 3600);
  else { const pTot = rows.reduce((a, r) => a + r.pw, 0); dur = pTot > 0 ? F.mwh / pTot : 0; }
  const stopAt = F.stop === 'soc' ? tgt : lim;
  rows.forEach(r => { const h = Math.min(dur, hTo(r, stopAt)); r.h = h; r.after = r.soc + sg * r.rate * h; r.e = r.pw * h; });
  const E = rows.reduce((a, r) => a + r.e, 0), realDur = Math.max(0, ...rows.map(r => r.h));
  const limitHit = F.stop !== 'soc' && rows.some(r => r.h < dur - 1e-6);
  const avg = k => (rows.length ? rows.reduce((a, r) => a + r[k], 0) / rows.length : null);
  return { sp, model, rows, dur, realDur, E, startAt, endAt: startAt + realDur * 3600, limitHit, now: avg('soc'), after: avg('after'),
    min: rows.length ? Math.min(...rows.map(r => r.after)) : null, max: rows.length ? Math.max(...rows.map(r => r.after)) : null };
}
/** Reactive power per PCS and the TEİAŞ P–Q check at the connection point (pu of the connection power). */
function rqCalc(F, sp) {
  const S = TOPO.unit.pcsMaxMW, N = sp.pcs.length || 1, pE = sp.each;
  let qE = 0;
  if (F.rq === 'q') qE = (F.qSide === 'ind' ? -1 : 1) * Math.abs(F.qMvar) / N;
  else if (F.rq === 'pf') qE = (F.pfSide === 'lag' ? 1 : -1) * pE * Math.tan(Math.acos(Math.min(1, Math.max(0.01, F.pf))));
  let pA = pE, qA = qE;
  if (Math.hypot(pE, qE) > S) { if (F.prio === 1) qA = Math.sign(qE) * Math.sqrt(Math.max(0, S ** 2 - pE ** 2)); else if (F.prio === 2) { qA = Math.sign(qE) * Math.min(Math.abs(qE), S); pA = Math.sqrt(Math.max(0, S ** 2 - qA ** 2)); } else { const k = S / Math.hypot(pE, qE); pA = pE * k; qA = qE * k; } }
  const PN = A.plant.P?.connMW ?? TOPO.powerMW ?? 30, Ppu = (F.dir === 'chg' ? -1 : 1) * pA * N / PN, Qpu = qA * N / PN;
  const teiasOk = Math.abs(Ppu) > 0.1 ? Math.abs(Qpu) <= 0.4 + 1e-9 : Math.abs(Qpu) <= 1 + 1e-9;
  return { N, pE, qE, pA, qA, sE: Math.hypot(pE, qE), sA: Math.hypot(pA, qA), sTot: Math.hypot(pA * N, qA * N), qTxt: v => (Math.abs(v) < 1e-9 ? '0' : `${f(Math.abs(v), 3)} ${v > 0 ? 'cap.' : 'ind.'}`), over: Math.hypot(pE, qE) > S + 1e-9, Ppu, Qpu, teiasOk, PN };
}
function rqHtml(F, sp) {
  if (F.rq === 'none' || !sp.pcs.length) return '';
  const r = rqCalc(F, sp);
  return `<div class="rqbox"><div><b>Reactive power</b>
    <table class="dt"><tbody><tr><td class="txt">Per PCS · requested</td><td>P ${f(r.pE, 3)} MW · Q ${r.qTxt(r.qE)} MVAr · S ${f(r.sE, 3)} MVA</td></tr>
      <tr><td class="txt">Per PCS · applied (S05 ${['proportional', 'P first', 'Q first'][F.prio]})</td><td class="${r.over ? 'sev-warn' : ''}">P ${f(r.pA, 3)} MW · Q ${r.qTxt(r.qA)} MVAr · S ${f(r.sA, 3)} / ${TOPO.unit.pcsMaxMW} MVA${r.over ? ' · limited' : ''}</td></tr>
      <tr><td class="txt">PCS write (ref. map)</td><td>${F.rq === 'q' ? `S04 = 0 · S07 = ${f(r.qE * 1000, 0)} kVar` : `S04 = 1 · S08 = ${(F.pfSide === 'lag' ? 1 : -1) * Math.round(F.pf * 1000)}`} · S05 = ${F.prio}${F.ramp !== '' ? ` · S11 = ${F.ramp}` : ''}</td></tr>
      <tr><td class="txt">Σ at the PCS (${r.N} PCS)</td><td>P ${f(r.pA * r.N, 2)} MW · Q ${r.qTxt(r.qA * r.N)} MVAr · <b>S ${f(r.sTot, 2)} MVA</b> · PF ${f(r.sTot ? r.pA * r.N / r.sTot : 1, 3)}</td></tr>
      <tr><td class="txt">TEİAŞ P–Q (BU Art. 11, Şekil 6)</td><td class="${r.teiasOk ? '' : 'sev-alarm'}">P ${f(r.Ppu, 2)} pu · Q ${f(r.Qpu, 2)} pu of ${r.PN} MW · ${r.teiasOk ? 'inside' : 'OUTSIDE'} the capability area</td></tr></tbody></table>
    <small>Per-PCS reactive limits A14 / A15 (0x0126 / 0x0125) are read live from each PCS; the sign convention of S07 / S08 (+ = capacitive assumed) is to be confirmed with the PCS vendor. Transformer and cable reactive power are not included.</small></div>
    <div class="rqpq">${pqChart(r.Ppu, r.Qpu)}</div></div>`;
}
/** Σ BSC charge / discharge power limits (30063 / 30065, U32 ×0.001 kW) of the selected groups – only BSCs with online racks report a limit. */
function branchLimitsHtml(set) {
  const PMAX = TOPO.unit.pcsMaxMW; let chg = 0, dis = 0, pc = 0, pd = 0, nB = 0, nOff = 0, n0 = null;
  A.plant.stations.forEach((st, k) => { const ss = k === A.k ? sim.getState() : st.sim.getState(), elig = new Set(st.sim.eligibleGroups());
    ss.units.filter(u => set.has(u.n) && elig.has(u.n)).forEach(u => { n0 ??= u.n;
      u.banks.forEach(b => { if (!b.online) { nOff++; return; } nB++; chg += b.chgLimit ?? 0; dis += b.disLimit ?? 0; });
      pcsBankGroups(u).forEach(g => { if (!pcsReady(u, g)) return;
        const cap = PMAX * (g.pcs.limited ? 0.5 : 1);
        const cg = g.banks.filter(b => b.online).reduce((a, b) => a + (b.chgLimit ?? 0), 0);
        const dg = g.banks.filter(b => b.online).reduce((a, b) => a + (b.disLimit ?? 0), 0);
        if (cg > 0) pc += Math.min(cap, cg);
        if (dg > 0) pd += Math.min(cap, dg); });
    }); });
  if (!nB && !nOff) return '';
  const src = id => RS.calc(`Σ BSC ${id === 'bank.chgLimit' ? '30063 charge' : '30065 discharge'} power limit of the selected groups`, [RS.bsc(n0, 'A', id)]);
  return `<div><small>Selected · BSC online</small><b class="num">${nB}</b><em>${nOff ? `${nOff} BSC without online racks – no limit reported` : 'all battery sections online'}</em></div>
    <div><small>Chargeable now · Σ 30063</small><b class="num">${rv(`${f(chg, 2)} MW`, src('bank.chgLimit'))}</b><em>via the PCS · min(BSC limit, PCS allowable A22): ${f(pc, 2)} MW</em></div>
    <div><small>Dischargeable now · Σ 30065</small><b class="num">${rv(`${f(dis, 2)} MW`, src('bank.disLimit'))}</b><em>via the PCS · min(BSC limit, PCS allowable A23): ${f(pd, 2)} MW</em></div>`;
}
const durTxt = h => (Number.isFinite(h) ? `${Math.floor(h)} h ${String(Math.round((h % 1) * 60)).padStart(2, '0')} min` : '—');
function branchPicker(name, set, { dir = 'dis', filter = x => x.ok } = {}) {
  const model = branchModel(dir), multi = model.length > 1;
  return model.map(S => {
    const all = S.feeders.flatMap(F => F.units.filter(filter).map(x => x.n)), on = all.filter(n => set.has(n)).length;
    const head = multi ? `<div class="br-st"><button type="button" class="br-tog" data-brsel="${name}" data-ns="${all.join(',')}" aria-pressed="${on && on === all.length ? 'true' : on ? 'mixed' : 'false'}"><i></i>${esc(S.name)}</button><small>${S.feeders.length} feeders · ${all.length} groups available</small></div>` : '';
    return head + `<div class="br-grid">${S.feeders.map(F => {
      const av = F.units.filter(filter), sel = av.filter(x => set.has(x.n)), nP = sel.reduce((a, x) => a + x.pcs.filter(p => p.ready).length, 0);
      const st = sel.length && sel.length === av.length ? 'true' : sel.length ? 'mixed' : 'false';
      const soc = av.length ? av.reduce((a, x) => a + (x.u.banks[0].soc + x.u.banks[1].soc) / 2, 0) / av.length : null;
      return `<div class="br ${st !== 'false' ? 'on' : ''}"><button type="button" class="br-tog" data-brsel="${name}" data-ns="${av.map(x => x.n).join(',')}" aria-pressed="${st}" ${av.length ? '' : 'disabled'}><i></i><b>${F.cell} · Feeder ${F.f}</b><small>${multi ? esc(S.name.replace('BESS MV STATION', 'St.')) + ' · ' : ''}BESS#${F.units[0].n}–${F.units.at(-1).n} · ${av.length}/${F.units.length} available${soc != null ? ` · SOC ${f(soc, 0)} %` : ''}${sel.length ? ` · <b>${nP} PCS</b>` : ''}</small></button>
        <div class="scope">${F.units.map(x => { const blk = x.u.blockers ?? [], dis = !filter(x);
          return `<button type="button" class="chipb ${blk.length ? 'blk' : ''}" data-chip="${name}" data-n="${x.n}" aria-pressed="${set.has(x.n)}" ${dis ? 'disabled' : ''}><b>BESS#${x.n}</b><small>${blk.length ? esc(blk[0]) : `SOC ${f((x.u.banks[0].soc + x.u.banks[1].soc) / 2, 0)} %${x.pcs.filter(p => p.ready).length < x.pcs.length ? ` · ${x.pcs.filter(p => p.ready).length}/${x.pcs.length} PCS` : ''}`}</small></button>`; }).join('')}</div></div>`;
    }).join('')}</div>`;
  }).join('');
}
const permList = list => `<ul class="perm">${list.map(p => `<li class="${p.ok ? 'ok' : p.hard ? 'hard' : 'bad'}">${icon(p.ok ? 'check' : 'x', { size: 15 })}<span>${esc(p.label)}</span><em>${esc(p.detail)}</em></li>`).join('')}</ul>`;
const confirmBox = (txt, yes = 'Confirm and execute') => `<div class="confirm"><b>${txt}</b><div class="row"><button type="button" class="btn btn-primary" data-act="yes">${yes}</button><button type="button" class="btn" data-act="no">Cancel</button></div></div>`;

let formFor = null;
function buildForm() {
  formFor = ui.op; ui.form.confirm = false; ui.form.msg = '';
  const m = MANEUVERS.find(x => x.id === ui.op), F = ui.form;
  let h = `<header class="fh2"><span class="ki">${icon(m.icon)}</span><div><h2>${esc(m.title)}</h2><p>${esc(m.summary)}</p></div></header><div class="fbody">`;
  if (m.pending) h += `<div class="pend"><b>Procedure pending</b><p>${m.title} is listed in GD-PMS REV.01 without a defined sequence yet. The screen reserves its place; the controls arrive with the next document revision.</p></div>`;
  if (m.key === 'startup') h += `<div class="fs"><h4>Site availability</h4><div id="suCheck"></div></div><div class="fs send"><div class="row"><button type="button" class="btn btn-primary" data-run="startup">${icon('power', { size: 16 })}Start-up</button><button type="button" class="btn btn-warn" data-run="shutdown">${icon('stop', { size: 16 })}Shut-down</button></div><div id="fConfirm"></div><p class="okmsg" id="fMsg"></p></div>`;
  if (m.key === 'chgdis') h += scenarioHtml() + `<fieldset class="man" ${A.plant.control.mode !== 'manual' ? 'disabled' : ''}>
    <div class="fs"><div class="fh"><h4>1 · Branches</h4><span><button type="button" class="link" data-all="scope">All available</button> · <button type="button" class="link" data-none="scope">Clear</button></span></div><p class="dsub">Select whole feeders (branches) first – every available group on the feeder joins; single groups can still be added or removed.</p><div id="scopeChips"></div><div class="brlim" id="brLimits"></div></div>
    <div class="fs"><h4>2 · Direction and power</h4>
      <div class="params">
        <div class="fld"><span>Direction</span><div class="seg" role="group" aria-label="Direction"><button type="button" data-dir="chg" aria-pressed="${F.dir === 'chg'}">${icon('chg', { size: 15 })}Charge</button><button type="button" data-dir="dis" aria-pressed="${F.dir === 'dis'}">${icon('dis', { size: 15 })}Discharge</button></div></div>
        <label class="fld"><span>Total active power · Σ PCS (MW)</span><span class="inl"><input id="fSp" type="number" min="0" step="0.5" value="${F.sp}"><input id="fSpR" type="range" min="0" max="${maxSp()}" step="0.5" value="${F.sp}" aria-label="Active power"></span><small id="fAvail"></small></label>
        <div class="fld"><span>Start</span><div class="seg" role="group" aria-label="Start"><button type="button" data-start="now" aria-pressed="${F.start === 'now'}">Now</button><button type="button" data-start="at" aria-pressed="${F.start === 'at'}">Scheduled</button></div>
          ${F.start === 'at' ? `<span class="inl"><select id="fStDay" aria-label="Start day"><option value="0" ${F.stDay === 0 ? 'selected' : ''}>Today</option><option value="1" ${F.stDay === 1 ? 'selected' : ''}>Tomorrow</option><option value="2" ${F.stDay === 2 ? 'selected' : ''}>D+2</option></select><input id="fStT" type="time" value="${F.stT}" aria-label="Start time"></span><small>Site clock · permissives are checked again at the start time</small>` : ''}</div>
        <div class="fld"><span>Stop when</span><div class="seg" role="group" aria-label="Stop condition"><button type="button" data-stopm="soc" aria-pressed="${F.stop === 'soc'}">Target SOC</button><button type="button" data-stopm="time" aria-pressed="${F.stop === 'time'}">End time</button><button type="button" data-stopm="energy" aria-pressed="${F.stop === 'energy'}">Energy</button></div>
          ${F.stop === 'soc' ? `<span class="inl"><input id="fTgt" type="number" min="${L.socMin}" max="${L.socMax}" step="0.5" value="${F.target}" placeholder="${F.dir === 'chg' ? L.socMax : L.socMin}" aria-label="Target SOC %"><em class="u">%</em></span><small>Empty = full ${F.dir === 'chg' ? 'charge' : 'discharge'} (${F.dir === 'chg' ? L.socMax : L.socMin} %)${sim.params().restOn ? ` then rest time ${f(sim.params().restH, 2)} h` : ''}</small>`
          : F.stop === 'time' ? `<span class="inl"><select id="fEndDay" aria-label="End day"><option value="0" ${F.endDay === 0 ? 'selected' : ''}>Today</option><option value="1" ${F.endDay === 1 ? 'selected' : ''}>Tomorrow</option><option value="2" ${F.endDay === 2 ? 'selected' : ''}>D+2</option></select><input id="fEndT" type="time" value="${F.endT}" aria-label="End time"></span><small>Stops at this time, or earlier at the SOC limit (${F.dir === 'chg' ? L.socMax : L.socMin} %)</small>`
          : `<span class="inl"><input id="fMwh" type="number" min="0.5" step="0.5" value="${F.mwh}" aria-label="Energy MWh"><em class="u">MWh</em></span><small>Σ PCS energy ${F.dir === 'chg' ? 'charged' : 'discharged'}; stops earlier at the SOC limit (${F.dir === 'chg' ? L.socMax : L.socMin} %)</small>`}</div>
        <p class="dsub">Reactive power / power factor is set in Advanced Operations › Reactive Power / PF Control.</p>

      </div><div class="expect" id="fExpect"></div><p class="dsub" id="fDispatch"></p></div>
    </fieldset><div class="fs"><h4>Ramp &amp; rest time <small class="dsub">apply to manual and scenario operation</small></h4><div class="params"><label class="fld"><span>Ramp · güç değişim hızı (optional)</span><span class="inl"><input id="fRamp" type="number" min="1" max="100" step="1" value="${F.ramp}" placeholder="100"><em class="u">%/s</em></span><small>PE 207/208 · Enable Slope Ramp + Ramp Rate Up/Down — nominal gücün saniyedeki yüzdesi (1–100, default 100 %/sn)</small></label><label class="cb"><input type="checkbox" id="parRestOn" ${sim.params().restOn ? 'checked' : ''} ${can('configure') ? '' : 'disabled'}>Apply rest time</label>
      <label class="fld"><span>Rest time (hours)</span><span class="inl"><input id="parRest" type="number" min="0.25" max="24" step="0.25" value="${sim.params().restH}" ${sim.params().restOn && can('configure') ? '' : 'disabled'}><em class="u">h</em></span><small>${sim.params().restOn ? `After a full charge or discharge the group rests ${f(sim.params().restH, 2)} h before it is released again.` : 'Off: after a full charge / discharge the groups go straight to standby.'}</small></label></div></div>
    <fieldset class="man" ${A.plant.control.mode !== 'manual' ? 'disabled' : ''}><div class="fs"><h4>3 · Permissives</h4><div id="fPerm"></div></div>
    <div class="fs send"><p class="summary" id="fSummary"></p><div id="fProgWarn"></div><button type="button" class="btn btn-primary" data-run="chgdis">Send command</button><div id="fConfirm"></div><p class="okmsg" id="fMsg"></p></div></fieldset>`;
  if (m.key === 'standby') h += `<div class="fs"><div class="fh"><h4>Branches</h4><span><button type="button" class="link" data-none="standby">Whole site</button></span></div><div id="scopeChips"></div><p class="dsub">No group selected = the whole site goes to Idle / Standby. PCS stay energised.</p></div>
    <div class="fs send"><p class="summary" id="fSummary"></p><button type="button" class="btn btn-primary" data-run="standby">Go to Standby</button><div id="fConfirm"></div><p class="okmsg" id="fMsg"></p></div>`;
  if (m.key === 'calib') h += `<div class="fs"><h4>Calibration status per group</h4><div id="calTable"></div></div>
    <div class="fs"><h4>Schedule</h4><div class="params">
      <div class="fld"><span>When</span><div class="seg" role="group" aria-label="When"><button type="button" data-calwhen="now" aria-pressed="${F.calWhen === 'now'}">Start now</button><button type="button" data-calwhen="at" aria-pressed="${F.calWhen === 'at'}">At time</button></div></div>
      <label class="fld"><span>Start time (site clock)</span><span class="inl"><input id="fCalT" type="time" value="${F.calTime}"></span><small>Starts automatically if the group is available</small></label></div>
      <p class="dsub">The PMS does not run the calibration algorithm. It schedules and starts it; the DC block runs its upper-area calibration and reports completion.</p></div>
    <div class="fs send"><p class="summary" id="fSummary"></p><div class="row"><button type="button" class="btn btn-primary" data-run="calSchedule">Schedule calibration</button><button type="button" class="btn" data-run="calCancel">Cancel scheduled</button></div><div id="fConfirm"></div><p class="okmsg" id="fMsg"></p></div>`;
  if (m.key === 'estop' || m.key === 'maint') h += `<div class="fs"><h4>Group</h4><label class="fld"><span>Operational group</span><select id="fUnit">${TOPO.feeders.A.units.concat(TOPO.feeders.B.units).sort((a, b) => a - b).map(n => `<option value="${n}" ${n === F.unit ? 'selected' : ''}>BESS#${n}</option>`).join('')}</select></label><div id="unitInfo"></div></div>
    ${m.key === 'maint' ? '<div class="fs"><h4>Group status · maintenance and faults</h4><div id="maintTable"></div></div>' : ''}
    <div class="fs"><h4>Sequence</h4><ol class="mseq">${(m.key === 'estop' ? m.actions.run : m.actions.enter).map(a => `<li><code>${a.dev}${a.addr ? ' ' + (typeof a.addr === 'number' && a.addr < 30000 ? hex(a.addr) : a.addr) : ''}</code> ${esc(a.text)}</li>`).join('')}</ol></div>
    <div class="fs send">${m.key === 'estop' ? `<button type="button" class="btn btn-danger big" data-run="estop">${icon('stop', { size: 18 })}Emergency stop</button>` : `<div class="row"><button type="button" class="btn btn-primary" data-run="maintEnter">Enter maintenance</button><button type="button" class="btn" data-run="maintExit">Exit maintenance</button></div>`}<div id="fConfirm"></div><p class="okmsg" id="fMsg"></p></div>`;
  if (m.soon) h += `<div class="soon-box"><b>Coming soon</b><p>Adding a device from the field will be done here: choose the device type and model, enter its connection (IP, port, unit ID), pick or upload its register map, place it in the site layout and confirm the commissioning checks. The backend then creates its device config, its TimescaleDB table and its rules.</p>
    <ol class="mseq"><li>Device type · model (PCS, battery, meter, switchgear, HVAC, I/O …)</li><li>Connection · Modbus TCP / RTU gateway · poll interval</li><li>Register map · from the catalogue or a vendor file → telemetry names</li><li>Place in the site layout · feeder / group</li><li>Commissioning check · communication, values in range</li></ol></div>`;
  if (m.market) h += marketFormHtml(m);
  if (m.key === 'adv') h += advFormHtml(m);
  if (m.procOnly) h += `<p class="dsub pad-s">Controls are not active in this demo (no off-grid load model yet).</p>` + Object.entries(m.actions).map(([k, list]) => `<div class="fs"><h4>${esc(k)}</h4><ol class="mseq">${list.map(a => `<li><code>${a.dev}${a.addr ? ' ' + (typeof a.addr === 'number' && a.addr < 30000 ? hex(a.addr) : a.addr) : ''}</code> ${esc(a.text)}</li>`).join('')}</ol></div>`).join('');
  if (m.monitor) h += `<div class="fs"><h4>Monitored</h4><ul class="mon">${m.monitor.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
  if (m.key === 'chgdis') h += `<div class="fs"><h4>Rules</h4><ul class="mon">${RULES.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`;
  $('mForm').innerHTML = h + '</div>';
  $('mForm')._h = null;
}
/* ── Market Operations: scenario details (conditions). Scenarios are switched on in Charge-Discharge. ── */
const SIG = { ptf: ['PTF', 'TL/MWh'], smf: ['SMF', 'TL/MWh'], poi0: ['PoC before BESS (+ export / − import)', 'MW'], src: ['Generation at PoC', 'MW'] };
const SIG_DEF = { ptf: 3000, smf: 3000, poi0: 0, src: 30 };
function rulesHtml(group) {
  const rs = A.plant.control.rules.filter(r => group.includes(r.sig)), ro = can('configure') ? '' : 'disabled';
  return `<div class="rules">${rs.map(r => `<div class="rule" data-rid="${r.id}"><label class="cb"><input type="checkbox" data-rule="${r.id}|on" ${r.on ? 'checked' : ''} ${ro} aria-label="Condition on"></label>
      <span>If</span>${group.length > 1 ? `<select data-rule="${r.id}|sig" ${ro}>${group.map(g => `<option value="${g}" ${g === r.sig ? 'selected' : ''}>${esc(SIG[g][0])}</option>`).join('')}</select>` : `<b>${SIG[r.sig][0]}</b>`}
      <select data-rule="${r.id}|op" ${ro}><option value="<" ${r.op === '<' ? 'selected' : ''}>&lt;</option><option value=">" ${r.op === '>' ? 'selected' : ''}>&gt;</option></select>
      <input type="number" data-rule="${r.id}|val" value="${r.val}" step="${SIG[r.sig][1] === 'MW' ? 0.5 : 50}" ${ro}><em class="u">${SIG[r.sig][1]}</em>
      <span>→</span><select data-rule="${r.id}|act" ${ro}><option value="chg" ${r.act === 'chg' ? 'selected' : ''}>Charge</option><option value="dis" ${r.act === 'dis' ? 'selected' : ''}>Discharge</option></select>
      <input type="number" data-rule="${r.id}|mw" value="${r.mw}" min="0" step="0.5" ${ro}><em class="u">MW</em>
      <button type="button" class="link" data-ruledel="${r.id}" ${ro} aria-label="Remove condition">✕</button></div>`).join('') || '<p class="dsub">No condition.</p>'}
    <button type="button" class="btn sm" data-ruleadd="${group[0]}" ${ro}>+ Add ${group[0] === 'poi0' ? 'PoC' : SIG[group[0]][0]} condition</button></div>`;
}
const gotoChg = `<button type="button" class="btn sm" data-gochg>Charge-Discharge →</button>`;
function scenarioHtml() {
  const C = A.plant.control, hasSrc = A.plant.layout.src.type !== 'none', ro = can('configure') ? '' : 'disabled', act = C.mode !== 'manual';
  const rules = C.rules.filter(r => r.on);
  const sum = C.mode === 'arb' ? `<ul class="mon">${rules.map(r => `<li>If ${SIG[r.sig][0]} ${r.op} ${r.val} ${SIG[r.sig][1]} → ${r.act === 'chg' ? 'charge' : 'discharge'} ${r.mw} MW</li>`).join('') || '<li>No active condition – the BESS stays at 0 MW.</li>'}</ul>`
    : C.mode === 'peak' ? `<ul class="mon"><li>Generation above ${C.peakMW} MW at the PoC → charge · below → discharge up to ${C.peakMW} MW</li></ul>` : '';
  return `<div class="fs scen"><h4>Scenario</h4><div class="row">
      <label class="cb"><input type="checkbox" data-scen="arb" ${C.mode === 'arb' ? 'checked' : ''} ${ro}>Arbitrage <small class="dsub">conditions on PTF / SMF / PoC</small></label>
      <label class="cb"><input type="checkbox" data-scen="peak" ${C.mode === 'peak' ? 'checked' : ''} ${hasSrc ? ro : 'disabled'}>Peak shaving <small class="dsub">${hasSrc ? 'threshold at the PoC' : 'needs a main source'}</small></label></div>
    ${act ? `<div class="scen-on"><p><b>${C.mode === 'arb' ? 'Arbitrage' : 'Peak shaving'} controls charge / discharge.</b> The manual settings below are disabled; untick the scenario to use them again.</p>${sum}
      <div class="params"><label class="fld"><span>Max power · plant (MW)</span><span class="inl"><input id="scMax" type="number" min="0" max="${A.plant.P.connMW}" step="1" value="${C.mode === 'arb' ? C.arbMW : C.disMaxMW}" ${ro}></span><small>caps every condition</small></label>
        ${C.mode === 'arb' ? `<label class="fld"><span>Max SOC (%)</span><span class="inl"><input id="scSmax" type="number" min="50" max="${L.socMax}" step="1" value="${C.arbSocMax}" ${ro}></span><small>no charging above</small></label>` : ''}
        <label class="fld"><span>Reserve SOC (%)</span><span class="inl"><input id="pcRes" type="number" min="3.5" max="80" step="1" value="${C.reserveSoc}" ${ro}></span><small>no discharging below</small></label></div>
      <p id="scenLive" class="dsub"></p><button type="button" class="btn sm" data-gomk="${C.mode === 'arb' ? 'MK-ARB' : 'MK-PS'}">Scenario details →</button></div>` : ''}</div>`;
}
function marketFormHtml(m) {
  const hasSrc = A.plant.layout.src.type !== 'none';
  let h = `<div class="fs"><h4>Status</h4><div id="mkState"></div></div>`;
  if (m.market === 'arb') h += `<div class="fs"><p class="dsub">Conditions are checked continuously in the order <b>PoC → SMF → PTF</b>; the first true condition sets the plant charge / discharge power (capped by the max power and the SOC window set in Charge-Discharge). No true condition → BESS at 0 MW.</p>
      <div class="mk-two"><div><h4>PTF · day-ahead (GÖP)</h4><div id="mkPtf"></div>${rulesHtml(['ptf'])}</div><div><h4>SMF · balancing (DGP)</h4><div id="mkSmf"></div>${rulesHtml(['smf'])}</div></div></div>
    <div class="fs"><h4>PoC measurement · plant connection point</h4><div id="mkPoc"></div>${rulesHtml(['poi0', 'src'])}
      <p class="dsub">PoC before BESS = POI meter − BESS meters (what the plant would export / import without the battery), so a condition does not react to the battery's own power.</p></div>`;
  else h += `<div class="fs"><h4>Condition</h4><div class="params"><label class="fld"><span>Peak threshold at the PoC (MW)</span><span class="inl"><input id="pcPeak" type="number" min="0" max="${A.plant.P.connMW}" step="1" value="${A.plant.control.peakMW}" ${hasSrc && can('configure') ? '' : 'disabled'}></span><small>Generation above the threshold is stored; below it the BESS discharges up to the threshold</small></label></div>
      ${hasSrc ? '' : '<p class="dsub c-warn">This project has no main source (standalone BESS) – peak shaving needs a generation source behind the same connection point.</p>'}</div>
    <div class="fs"><h4>PoC measurement · plant connection point</h4><div id="mkPoc"></div></div>`;
  return h + '<p class="okmsg" id="fMsg"></p>';
}
function pocChart(ps) {
  const H = ps.hist.filter(x => x.t > ps.t - 6 * 3600); if (H.length < 2) return '<p class="dsub">Waiting for data…</p>';
  const W = 900, Ht = 220, M = { l: 44, r: 12, t: 12, b: 24 }, iw = W - M.l - M.r, ih = Ht - M.t - M.b, t0 = H[0].t, t1 = H.at(-1).t;
  const ser = { poi: H.map(x => x.poi), src: H.map(x => x.src), bess: H.map(x => x.bess), poi0: H.map(x => x.poi - x.bess) };
  const all = Object.values(ser).flat(), lo = Math.floor(Math.min(0, ...all) / 10) * 10, hi = Math.ceil(Math.max(ps.connMW, ...all) / 10) * 10;
  const X = t => M.l + (t - t0) / Math.max(1, t1 - t0) * iw, Y = v => M.t + ih - (v - lo) / (hi - lo) * ih;
  let g = `<svg class="mk-chart poc" viewBox="0 0 ${W} ${Ht}" role="img" aria-label="PoC power, last 6 h">`;
  for (let v = lo; v <= hi; v += 10) g += `<line class="tc-grid" x1="${M.l}" x2="${W - M.r}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${M.l - 6}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`;
  for (let t = Math.ceil(t0 / 3600) * 3600; t <= t1; t += 3600) g += `<text x="${X(t)}" y="${Ht - 6}" text-anchor="middle">${hhmm(t)}</text>`;
  g += `<line class="poc-zero" x1="${M.l}" x2="${W - M.r}" y1="${Y(0)}" y2="${Y(0)}"/>`;
  Object.entries(ser).forEach(([k, v]) => { if (k === 'src' && ps.layout.src.type === 'none') return; g += `<path class="poc-l ${k}" d="${v.map((y, i) => `${i ? 'L' : 'M'}${X(H[i].t).toFixed(1)} ${Y(y).toFixed(1)}`).join('')}"/>`; });
  return g + `</svg><div class="mk-legend"><span><i class="k-poc poi"></i>POI measured</span><span><i class="k-poc poi0"></i>PoC before BESS</span>${ps.layout.src.type !== 'none' ? '<span><i class="k-poc src"></i>Generation</span>' : ''}<span><i class="k-poc bess"></i>BESS (+ dis / − chg)</span><span>+ export · − import</span></div>`;
}
function marketUpdate(m) {
  const ps = A.plant.getState(), C = ps.control, on = C.mode === m.market;
  const actR = C.rules.find(r => r.id === ps.rule);
  setHTML($('mkState'), `<div class="mk-st ${on ? 'on' : ''}"><b>${on ? 'Active' : 'Not active'}</b><span>${on ? `${actR ? `condition: ${SIG[actR.sig][0]} ${actR.op} ${actR.val} ${SIG[actR.sig][1]} → ${actR.act === 'chg' ? 'charge' : 'discharge'} ${actR.mw} MW · ` : m.market === 'arb' ? 'no condition true · ' : ''}BESS setpoint ${f(ps.sp ?? 0, 1)} MW` : 'switch it on in Charge-Discharge'} · POI ${f(ps.poi, 1)} MW · SOC ${f(ps.soc, 1)} %</span>${gotoChg}</div>`);
  document.querySelectorAll('.rule[data-rid]').forEach(e => e.classList.toggle('hit', e.dataset.rid === ps.rule));
  const pk = `${Math.floor(ps.t / 60)}`; if ($('mkPoc') && $('mkPoc')._k !== pk) { $('mkPoc')._k = pk; setHTML($('mkPoc'), pocChart(ps)); }
  if (m.market !== 'arb' || !$('mkPtf')) return;
  const day = getMarketDay(Math.floor(ps.t / 86400)), h0 = hourOf(ps.t);
  const pubH = lastPublishedHour(ps.t);
  const marks = sig => Object.fromEntries(day.hours.filter(x => sig !== 'smf' || x.h <= pubH).map(x => { const r = C.rules.find(r => r.on && r.sig === sig && (r.op === '<' ? x[sig] < r.val : x[sig] > r.val)); return [x.h, r?.act]; }).filter(x => x[1]));
  const key = `${h0}|${pubH}|${JSON.stringify(C.rules)}`; if ($('mkPtf')._k === key) return; $('mkPtf')._k = key;
  setHTML($('mkPtf'), hourBars(day, 'ptf', { hNow: h0, marks: marks('ptf'), height: 190 }) + `<p class="dsub">Current delivery hour ${hourRange(h0)} · PTF <b>${f(day.hours[h0].ptf, 0)}</b> TL/MWh · <span class="c-chg">■</span> charge / <span class="c-dis">■</span> discharge hours by the PTF conditions</p>`);
  setHTML($('mkSmf'), hourBars(day, 'smf', { hNow: h0, marks: marks('smf'), height: 190, upTo: pubH }) + (pubH >= 0 ? `<p class="dsub">Last published SMF · ${hourRange(pubH)} · <b>${f(day.hours[pubH].smf, 0)}</b> TL/MWh · ${dirText(day.hours[pubH].dir)} · SMF conditions use this value · later hours not published yet</p>` : '<p class="dsub">No realized SMF published yet today – SMF conditions are not evaluated.</p>'));
}
/* ── Advanced Operations (PCS functions, brand-agnostic) ── */
function advVals(m) { const F = ui.form; F.advV[m.fn] ??= Object.fromEntries(m.params.map(p => [p.k, p.def])); return F.advV[m.fn]; }
function advFormHtml(m) {
  const v = advVals(m), W = m.writes(v);
  const fld = p => p.when && Object.entries(p.when).some(([k, x]) => v[k] !== x) ? '' : p.type === 'seg'
    ? `<div class="fld"><span>${esc(p.label)}</span><div class="seg" role="group" aria-label="${esc(p.label)}">${p.opts.map(([k, t]) => `<button type="button" data-advk="${m.fn}|${p.k}|${k}" aria-pressed="${String(v[p.k]) === k}">${esc(t)}</button>`).join('')}</div></div>`
    : `<label class="fld"><span>${esc(p.label)}</span><span class="inl"><input id="adv_${m.fn}_${p.k}" data-advin="${m.fn}|${p.k}" type="number" min="${p.min}" max="${p.max}" step="${p.step}" value="${v[p.k]}"></span><small>${p.min} … ${p.max}</small></label>`;
  return `<div class="fs"><div class="fh"><h4>1 · PCS selection</h4><span><button type="button" class="link" data-advall>All in service</button> · <button type="button" class="link" data-none="adv">Clear</button></span></div><div id="advChips"></div></div>
    <div class="fs"><h4>2 · Parameters</h4><div class="params">${m.params.map(fld).join('')}</div></div>
    <div class="fs"><h4>Register writes per PCS <small class="dsub">reference map · keys stay when the PCS brand changes</small></h4><ol class="mseq">${W.map(([a, val, t]) => `<li><code>PCS ${hex(a)}</code> = <code>${val}</code> ${esc(t)}</li>`).join('')}</ol></div>
    <div class="fs"><h4>Status</h4><div id="advState"></div></div>
    <div class="fs send"><button type="button" class="btn btn-primary" data-advrun="${m.id}" ${can('configure') ? '' : 'disabled title="Engineer or Admin role needed"'}>Write to the selected PCS</button><div id="fConfirm"></div><p class="okmsg" id="fMsg"></p>
      <p class="dsub">The PMS only writes the PCS parameters; the PCS performs the function. Not simulated physically in this demo – the writes are logged.</p></div>`;
}
function advUpdate(m) {
  setHTML($('advChips'), branchPicker('adv', ui.form.adv, { filter: x => x.u.mode === 'normal' }));
  const st = A.plant.stations.map(x => x.sim.getState().adv?.[m.fn]).filter(Boolean).sort((a, b) => b.t - a.t)[0];
  setHTML($('advState'), st ? `<p class="dsub">Last written ${hhmm(st.t)} · ${st.on ? 'enabled' : 'disabled'} · BESS#${st.scope.join(', #')} · ${Object.entries(st.params).map(([k, x]) => `${esc(k)} = ${esc(x)}`).join(' · ')}</p>` : '<p class="dsub">Not written in this session – the PCS keep their stored values.</p>');
}
function updateForm(s) {
  if (formFor !== ui.op) buildForm();
  const m = MANEUVERS.find(x => x.id === ui.op), F = ui.form;
  const msg = $('fMsg'); if (msg && msg.textContent !== F.msg) msg.textContent = F.msg;
  if (m.market) marketUpdate(m);
  if (m.key === 'adv') advUpdate(m);
  if (m.key === 'startup') {
    const st = s.station;
    setHTML($('suCheck'), permList([
      { label: 'Site status', ok: s.site.status === 'Ready', detail: `${s.site.status}${s.site.reasons?.length ? ` · ${s.site.reasons.slice(0, 2).join(' · ')}` : ''} since ${s.site.since != null ? hhmm(s.site.since) : '—'}` },
      { label: 'All devices online (heartbeats)', ok: true, detail: `${s.units.length * 2} BSC · ${s.units.length * 2} PCS · MV relays` },
      { label: 'AUX transformer analyzer', ok: Math.abs(s.aux.v - 400) < 40, detail: `${f(s.aux.v, 0)} V · ${f(s.aux.hz, 2)} Hz` },
      { label: 'MV grid (H03 metering)', ok: st.kV > 31 && st.kV < 38 && Math.abs(st.hz - 50) < 0.2, detail: `${f(st.kV, 2)} kV · ${f(st.hz, 2)} Hz` },
      { label: 'Incomer H01 closed', ok: st.H01 === 'closed', detail: POS_TEXT[st.H01] },
    ]));
  }
  if (m.key === 'chgdis') {
    if ($('scenLive')) { const ps = A.plant.getState(), r = ps.control.rules.find(x => x.id === ps.rule); $('scenLive').textContent = `Now: BESS setpoint ${f(ps.sp ?? 0, 1)} MW${r ? ` · condition ${SIG[r.sig][0]} ${r.op} ${r.val}` : ''} · POI ${f(ps.poi, 1)} MW · SOC ${f(ps.soc, 1)} %`; }
    setHTML($('scopeChips'), branchPicker('scope', F.scope, { dir: F.dir }));
    setHTML($('brLimits'), branchLimitsHtml(F.scope));
    const X = fl02Estimate(F, s), model = X.model, sp = X.sp, T2 = fl02Times(F, s.t), RQ = rqCalc(F, sp);
    const at = t => `${hhmm(t)} ${dayTxt(t, s.t)}`;
    setHTML($('fExpect'), sp.pcs.length ? `<div class="ex-h"><b>Expected result</b><small>${F.start === 'now' ? 'starting now' : `starting ${at(X.startAt)}`} · equal Σ PCS split · η 0.975 each way</small></div>
      <div class="ex-g"><div><small>SOC now → after</small><b class="num">${f(X.now)} % → ${f(X.after)} %</b><em>min ${f(X.min)} · max ${f(X.max)} % over ${X.rows.length} sections</em></div>
        <div><small>Duration</small><b class="num">${durTxt(X.realDur)}</b><em>${at(X.startAt)} → ${at(X.endAt)}</em></div>
        <div><small>Apparent power Σ S</small><b class="num">${f(RQ.sTot, 2)} MVA</b><em>P ${f(RQ.pA * RQ.N, 2)} MW · Q ${RQ.qTxt(RQ.qA * RQ.N)} MVAr · PF ${f(RQ.sTot ? RQ.pA * RQ.N / RQ.sTot : 1, 3)}</em></div>
        <div><small>Energy Σ PCS</small><b class="num">${f(X.E, 1)} MWh</b><em>${F.stop === 'energy' ? `requested ${f(F.mwh, 1)} MWh` : `${f(F.sp, 1)} MW × ${durTxt(X.realDur)}`}</em></div></div>
      ${X.limitHit ? `<p class="c-warn">Some sections reach the SOC limit (${F.dir === 'chg' ? L.socMax : L.socMin} %) before the ${F.stop === 'time' ? 'end time' : 'energy'} is reached – they stop early, so less energy is moved.</p>` : ''}
      ${!T2.startOk ? '<p class="c-alarm">Start time is in the past.</p>' : ''}${!T2.endOk ? '<p class="c-alarm">End time must be after the start time.</p>' : ''}` : '');
    $('fAvail').textContent = `Available ${f(sp.avail)} MW Σ PCS in the selected branches (Σ min(PCS max, BSC ${F.dir === 'chg' ? 'charge 30063' : 'discharge 30065'} limit))`;
    const tgt = F.target === '' ? (F.dir === 'chg' ? L.socMax : L.socMin) : +F.target;
    const rows = model.flatMap(S => S.feeders.map(Fd => { const ps = sp.pcs.filter(p => p.f === Fd.key); const xr = X.rows.filter(r => r.f === Fd.key), a0 = xr.reduce((a, r) => a + r.soc, 0) / (xr.length || 1), a1 = xr.reduce((a, r) => a + r.after, 0) / (xr.length || 1);
      return ps.length ? `<tr><td class="txt"><b>${Fd.cell} · Feeder ${Fd.f}</b>${model.length > 1 ? `<small>${esc(S.name.replace('BESS MV STATION', 'St.'))}</small>` : ''}</td><td class="txt">BESS#${[...new Set(ps.map(p => p.n))].join(', #')}</td><td>${ps.length}</td><td>${f(sp.each, 3)}</td><td><b>${f(sp.each * ps.length, 2)}</b></td><td>${f(a0)} → <b>${f(a1)}</b> %</td></tr>` : ''; })).join('');
    $('fDispatch').innerHTML = sp.pcs.length ? `<b>${f(F.sp, 2)} MW ÷ ${sp.pcs.length} PCS = ${f(sp.each, 3)} MW per PCS</b> (${TOPO.unit.pcsType === 'pe-bci' ? `BCI 77 P Ref ${F.dir === 'chg' ? '+' : '−'}${f(sp.each / TOPO.unit.pcsMaxMW * 100, 1)} %` : 'S06'} ${F.dir === 'chg' ? '−' : ''}${f(sp.each * 1000, 0)} kW each).${sp.capped.length ? ` <span class="c-warn">${sp.capped.length} PCS limited by the BSC ${F.dir === 'chg' ? 'charge' : 'discharge'} limit – their remainder is shared by the others in the same station.</span>` : ''}
      <div class="tblwrap"><table class="dt brsplit"><thead><tr><th class="tl">Branch</th><th class="tl">Groups</th><th>PCS</th><th>MW / PCS</th><th>Branch MW</th><th>SOC now → after</th></tr></thead><tbody>${rows}<tr class="sum"><td>Total</td><td></td><td>${sp.pcs.length}</td><td></td><td><b>${f(F.sp, 2)}</b></td><td>${f(X.now)} → <b>${f(X.after)}</b> %</td></tr></tbody></table></div>
      ${rqHtml(F, sp)}
      <small>Σ PCS basis: the setpoint is written to the PCS as is; losses and AUX are not added (the H03 / POI reading is lower in discharge and higher in charge by the losses + AUX).</small>` : 'Select at least one branch with an available PCS.';
    // permissives per station; with several stations each line carries the station name
    const byK = new Map(); [...F.scope].forEach(n => { const k = stationOf(n); if (k >= 0) (byK.get(k) ?? byK.set(k, []).get(k)).push(n); });
    const perm = byK.size ? [...byK].flatMap(([k, sc]) => { const st = A.plant.stations[k], share = sp.pcs.filter(p => p.k === k).length * sp.each;
      return st.sim.permissives({ type: 'chgdis', dir: F.dir, sp: share, scope: sc, basis: 'pcs' }).map(x => byK.size > 1 ? { ...x, label: `${st.topo.station.name.replace('BESS MV STATION', 'St.')} · ${x.label}` } : x); })
      : [{ label: 'At least one branch selected', ok: false, detail: 'none' }];
    if (F.rq !== 'none' && sp.pcs.length) { const r = rqCalc(F, sp); perm.push({ label: 'P–Q inside the TEİAŞ capability area (BU Art. 11)', ok: r.teiasOk, detail: `P ${f(r.Ppu, 2)} · Q ${f(r.Qpu, 2)} pu` }); }
    setHTML($('fPerm'), permList(perm));
    const brs = model.flatMap(S => S.feeders.filter(Fd => Fd.units.some(x => F.scope.has(x.n))).map(Fd => `${model.length > 1 ? S.name.replace('BESS MV STATION ', 'St.') + ' ' : ''}${Fd.cell}`));
    const stopTxt = F.stop === 'soc' ? `→ SOC ${f(tgt)} %` : F.stop === 'time' ? `until ${at(T2.endAt)}` : `for ${f(F.mwh, 1)} MWh`;
    $('fSummary').innerHTML = `${F.start === 'at' ? `<span class="tag c-info">scheduled ${at(T2.startAt)}</span> ` : ''}<b>${F.dir === 'chg' ? 'Charge' : 'Discharge'} ${f(F.sp)} MW Σ PCS${F.rq === 'q' ? ` · Q ${f(Math.abs(F.qMvar), 1)} MVAr ${F.qSide === 'ind' ? 'inductive' : 'capacitive'}` : F.rq === 'pf' ? ` · PF ${f(F.pf, 2)} ${F.pfSide === 'lag' ? 'capacitive' : 'inductive'}` : ''} · S ${f(RQ.sTot, 2)} MVA</b> ${stopTxt} · expected SOC ${sp.pcs.length ? f(X.after) + ' %' : '—'} · ${brs.length ? `${brs.join(' + ')} · ${sp.pcs.length} PCS × ${f(sp.each, 3)} MW` : '<span class="c-alarm">no branch selected</span>'}${F.stop === 'soc' && (tgt === L.socMax || tgt === L.socMin) && sim.params().restOn ? ` · rest time ${f(sim.params().restH, 2)} h after completion` : ''}`;
    const blockers = [!sp.pcs.length && 'select at least one branch with an available PCS', !(F.sp > 0) && 'enter a power above 0', ...perm.filter(x => !x.ok).map(x => x.label), !T2.startOk && 'start time is in the past', !T2.endOk && 'end time is before the start'].filter(Boolean);
    const run = s.program && s.program.phase === 'run' && F.start === 'now' ? s.program : null;
    const pw = $('fProgWarn'); if (pw) setHTML(pw, run ? `<p class="prog-warn"><b>A program is running:</b> Charge / Discharge ${esc(run.label)} on BESS#${run.scope.join(', #')}. Sending replaces it${run.scope.some(n => !F.scope.has(n)) ? ` – groups not in the new selection (BESS#${run.scope.filter(n => !F.scope.has(n)).join(', #')}) go to Standby` : ''}.</p>` : '');
    const sb = document.querySelector('[data-run="chgdis"]'); if (sb) { sb.textContent = F.start === 'at' ? 'Schedule command' : run ? 'Replace running program' : 'Send command'; sb.disabled = blockers.length > 0; sb.title = blockers.length ? 'Not possible yet: ' + blockers.join(' · ') : ''; }
  }
  if (m.key === 'standby') {
    setHTML($('scopeChips'), branchPicker('standby', F.standby, { filter: x => x.u.mode === 'normal' }));
    $('fSummary').innerHTML = F.standby.size ? `<b>Standby</b> · BESS#${[...F.standby].sort((a, b) => a - b).join(', #')}` : '<b>Standby</b> · whole site';
  }
  if (m.key === 'calib') {
    setHTML($('calTable'), `<table class="dt cal"><thead><tr><th></th><th>Last</th><th>Due in</th><th>Request</th><th>Status</th></tr></thead><tbody>${s.units.map(u => `<tr class="${F.cal.has(u.n) ? 'selrow' : ''}">
      <td><label class="cb"><input type="checkbox" id="cal${u.n}" data-cal="${u.n}" ${F.cal.has(u.n) ? 'checked' : ''} ${u.mode === 'maintenance' ? 'disabled' : ''}>BESS#${u.n}</label></td>
      <td>${f(u.cal.daysSince, 0)} d</td><td class="${u.cal.dueIn < 0 ? 'sev-alarm' : u.cal.dueIn < 3 ? 'sev-warn' : ''}">${u.cal.dueIn < 0 ? 'overdue' : f(u.cal.dueIn, 1) + ' d'}</td>
      <td class="txt">${u.cal.request ? esc(u.cal.request.split(' (')[0]) : '—'}</td><td class="txt">${u.cal.status === 'scheduled' ? `Scheduled ${hhmm(u.cal.schedule)}${u.cal.step ? ' · ' + esc(u.cal.step) : ''}` : u.cal.status === 'running' ? esc(u.cal.step) : u.cal.status === 'done' ? 'Successful' : u.cal.status === 'failed' ? `<span class="c-alarm">Failed</span>` : '—'}</td></tr>`).join('')}</tbody></table>`);
    $('fSummary').innerHTML = F.cal.size ? `<b>Calibration</b> · BESS#${[...F.cal].sort((a, b) => a - b).join(', #')} · ${F.calWhen === 'now' ? 'start now' : 'at ' + F.calTime}` : 'Select the groups to calibrate.';
  }
  if (m.key === 'estop' || m.key === 'maint') {
    const u = s.units.find(x => x.n === F.unit);
    if (m.key === 'maint') setHTML($('maintTable'), maintTable());
    setHTML($('unitInfo'), `<p class="dsub">BESS#${u.n}: ${tag(u.status.sev, u.status.text)} · RMU H02 ${POS_TEXT[u.rmu.H02].toLowerCase()} · earthing switch ${u.rmu.es ? 'closed' : 'open'} · ${{ normal: 'in service', 'maint-pending': 'entering maintenance', 'maint-exit': 'returning to service', maintenance: 'maintenance', isolated: 'isolated by fault', estop: 'emergency stop', calibration: 'calibration running' }[u.mode]}</p>`);
  }
  const cf = $('fConfirm');
  if (cf) {
    const txt = { chgdis: `${F.start === 'at' ? `Schedule for ${hhmm(fl02Times(F, s.t).startAt)} ${dayTxt(fl02Times(F, s.t).startAt, s.t)}: ` : ''}${F.dir === 'chg' ? 'Charge' : 'Discharge'} ${f(F.sp)} MW Σ PCS ${F.stop === 'time' ? `until ${hhmm(fl02Times(F, s.t).endAt)}` : F.stop === 'energy' ? `for ${f(F.mwh, 1)} MWh` : ''} on BESS#${[...F.scope].sort((a, b) => a - b).join(', #')} (${f(branchSplit(branchModel(F.dir), F.scope, F.sp).each, 3)} MW per PCS)?`, standby: 'Set to Idle / Standby?', startup: 'Run the Start-up start-up sequence?', shutdown: 'Shut down the whole site? All PCS stop and contactors open.',
      estop: `Emergency stop BESS#${F.unit}? PCS stop, contactors open, H02 opens and the group is earthed.`, maintEnter: `Take BESS#${F.unit} into maintenance?`, maintExit: `Return BESS#${F.unit} to service?`,
      calSchedule: 'Schedule this calibration?', calCancel: 'Cancel scheduled calibrations for the selected groups?' }[F.confirm];
    setHTML(cf, F.confirm ? confirmBox(txt) : '');
  }
}
/** FL-11: every group of the project – who is in maintenance, who is faulted / isolated, RMU H02 + earthing switch, active faults. */
const MODE_TXT = { normal: 'In service', 'maint-pending': 'Entering maintenance', 'maint-exit': 'Returning to service', maintenance: 'Maintenance', isolated: 'Isolated by fault', estop: 'Emergency stop', calibration: 'Calibration' };
function maintTable() {
  const rows = [], cnt = { maint: 0, fault: 0, ok: 0 };
  A.plant.stations.forEach((st, k) => {
    const ss = k === A.k ? sim.getState() : st.sim.getState();
    ss.units.forEach(u => {
      const fl = ss.faults.filter(x => x.unit === u.n && x.state === 'active'), mt = u.mode.startsWith('maint'), bad = fl.length || u.mode === 'isolated' || u.mode === 'estop';
      if (mt) cnt.maint++; else if (bad) cnt.fault++; else cnt.ok++;
      const since = mt ? ss.seqs.find(q => q.kind === 'FL-11' && q.units.includes(u.n))?.startedAt ?? ss.log.find(e => e.sev === 'maint' && e.msg.includes(`BESS#${u.n} `))?.t : fl[0]?.t;
      rows.push({ k, st: ss.stationName, u, fl, mt, bad, since, cur: k === A.k });
    });
  });
  const multi = A.plant.stations.length > 1;
  const sorted = rows.slice().sort((a, b) => (b.mt || b.bad) - (a.mt || a.bad) || a.u.n - b.u.n);
  return `<div class="mt-sum"><span class="tag c-maint">${cnt.maint} in maintenance</span><span class="tag c-alarm">${cnt.fault} faulted / isolated</span><span class="tag c-ok">${cnt.ok} in service</span></div>
    <div class="tblwrap"><table class="dt mtbl"><thead><tr><th class="tl">Group</th>${multi ? '<th class="tl">Station</th>' : ''}<th class="tl">State</th><th>RMU H02</th><th>Earthing switch</th><th>Since</th><th class="tl">Active faults</th><th></th></tr></thead><tbody>
    ${sorted.map(r => `<tr class="${r.mt ? 'r-maint' : r.bad ? 'r-fault' : ''} ${r.cur && r.u.n === ui.form.unit ? 'selrow' : ''}"><td class="txt"><b>BESS#${r.u.n}</b></td>${multi ? `<td class="txt">${esc(r.st.replace('BESS MV STATION', 'St.'))}</td>` : ''}
      <td class="txt">${rv(tag(r.mt ? 'maint' : r.bad ? 'alarm' : r.u.mode === 'calibration' ? 'info' : 'ok', MODE_TXT[r.u.mode] ?? r.u.mode), RS.calc('PMS group mode (/ Recovery / Maintenance)', [RS.bsc(r.u.n, 'A', 'bank.state')]))}</td>
      <td class="${r.u.rmu.H02 !== 'closed' ? 'sev-warn' : ''}">${rv(POS_TEXT[r.u.rmu.H02], RS.nomap(`RMU-${r.u.n} H02 · container DI / relay`, 'CB position (open / closed / tripped)'))}</td><td class="${r.u.rmu.es ? 'sev-maint' : ''}">${rv(r.u.rmu.es ? 'Closed (earthed)' : 'Open', RS.nomap(`RMU-${r.u.n} ES · auxiliary contact`, 'earthing switch position'))}</td><td>${r.since != null && (r.mt || r.bad) ? hhmm(r.since) : '—'}</td>
      <td class="txt">${r.fl.length ? r.fl.map(x => `<button type="button" class="link" data-gofault="${r.k}:${x.id}">${esc(x.id)} · ${esc(x.title.replace(`BESS#${r.u.n} `, ''))}</button>`).join('<br>') : '—'}</td>
      <td>${r.cur ? `<button type="button" class="btn sm" data-maintsel="${r.u.n}">Select</button>` : `<button type="button" class="btn sm" data-st="${r.k}" data-maintsel="${r.u.n}">Go to ${esc(r.st.replace("BESS MV STATION ", "St."))}</button>`}</td></tr>`).join('')}</tbody></table></div>`;
}
async function runCmd(kind) {
  const F = ui.form; let r;
  if (kind === 'chgdis') {
    // one FL-02 per MV station: station share = its available PCS × the common per-PCS setpoint
    const model = branchModel(F.dir), sp = branchSplit(model, F.scope, F.sp), byK = new Map();
    sp.pcs.forEach(p => (byK.get(p.k) ?? byK.set(p.k, { n: new Set(), pcs: 0, br: new Set() }).get(p.k)) && (byK.get(p.k).n.add(p.n), byK.get(p.k).pcs++, byK.get(p.k).br.add(model[p.k].feeders.find(x => x.key === p.f).cell)));
    const now = sim.getT(), T2 = fl02Times(F, now), id = `S${Math.round(now)}-${Math.random().toString(36).slice(2, 6)}`;
    const res = await Promise.all([...byK].map(([k, x]) => {
      const share = x.pcs / sp.pcs.length;   // energy target is shared like the power
      const rc = rqCalc(F, sp);
      const cmd = { type: 'chgdis', dir: F.dir, sp: x.pcs * sp.each, basis: 'pcs', rq: F.rq === 'none' ? { mode: 'none' } : { mode: F.rq, qEach: rc.qE, pf: (F.pfSide === 'lag' ? 1 : -1) * F.pf, prio: F.prio }, ramp: F.ramp === '' ? null : +F.ramp, branches: [...x.br], target: F.stop === 'soc' && F.target !== '' ? +F.target : undefined, scope: [...x.n],
        stop: F.stop === 'time' ? { kind: 'time', at: T2.endAt } : F.stop === 'energy' ? { kind: 'energy', mwh: F.mwh * share } : { kind: 'soc' } };
      if (F.start !== 'at') return A.plant.stations[k].sim.command(cmd);
      const lbl = `${F.dir === 'chg' ? 'Charge' : 'Discharge'} ${f(cmd.sp, 1)} MW Σ PCS · ${[...x.br].join(' + ')} · ${hhmm(T2.startAt)} ${dayTxt(T2.startAt, now)}${F.stop === 'time' ? ` → ${hhmm(T2.endAt)}` : F.stop === 'energy' ? ` · ${f(cmd.stop.mwh, 1)} MWh` : ` → SOC ${f(F.target === '' ? (F.dir === 'chg' ? L.socMax : L.socMin) : +F.target)} %`}`;
      return A.plant.stations[k].sim.command({ type: 'schedule', id, at: T2.startAt, cmd, label: lbl });
    }));
    r = !res.length ? { ok: false, reason: 'No branch with an available PCS selected' } : res.every(x => x.ok) ? { ok: true } : { ok: false, reason: res.filter(x => !x.ok).map(x => x.reason).join(' · ') };
  } else if (kind === 'standby') {
    const byK = new Map(); [...F.standby].forEach(n => { const k = stationOf(n); (byK.get(k) ?? byK.set(k, []).get(k)).push(n); });
    const res = await (byK.size ? Promise.all([...byK].map(([k, sc]) => A.plant.stations[k].sim.command({ type: 'standby', scope: sc }))) : Promise.all(A.plant.stations.map(st => st.sim.command({ type: 'standby', scope: [] }))));
    r = res.every(x => x.ok) ? { ok: true } : res.find(x => !x.ok);
  }
  else if (kind === 'startup' || kind === 'shutdown') r = await sim.command({ type: kind });
  else if (kind === 'estop') r = await sim.command({ type: 'estop', unit: F.unit });
  else if (kind === 'maintEnter' || kind === 'maintExit') r = await sim.command({ type: kind, unit: F.unit });
  else if (kind === 'calSchedule' || kind === 'calCancel') {
    const s = sim.getState(); let at = s.t;
    if (F.calWhen === 'at') { const [h, mi] = F.calTime.split(':').map(Number); at = s.t - timeOfDay(s.t) + h * 3600 + mi * 60; if (at < s.t) at += 86400; }
    r = F.cal.size ? await sim.command({ type: kind, units: [...F.cal], at }) : { ok: false, reason: 'Select at least one group' };
  }
  F.confirm = false; F.msg = r.ok ? (kind === 'chgdis' && F.start === 'at' ? 'Scheduled – see Active program.' : 'Command accepted.') : `Rejected: ${r.reason}`;
  render();
}
function schedList(s) {
  const all = A.plant.stations.flatMap((st, k) => (k === A.k ? s.sched : st.sim.getState().sched ?? []).map(x => ({ ...x, k })));
  const ids = [...new Set(all.map(x => x.id))];
  return ids.length ? `<div class="sched"><h4>Scheduled</h4><ul>${ids.map(id => { const xs = all.filter(x => x.id === id);
    return `<li><span class="tag c-info">${hhmm(xs[0].at)} ${dayTxt(xs[0].at, s.t)}</span><span>${xs.map(x => esc(x.label)).join('<br>')}</span><button type="button" class="btn sm" data-unsched="${id}">Cancel</button></li>`; }).join('')}</ul></div>` : '';
}
function renderProg(s) {
  const P = s.program;
  if (!P) { setHTML($('progCard'), schedList(s) + `<div class="idle">${icon('stby', { size: 26 })}<div><b>No active program</b><p>Site in Standby. Choose Charge / Discharge to charge or discharge.</p></div></div><p class="dsub">Last full charge ${s.lastFull.max != null ? hhmm(s.lastFull.max) : '—'} · last full discharge ${s.lastFull.min != null ? hhmm(s.lastFull.min) : '—'}</p>`); $('progStop').disabled = true; return; }
  $('progStop').disabled = false;
  const banks = s.units.filter(u => P.scope.includes(u.n) && u.trLive).flatMap(u => u.banks);
  const soc = banks.length ? banks.reduce((a, b) => a + b.soc, 0) / banks.length : 0;
  const pw = Math.abs(s.poiMW);
  const big = P.phase === 'rest'
    ? `<div class="big rest">${icon('rest', { size: 30 })}<div><small>Rest time after full ${P.dir === 'chg' ? 'charge' : 'discharge'}</small><b class="num">${mmss(P.phaseElapsed)}</b><em>Counting until a new command is issued</em></div></div>`
    : `<div class="big ${P.dir}">${icon(P.dir, { size: 30 })}<div><small>${P.dir === 'chg' ? 'Charging' : 'Discharging'} ${P.stop?.kind === 'time' ? `until ${hhmm(P.stop.at)} ${dayTxt(P.stop.at, s.t)} · ${f(P.e ?? 0, 1)} MWh so far` : P.stop?.kind === 'energy' ? `${f(P.e ?? 0, 1)} / ${f(P.stop.mwh, 1)} MWh` : `→ SOC ${f(P.target)} %`}</small><b class="num">${f(soc)} %</b><em>${f(pw, 2)} MW at POI · ${P.scope.length} groups</em>
       <span class="prog"><i style="width:${Math.max(0, Math.min(100, P.dir === 'chg' ? (soc - L.socMin) / (P.target - L.socMin) * 100 : (L.socMax - soc) / (L.socMax - P.target) * 100)).toFixed(1)}%"></i></span></div></div>`;
  setHTML($('progCard'), `<div class="ah"><span class="ki">${icon(P.dir)}</span><div><b>Charge / Discharge · ${esc(P.label)}</b><small>Started ${hhmm(P.startedAt)} · BESS#${P.scope.join(', #')}</small></div></div>${big}${schedList(s)}
    <p class="dsub">Last full charge ${s.lastFull.max != null ? hhmm(s.lastFull.max) : '—'} · last full discharge ${s.lastFull.min != null ? hhmm(s.lastFull.min) : '—'}</p>`);
}
/* ════════ rest time + thermal readiness (top of Operations) ════════ */
const hms2 = sec => `${String(Math.floor(sec / 3600)).padStart(2, '0')}:${String(Math.floor(sec / 60) % 60).padStart(2, '0')}:${String(Math.floor(sec) % 60).padStart(2, '0')}`;
function siteRest(s) {
  const P = s.program, need = s.params.restH * 3600;
  if (P && P.phase === 'rest') return { el: P.phaseElapsed, need, done: P.phaseElapsed >= need, dir: P.dir };
  const rs = s.units.map(u => u.rest).filter(Boolean);
  if (!rs.length) return null;
  const el = Math.min(...rs.map(r => r.elapsed));
  return { el, need, done: el >= need, dir: null };
}
function groupReady(u) {
  const r = u.rest, hot = Math.max(...u.banks.map(b => b.tmax)), cold = Math.min(...u.banks.map(b => b.tmin));
  const other = u.blockers.filter(w => !w.startsWith('temperature'));
  if (other.length) return { ok: false, sev: 'muted', txt: other[0] };
  if (!u.thermalOk) return { ok: false, sev: 'alarm', txt: hot > L.tempMax ? `${f(hot)} °C > ${L.tempMax} °C` : `${f(cold)} °C < ${L.tempMin} °C` };
  if (r && !r.done) return { ok: true, sev: 'ok', txt: `in band ${L.tempMin}–${L.tempMax} °C · released before rest end` };
  return { ok: true, sev: 'ok', txt: r ? 'rest complete · in band' : `in band ${L.tempMin}–${L.tempMax} °C` };
}
/** Group readiness on every axis the PMS checks before FL-02 (not only thermal). */
const READY_AXES = [['mv', 'MV'], ['bsc', 'BSC'], ['pcs', 'PCS'], ['temp', 'Temp'], ['rest', 'Rest'], ['safe', 'Safety'], ['cal', 'Cal.']];
function groupChecks(u, s) {
  const has = re => u.blockers.find(w => re.test(w));
  const pcsOk = pcsBankGroups(u).filter(g => pcsReady(u, g)).length;
  const bscOk = u.banks.filter(b => b.online && b.bscState === 3).length;
  const hot = Math.max(...u.banks.map(b => b.tmax)), cold = Math.min(...u.banks.map(b => b.tmin));
  const c = {
    mv: has(/earth|MV path/) ? { ok: false, t: has(/earth|MV path/) } : { ok: true, t: 'H01 · feeder CB · RMU H02 closed, no earthing in path' },
    bsc: bscOk === u.banks.length ? { ok: true, t: `${bscOk}/${u.banks.length} BSC Normal (30036 = 3), racks online` } : { ok: false, t: `${bscOk}/${u.banks.length} BSC Normal with racks online` },
    pcs: pcsOk === u.pcs.length ? { ok: true, t: `${pcsOk}/${u.pcs.length} PCS ready` } : { ok: pcsOk > 0, warn: pcsOk > 0, t: `${pcsOk}/${u.pcs.length} PCS ready` },
    temp: u.thermalOk ? { ok: true, t: `${f(cold)}–${f(hot)} °C inside ${L.tempMin}–${L.tempMax} °C` } : { ok: false, t: hot > L.tempMax ? `${f(hot)} °C > ${L.tempMax} °C` : `${f(cold)} °C < ${L.tempMin} °C` },
    safe: has(/maintenance|isolated|fault|FSS/) ? { ok: false, t: has(/maintenance|isolated|fault|FSS/) } : { ok: true, t: 'no active fault · FSS normal · not in maintenance' },
    cal: has(/calibration/) ? { ok: false, t: has(/calibration/) } : { ok: true, t: `calibration due in ${f(u.cal.dueIn, 0)} d` },
    rest: !s.params.restOn ? { ok: true, t: 'rest time not applied' } : u.rest && !u.rest.done ? { ok: false, t: `rest ${hms2(u.rest.elapsed)} / ${hms2(u.rest.need)} · held until it ends` } : { ok: true, t: u.rest ? 'rest time complete' : `no rest pending · ${f(s.params.restH, 2)} h after full charge / discharge` },
  };
  // root cause first: a fault / maintenance explains an open MV path or offline battery
  const bad = ['safe', 'mv', 'bsc', 'pcs', 'temp', 'rest', 'cal'].filter(k => !c[k].ok).map(k => [k]);
  const r = u.rest && !u.rest.done ? `rest ${hms2(u.rest.elapsed)} running` : '';
  return { c, ok: !bad.length, part: !bad.length && c.pcs.warn, first: bad.length ? c[bad[0][0]].t : r || (c.pcs.warn ? c.pcs.t : '') };
}
function renderReady(s) {
  const R = siteRest(s), rows = s.units.map(u => ({ u, g: groupChecks(u, s) })), nOk = rows.filter(x => x.g.ok).length, st = s.station;
  const site = [
    { k: 'Site status', ok: s.site.status === 'Ready', t: s.site.status === 'Ready' ? s.site.status : `${s.site.status}${s.site.reasons?.length ? ` · ${s.site.reasons.slice(0, 2).join(' · ')}` : ''}` },
    { k: 'Grid at H03', ok: st.kV > 31 && st.kV < 38 && Math.abs(st.hz - 50) < 0.2, t: `${f(st.kV, 2)} kV · ${f(st.hz, 2)} Hz` },
    { k: 'Incomer H01', ok: st.H01 === 'closed', t: POS_TEXT[st.H01] },
    { k: 'AUX supply', ok: !!s.aux.live, t: s.aux.live ? `${f(s.aux.v, 0)} V` : s.aux.live === false ? 'no supply' : 'no data' },
    { k: 'Plant mode', ok: !s.plantLock, t: s.plantLock ? `${s.plantLock} (automatic)` : 'Manual' },
  ];
  const siteOk = site.every(x => x.ok), dis = sim.availableMW(undefined, 'dis'), chg = sim.availableMW(undefined, 'chg');
  const lvl = !siteOk || !nOk ? 'bad' : nOk === s.units.length ? 'ok' : 'part';
  const head = lvl === 'ok' ? `PLANT READY · all ${nOk} groups available` : lvl === 'part' ? `PLANT READY · ${nOk} / ${s.units.length} groups available` : 'PLANT NOT READY';
  const big = !s.params.restOn ? `<div class="rest-big none"><small>Rest time</small><b class="num">OFF</b><em>Not applied · switch it on in Operations › Charge-Discharge</em></div>`
    : !R ? `<div class="rest-big none"><small>Rest time</small><b class="num">—</b><em>No full charge / discharge waiting · rest time ${f(s.params.restH, 2)} h applied (Operations › Charge-Discharge)</em></div>`
    : `<div class="rest-big ${R.done ? 'done' : 'run'}"><small>Rest time after full ${R.dir === 'chg' ? 'charge' : R.dir === 'dis' ? 'discharge' : 'charge / discharge'}</small><b class="num">${hms2(R.el)} <span>/ ${hms2(R.need)}</span></b>
       <em>${R.done ? 'REST TIME COMPLETE' : 'REST TIME NOT COMPLETE'}</em><span class="prog"><i style="width:${Math.min(100, R.el / R.need * 100).toFixed(1)}%"></i></span></div>`;
  setHTML($('readyCard'), `<div class="ready-wrap"><div class="ready-left"><div class="plant-ready ${lvl}"><b>${head}</b><em>${lvl === 'bad' ? esc(site.filter(x => !x.ok).map(x => `${x.k}: ${x.t}`).join(' · ') || 'no group available') : `up to ${f(dis, 1)} MW discharge · ${f(chg, 1)} MW charge Σ PCS (Σ min(PCS, BSC 30063/30065)) · at POI ${f(sim.availablePoiMW(undefined, 'dis'), 1)} / ${f(sim.availablePoiMW(undefined, 'chg'), 1)} MW`}</em>
      <ul class="site-chk">${site.map(x => `<li class="${x.ok ? 'ok' : 'bad'}">${icon(x.ok ? 'check' : 'x', { size: 13 })}<span>${x.k}</span><i>${esc(x.t)}</i></li>`).join('')}</ul></div>${big}</div>
    <div class="ready-groups"><div class="rg-h"><b>Group readiness · ${nOk} / ${s.units.length}</b><span class="dsub">${READY_AXES.map(([, l]) => l).join(' · ')} — hover a dot for the detail · thermal band ${L.tempMin}–${L.tempMax} °C · ${s.params.restOn ? `rest time ${f(s.params.restH, 2)} h applied – resting groups are held until it ends` : 'rest time not applied'}</span></div>
    <div class="rg">${rows.map(({ u, g }) => `<button type="button" class="rgc ${g.ok ? (g.part ? 'part' : 'ok') : u.blockers.some(w => /maintenance/.test(w)) ? 'muted' : 'alarm'}" data-dnav="u${u.n}"><b>BESS#${u.n}</b><span>${g.ok ? (g.part ? 'READY · REDUCED' : 'READY') : 'NOT READY'}</span>
      <i class="rdots">${READY_AXES.map(([k, l]) => `<i class="${g.c[k].ok ? (g.c[k].warn ? 'w' : 'y') : 'n'}" title="${l}: ${esc(g.c[k].t)}">${l}</i>`).join('')}</i><small title="${esc(g.first)}">${esc(g.first)}</small></button>`).join('')}</div></div></div>`);
}
function renderSeqs(s) {
  const list = s.seqs.slice(0, 6);
  setHTML($('seqs'), list.length ? list.map(q => `<li class="seq ${q.status}"><div class="sh"><b>${esc(q.label)}</b><span class="tag ${q.status === 'await' ? 'c-maint' : q.status === 'done' ? 'c-ok' : 'c-info'}">${q.status === 'await' ? 'WAITING FOR OPERATOR' : q.status.toUpperCase()}</span><time>${hhmm(q.startedAt)}</time></div>
    <ol>${q.steps.map(st => `<li class="${st.state}"><span class="sn">${st.state === 'done' ? icon('check', { size: 12 }) : st.state === 'await' ? icon('hand', { size: 12 }) : ''}</span>${esc(st.label)}</li>`).join('')}</ol>
    ${q.status === 'await' ? `<div class="manual">${icon('hand', { size: 18 })}<span>${esc(q.steps.find(x => x.state === 'await')?.manual ?? '')}</span><button type="button" class="btn btn-primary sm" data-confirm="${q.id}">Confirm done</button></div>` : ''}</li>`).join('') : '<li class="empty">No sequences yet.</li>');
}
function renderStation(s) {
  const st = s.station, m = s.meter;
  setHTML($('stTitle'), `${esc(TOPO.station.name.replace('STATION', 'Station'))}<small>live state · click a row to operate it in Site layout</small>`);
  const rows = TOPO.station.cells.filter(c => c.kind === 'cb' || c.kind === 'vt').map(c => {
    if (c.kind === 'vt') return `<tr class="click" data-sitesel="st:${c.id}"><td><b>${c.id}</b><small>${esc(c.label)}</small></td><td colspan="2" class="txt">${f(st.kV, 2)} kV · ${f(st.hz, 2)} Hz</td><td>${f(m.pMW, 1)} MW</td></tr>`;
    const cb = st[c.id], es = st.es[c.id];
    return `<tr class="click" data-sitesel="st:${c.id}"><td><b>${c.id}</b><small>${esc(c.label)}</small></td><td class="${cb === 'closed' ? 'c-ok' : 'c-warn'}">${POS_TEXT[cb]}</td><td class="${es ? 'c-maint' : ''}">${es ? 'Earthed' : 'Open'}</td><td>${f(st.iA[c.id] ?? 0, 0)} A</td></tr>`;
  }).join('');
  setHTML($('station'), `<table class="dt sttbl"><thead><tr><th class="tl">Cell</th><th>Breaker</th><th>Earth sw.</th><th>Live</th></tr></thead><tbody>${rows}</tbody></table>`);
}

/* ════════ faults ════════ */
const CLEAR_STEPS = {
  pcs: ['Read the PCS fault words 0x2FB5–0x2FBE and the HMI fault log', 'Inspect cooling: water pump (0x2F61), fans (0x2F62/63), IGBT temperatures (0x2F54–56)', 'Rectify the cause and confirm the IGBT temperature is back to normal', 'Mark resolved → PMS sends S18 fault reset and recovers the group to Standby'],
  'rack-ot': ['Check HVAC operation and container temperature', 'Inspect the hot rack (fans, busbar connections)', `Confirm rack max temperature is back inside ${L.tempMin}–${L.tempMax} °C`, 'Mark resolved → battery event clear and recovery to Standby'],
  estop: ['Find out why the emergency stop was pressed and make the area safe', 'Release the E-stop button (PCS 0x2F60 = 0)', 'Mark resolved → recovery; the RMU earthing switch must be opened locally'],
  bsc: ['Read BSC diagnosis 30043–30048 and the rack diagnosis words', 'Rectify the battery fault', 'Mark resolved → BSC Event Clear (0x0009) and recovery to Standby'],
  'cal-overdue': ['Schedule a calibration in Operations › Calibration', 'The fault closes automatically when the DC block reports calibration complete'],
};
const FH_TXT = { raised: 'RAISED', auto: 'AUTOMATIC', manual: 'ON SITE', ack: 'ACK', resolved: 'RESOLVED', recovery: 'RECOVERY', info: 'INFO' };
const FH_SEV = { raised: 'alarm', auto: 'info', manual: 'maint', ack: 'warn', resolved: 'ok', recovery: 'ok', info: 'muted' };
function histHtml(x) {
  const h = x.history ?? [];
  return `<div><div class="fh"><h4>Fault history <small>${h.length} entries · who · what · when</small></h4><button type="button" class="link" data-fhcsv="${x.id}">Export CSV</button></div>
    <ol class="fhist">${h.map(e => `<li class="ev-${e.ev}"><time class="num">${dm(e.t)} ${hms3(e.t)}</time><span class="tag c-${FH_SEV[e.ev] ?? 'muted'}">${FH_TXT[e.ev] ?? e.ev}</span><span class="m">${esc(e.txt)}</span><span class="by">${esc(e.by)}</span></li>`).join('') || '<li class="empty">No history.</li>'}</ol></div>`;
}
function faultLogRows(s) {
  return s.faults.filter(x => !ui.fg || ui.fg === 'all' || String(x.unit) === String(ui.fg)).flatMap(x => (x.history ?? []).map(e => ({ ...e, id: x.id, unit: x.unit, title: x.title, ...(e.ev === 'resolved' ? { tech: x.tech, fixedAt: x.fixedAt, photos: x.photos?.length ?? 0 } : {}) }))).sort((a, b) => b.t - a.t);
}
function renderFaultLog(s) {
  const rows = faultLogRows(s), q = (ui.flq ?? '').toLowerCase(), list = rows.filter(r => !q || `${r.id} ${r.title} ${r.txt} ${r.by}`.toLowerCase().includes(q));
  if ($('flCount')) $('flCount').textContent = `${list.length} of ${rows.length} entries`;
  setHTML($('fLog'), list.length ? `<table class="dt flog-t"><thead><tr><th class="tl">Time</th><th class="tl">Fault</th><th class="tl">Group</th><th class="tl">Event</th><th class="tl">What</th><th class="tl">By</th></tr></thead><tbody>${list.slice(0, 300).map(r => `<tr><td class="num">${dmy(r.t)} ${hms3(r.t)}</td><td class="txt"><button type="button" class="link" data-fsel="${r.id}">${esc(r.id)}</button></td><td class="txt">BESS#${r.unit}</td><td class="txt"><span class="tag c-${FH_SEV[r.ev] ?? 'muted'}">${FH_TXT[r.ev] ?? r.ev}</span></td><td class="txt">${esc(r.txt)}</td><td class="txt">${esc(r.by)}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No fault history yet.</p>');
}
function exportFaultCsv(rows, name) {
  const csv = '\ufeff' + [['date', 'time', 'fault', 'group', 'title', 'event', 'what', 'by', 'technician', 'fixed at', 'photos']].concat(rows.map(r => [dmy(r.t), hms3(r.t), r.id, 'BESS#' + r.unit, r.title, FH_TXT[r.ev] ?? r.ev, r.txt, r.by, r.tech ?? '', r.fixedAt != null ? `${dmy(r.fixedAt)} ${hhmm(r.fixedAt)}` : '', r.photos || ''])).map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function renderFaults(s) {
  renderFaultLog(s);
  const go = $('fGroup'), gopt = `<option value="all">All groups</option>` + s.units.map(u => `<option value="${u.n}" ${String(ui.fg) === String(u.n) ? 'selected' : ''}>BESS#${u.n}</option>`).join('');
  if (go && go._h !== gopt) { go.innerHTML = gopt; go._h = gopt; go.value = ui.fg ?? 'all'; }
  const sevOf = x => (x.sev === 'alarm' ? 'alarm' : x.sev === 'warn' ? 'warn' : 'info');
  const list = s.faults.filter(x => (ui.ff === 'all' || x.state === ui.ff) && (!ui.fg || ui.fg === 'all' || String(x.unit) === String(ui.fg)) && (!ui.fsv || ui.fsv === 'all' || sevOf(x) === ui.fsv)).sort((a, b) => b.t - a.t);
  if ($('fCount')) $('fCount').textContent = `${list.length} of ${s.faults.length} faults`;
  if (!ui.fsel || !s.faults.find(x => x.id === ui.fsel)) ui.fsel = (list[0] ?? s.faults[0])?.id ?? null;
  setHTML($('fList'), list.length ? list.map(x => `<li><button type="button" data-fsel="${x.id}" aria-pressed="${ui.fsel === x.id}"><span class="bar b-${x.state === 'active' ? x.sev : 'info'}"></span>
    <span class="ttl">${tag(x.state === 'active' ? x.sev : null, x.state === 'active' ? 'ACTIVE' : 'RESOLVED')}${esc(x.id)} · ${esc(x.title)}</span><time>${dm(x.t)} ${hhmm(x.t)}</time><span class="dsc">BESS#${x.unit} · ${esc(x.source)}${x.state === 'active' ? (x.ack ? `<span class="ackchip">ACK · ${esc(x.ack.by)}</span>` : '<span class="ackchip no">NOT ACKNOWLEDGED</span>') : x.resolvedBy ? ` · resolved by ${esc(x.resolvedBy)}` : ''}</span></button></li>`).join('') : `<li class="empty">No ${ui.ff === 'all' ? '' : ui.ff} faults.</li>`);
  const x = s.faults.find(y => y.id === ui.fsel);
  if (!x) { setHTML($('fDetail'), '<p class="empty">Select a fault.</p>'); return; }
  const u = s.units.find(q => q.n === x.unit) ?? { feeder: '—', status: { text: '—', sev: null } };
  const rec = s.seqs.find(q => q.kind === 'FL-06' && q.units.includes(x.unit) && q.startedAt >= (x.resolvedAt ?? Infinity) - 1);
  const det = $('fDetail'), before = det._h;
  setHTML(det, `<div class="dh"><h3>${esc(x.id)}</h3>${tag(x.state === 'active' ? x.sev : 'ok', x.state === 'active' ? 'ACTIVE' : 'RESOLVED')}</div>
    <h2 class="ftitle">${esc(x.title)}</h2>
    <dl class="kv"><dt>Group</dt><dd>BESS#${x.unit} · Feeder ${u.feeder}${x.state === 'active' ? '' : ` · now ${tag(u.status.sev, u.status.text)}`}</dd><dt>Raised</dt><dd class="num">${dmy(x.t)} ${hms3(x.t)}</dd><dt>Acknowledged</dt><dd>${x.ack ? `<span class="num">${dmy(x.ack.t)} ${hms3(x.ack.t)}</span> · ${esc(x.ack.by)}` : x.state === 'active' ? `<button type="button" class="btn sm" data-ack="${x.id}">Acknowledge</button>` : '—'}</dd><dt>Source</dt><dd>${esc(x.source)}</dd><dt>Register</dt><dd><code>${esc(x.reg)}</code></dd>${x.state === 'resolved' ? `<dt>Resolved</dt><dd><span class="num">${dmy(x.resolvedAt)} ${hms3(x.resolvedAt)}</span> · ${esc(x.resolvedBy ?? 'operator')}${x.note ? ` · “${esc(x.note)}”` : ''}</dd>${x.tech ? `<dt>Fixed by</dt><dd>${esc(x.tech)}${x.fixedAt != null ? ` · <span class="num">${dmy(x.fixedAt)} ${hhmm(x.fixedAt)}</span>` : ''}</dd>` : ''}${x.photos?.length ? `<dt>Photos</dt><dd><div class="fphotos ro">${x.photos.map((ph, i) => `<figure class="${ui.fph === x.id + ':' + i ? 'big' : ''}"><img src="${ph.url}" alt="${esc(ph.name)}" data-fph="${x.id}:${i}" title="${esc(ph.name)} · click to enlarge"></figure>`).join('')}</div></dd>` : ''}` : ''}</dl>
    <p>${esc(x.detail)}</p>
    ${histHtml(x)}
    ${x.isolation ? `<div><h4>Automatic isolation performed</h4><ul class="mon">${x.isolation.map(t => `<li>${esc(t)}</li>`).join('')}</ul><p class="dsub">Only this group was separated (RMU H02). Feeder ${u.feeder} and the other groups stay in service.</p></div>` : ''}
    <div><h4>Steps to clear</h4><ol class="clear">${(CLEAR_STEPS[x.kind] ?? []).map(t => `<li>${esc(t)}</li>`).join('')}</ol></div>
    ${x.state === 'active' ? `<div class="resolve"><label class="fld"><span>Resolution note</span><textarea id="fNote" rows="2" placeholder="What was done (e.g. IGBT fan replaced)"></textarea></label>
      <div class="fres-g"><label class="fld"><span>Service technician</span><input id="fTech" type="text" autocomplete="off" placeholder="Name of the technician who fixed it"></label>
      <label class="fld"><span>Fixed at (exact time)</span><input id="fAt" type="datetime-local"></label></div>
      <div class="fld"><span>Photos of the event</span><div class="fphotos">${(ui.fPhotos ?? []).map((ph, i) => `<figure><img src="${ph.url}" alt="${esc(ph.name)}"><button type="button" class="link" data-fphdel="${i}" aria-label="Remove ${esc(ph.name)}">×</button></figure>`).join('')}<label class="btn sm fph-add">${icon('plus', { size: 14 })}Add photos<input id="fPhotos" type="file" accept="image/*" multiple hidden></label></div></div>
      ${ui.fConfirm === x.id ? confirmBox(`Mark ${x.id} as resolved? ${x.isolate === false ? '' : 'The group will be recovered to Standby automatically.'}`, 'Mark resolved') : `<button type="button" class="btn btn-primary" data-resolve="${x.id}">${icon('check', { size: 16 })}I have fixed it · mark resolved</button>`}
      <p class="okmsg" id="fResMsg">${esc(ui.fResMsg ?? '')}</p></div>`
      : rec ? `<div><h4>Recovery (Recovery, automatic)</h4><ol class="seqmini">${rec.steps.map(st => `<li class="${st.state}">${st.state === 'done' ? icon('check', { size: 12 }) : st.state === 'await' ? icon('hand', { size: 12 }) : ''}${esc(st.label)}</li>`).join('')}</ol>${rec.status === 'await' ? `<div class="manual">${icon('hand', { size: 18 })}<span>${esc(rec.steps.find(q => q.state === 'await')?.manual ?? '')}</span><button type="button" class="btn btn-primary sm" data-confirm="${rec.id}">Confirm done</button></div>` : ''}</div>` : ''}`);
  if (det._h !== before && $('fNote')) { $('fNote').value = ui.fNote ?? ''; $('fTech').value = ui.fTech ?? ''; $('fAt').value = ui.fAt ?? toLocalDT(s.t); $('fAt').min = toLocalDT(x.t); $('fAt').max = toLocalDT(s.t); }
}

/* ════════ users & roles (top bar › Users) ════════ */
function usersAdminHtml() {
  const roleSel = (u, i) => `<select data-urole="${i}" aria-label="Role of ${esc(u.name)}" ${u.name === USER.name ? 'disabled title="You cannot change your own role"' : ''}>${ROLES.map(r => `<option ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select>`;
  return `<div class="usr"><section><h4>Users</h4><table class="dt"><thead><tr><th>User</th><th>Role</th><th></th></tr></thead><tbody>
    ${USERS.map((u, i) => `<tr><td class="txt"><b>${esc(u.name)}</b>${u.name === USER.name ? ' <small>(you)</small>' : ''}</td><td>${roleSel(u, i)}</td><td>${u.name === USER.name ? '' : `<button type="button" class="link" data-udel="${i}">Remove</button>`}</td></tr>`).join('')}
    </tbody></table>
    <div class="row usr-add"><input id="uNew" type="text" placeholder="new user name" aria-label="New user name"><select id="uNewRole" aria-label="Role of the new user">${ROLES.map(r => `<option ${r === 'Viewer' ? 'selected' : ''}>${r}</option>`).join('')}</select><button type="button" class="btn sm" data-uadd>Add user</button></div>
    <p class="okmsg" id="uMsg">${esc(ui.uMsg ?? '')}</p>
    <p class="dsub">Stored in this browser for the demo. In the product, users, passwords and roles live in the backend (management service) and every sign-in is audited.</p></section>
    <section><h4>What each role can do</h4><table class="dt"><thead><tr><th>Permission</th>${ROLES.map(r => `<th>${r}</th>`).join('')}</tr></thead><tbody>
    ${Object.keys(PERM_TXT).map(p => `<tr><td class="txt">${PERM_TXT[p]}</td>${ROLES.map(r => `<td>${PERMS[r].includes(p) ? '✓' : '—'}</td>`).join('')}</tr>`).join('')}</tbody></table></section></div>`;
}
const saveUsers = () => { store.set('users', USERS); if ($('usrDlg').open) setHTML($('usrBody'), usersAdminHtml()); };
/* ════════ dialog: MV station cells + RMU switchgear ════════ */
/* ── FL-05 emergency stop: red button on Site layout and Operations; scope = whole site by default, or chosen branches / groups ── */
const ES_OK = x => !['estop', 'isolated'].includes(x.u.mode);
const esTargets = () => branchModel().flatMap(S => S.feeders.flatMap(F => F.units.filter(ES_OK).map(x => x.n)));
function openEstop() { Object.assign(ui.form, { es: new Set(esTargets()), esConfirm: false, esMsg: '' }); renderEstop(); if (!$('esDlg').open) $('esDlg').showModal(); }
function renderEstop() {
  const F = ui.form, n = [...F.es].sort((a, b) => a - b), all = esTargets(), whole = n.length && n.length === all.length, auto = A.plant.control.mode !== 'manual';
  const steps = ['PCS active power setpoint to zero (S06 = 0)', 'PCS to Standby / Idle (S19) – AC/DC relays stay closed, no IGBT pulses', 'Running program, schedule step or calibration discharge on these groups ends', ...(auto ? ['Plant controller → Manual (market / peak-shaving mode stops)'] : []), 'Battery contactors stay closed · devices stay online – ready for the next command'];
  setHTML($('esBody'), `<p class="dsub">Stop ends whatever the selected groups are doing and leaves them in <b>Idle / Standby</b>. Nothing is switched off: no shut-down, no contactor opening, devices stay online. Use Management › Shut-down to take the site offline.</p>
    <div class="fh"><h4>Scope</h4><span><button type="button" class="link" data-esall>Whole site</button> · <button type="button" class="link" data-esnone>Clear</button></span></div>
    ${branchPicker('es', F.es, { filter: ES_OK })}
    <h4>Sequence</h4><ol class="mseq">${steps.map(t => `<li>${esc(t)}</li>`).join('')}</ol>
    <div class="es-send">${F.esConfirm ? `<div class="confirm"><b>Stop ${whole ? 'the whole site' : `${n.length} group${n.length === 1 ? '' : 's'} (BESS#${n.join(', #')})`} – power to zero, Idle / Standby?</b><div class="row"><button type="button" class="btn btn-danger" data-esyes>Confirm stop</button><button type="button" class="btn" data-esno>Cancel</button></div></div>`
      : `<button type="button" class="btn btn-danger big" data-esgo ${n.length ? '' : 'disabled'}>■ Stop · ${whole ? 'whole site' : n.length + ' group' + (n.length === 1 ? '' : 's')}</button>`}<p class="okmsg">${esc(F.esMsg)}</p></div>`);
}
function runEstop() {
  const n = [...ui.form.es], whole = n.length === esTargets().length;
  if (A.plant.control.mode !== 'manual') A.plant.setControl({ mode: 'manual' });
  const byStation = new Map(); n.forEach(u => { const k = stationOf(u); byStation.set(k, [...(byStation.get(k) ?? []), u]); });
  const res = [...byStation.entries()].map(([k, list]) => A.plant.stations[k].sim.command({ type: 'standby', scope: list, stop: true }));
  const bad = res.filter(r => !r.ok);
  ui.form.esConfirm = false; ui.form.esMsg = bad.length ? bad.map(r => r.reason).join(' · ') : `Stop issued to ${whole ? 'the whole site' : `${n.length} group${n.length === 1 ? '' : 's'}`} – power to zero, Idle / Standby. Devices stay online.`;
ui.form.es = new Set(esTargets()); render(); renderEstop();
}
function openDlg(target) { ui.dlg = target; ui.dlgConfirm = null; ui.dlgMsg = ''; renderDlg(sim.getState()); if (!$('dlg').open) $('dlg').showModal(); }
function renderDlg(s) {
  const t = ui.dlg; if (!t) return;
  if (t.startsWith('E')) return renderElecDlg(s, +t.slice(1));
  // HVAC diyalog anahtarı `H<ünite>:<indeks>`; MV hücre kimlikleri (H01/H04/H05) `H` ile başlar ama `:` içermez.
  if (/^H\d+:/.test(t)) return renderHvacDlg(s, t);
  let title, h = '';
  const act = (a, label, ic, cls = '') => { const k = sim.canOperate(t, a); return `<div class="act"><button type="button" class="btn ${cls}" data-dact="${a}" ${k.ok ? '' : 'disabled'}>${icon(ic, { size: 18 })}${label}${k.ok && k.motor === false ? ' (manual)' : ''}</button>${k.ok ? (k.motor === false ? '<small>No motor operator – switch locally, then confirm here</small>' : '<small>Motorised – remote command</small>') : `<small>${esc(k.reason)}</small>`}</div>`; };
  if (t.startsWith('U')) {
    const u = s.units.find(x => x.n === +t.slice(1));
    title = `BESS#${u.n} · RMU switchgear`;
    const fc = TOPO.station.cells.find(x => x.feeder === u.feeder && x.kind === 'cb');
    h += `<p class="dsub">Loop-in/loop-out RMU on Feeder ${u.feeder}. H01/H03 are manual load-break switches; H02 transformer CB is motorised; the earthing switch is manual.</p>
      <div class="sgwrap">${rmuSvg({ n: u.n, rmu: u.rmu, ringLive: !fc || s.station[fc.id] === 'closed' })}</div>
      <div class="mgrid"><div><small>H01 LBS</small><b>${POS_TEXT[u.rmu.H01]}</b></div><div><small>H02 CB · M</small><b class="${u.rmu.H02 !== 'closed' ? 'c-warn' : ''}">${POS_TEXT[u.rmu.H02]}</b></div><div><small>Earthing switch</small><b class="${u.rmu.es ? 'c-maint' : ''}">${u.rmu.es ? 'Closed' : 'Open'}</b></div></div>`;
    h += ui.dlgConfirm ? dlgConfirm(t, s) : `<h4>Control</h4><div class="acts">${act('h2_open', 'Open H02', 'breaker', 'btn-warn')}${act('h2_close', 'Close H02', 'breaker')}${act('es_close', 'Close earthing switch', 'earth')}${act('es_open', 'Open earthing switch', 'earth')}</div>
      <p class="dsub">Interlocks: H02 cannot close with the earthing switch closed or with an active fault on the group · the earthing switch cannot close while H02 is closed.</p>`;
  } else {
    const c = TOPO.station.cells.find(x => x.id === t), st = s.station, m = s.meter;
    title = `${c.id} · ${c.label}`;
    if (c.kind === 'vt') {
      h += `<p class="dsub">Metering cell · CT ${c.ct} · VT ${c.vt}</p><table class="dt meter"><thead><tr><th></th><th>L1</th><th>L2</th><th>L3</th></tr></thead><tbody>
        <tr><td>Current (CT)</td>${m.iA.map(v => `<td>${f(v, 1)} A</td>`).join('')}</tr><tr><td>Voltage (line-line)</td>${m.vkV.map(v => `<td>${f(v, 2)} kV</td>`).join('')}</tr></tbody></table>
        <div class="mgrid"><div><small>Active power</small><b class="num">${f(m.pMW, 2)} MW</b><em>${m.pMW >= 0 ? 'Export to grid' : 'Import from grid'}</em></div><div><small>Reactive power</small><b class="num">${f(m.qMvar, 2)} Mvar</b></div><div><small>Power factor</small><b class="num">${f(m.pf, 3)}</b></div>
        <div><small>Frequency</small><b class="num">${f(m.hz, 2)} Hz</b></div><div><small>Energy exported</small><b class="num">${f(m.eExpMWh, 1)} MWh</b></div><div><small>Energy imported</small><b class="num">${f(m.eImpMWh, 1)} MWh</b></div></div>`;
    } else {
      const cb = st[c.id], es = st.es[c.id], inc = TOPO.station.cells.find(x => x.role === 'incomer');
      h += `<p class="dsub">CT ${c.ct} · ${TOPO.station.rating} · breaker ${c.motor ? 'motorised' : 'manual'} · earthing switch ${c.esMotor ? 'motorised' : 'manual'}</p>
        <div class="sgwrap">${cellSvg({ id: c.id, label: c.label, cb, es, i: st.iA[c.id] ?? 0, busLive: c.role === 'incomer' || !inc || st[inc.id] === 'closed', ctLabel: c.ct, downLabel: c.role === 'incomer' ? 'from POI' : c.feeder ? `Feeder ${c.feeder} cable` : c.label })}</div>
        <div class="mgrid"><div><small>Breaker</small><b class="${cb === 'closed' ? '' : 'c-warn'}">${POS_TEXT[cb]}</b></div><div><small>Earthing switch</small><b class="${es ? 'c-maint' : ''}">${es ? 'Closed' : 'Open'}</b></div><div><small>Current (CT)</small><b class="num">${f(st.iA[c.id] ?? 0, 0)} A</b><em>${c.ctPrimary} A primary</em></div></div>`;
      h += ui.dlgConfirm ? dlgConfirm(t, s) : `<h4>Control</h4><div class="acts">${act('cb_open', 'Open breaker', 'breaker', 'btn-warn')}${act('cb_close', 'Close breaker', 'breaker')}${act('es_close', 'Close earthing switch', 'earth')}${act('es_open', 'Open earthing switch', 'earth')}</div>
        <p class="dsub">Interlocks: breaker cannot close with the earthing switch closed · earthing switch cannot close with the breaker closed · H01 incoming cable is live from the POI and cannot be earthed here.</p>`;
    }
  }
  if (ui.dlgMsg) h += `<p class="okmsg">${esc(ui.dlgMsg)}</p>`;
  $('dlgTitle').textContent = title;
  setHTML($('dlgBody'), h);
}
/* ── Electrical operate (Devices › Battery container › Electrical system): DC switch via remote I/O, rack contactors via BSC 40010 ── */
/** Devices › Thermal › HVAC card › Operate: on / off (0x0202), forced modes (0x2100–0x2104), container setpoints. */
function renderHvacDlg(s, t) {
  const [n, i] = t.slice(1).split(':').map(Number), u = s.units.find(x => x.n === n), h = u?.hvac[i]; if (!h) return;
  $('dlgTitle').textContent = `HVAC-${n}.${h.id} · Operate`;
  const ro = can('operate') ? '' : 'disabled', cur = h.forced ? 'stby' : h.force ?? 'auto', fss = s.faults.some(x => x.state === 'active' && x.unit === n && (x.kind === 'fss' || x.kind === 'gas'));
  const state = !h.powered ? 'No AC supply' : h.on === false ? 'Off (remote)' : h.forced ? 'Forced standby' : h.force === 'cool' ? 'Forced cooling' : h.force === 'heat' ? 'Forced heating' : h.comp ? 'Automatic · cooling' : h.heater ? 'Automatic · heating' : 'Automatic · fan only';
  const M = [['auto', 'Automatic'], ['cool', 'Forced cooling'], ['heat', 'Forced heating'], ['stby', 'Forced standby']];
  setHTML($('dlgBody'), `<p class="dsub">Envicool MC90 · slave ${h.id} · section ${Math.ceil(h.id / 2)} · now: <b>${state}</b></p>
    <div class="eop"><section><h4>Unit on / off · 0x0202</h4><div class="eop-row"><div><small>Remote on / off</small><b class="${h.on === false ? 'c-warn' : ''}">${h.on === false ? 'Off' : 'On'}</b><em>${h.powered ? '0x0001 on · 0x0002 off' : 'unit has no AC supply'}</em></div>
      <div class="row"><button type="button" class="btn sm" data-hvop="1" ${ro} ${!h.powered || h.on !== false ? 'disabled' : ''}>Turn on</button><button type="button" class="btn sm btn-warn" data-hvop="0" ${ro} ${!h.powered || h.on === false ? 'disabled' : ''}>Turn off</button></div></div></section>
    <section><h4>Mode · 0x2100 enable + 0x2101 / 0x2104 / 0x2103</h4><div class="seg hv-modes" role="group" aria-label="HVAC mode">${M.map(([k, l]) => `<button type="button" data-hvmode="${k}" aria-pressed="${cur === k}" ${ro} ${!h.powered || h.on === false || (fss && k !== 'stby') ? 'disabled' : ''}>${l}</button>`).join('')}</div>
      <p class="dsub">${fss ? 'FSS / gas event active – only forced standby is accepted. ' : ''}Forced modes override the automatic control until set back to Automatic. MC90 A3 lists 0x2101–0x2104 as "not involving" – to be confirmed with the vendor.</p></section>
    <section><h4>Setpoints · all 8 units of BESS#${n}</h4><div class="params"><label class="fld"><span>Cooling (°C)</span><input id="dhCool" type="number" min="18" max="35" step="0.5"></label><label class="fld"><span>Heating (°C)</span><input id="dhHeat" type="number" min="5" max="25" step="0.5"></label></div>
      <div class="row"><button type="button" class="btn sm btn-primary" data-hvset ${can('configure') ? '' : 'disabled title="Engineer or Admin role needed"'}>Write setpoints</button><span class="dsub">now ${f(u.ctrl.coolSet)} / ${f(u.ctrl.heatSet)} °C · 0x000A / 0x001C</span></div></section></div>
    <p class="okmsg">${esc(ui.dlgMsg ?? '')}</p>`);
  if ($('dhCool') && !$('dhCool').value) { $('dhCool').value = ui.dhCool ?? u.ctrl.coolSet; $('dhHeat').value = ui.dhHeat ?? u.ctrl.heatSet; }
}
function renderElecDlg(s, n) {
  const u = s.units.find(x => x.n === n); if (!u) return;
  ui.eRacks ??= {};
  const c = ui.dlgConfirm, ro = can('operate') ? '' : 'disabled';
  let h = `<p class="dsub">Electrical switching of the battery container. DC switches are operated through the control-panel remote I/O (coil pulse); rack contactors through the BSC command register 40010 (0x0005 close · 0x0004 open all). Single racks can only be closed in BSC manual mode (40011 / 40012).</p>
    <label class="cb eop-sep"><input type="checkbox" data-esep ${ui.eSep ? 'checked' : ''}>Operate DC BUS#1 and DC BUS#2 separately</label><div class="eop">`;
  if (!ui.eSep) {
    const B = u.banks, all = (fn) => B.every(fn), some = (fn) => B.some(fn);
    const dcTxt = all(b => b.dcb === 'closed') ? 'Both closed' : all(b => b.dcb !== 'closed') ? 'Both open' : B.map((b, i) => `CB-${i + 1} ${b.dcb === 'closed' ? 'closed' : 'open'}`).join(' · ');
    h += `<section><h4>DC BUS#1 + DC BUS#2 · BSC-${n}A + BSC-${n}B</h4>
      <div class="eop-row"><div><small>DC switches CB-1 + CB-2</small><b class="${all(b => b.dcb === 'closed') ? '' : 'c-warn'}">${dcTxt}</b><em>DC current ${B.map(b => f(b.idc, 0) + ' A').join(' · ')}</em></div>
        <div class="row"><button type="button" class="btn sm btn-warn" data-eop="dcb:*:0" ${ro}>Open both</button><button type="button" class="btn sm" data-eop="dcb:*:1" ${ro}>Close both</button></div></div>
      <div class="eop-row"><div><small>Rack contactors (MC+ / MC−) · both BSC</small><b class="${all(b => b.online === b.rk.length) ? '' : 'c-warn'}">${B.some(b => b.online == null) ? '—' : B.reduce((a, b) => a + b.online, 0)} / ${B.reduce((a, b) => a + b.rk.length, 0)} racks online</b><em>${B.map(b => `BSC-${n}${b.id} ${esc(b.bscStateText ?? '—')}`).join(' · ')}</em></div>
        <div class="row"><button type="button" class="btn sm btn-warn" data-eop="mc:*:0" ${ro}>Open all</button><button type="button" class="btn sm" data-eop="mc:*:1" ${ro}>Close all</button></div></div></section>`;
    void some;
  }
  if (ui.eSep) u.banks.forEach((b, i) => {
    const manual = b.bscState === 5, sel = ui.eRacks[b.id] ??= new Set();
    h += `<section><h4>DC BUS#${i + 1} · BSC-${n}${b.id}</h4>
      <div class="eop-row"><div><small>DC switch CB-${i + 1}</small><b class="${b.dcb === 'closed' ? '' : 'c-warn'}">${b.dcb === 'closed' ? 'Closed' : 'Open'}</b><em>DC current ${f(b.idc, 0)} A</em></div>
        <div class="row"><button type="button" class="btn sm btn-warn" data-eop="dcb:${b.id}:0" ${ro}>Open</button><button type="button" class="btn sm" data-eop="dcb:${b.id}:1" ${ro}>Close</button></div></div>
      <div class="eop-row"><div><small>Rack contactors (MC+ / MC−)</small><b class="${b.online ? '' : 'c-warn'}">${b.online ?? '—'} / ${b.rk.length} racks online</b><em>BSC ${esc(b.bscStateText ?? '—')}${manual ? ' · manual mode' : ''}</em></div>
        <div class="row"><button type="button" class="btn sm btn-warn" data-eop="mc:${b.id}:0" ${ro}>Open all</button><button type="button" class="btn sm" data-eop="mc:${b.id}:1" ${ro}>Close</button></div></div>
      ${manual ? `<div class="eop-racks"><small>Manual mode · racks to close</small>${b.rk.map((r, k) => `<button type="button" class="chipb" data-erack="${b.id}:${k + 1}" aria-pressed="${sel.has(k + 1)}"><b>Rack#${r.no}</b><small>${r.mc ? 'closed' : 'open'}</small></button>`).join('')}</div>` : ''}</section>`;
  });
  h += '</div>';
  if (c) {
    const [kind, bank, cl] = c.split(':'), bi = u.banks.findIndex(x => x.id === bank), b = u.banks[bi], close = cl === '1', both = bank === '*';
    const what = both ? (kind === 'dcb' ? `${close ? 'CLOSE' : 'OPEN'} both DC switches CB-1 + CB-2` : `${close ? 'CLOSE' : 'OPEN ALL'} rack contactors on BSC-${n}A + BSC-${n}B`)
      : kind === 'dcb' ? `${close ? 'CLOSE' : 'OPEN'} DC switch CB-${bi + 1} (DC BUS#${bi + 1})` : `${close ? 'CLOSE' : 'OPEN ALL'} rack contactors on BSC-${n}${bank}${close && b.bscState === 5 && ui.eRacks[bank]?.size ? ` (racks ${[...ui.eRacks[bank]].join(', ')})` : ''}`;
    const how = kind === 'dcb' ? 'Remote I/O coil pulse' : `40010 = ${close ? '0x0005 Close Contactors' : '0x0004 Open All Contactors'}`;
    h += `<div class="confirm"><b>BESS#${n}: ${what}?</b><p>${how}. ${!close ? 'Only without current – stop charge / discharge first (the command is refused while current flows).' : ''}</p>
      <div class="row"><button type="button" class="btn btn-primary" data-eok="1">Execute</button><button type="button" class="btn" data-dno="1">Cancel</button></div></div>`;
  }
  if (ui.dlgMsg) h += `<p class="okmsg">${esc(ui.dlgMsg)}</p>`;
  $('dlgTitle').textContent = `BESS#${n} · Operate · electrical`;
  setHTML($('dlgBody'), h);
}
function dlgConfirm(t, s) {
  const a = ui.dlgConfirm, k = sim.canOperate(t, a);
  let impact = '';
  if (!t.startsWith('U')) {
    const c = TOPO.station.cells.find(x => x.id === t);
    if (a === 'cb_open') impact = c.role === 'incomer' ? `The whole site is disconnected (${f(Math.abs(s.poiMW), 1)} MW now).` : `Feeder ${c.feeder} (BESS#${TOPO.feeders[c.feeder].units.join(', #')}) is de-energised; ${f(Math.abs(s.feederMW[c.feeder] ?? 0), 1)} MW now. The dispatcher moves the setpoint to the remaining PCS.`;
  } else if (a === 'h2_open') impact = `BESS#${t.slice(1)} is separated; its PCS stop. The feeder stays in service through H01/H03.`;
  const verb = { cb_open: 'OPEN the breaker', cb_close: 'CLOSE the breaker', es_close: 'CLOSE the earthing switch', es_open: 'OPEN the earthing switch', h2_open: 'OPEN H02', h2_close: 'CLOSE H02' }[a];
  return `<div class="confirm"><b>${t.startsWith('U') ? 'BESS#' + t.slice(1) : t}: ${verb}?</b>${impact ? `<p>${impact}</p>` : ''}${k.motor === false ? `<p class="manualnote">${icon('hand', { size: 16 })}No motor operator. Operate it locally on site, then press “Confirm position”.</p>` : ''}
    <div class="row"><button type="button" class="btn btn-primary" data-dok="1">${k.motor === false ? 'Confirm position' : 'Execute'}</button><button type="button" class="btn" data-dno="1">Cancel</button></div></div>`;
}

/* ════════ events ════════ */
function go(where) {
  if (where === 'home' || where === 'new') { ui.page = where; }
  else { ui.page = 'project'; ui.view = where; }
  try { history.replaceState(null, '', '#' + (ui.page === 'project' ? `${ui.view}/${A.pi}/${A.k}` : ui.page)); } catch {}
  render();
}
/** Sorgu — tünel butonlarını açık konsol durumuna göre senkronlar. */
function syncTunnelButtons() {
  document.querySelectorAll('[data-tunnel]').forEach((btn) => {
    btn.disabled = !!ui.tunOpen;
    btn.title = ui.tunOpen ? 'Console open — close it first (one container at a time)' : 'Open this container EMS console through the tunnel';
  });
}

/** Komut — tam ekran tünel konsolunu kapatır (iframe unload → polling durur). */
function closeTunnel() {
  const overlay = $('tunOverlay');
  if (!overlay || overlay.hidden) return;
  setHTML($('tunBody'), '');
  overlay.hidden = true;
  document.body.classList.remove('tun-open');
  ui.tunOpen = null;
  syncTunnelButtons();
  render();
}

/** Komut — BESS#n konteynerinin EMS konsolunu tünelden TAM EKRAN açar. */
function openTunnel(n) {
  if (!n) return;
  if (ui.tunOpen) {
    const t = $('roToast') ?? Object.assign(document.body.appendChild(document.createElement('div')), { id: 'roToast', className: 'ro-toast' });
    t.textContent = 'One container console at a time — close the open console first.';
    t.classList.add('on');
    clearTimeout(t._t);
    t._t = setTimeout(() => t.classList.remove('on'), 2200);
    return;
  }
  const peer = `container-${n}`;
  ui.tunOpen = peer;
  const overlay = $('tunOverlay');
  $('tunTitle').textContent = `BESS#${n} · ${peer} — container console (tunnel)`;
  $('tunBody').classList.remove('tun-msg');
  setHTML($('tunBody'), '<div class="tun-msg"><span class="tun-spin"></span><p class="dsub">Opening the container console through the tunnel…</p></div>');
  overlay.hidden = false;
  document.body.classList.add('tun-open');
  syncTunnelButtons();
  $('tunCloseBtn')?.focus();

  const showError = (msg) => {
    if (!ui.tunOpen) return;
    setHTML($('tunBody'), `<div class="tun-msg"><p class="dsub">Tunnel session failed (${esc(msg)}).</p><div><button type="button" class="btn" data-tun-retry="${n}">Retry</button> <button type="button" class="btn" data-tun-cancel="1">Close</button></div></div>`);
  };

  // Hub oturumu cookie'si Path=/peers → iframe /peers/<cid>/... açar; oturum
  // site web-service üzerinden açılır (consumer token tarayıcıya sızmaz).
  const token = localStorage.getItem('gdpms.accessToken');
  fetch(`/api/hub/${peer}/session`, {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
    .then((res) => {
      if (!res.ok) throw new Error(`${res.status}`);
      return res.json();
    })
    .then((data) => {
      if (ui.tunOpen !== peer) return;   // bu arada kapatıldı
      setHTML($('tunBody'), `<iframe class="tunframe" title="BESS#${n} container console" src="${data.redirectUrl}" loading="eager"></iframe>`);
    })
    .catch((err) => showError(String(err?.message ?? err)));
}

async function onActivate(e) {
  const T = e.target;
  if (T.closest('[data-signout]')) { signOut(); return; }
  if (T.closest(OPERATE_SEL) && !can('operate')) { flashRO(T.closest(OPERATE_SEL)); return; }
  if (gate.handle(T)) return;
  if (ui.view === 'hist' && T.closest('#vHist') && hist.click(T)) { render(); return; }
  const tun = T.closest('[data-tunnel]');
  if (tun) { if (!can('develop')) return; openTunnel(String(tun.dataset.tunnel ?? '').replace(/\D+/g, '')); return; }
  if (T.closest('#tunCloseBtn')) { closeTunnel(); return; }
  if (T.closest('[data-tun-cancel]')) { closeTunnel(); return; }
  const retry = T.closest('[data-tun-retry]');
  if (retry) { const n = retry.dataset.tunRetry; closeTunnel(); openTunnel(n); return; }
  if (T.closest('#usrBtn')) { setHTML($('usrBody'), usersAdminHtml()); $('usrDlg').showModal(); return; }
  if (T.closest('#usrClose')) { $('usrDlg').close(); return; }
  const ua = T.closest('[data-uadd]'); if (ua && can('users')) { const n = ($('uNew').value || '').trim().toLowerCase(); ui.uMsg = !n ? 'Enter a user name.' : USERS.some(u => u.name === n) ? `${n} already exists.` : ''; if (n && !ui.uMsg) { USERS.push({ name: n, role: $('uNewRole').value }); ui.uMsg = `${n} added.`; } saveUsers(); render(); return; }
  const ud = T.closest('[data-udel]'); if (ud && can('users')) { const u = USERS[+ud.dataset.udel]; if (u && u.name !== USER.name) { USERS.splice(+ud.dataset.udel, 1); ui.uMsg = `${u.name} removed.`; saveUsers(); } render(); return; }
  const g = T.closest('[data-go]'); if (g) return go(g.dataset.go);
  const pj = T.closest('[data-proj]'); if (pj) { activate(+pj.dataset.proj, 0); go('plant'); return; }
  const gf = T.closest('[data-gofault]'); if (gf) { const [k, id] = gf.dataset.gofault.split(':'); activate(A.pi, +k); ui.fsel = id; ui.ff = 'active'; go('faults'); return; }
  const ms = T.closest('[data-maintsel]'); if (ms) { if (ms.dataset.st != null) activate(A.pi, +ms.dataset.st); ui.form.unit = +ms.dataset.maintsel; ui.op = 'FL-11'; formFor = null; go('ops'); return; }
  const stb = T.closest('[data-st]'); if (stb) { ui.srcSt = null; activate(A.pi, +stb.dataset.st); go(ui.view === 'plant' ? 'site' : ui.view); return; }
  const ssb = T.closest('[data-srcst]'); if (ssb) { ui.srcSt = ssb.dataset.srcst; go('plant'); try { $('vSrc').scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch {} return; }
  const pm = T.closest('[data-pmode]'); if (pm && !pm.disabled) { A.plant.setControl({ mode: pm.dataset.pmode }); render(); return; }
  const srt = T.closest('[data-srctype]'); if (srt) { ui.srcType = srt.dataset.srctype; render(); return; }
  if (T.closest('#srcApply')) { const ty = ui.srcType ?? A.plant.P.source.type, cap = +String($('srcCap')?.value ?? 0).replace(',', '.') || 0; if (ty !== 'none' && !(cap > 0)) { ui.srcMsg = 'Enter the capacity.'; } else { A.plant.setSource(ty, cap); ui.srcMsg = 'Main source assigned.'; } ui.srcType = null; buildMimic(); render(); return; }
  const dn = T.closest('[data-dnav]'); if (dn) return openDevice(dn.dataset.dnav);
  const pkc = T.closest('[data-pack]'); if (pkc) { devices.setPack(+pkc.dataset.pack); render(); return; }
  const rkc = T.closest('[data-rack]'); if (rkc) { const [bk, r] = rkc.dataset.rack.split(':'); devices.setRack(bk, +r); render(); return; }
  if (T.closest('[data-rackclose]')) { devices.setRack(null); render(); return; }
  const mkd = T.closest('[data-mkday]'); if (mkd && !mkd.disabled) { market.state.day = mkd.dataset.mkday; render(); return; }
  const amb = T.closest('[data-amb]'); if (amb) { sim.setParams({ ambMode: amb.dataset.amb }); render(); return; }
  const ge = T.closest('[data-genexp]'); if (ge) { sim.setParams({ genExp: +ge.dataset.genexp }); render(); return; }
  const tb = T.closest('[data-thbank]'); if (tb) { devices.setThBank(tb.dataset.thbank); render(); return; }
  const hv = T.closest('[data-hvac]'); if (hv && !hv.disabled) { const [n, i, on] = hv.dataset.hvac.split(':').map(Number); sim.command({ type: 'hvac', unit: n, idx: i, on: !!on }); render(); return; }
  const lf = T.closest('[data-lf]'); if (lf) { ui.lf = lf.dataset.lf; document.querySelectorAll('[data-lf]').forEach(b => b.setAttribute('aria-pressed', b === lf)); render(); return; }
  const v = T.closest('[data-view]'); if (v) return go(v.dataset.view);
  const sp = T.closest('[data-speed]'); if (sp) { plants.forEach(p => p.setSpeed(+sp.dataset.speed)); document.querySelectorAll('[data-speed]').forEach(b => b.setAttribute('aria-pressed', b === sp)); return; }
  const th = T.closest('[data-theme-set]'); if (th) return applyTheme(th.dataset.themeSet);
  const rg = T.closest('[data-regt]'); if (rg) { applyReg(rg.dataset.regt === 'tip' ? { tip: !ui.regTip, inline: ui.regInline } : { tip: ui.regTip, inline: !ui.regInline }); render(); return; }
  const ov = T.closest('[data-ov]'); if (ov) { ui.overlay = ov.dataset.ov; mimic.setOverlay(ui.overlay); document.querySelectorAll('[data-ov]').forEach(b => b.setAttribute('aria-pressed', b === ov)); renderLegend(); return; }
  const ssl = T.closest('[data-sitesel]'); if (ssl) { ui.siteSel = ssl.dataset.sitesel; go('site'); return; }
  const dl = T.closest('[data-dlg]'); if (dl) { if (dl.disabled) return; return openDlg(dl.dataset.dlg); }
  const qa = T.closest('[data-qa]'); if (qa) { ui.form.unit = +qa.dataset.n; ui.op = qa.dataset.qa === 'estop' ? 'FL-05' : 'FL-11'; formFor = null; go('ops'); return; }
  const op = T.closest('[data-op]'); if (op) { ui.op = op.dataset.op; renderMList(); render(); return; }
  const SETS = { scope: ui.form.scope, standby: ui.form.standby, es: ui.form.es, adv: ui.form.adv };
  const sts = T.closest('[data-start]'); if (sts) { ui.form.start = sts.dataset.start; formFor = null; render(); return; }
  const rqb = T.closest('[data-rq]'); if (rqb) { ui.form.rq = rqb.dataset.rq; formFor = null; render(); return; }
  const qsb = T.closest('[data-qside]'); if (qsb) { ui.form.qSide = qsb.dataset.qside; formFor = null; render(); return; }
  const prb = T.closest('[data-prio]'); if (prb) { ui.form.prio = +prb.dataset.prio; formFor = null; render(); return; }
  const stm = T.closest('[data-stopm]'); if (stm) { ui.form.stop = stm.dataset.stopm; formFor = null; render(); return; }
  const uns = T.closest('[data-unsched]'); if (uns) { A.plant.stations.forEach(st => st.sim.command({ type: 'unschedule', id: uns.dataset.unsched })); render(); return; }
  const esb = T.closest('[data-estop]'); if (esb) { openEstop(); return; }
  const ak = T.closest('[data-ack]'); if (ak) { const st = ak.dataset.ackst != null ? A.plant.stations[+ak.dataset.ackst] : A.st; st.sim.ackFault(ak.dataset.ack); render(); return; }
  const gfa = T.closest('[data-openfault]'); if (gfa) { const gf = gfa; if (+gf.dataset.ackst !== A.k) activate(A.pi, +gf.dataset.ackst); ui.ff = 'active'; document.querySelectorAll('[data-ff]').forEach(b => b.setAttribute('aria-pressed', b.dataset.ff === 'active')); ui.fsel = gf.dataset.openfault; go('faults'); return; }
  if (T.closest('#logCsv')) { exportLogCsv(); return; }
  if (T.closest('#flCsv')) { const st = sim.getState(); exportFaultCsv(faultLogRows(st), `fault-log-${dmy(st.t).split('.').reverse().join('-')}.csv`); return; }
  const fhc = T.closest('[data-fhcsv]'); if (fhc) { const st = sim.getState(), x = st.faults.find(y => y.id === fhc.dataset.fhcsv); if (x) exportFaultCsv((x.history ?? []).map(e => ({ ...e, id: x.id, unit: x.unit, title: x.title })), `${x.id}-history.csv`); return; }
  if (T.closest('#esClose')) { $('esDlg').close(); return; }
  if (T.closest('[data-esall]')) { ui.form.es = new Set(esTargets()); ui.form.esConfirm = false; renderEstop(); return; }
  if (T.closest('[data-esnone]')) { ui.form.es.clear(); ui.form.esConfirm = false; renderEstop(); return; }
  if (T.closest('[data-esgo]')) { ui.form.esConfirm = true; renderEstop(); return; }
  if (T.closest('[data-esno]')) { ui.form.esConfirm = false; renderEstop(); return; }
  if (T.closest('[data-esyes]')) { runEstop(); return; }
  const ch = T.closest('[data-chip]'); if (ch && !ch.disabled) { const set = SETS[ch.dataset.chip] ?? ui.form.standby; const n = +ch.dataset.n; set.has(n) ? set.delete(n) : set.add(n); ui.form.confirm = false; render(); return; }
  const brs = T.closest('[data-brsel]'); if (brs && !brs.disabled) { const set = SETS[brs.dataset.brsel] ?? ui.form.standby, ns = brs.dataset.ns ? brs.dataset.ns.split(',').map(Number) : []; const full = ns.length && ns.every(n => set.has(n)); ns.forEach(n => (full ? set.delete(n) : set.add(n))); ui.form.confirm = false; render(); return; }
  const all = T.closest('[data-all]'); if (all) { ui.form.scope = new Set(A.plant.stations.flatMap(st => st.sim.eligibleGroups())); ui.form.confirm = false; render(); return; }
  const none = T.closest('[data-none]'); if (none) { (none.dataset.none === 'scope' ? ui.form.scope : none.dataset.none === 'adv' ? ui.form.adv : ui.form.standby).clear(); render(); return; }
  if (T.closest('[data-advall]')) { ui.form.adv = new Set(A.plant.stations.flatMap(st => st.sim.getState().units.filter(u => u.mode === 'normal').map(u => u.n))); render(); return; }
  const gm = T.closest('[data-gomk]'); if (gm) { ui.opTab = 'market'; ui.op = gm.dataset.gomk; ui.form.msg = ''; renderMList(); render(); return; }
  if (T.closest('[data-gochg]')) { ui.opTab = 'chgdis'; ui.op = 'FL-02'; ui.form.msg = ''; renderMList(); render(); return; }
  const rad = T.closest('[data-ruleadd]'); if (rad && !rad.disabled) { const sig = rad.dataset.ruleadd; A.plant.setControl({ rules: [...A.plant.control.rules, { id: 'r' + Date.now().toString(36), on: false, sig, op: '>', val: SIG_DEF[sig], act: 'dis', mw: 10 }] }); formFor = null; render(); return; }
  const rdl = T.closest('[data-ruledel]'); if (rdl && !rdl.disabled) { A.plant.setControl({ rules: A.plant.control.rules.filter(r => r.id !== rdl.dataset.ruledel) }); formFor = null; render(); return; }
  const otb = T.closest('[data-optab]'); if (otb) { ui.opTab = otb.dataset.optab; const ids = OP_TABS.find(t => t.id === ui.opTab).ids; if (!ids.includes(ui.op)) ui.op = ids[0]; ui.form.msg = ''; renderMList(); render(); return; }
  const mkm = T.closest('[data-mkmode]'); if (mkm && !mkm.disabled) { const md = mkm.dataset.mkmode; if (md !== 'manual') A.plant.stations.forEach(st => { if (st.sim.getState().prog?.type !== 'plant') st.sim.command({ type: 'end' }); }); A.plant.setControl({ mode: md }); ui.form.msg = md === 'manual' ? 'Plant controller back in Manual – groups follow Charge / Discharge.' : `${md === 'arb' ? 'Arbitrage' : 'Peak shaving'} active – the plant controller sends one setpoint per MV station.`; formFor = null; renderMList(); render(); return; }
  const avk = T.closest('[data-advk]'); if (avk) { const [fn, k, v] = avk.dataset.advk.split('|'); ui.form.advV[fn][k] = v; formFor = null; render(); return; }
  const ar = T.closest('[data-advrun]'); if (ar && !ar.disabled) {
    const m = MANEUVERS.find(x => x.id === ar.dataset.advrun), v = advVals(m), n = [...ui.form.adv];
    if (!n.length) { ui.form.msg = 'Select at least one group.'; render(); return; }
    const by = new Map(); n.forEach(u => { const k = stationOf(u); by.set(k, [...(by.get(k) ?? []), u]); });
    const res = [...by.entries()].map(([k, list]) => A.plant.stations[k].sim.command({ type: 'pcsParam', fn: m.fn, label: m.title, scope: list, writes: m.writes(v), params: v, on: v.on == null ? true : v.on === '1' }));
    const bad = res.filter(r => !r.ok); ui.form.msg = bad.length ? bad.map(r => r.reason).join(' · ') : `${m.title}: parameters written to ${n.length} group${n.length === 1 ? '' : 's'} (${n.length * 2} PCS).`; render(); return; }
  const dir = T.closest('[data-dir]'); if (dir) { ui.form.dir = dir.dataset.dir; document.querySelectorAll('[data-dir]').forEach(b => b.setAttribute('aria-pressed', b === dir)); const t = $('fTgt'); if (t) t.placeholder = ui.form.dir === 'chg' ? L.socMax : L.socMin; render(); return; }
  const cw = T.closest('[data-calwhen]'); if (cw) { ui.form.calWhen = cw.dataset.calwhen; document.querySelectorAll('[data-calwhen]').forEach(b => b.setAttribute('aria-pressed', b === cw)); render(); return; }
  const run = T.closest('[data-run]'); if (run) { ui.form.confirm = run.dataset.run; ui.form.msg = ''; render(); return; }
  const fa = T.closest('#fConfirm [data-act]'); if (fa) { if (fa.dataset.act === 'yes') runCmd(ui.form.confirm); else { ui.form.confirm = false; render(); } return; }
  if (T.closest('#progStop')) { A.plant.stations.forEach(st => st.sim.command({ type: 'end' })); render(); return; }
  const cf = T.closest('[data-confirm]'); if (cf) { sim.confirmManual(+cf.dataset.confirm); render(); return; }
  const fs = T.closest('[data-fsel]'); if (fs) { if (ui.fsel !== fs.dataset.fsel) { ui.fNote = ''; ui.fTech = ''; ui.fAt = null; ui.fPhotos = []; } ui.fsel = fs.dataset.fsel; ui.fConfirm = null; ui.fResMsg = ''; render(); return; }
  const ff = T.closest('[data-ff]'); if (ff) { ui.ff = ff.dataset.ff; document.querySelectorAll('[data-ff]').forEach(b => b.setAttribute('aria-pressed', b === ff)); ui.fsel = null; render(); return; }
  const rs = T.closest('[data-resolve]'); if (rs) { ui.fConfirm = rs.dataset.resolve; render(); return; }
  const fd = T.closest('#fDetail [data-act]'); if (fd) {
    if (fd.dataset.act === 'yes') {
      const st = sim.getState(), fx = st.faults.find(y => y.id === ui.fConfirm), at = fromLocalDT(ui.fAt ?? toLocalDT(st.t)), tech = (ui.fTech ?? '').trim();
      const bad = !tech ? 'Enter the name of the service technician.' : at == null ? 'Enter the time the fault was fixed.' : fx && at < fx.t - 60 ? 'The fix time is before the fault was raised.' : at > st.t + 60 ? 'The fix time is in the future.' : '';
      if (bad) ui.fResMsg = bad;
      else { const r = sim.resolveFault(ui.fConfirm, ui.fNote, { tech, fixedAt: Math.min(at, st.t), photos: ui.fPhotos ?? [] }); ui.fResMsg = r.ok ? 'Resolved. Recovery started.' : r.reason; if (r.ok) { ui.fNote = ''; ui.fTech = ''; ui.fAt = null; ui.fPhotos = []; } }
    }
    ui.fConfirm = null; render(); return; }
  const phd = T.closest('[data-fphdel]'); if (phd) { ui.fPhotos.splice(+phd.dataset.fphdel, 1); render(); return; }
  const phv = T.closest('[data-fph]'); if (phv) { ui.fph = ui.fph === phv.dataset.fph ? null : phv.dataset.fph; render(); return; }
  const at = T.closest('[data-at]'); if (at) { ui.at = at.dataset.at; render(); return; }
  const md = T.closest('[data-mapdev]'); if (md) { ui.mapDev = md.dataset.mapdev; render(); return; }
  if (T.closest('#mapCopy')) { const txt = mappingJSON(); const btn = $('mapCopy'); navigator.clipboard?.writeText(txt).then(() => (btn.textContent = 'Copied'), () => { btn.textContent = 'Copy failed – see console'; console.log(txt); }); return; }
  if (T.closest('#mapReset')) { ui.mapping = Object.fromEntries(DEFAULT_MAPPING.map(m => [m.key, m.register])); store.set('mapping', {}); render(); return; }
  const da = T.closest('[data-dact]'); if (da && !da.disabled) { ui.dlgConfirm = da.dataset.dact; ui.dlgMsg = ''; render(); return; }
  if (T.closest('[data-dok]')) { const r = await sim.operate(ui.dlg, ui.dlgConfirm); ui.dlgMsg = r.ok ? (r.manual ? 'Position confirmed.' : 'Command executed.') : r.reason; ui.dlgConfirm = null; render(); return; }
  if (T.closest('[data-dno]')) { ui.dlgConfirm = null; render(); return; }
  const hvo = T.closest('[data-hvop],[data-hvmode],[data-hvset]'); if (hvo && !hvo.disabled && ui.dlg?.startsWith('H')) {
    const [n, i] = ui.dlg.slice(1).split(':').map(Number);
    const r = hvo.dataset.hvop != null ? sim.command({ type: 'hvac', unit: n, idx: i, on: hvo.dataset.hvop === '1' })
      : hvo.dataset.hvmode ? sim.command({ type: 'hvacMode', unit: n, idx: i, mode: hvo.dataset.hvmode })
      : sim.command({ type: 'hvacSet', unit: n, coolSet: +($('dhCool')?.value), heatSet: +($('dhHeat')?.value) });
    ui.dlgMsg = r?.ok ? 'Command executed.' : r?.reason ?? 'Refused'; if (hvo.dataset.hvset != null && r?.ok) { ui.dhCool = ui.dhHeat = null; }
    render(); return; }
  const eo = T.closest('[data-eop]'); if (eo && !eo.disabled) { ui.dlgConfirm = eo.dataset.eop; ui.dlgMsg = ''; render(); return; }
  if (T.closest('[data-esep]')) { ui.eSep = T.closest('[data-esep]').checked; ui.dlgConfirm = null; ui.dlgMsg = ''; render(); return; }
  const er = T.closest('[data-erack]'); if (er) { const [bk, no] = er.dataset.erack.split(':'), set = (ui.eRacks[bk] ??= new Set()); set.has(+no) ? set.delete(+no) : set.add(+no); render(); return; }
  if (T.closest('[data-eok]')) { const n = +ui.dlg.slice(1), [kind, bank, cl] = ui.dlgConfirm.split(':'), close = cl === '1';
    const banks = bank === '*' ? ['A', 'B'] : [bank], run = bk => kind === 'dcb' ? sim.command({ type: 'dcb', unit: n, bank: bk, close }) : sim.command({ type: 'contactor', unit: n, bank: bk, close, racks: close && bank !== '*' ? [...(ui.eRacks?.[bk] ?? [])] : undefined });
    const res = banks.map(bk => [bk, run(bk)]);
    ui.dlgMsg = res.every(([, r]) => r.ok) ? 'Command executed.' : res.map(([bk, r]) => `${kind === 'dcb' ? 'CB-' + (bk === 'A' ? 1 : 2) : 'BSC-' + n + bk}: ${r.ok ? 'done' : r.reason}`).join(' · '); ui.dlgConfirm = null; render(); return; }
  if (T.closest('#dlgClose')) { $('dlg').close(); return; }
}
// Lists re-render every scan; pointerup resolves against the element under the pointer at release, so clicks survive a re-render.
document.addEventListener('pointerup', e => { if (e.button === 0 && e.pointerType !== 'touch') onActivate(e); });
document.addEventListener('click', e => { if (e.detail === 0 || e.pointerType === 'touch' || e.sourceCapabilities?.firesTouchEvents) onActivate(e); });
$('dlg').addEventListener('close', () => { ui.dlg = null; });
// log a parameter change once, when the field is committed
document.addEventListener('change', e => {   // Event & Fault › photos of the event: scaled to ≤ 1280 px JPEG, kept with the fault record
  if (e.target.id !== 'fPhotos') return;
  const files = [...e.target.files].filter(f => f.type.startsWith('image/')).slice(0, 12); e.target.value = '';
  files.forEach(file => { const rd = new FileReader(); rd.onload = () => { const im = new Image(); im.onload = () => { const k = Math.min(1, 1280 / Math.max(im.width, im.height)), c = document.createElement('canvas'); c.width = Math.round(im.width * k); c.height = Math.round(im.height * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); (ui.fPhotos ??= []).push({ name: file.name, url: c.toDataURL('image/jpeg', 0.82) }); render(); }; im.src = rd.result; }; rd.readAsDataURL(file); });
});
document.addEventListener('change', e => {
  if (e.target.closest?.('#vHist') && hist.change(e.target)) { render(); return; }
  const sc = e.target.closest?.('[data-scen]'); if (sc) { const md = sc.checked ? sc.dataset.scen : 'manual'; if (md !== 'manual') A.plant.stations.forEach(st => { if (st.sim.getState().prog?.type !== 'plant') st.sim.command({ type: 'end' }); }); A.plant.setControl({ mode: md }); formFor = null; renderMList(); render(); return; }
  const ru = e.target.closest?.('[data-rule]'); if (ru) { const [id, k] = ru.dataset.rule.split('|'); const rules = A.plant.control.rules.map(r => r.id !== id ? r : { ...r, [k]: k === 'on' ? ru.checked : k === 'val' || k === 'mw' ? parseFloat(String(ru.value).replace(',', '.')) || 0 : ru.value }); A.plant.setControl({ rules }); if (k === 'sig') formFor = null; render(); return; }
  const sm = { scMax: A.plant.control.mode === 'arb' ? 'arbMW' : 'disMaxMW', scSmax: 'arbSocMax' }[e.target.id]; if (sm) { const v = parseFloat(String(e.target.value).replace(',', '.')); if (Number.isFinite(v)) A.plant.setControl({ [sm]: v }); formFor = null; render(); return; }
  const mk = { mkN: 'arbN', mkP: 'arbMW', mkSmax: 'arbSocMax' }[e.target.id]; if (mk) { const v = parseFloat(String(e.target.value).replace(',', '.')); if (Number.isFinite(v)) A.plant.setControl({ [mk]: v }); render(); return; }
  const ai = e.target.closest?.('[data-advin]'); if (ai) { const [fn, k] = ai.dataset.advin.split('|'); const v = parseFloat(String(ai.value).replace(',', '.')); if (Number.isFinite(v)) ui.form.advV[fn][k] = v; formFor = null; render(); return; }
});
document.addEventListener('change', e => { const pc = { pcPeak: 'peakMW', pcDis: 'disMaxMW', pcRes: 'reserveSoc' }[e.target.id]; if (pc) { const v = parseFloat(String(e.target.value).replace(',', '.')); if (!Number.isNaN(v)) A.plant.setControl({ [pc]: v }); render(); return; }
  const k = { parRest: 'restH', parAmb: 'ambC', parAmbR: 'ambC', parSwing: 'ambSwing', parQgen: 'qGenMaxKW', parCool: 'coolKW' }[e.target.id]; if (k) sim.setParams({ [k]: +String(e.target.value).replace(',', '.') }); });
document.addEventListener('change', e => {
  const id = e.target.id;
  const ur = e.target.closest?.('[data-urole]'); if (ur && can('users')) { const u = USERS[+ur.dataset.urole]; if (u && u.name !== USER.name) { u.role = ur.value; ui.uMsg = `${u.name} is now ${u.role}.`; saveUsers(); } render(); return; }
  if (id === 'fGroup') { ui.fg = e.target.value; ui.fsel = null; render(); return; }
  if (id === 'fSev') { ui.fsv = e.target.value; ui.fsel = null; render(); return; }
});
document.addEventListener('input', e => { if (e.target.id === 'logQ') { ui.logQ = e.target.value; render(); return; } if (e.target.id === 'flQ') { ui.flq = e.target.value; render(); return; } });
document.addEventListener('input', e => {
  const T = e.target, F = ui.form;
  const num = v => parseFloat(String(v).replace(',', '.'));
  if (T.id === 'fSp' || T.id === 'fSpR') { const v = num(T.value); if (!Number.isNaN(v)) { F.sp = Math.max(0, Math.min(maxSp(), v)); (T.id === 'fSp' ? $('fSpR') : $('fSp')).value = F.sp; F.confirm = false; } }
  if (T.id === 'fTgt') { F.target = T.value === '' ? '' : Math.max(L.socMin, Math.min(L.socMax, num(T.value))); F.confirm = false; }
  if (T.id === 'fCalT') F.calTime = T.value;
  if (T.id === 'fStT') { F.stT = T.value; F.confirm = false; }
  if (T.id === 'fQ') { const v = num(T.value); if (!Number.isNaN(v)) F.qMvar = Math.abs(v); F.confirm = false; }
  if (T.id === 'fPf') { const v = num(T.value); if (!Number.isNaN(v)) F.pf = Math.max(0.8, Math.min(1, v)); F.confirm = false; }
  if (T.id === 'fPfSide') { F.pfSide = T.value; F.confirm = false; }
  if (T.id === 'fRamp') { F.ramp = T.value === '' ? '' : Math.max(1, Math.min(100, Math.round(num(T.value)))); F.confirm = false; }
  if (T.id === 'fEndT') { F.endT = T.value; F.confirm = false; }
  if (T.id === 'fStDay') { F.stDay = +T.value; F.confirm = false; }
  if (T.id === 'fEndDay') { F.endDay = +T.value; F.confirm = false; }
  if (T.id === 'fMwh') { const v = num(T.value); if (!Number.isNaN(v)) F.mwh = Math.max(0, v); F.confirm = false; }
  if (T.id === 'fUnit') F.unit = +T.value;
  if (T.dataset.cal) { const n = +T.dataset.cal; T.checked ? F.cal.add(n) : F.cal.delete(n); }
  if (T.dataset.map) { ui.mapping[T.dataset.map] = T.value; const diff = Object.fromEntries(Object.entries(ui.mapping).filter(([k, v]) => DEFAULT_MAPPING.find(m => m.key === k)?.register !== v)); store.set('mapping', diff); }
  if (T.id === 'pvU') ui.prevUnit = +T.value;
  if (T.id === 'pvB') ui.prevBank = T.value;
  if (T.dataset.dev) { ui.devices[+T.dataset.dev][T.dataset.k] = T.dataset.k === 'ip' ? T.value : +T.value || 0; store.set(devKey(), ui.devices); }
  if (T.id === 'catQ') ui.catQ = T.value;
  if (T.id === 'mkR') { const v = num(T.value); if (!Number.isNaN(v)) market.state.reserve = Math.max(0, Math.min(A.plant.P.connMW, v)); }
  if (T.id === 'srcCap') { ui.srcCapDraft = T.value; return; }
  const par = { parRest: ['restH', v => (num(v) >= 0.25 ? num(v) : NaN)], parAmb: ['ambC', v => num(v)], parAmbR: ['ambC', v => num(v)], parSwing: ['ambSwing', v => num(v)], parQgen: ['qGenMaxKW', v => num(v)], parCool: ['coolKW', v => num(v)] }[T.id];
  if (par) { const v = par[1](T.value); if (!Number.isNaN(v)) { sim.setParams({ [par[0]]: v }, { log: false }); if (T.id === 'parAmb') $('parAmbR').value = v; if (T.id === 'parAmbR') $('parAmb').value = v; } return; }
  if (T.id === 'parSolar') { sim.setParams({ solar: T.checked }); return; }
  if (T.id === 'parRestOn') { A.plant.stations.forEach(st => st.sim.setParams({ restOn: T.checked })); formFor = null; render(); return; }
  if (T.id === 'fNote') { ui.fNote = T.value; return; }
  if (T.id === 'fTech') { ui.fTech = T.value; return; }
  if (T.id === 'fAt') { ui.fAt = T.value; return; }
  render();
});

/* ════════ legend + main render ════════ */
function renderLegend() {
  const ramp = { soc: ['SOC', '0 %', '100 %'], soh: ['SOH', '90 %', '100 %'] }[ui.overlay];
  let h = '';
  if (ramp) h += `<span class="ramp"><b>${ramp[0]}</b> <span class="num">${ramp[1]}</span><i class="r-seq"></i><span class="num">${ramp[2]}</span></span>`;
  if (ui.overlay === 'temp') h += `<span class="ramp"><b>Temperature</b> <span class="num">&lt;${L.tempMin} °C</span><i class="r-div"></i><span class="num">&gt;${L.tempMax} °C</span></span>`;
  $('legend').innerHTML = h + $('legendTpl').innerHTML;
}
function render() {
  if (ui.page === 'home') { const s0 = plants[0].stations[0].sim.getState(); renderTop({ clock: s0.clock, t: s0.t }); document.body.classList.remove('compact'); $('vHome').hidden = false; $('vNew').hidden = true; $('vProject').hidden = true; return home.render(); }
  const s = sim.getState(), ps = A.plant.getState();
  renderTop(s);
  $('vHome').hidden = ui.page !== 'home'; $('vNew').hidden = ui.page !== 'new'; $('vProject').hidden = ui.page !== 'project';
  if (ui.page !== 'project') return;
  ['site', 'devices', 'ops', 'grid', 'faults', 'hist'].forEach(v => ($('v' + v.charAt(0).toUpperCase() + v.slice(1)).hidden = ui.view !== v));
  $('plantCard').hidden = ui.view !== 'plant';
  $('trends').hidden = ui.view !== 'site';
  $('logCard').hidden = ui.view !== 'site';
  $('readyCard').hidden = ui.view !== 'ops'; $('opTabs').hidden = ui.view !== 'ops';
  renderPinfo(s, ps); renderStBar(s, ps); kpis(s); renderTopStat(s);
  const srcOn = ui.view === 'plant' && ui.srcSt && ps.layout.src.stations.some(x => x.key === ui.srcSt);
  if (!srcOn && ui.view === 'plant') ui.srcSt = null;
  $('vSite').hidden = ui.view !== 'site'; $('vSrc').hidden = !srcOn;
  if (ui.view === 'site') renderStNav(ps);
  if (ui.view === 'plant') plantView.render(ps, A.k, A.st.topo);
  if (srcOn) { setHTML($('srcTitle'), `${esc(ps.layout.src.stations.find(x => x.key === ui.srcSt).name)}<small>single line · where the energy comes from · current, voltage, power</small>`); plantView.renderSrc(ps, ui.srcSt); }
  if (ui.view === 'site') { mimic.update(s); renderDetail(s); renderLog(s, ps); }
  if (ui.view === 'devices') devices.render(s);
  if (ui.view === 'ops') { if (!$('mList')._h) renderMList(); updateForm(s); renderProg(s); renderSeqs(s); renderStation(s); }
  if (ui.view === 'ops') renderReady(s);
  if (ui.view === 'grid') market.renderGrid(s, ps);
  if (ui.view === 'faults') renderFaults(s);
  if (ui.view === 'hist') hist.render(s);
  if (ui.dlg && $('dlg').open) renderDlg(s);
  if ($('esDlg').open) renderEstop();
  if (!$('trends').hidden) { const t0 = Math.max(s.t - 4 * 3600, s.hist[0]?.t ?? s.t - 3600), data = { samples: s.hist, phases: s.phases, t0, t1: Math.max(s.t, t0 + 600) }; charts.soc.render(data); charts.pow.render(data); charts.temp.render(data); }
  syncTunnelButtons();   // yeniden çizilen BESS kartları açık konsol durumunu yansıtsın
}

const VIEWS = ['plant', 'site', 'ops', 'grid', 'devices', 'faults', 'hist'];
function fromHash() {
  const [h0, pi, k] = location.hash.slice(1).split('/');
  if (VIEWS.includes(h0) || h0 === 'market') { ui.page = 'project'; ui.view = h0 === 'market' ? 'grid' : h0; if (pi != null && pi !== '') activate(+pi, +(k ?? 0)); }
  else if (h0 === 'new' || h0 === 'home') ui.page = h0;
}
{ const sv = store.get('active', null); activate(sv?.pi ?? 0, sv?.k ?? 0); }
fromHash();
window.addEventListener('hashchange', () => { fromHash(); render(); });
applyReg(store.get('regsrc', { tip: false, inline: false }));
renderLegend(); render();
let last = performance.now();
setInterval(() => { const now = performance.now(), dt = Math.min(2, (now - last) / 1000); plants.forEach(p => p.advance(dt)); last = now; render(); annotateSvgs(); }, 500);

/* sticky header: show the compact status line once the KPI row has scrolled out of view */
(() => { const k = $('kpis'); if (!k || !('IntersectionObserver' in window)) return;
  new IntersectionObserver(([en]) => document.body.classList.toggle('compact', !en.isIntersecting && ui.page === 'project' && !$('vProject').hidden && en.boundingClientRect.top < 0), { threshold: 0 }).observe(k); })();

/* ════════ sign-in ════════ */
function flashRO(el) { el?.classList.add('ro-shake'); setTimeout(() => el?.classList.remove('ro-shake'), 500); const t = $('roToast') ?? Object.assign(document.body.appendChild(document.createElement('div')), { id: 'roToast', className: 'ro-toast' }); t.textContent = `${USER.role}: read-only – this account cannot send commands`; t.classList.add('on'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('on'), 2200); }
function openLogin(message = '') {
  setHTML($('lgAccounts'), '<p class="dsub">Users and roles come from the backend; sign in with your web-service account.</p>');
  $('lgErr').textContent = message; $('lgUser').value = ''; $('lgPass').value = '';
  if (!$('loginDlg').open) $('loginDlg').showModal(); setTimeout(() => $('lgUser').focus(), 30);
}
async function signIn(name, pass) {
  $('lgErr').textContent = '';
  let u;
  try { u = await backendLogin(String(name || '').trim(), pass ?? ''); }
  catch (err) {
    $('lgErr').textContent = err.code === 'mfa_required'
      ? 'MFA is required for this account (two-step login is not wired yet).'
      : (err.message || 'Sign-in failed.');
    return false;
  }
  USER = { name: u.name, role: u.role };
  plants.forEach(pl => pl.stations.forEach(st => { st.sim.setActor?.(`${USER.name} (${USER.role})`); st.sim.note?.('info', `${USER.name} signed in (${USER.role})`); st.sim.setActor?.(null); }));
  $('loginDlg').close(); render();
  // Market serileri oturum açıldıktan sonra çekilir (401 önlenir).
  primeMarket().catch(() => undefined);
  return true;
}
function signOut() {
  plants.forEach(pl => pl.stations.forEach(st => { st.sim.setActor?.(`${USER.name} (${USER.role})`); st.sim.note?.('info', `${USER.name} signed out`); st.sim.setActor?.(null); }));
  backendLogout().catch(() => undefined);
  USER = { name: '—', role: 'Viewer' }; render(); openLogin();
}
$('loginForm').addEventListener('submit', e => { e.preventDefault(); signIn($('lgUser').value, $('lgPass').value); });
$('loginDlg').addEventListener('cancel', e => e.preventDefault());   // Esc does not skip the sign-in
setUnauthorizedHandler(() => {
  // Token süresi doldu / oturum düştü: ekranı sessizce dondurmak yerine girişi aç.
  USER = { name: '—', role: 'Viewer' };
  if (!$('loginDlg').open) openLogin('Oturum süresi doldu — yeniden giriş yapın.');
  render();
});
document.addEventListener('click', e => { const p = e.target.closest('[data-lgpick]'); if (p) { $('lgUser').value = p.dataset.lgpick; $('lgPass').focus(); } });
(async () => {
  const s = await backendSession().catch(() => null);
  if (s) { USER = { name: s.name, role: s.role }; primeMarket().catch(() => undefined); render(); return; }
  if (!$('loginDlg').open) openLogin();
})();
// EPİAŞ serileri (60 sn TTL) — hazır oldukça market görünümü gerçek günü kullanır.
primeMarket().catch(() => undefined);
setInterval(() => primeMarket().catch(() => undefined), 60_000);

// Canlı modda backend topolojisi geldikçe aktif istasyon görünümünü tazele
// (9 ünite → backend: 2 istasyon × 2 fider × 1 konteyner).
setInterval(() => {
  const plant = A.plant;
  const st = plant?.stations?.[A.k];
  if (!st?.topo) return;
  if (plant._activeTopo !== st.topo) {
    plant._activeTopo = st.topo;
    activateTopology(st.topo);
    const ns = sim.unitNumbers();
    if (!ns.includes(ui.sel)) ui.sel = ns[0] ?? 1;
    buildMimic();               // SVG'yi yeni topolojiyle yeniden kur (9 → backend)
    devices.open(`u${ui.sel}`);
    render();
  }
}, 800);

/* Tünel overlay'i: Esc ile kapat (tek iframe; kapanınca unload → polling durur). */
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && ui.tunOpen) closeTunnel(); });
