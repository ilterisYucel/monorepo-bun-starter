/**
 * GD-EMS container console – one BESS container (2 BSC · 8 HVAC · 2 DC switches · FSS · AUX panel).
 * EMS = the software controlling one container; the upper level (PMS / PPC) sends charge / discharge requests.
 * Functional logic: GD-EMS FL-01 … FL-12 (src/ems-maneuvers.js). Reuses the PMS simulator, container drawing and device pages.
 */
import { createManualGate, GATE_TITLE } from '../src/manual-gate.js';
import { SITE_TOPOLOGY } from '../src/topology.js';
import { activateTopology } from '../src/projects.js';
import { createSim } from './sim.js';
import { createDevicesView } from './devices.js';
import { buildBessSvg, updateBessSvg } from './bess-scada.js';
import { createTrendChart } from '../src/charts.js';
import { icon } from '../src/icons.js';
import { BSC_STATE } from '../src/registers/lges-flex-bsc-jf1.js';
import { EMS_MANEUVERS, TRIGGER_TXT } from '../src/ems-maneuvers.js';
import { BSC_DIAGNOSIS } from '../src/bsc-diagnosis.js';
import { DEVICES, devById, renderDevList, renderDevDetail } from './ems-devices.js';
import { layoutSvg } from './ems-layout.js';
import { createHistoryView } from './history-view.js';
import { login as backendLogin, logout as backendLogout, session as backendSession } from '../src/adapter/auth.js';
import { createLiveEms } from '../src/adapter/live-ems.js';
import * as RS from '../src/regsrc.js';
import { DEFAULT_MAPPING, defaultDevices } from '../src/registers/default-mapping.js';
const rv = RS.rv;

/* ════════ helpers ════════ */
const $ = id => document.getElementById(id);
const f = (v, d = 1) => Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toFixed(d) : '—';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const setHTML = (el, html) => { if (el && el._h !== html) { el.innerHTML = html; el._h = html; } };
const pad2 = v => String(v).padStart(2, '0');
const hhmm = s => `${pad2(Math.floor(s / 3600) % 24)}:${pad2(Math.floor(s / 60) % 60)}`;
const hms3 = t => `${hhmm(t)}:${pad2(Math.floor(t) % 60)}`;
const DAY0 = (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); })();
const dateOf = t => new Date(DAY0 + Math.floor((t ?? 0) / 86400) * 86400000);
const dmy = t => { const d = dateOf(t); return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}.${d.getFullYear()}`; };
const dm = t => { const d = dateOf(t); return `${pad2(d.getDate())}.${pad2(d.getMonth() + 1)}`; };
const TZ = (() => { const m = -new Date().getTimezoneOffset(); return `UTC${m >= 0 ? '+' : '−'}${Math.floor(Math.abs(m) / 60)}`; })();
const store = { get(k, d) { try { const v = localStorage.getItem('gdems.' + k); return v ? JSON.parse(v) : d; } catch { return d; } }, set(k, v) { try { localStorage.setItem('gdems.' + k, JSON.stringify(v)); } catch {} } };
const tag = (sev, txt) => `<span class="tag ${sev ? 'c-' + sev : 'c-muted'}">${esc(txt)}</span>`;
const isRun = p => !!p && (p.state === 'chg' || p.state === 'dis');
const SEV_TXT = { alarm: 'CRITICAL', warn: 'WARNING', cold: 'COLD', maint: 'MAINT.', info: 'INFO' };

/* ════════ container topology (one container on the template station) ════════ */
const T = JSON.parse(JSON.stringify(SITE_TOPOLOGY));
Object.assign(T, { id: 'GD-M1-40', name: 'GD-M1-40', location: 'Container C01', powerMW: 3.45, energyMWh: 3.568, scenario: 'ems' });
T.feeders = { A: { cell: 'H04', side: 'L', units: [1] }, B: { cell: 'H05', side: 'R', units: [] } };
activateTopology(T);
const TOPO = SITE_TOPOLOGY, L = TOPO.limits, UN = TOPO.unit, N = 1;
// Canlı mod: `?demo=1` eski simülatörü korur; aksi halde konteyner backend'i.
const LIVE = !new URLSearchParams(location.search).has('demo');
const sim = LIVE
  ? createLiveEms({
      onRefresh: () => {
        if (!document.activeElement?.matches('input,textarea,select')) render();
      },
    })
  : createSim(TOPO, { preroll: false, scenario: 'ems', seed: 4011, soc0: 62, t0: 14 * 3600 + 5 * 60 });
if (!LIVE) sim.setSpeed(1);   // real time – no simulation speed control on the console (same as the PMS)
// Canlı modda "Demo data" rozeti gizlenir (gerçek backend verisi).
if (LIVE) document.querySelectorAll('span.demo').forEach((el) => { el.hidden = true; });
RS.ctx.sys = 'EMS'; RS.ctx.devices = defaultDevices(1, 1, 10); RS.ctx.mapping = Object.fromEntries(DEFAULT_MAPPING.map(m => [m.key, m.register]));

/* ════════ access control ════════ */
const ROLES = ['Viewer', 'Operator', 'Engineer', 'Admin'];
const PERMS = { Viewer: ['view'], Operator: ['view', 'operate'], Engineer: ['view', 'operate', 'configure'], Admin: ['view', 'operate', 'configure', 'users'] };
const PERM_TXT = { view: 'See all screens, trends, faults, history and the event log', operate: 'Start / stop, maintenance, DC switches, rack contactors, calibration, HVAC on / off and modes, acknowledge / resolve faults', configure: 'HVAC setpoints', users: 'Users & roles' };
const DEFAULT_USERS = [{ name: 'admin', role: 'Admin' }, { name: 'engineer', role: 'Engineer' }, { name: 'operator', role: 'Operator' }, { name: 'viewer', role: 'Viewer' }];
let USERS = (u => (Array.isArray(u) && u.length && u.every(x => x && x.name && ROLES.includes(x.role)) ? u : DEFAULT_USERS))(store.get('users', null));
const GUEST = { name: null, role: 'Guest' };   // not signed in: Overview only, ■ Stop allowed
let USER = GUEST;
const can = p => (PERMS[USER.role] ?? []).includes(p);
const OPERATE_SEL = '[data-mg],[data-run],[data-stop],[data-hmode],[data-rsel],[data-cfyes],[data-resolve],[data-ack],[data-hvac],[data-unsched]';
const actor = () => (USER.name ? `${USER.name} (${USER.role})` : 'not signed in');
const act = (fn) => {
  sim.setActor(actor());
  try {
    const result = fn();
    // Canlı komutlar asenkron: iyimser `{ok:true}` döner; sunucu reddi toast'a düşer.
    if (result && typeof result.then === 'function') {
      result
        .then((r) => { if (r && r.ok === false) toast(r.reason || 'Command rejected', false); })
        .catch((err) => toast(String(err?.message ?? err), false))
        .finally(() => render());
      return { ok: true, pending: true };
    }
    return result;
  } finally { sim.setActor(null); }
};

const ui = { fv: 'list', regTip: false, regInline: false, reg: false, ct: 'main', auto: null, rsel: null, dev: 'BSC-1', dv: { rack: 0, q: '', tbl: '' }, doorP: false, view: 'overview', op: 'FL-01', at: 'tms', ff: 'active', fsel: null, fsv: 'all', lf: 'all', logQ: '', form: { dir: 'dis', sp: 1.5, target: '' }, msg: '', rack: null };

/* ════════ theme ════════ */
function applyTheme(t) { document.documentElement.setAttribute('data-theme', t); document.querySelectorAll('[data-theme-set]').forEach(b => b.setAttribute('aria-pressed', b.dataset.themeSet === t)); store.set('theme', t); }
document.querySelectorAll('[data-theme-set]').forEach(b => { b.innerHTML = icon(b.dataset.themeSet === 'light' ? 'sun' : 'moon', { size: 15 }) + b.textContent; });
applyTheme(store.get('theme', null) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

/* ════════ views ════════ */
const devices = createDevicesView({ $, sim, ems: true });
devices.open(`u${N}:battery`);
const charts = {
  soc: createTrendChart($('chSoc'), { title: 'SOC A · SOC B', unit: '%', yMin: 0, yMax: 100, yTicks: [0, 25, 50, 75, 100], decimals: 1, height: 222,
    limits: [{ value: L.socMax, label: `Upper ${L.socMax} %` }, { value: L.socMin, label: `Lower ${L.socMin} %` }],
    series: [{ key: 'socA', label: 'SOC A · BSC-A', cls: 'c-soc' }, { key: 'socB', label: 'SOC B · BSC-B', cls: 'c-pow' }] }),
  pow: createTrendChart($('chPow'), { title: 'DC power · BSC (± dis / chg)', unit: 'MW', yMin: -4, yMax: 4, yTicks: [-4, -2, 0, 2, 4], decimals: 2, height: 222,
    series: [{ key: 'pdc', label: 'Σ BSC V × I', cls: 'c-pow', area: true }, { key: 'limDis', label: 'Dis. limit (30065)', cls: 'c-thot', dash: true }, { key: 'limChg', label: 'Chg. limit (30063)', cls: 'c-tcold', dash: true }] }),
  temp: createTrendChart($('chTemp'), { title: 'Cell temperature', unit: '°C', yMin: 10, yMax: 35, yTicks: [10, 15, 20, 25, 30, 35], decimals: 1, height: 222,
    limits: [{ value: L.tempMax, label: `Upper ${L.tempMax} °C`, cls: 'hot' }, { value: L.tempMin, label: `Lower ${L.tempMin} °C`, cls: 'cold' }],
    series: [{ key: 'tmax', label: 'Highest', cls: 'c-thot' }, { key: 'tmin', label: 'Lowest', cls: 'c-tcold' }] }),
};

/* ════════ register source view (Tooltip / Inline) – same cards as the PMS (src/regsrc.js) ════════ */
const hist = createHistoryView({ $, fmtT: t => `${dmy(t)} ${hhmm(((t % 86400) + 86400) % 86400)}`, project: () => 'C01', types: ['bsc', 'hvac', 'dcm'], unitName: () => 'Container C01', sys: 'EMS',
  devName: (fam, n, x, rack) => ({ bsc: `BSC-${x}`, rack: `BSC-${x} · rack ${rack} (Rack#${(x === 'A' ? 0 : 8) + rack})`, hvac: `HVAC-${x}`, dcm: 'DC meter' })[fam] });
function srcForId(id) {
  let m;
  if ((m = /^bx-r(\d)-(\d)t([1-4])$/.exec(id))) { const b = ['A', 'B'][+m[1]], r = +m[2] + 1; return RS.rack(N, b, r, { 1: 'rack.soc', 2: 'rack.v', 3: 'rack.i', 4: 'rack.tMax' }[m[3]]); }
  if ((m = /^bx-(dcv|dci|pv|cbt|imd)(\d)$/.exec(id))) { const b = ['A', 'B'][+m[2]]; return { dcv: RS.bsc(N, b, 'bank.vdc'), dci: RS.bsc(N, b, 'bank.idc'), pv: RS.pcs(N, b, 'pcs.p'), cbt: RS.pcs(N, b, 'pcs.dcCB'), imd: RS.aux('IMD', `IMD-${N}${b}`, 'imd.insulation_resistance') }[m[1]]; }
  return null;
}
function annotateSvgs() {
  if (!ui.regTip && !ui.regInline) return;
  document.querySelectorAll('#bxSvg text[id]:not([data-rsk])').forEach(t => { const x = srcForId(t.id); t.setAttribute('data-rsk', x ? RS.key(x) : ''); });
}
function applyReg(o) {
  ui.regTip = !!o.tip; ui.regInline = !!o.inline; ui.reg = ui.regTip; store.set('regsrc', { tip: ui.regTip, inline: ui.regInline });
  document.body.classList.toggle('regmode', ui.regTip || ui.regInline); document.body.classList.toggle('regtip', ui.regTip); document.body.classList.toggle('reginline', ui.regInline);
  document.querySelectorAll('[data-regt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.regt === 'tip' ? ui.regTip : ui.regInline)));
  annotateSvgs();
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

/* ════════ state helpers ════════ */
const unit = s => s.units[0];

const active = s => s.faults.filter(x => x.state === 'active');
const hasFault = (s, kind) => active(s).some(x => x.kind === kind);
function modeOf(s) {
  const u = unit(s), P = s.program;
  if (u.mode === 'estop') return { k: 'estop', t: 'Stopped (FL-03)', sev: 'alarm' };
  if (u.mode === 'isolated') return { k: 'iso', t: 'Stopped by fault', sev: 'alarm' };
  if (u.mode === 'maintenance' || u.mode === 'maint-pending' || u.mode === 'maint-exit') return { k: 'maint', t: u.mode === 'maintenance' ? 'Maintenance' : 'Maintenance (switching)', sev: 'maint' };
  if (u.mode === 'calibration') return { k: 'cal', t: 'Calibration', sev: 'info' };
  if (s.site.status !== 'Ready') return { k: 'site', t: s.site.status === 'Starting' ? 'Starting' : 'Stopped', sev: '' };
  if (P && P.phase === 'run' && P.scope.includes(N)) return { k: P.dir, t: P.dir === 'chg' ? 'Charging' : 'Discharging', sev: '' };
  return { k: 'idle', t: 'Idle', sev: '' };
}
/** FL-01 start conditions + FL-06 gates, from live data. */
function checks(s) {
  const u = unit(s), hv = u.hvac, fss = u.fss, banks = u.banks;
  const hvOk = hv.filter(h => h.powered && h.status !== 3 && !h.fault).length;
  const tmax = Math.max(...banks.map(b => b.tmax)), tmin = Math.min(...banks.map(b => b.tmin));
  const imdMin = Math.min(...banks.map(b => b.imdK ?? 3000));
  const fssFire = fss.zones?.some(z => z.state === 'fire') || fss.firstStage;
  return [
    { k: 'DC switches (DC CB)', ok: banks.every(b => b.dcb === 'closed'), t: banks.map((b, i) => `CB-${i + 1} ${b.dcb ?? '—'}`).join(' · '), fl: 'FL-01' },
    { k: 'BSC state', ok: banks.every(b => b.bscState === 3), t: banks.map(b => `${b.id} ${BSC_STATE[b.bscState] ?? b.bscState}`).join(' · '), fl: 'FL-01' },
    { k: 'Racks online', ok: banks.every(b => b.online === UN.racksPerBank), t: banks.map(b => `${b.id} ${b.online}/${UN.racksPerBank}`).join(' · '), fl: 'FL-01' },
    { k: 'AUX supply', ok: !!s.aux.live && !hasFault(s, 'aux'), t: s.aux.live && !hasFault(s, 'aux') ? `${f(s.aux.v, 0)} V · ${f(u.auxKW?.total ?? 0, 1)} kW` : 'lost', fl: 'FL-02' },
    { k: 'HVAC availability', ok: hvOk === hv.length, t: `${hvOk} / ${hv.length} available · ${hv.filter(h => h.comp).length} cooling · ${hv.filter(h => h.heater).length} heating`, fl: 'FL-05' },
    { k: 'Temperatures', ok: tmax <= L.tempMax + 4 && tmin >= 15, t: `cell ${f(tmin)}–${f(tmax)} °C · room ${f(Math.max(...hv.map(h => h.returnT ?? 21)))} °C`, fl: 'FL-05' },
    { k: 'Fire suppression', ok: !fssFire && !hasFault(s, 'fss') && !hasFault(s, 'gas'), t: fssFire ? 'FIRE' : `${fss.mode ?? 'auto'} · normal`, fl: 'FL-12' },
    { k: 'Doors', ok: !hasFault(s, 'door'), t: hasFault(s, 'door') ? 'battery door open' : 'closed', fl: 'FL-07' },
    { k: 'Insulation (IMD)', ok: !hasFault(s, 'imd') && imdMin > 1000, t: `${f(imdMin / 1000, 2)} MΩ min`, fl: 'FL-11' },
    { k: 'DC monitoring', ok: !hasFault(s, 'scf'), t: banks.map(b => `${f(b.vdc, 0)} V / ${f(b.idc, 0)} A`).join(' · '), fl: 'FL-08' },
    { k: 'Upper level (PPC) link', ok: !hasFault(s, 'comm'), t: hasFault(s, 'comm') ? 'lost' : 'online', fl: 'FL-09' },
    { k: 'Calibration', ok: u.cal.dueIn >= 0, t: u.cal.dueIn < 0 ? 'overdue' : `due in ${f(u.cal.dueIn, 1)} d`, fl: 'FL-04' },
  ];
}

/* device health for the Devices list */
function health(d, s) {
  const u = unit(s), has = k => hasFault(s, k), b = u.banks[d.bank ?? 0];
  const R = (cls, sev, txt) => ({ cls, sev, txt });
  switch (d.type) {
    case 'bsc': return b.bscState === 3 ? R('ok', 'ok', `Online · ${b.bscStateText} · ${b.online}/8 racks`) : R('a', 'alarm', `Online · ${b.bscStateText}`);
    case 'cb': return b.dcb === 'closed' ? R('ok', 'ok', 'Closed') : R('w', 'warn', 'Open');
    case 'hvac': { const h = u.hvac[d.idx]; return !h.powered ? R('a', 'alarm', 'No supply') : h.on === false ? R('w', 'warn', 'Switched off') : h.status === 3 ? R('a', 'alarm', 'Fault') : R('ok', 'ok', h.comp ? 'Cooling' : h.heater ? 'Heating' : 'Running · fan'); }
    case 'imd': return has('imd') ? R('a', 'alarm', 'Insulation alarm') : R('ok', 'ok', `${f((b.imdK ?? 3000) / 1000, 2)} MΩ`);
    case 'fss': return has('fss') || u.fss.firstStage ? R('a', 'alarm', 'Fire') : R('ok', 'ok', `Normal · ${u.fss.mode}`);
    case 'cpio': return has('door') || ui.doorP ? R('w', 'warn', 'Door open') : R('ok', 'ok', 'Online · doors closed');
    case 'auxm': return s.aux.live && !has('aux') ? R('ok', 'ok', `${f(s.aux.v, 0)} V`) : R('a', 'alarm', 'AUX lost');
    case 'dcm': return has('scf') ? R('a', 'alarm', 'Limit exceeded') : R('ok', 'ok', 'Online');
    case 'pcs': { const p = u.pcs[d.bank]; return p.state === 'fault' ? R('a', 'alarm', 'Fault') : R('ok', 'info', { stby: 'Standby', chg: 'Charging', dis: 'Discharging', off: 'Stopped', stop: 'Stopped' }[p.state] ?? p.state); }
    default: return R('ok', 'ok', 'Online');
  }
}

/* ════════ header / strip / KPIs ════════ */
function renderTop(s) {
  $('clock').textContent = `${dmy(s.t)} ${s.clock}`; $('tz').textContent = TZ;
  $('userName').textContent = USER.name ? `${USER.name} · ${USER.role}` : 'Not signed in';
  document.querySelectorAll('[data-signout]').forEach(b => (b.hidden = !USER.name)); document.querySelectorAll('[data-signin]').forEach(b => (b.hidden = !!USER.name));
  document.body.classList.toggle('ro', !can('operate'));
  $('usrBtn').hidden = !can('users');
  setHTML($('crumbs'), `<b>${esc(TOPO.name)}</b><span>/</span><span>${esc(TOPO.location)}</span>`);
  document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-selected', b.dataset.view === ui.view));
  const n = active(s).length, fb = $('faultBadge'); fb.hidden = !n; fb.textContent = n;
}
function renderStBar(s) {
  const m = modeOf(s);
  setHTML($('stBar'), `<span class="stb-l">${icon('battery', { size: 16, level: 0.6 })}<b>BESS CONTAINER C01</b><small>EMS · upper level: PMS / PPC</small></span>${gate.chipHtml()}<button type="button" class="btn es-btn" data-stop>■ Stop</button>`);
}
function kpis(s) {
  const u = unit(s), m = modeOf(s), P = u.banks.reduce((a, b) => a + (b.online > 0 ? b.vdc * b.idc / 1e6 : 0), 0), soc = u.banks.reduce((a, b) => a + b.soc, 0) / 2, all = u.banks;
  const tmax = Math.max(...all.map(b => b.tmax)), tmin = Math.min(...all.map(b => b.tmin)), act2 = active(s), crit = act2.filter(x => x.sev === 'alarm').length;
  const tile = (ic, l, v, e, sev = '') => `<div class="kpi ${sev}"><span class="ki">${ic}</span><div class="kt"><small>${l}</small><b>${v}</b><em>${e}</em></div></div>`;
  setHTML($('kpis'),
    tile(icon(m.k === 'chg' ? 'chg' : m.k === 'dis' ? 'dis' : m.k === 'estop' ? 'stop' : 'stby'), 'Operating mode', m.t, s.program && s.program.phase === 'run' ? `${s.program.label}` : 'waiting for the upper level', m.k === 'chg' ? 'k-chg' : m.k === 'dis' ? 'k-dis' : m.sev === 'alarm' ? 'k-alarm' : '') +
    tile(icon('bolt'), 'DC power', rv(`${f(Math.abs(P), 2)} MW`, RS.calc('Σ DC voltage × DC current of the 2 BSC (+ discharge)', [RS.bsc(N, 'A', 'bank.vdc'), RS.bsc(N, 'A', 'bank.idc'), RS.bsc(N, 'B', 'bank.vdc'), RS.bsc(N, 'B', 'bank.idc')])), P > 0.01 ? 'discharging' : P < -0.01 ? 'charging' : 'no flow', P > 0.01 ? 'k-dis' : P < -0.01 ? 'k-chg' : '') +
    tile(icon('battery', { level: soc / 100 }), 'SOC A · SOC B', `${rv(`${f(all[0].soc)}`, RS.bsc(N, 'A', 'bank.soc'))} · ${rv(`${f(all[1].soc)} %`, RS.bsc(N, 'B', 'bank.soc'))}`, 'BSC-A · BSC-B (30055)') +
    tile(icon('health'), 'SOH A · SOH B', `${rv(`${f(all[0].soh)}`, RS.bsc(N, 'A', 'bank.soh'))} · ${rv(`${f(all[1].soh)} %`, RS.bsc(N, 'B', 'bank.soh'))}`, 'BSC-A · BSC-B (30056)') +
    tile(icon('thermo'), 'Cell temperature', rv(`${f(tmax)} °C`, RS.calc('max of the 2 BSC max pack temperatures', [RS.bsc(N, 'A', 'bank.tmax'), RS.bsc(N, 'B', 'bank.tmax')])), `min ${f(tmin)} °C · band ${L.tempMin}–${L.tempMax} °C`, tmax > L.tempMax ? 'k-alarm' : tmin < L.tempMin ? 'k-cold' : '') +
    tile(icon('thermo'), 'HVAC', rv(`${u.hvac.filter(h => h.comp).length} cooling`, RS.calc('count of the 8 HVAC compressor states', [RS.hvac(N, 0, 'hvac.comp')])), `${u.hvac.filter(h => h.heater).length} heating · ${u.hvac.filter(h => h.powered && h.on !== false).length}/8 on`) +
    tile(icon('bell'), 'Active faults', `${act2.length}`, act2.length ? `${crit} critical · ${act2.length - crit} other` : 'None', crit ? 'k-alarm' : act2.length ? 'k-warn' : ''));
  setHTML($('topStat'), `<span>Mode<b>${m.t}</b></span><span>DC power<b>${f(P, 2)} MW</b></span><span>SOC A · B<b>${f(all[0].soc)} · ${f(all[1].soc)} %</b></span><span>Cell max<b>${f(tmax)} °C</b></span><span class="${act2.length ? 'ts-alarm' : ''}">Faults<b>${act2.length}</b></span><button type="button" class="btn btn-danger es-btn" data-stop>■ Stop</button>`);
}

/* ════════ overview ════════ */
function renderReady(s) {
  const c = checks(s), bad = c.filter(x => !x.ok), m = modeOf(s), u = unit(s), P = s.program && s.program.phase === 'run' && s.program.scope.includes(N) ? s.program : null;
  const lvl = ['estop', 'iso'].includes(m.k) || s.site.status !== 'Ready' ? 'bad' : bad.length ? 'part' : 'ok';
  const head = lvl === 'ok' ? 'READY' : lvl === 'part' ? 'NOT READY' : 'STOPPED';
  const sub = lvl === 'ok' ? 'all conditions satisfied · waiting for the upper level' : lvl === 'part' ? esc(bad.map(x => x.k).join(' · ')) : s.site.status !== 'Ready' ? 'Control › Start (FL-01)' : esc(m.t);
  setHTML($('readyCard'), `<div class="dstat ${lvl}"><div><small>Container C01</small><b>${head}</b><em>${sub}</em></div></div>
    <ul class="dperm">${c.map(x => `<li class="${x.ok ? 'ok' : 'bad'}" title="${esc(x.fl)}">${icon(x.ok ? 'check' : 'x', { size: 13 })}<span>${esc(x.k.replace(' (DC CB)', '').replace('Upper level (PPC) link', 'PPC link'))}</span><em>${esc(x.t)}</em></li>`).join('')}</ul>`);
}
function renderLog(s) {
  const q = ui.logQ.trim().toLowerCase();
  const list = s.log.filter(e => (ui.lf === 'all' || e.sev === ui.lf || (ui.lf === 'info' && e.sev === 'maint')) && (!q || e.msg.toLowerCase().includes(q) || (e.by ?? 'PMS').toLowerCase().includes(q)));
  ui.logList = list; $('logCount').textContent = `${list.length} of ${s.log.length} events`;
  setHTML($('log'), list.length ? list.slice(0, 400).map(e => `<li><time>${dm(e.t)} ${hms3(e.t)}</time><span class="tag c-${e.sev}">${{ alarm: 'ALARM', warn: 'WARNING', info: 'INFO', maint: 'MAINT.' }[e.sev] ?? e.sev}</span><span class="m sev-${e.sev}">${esc(e.msg.replace(/BESS#1/g, 'Container'))}<span class="by">· ${esc(e.by === 'PMS' ? 'EMS' : e.by ?? 'EMS')}</span></span></li>`).join('') : '<li class="empty">No events.</li>');
}
function exportLogCsv(s) {
  const rows = [['date', 'time', 'severity', 'user', 'message']].concat((ui.logList ?? []).map(e => [dmy(e.t), hms3(e.t), e.sev, e.by === 'PMS' ? 'EMS' : e.by, e.msg.replace(/BESS#1/g, 'Container')]));
  const csv = '﻿' + rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = `C01-events-${dmy(s.t).split('.').reverse().join('-')}.csv`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

/* ════════ container (equipment) ════════ */
function renderEqTree(s) {
  const u = unit(s), sel = devices.state.sel, cur = sel.kind === 'aux' ? 'aux' : `${sel.tab}${sel.bank ? ':' + sel.bank : ''}`;
  const it = (t, ttl, sub, dot = '') => `<button type="button" class="ti ${cur === t ? 'on' : ''}" data-eq="${t}"><b>${ttl}</b>${dot}<small>${sub}</small></button>`;
  const dotOf = bad => (bad ? '<i class="dot a"></i>' : '');
  setHTML($('eqTree'), `<div class="tg"><h4>Battery</h4>${u.banks.map(b => it(`battery:${b.id}`, `BSC-${b.id} · DC BUS#${b.id === 'A' ? 1 : 2}`, `LGES Flex BSC · Rack#${b.id === 'A' ? '1–8' : '9–16'}`, dotOf(b.bscState !== 3))).join('')}
    ${it('battery', 'DC switches', `CB-1 · CB-2 · ${esc(UN.bus.dcCB)}`, dotOf(u.banks.some(b => b.dcb !== 'closed')))}</div>
    <div class="tg"><h4>Thermal &amp; safety</h4>${it('hvac', 'HVAC', '8 × Envicool MC90 · 4 sections', dotOf(u.hvac.some(h => !h.powered || h.on === false)))}
    ${it('fss', 'Fire suppression', 'Sigma XT · VIGI-DT1 gas detectors', dotOf(hasFault(s, 'fss') || hasFault(s, 'gas')))}</div>
    <div class="tg"><h4>AUX supply</h4>${it('aux', 'AUX panel', '400 V · PM5340 analyser', dotOf(hasFault(s, 'aux') || !s.aux.live))}</div>`);
}

/* ════════ control (container · HVAC · calibration · automatic monitoring) ════════ */
const gate = createManualGate({ esc: v => esc(v), onChange: (k, on, what) => { act(() => sim.note('maint', `${what}: ${on ? 'operate manually – automatic mode off, under user control' : 'back to automatic mode'}`)); render(); } });
/** Command button behind an "Operate manually" gate. */
const gbtn = (key, run, txt, cls, dis = false, title = '') => btn(run, txt, cls, dis || !gate.on(key), gate.on(key) ? title : GATE_TITLE);
const btn = (run, txt, cls = 'btn-primary', dis = false, title = '') => `<button type="button" class="btn ${cls}" data-run="${run}" ${dis ? 'disabled' : ''} ${title ? `title="${esc(title)}"` : ''}>${txt}</button>`;
const perm = list => `<ul class="perm">${list.map(p => `<li class="${p.ok ? 'ok' : 'bad'}">${icon(p.ok ? 'check' : 'x', { size: 15 })}<span>${esc(p.k ?? p.label)}</span><em>${esc(p.t ?? p.detail)}</em></li>`).join('')}</ul>`;
function seqTable(m) {
  return `<h4 class="c-h4">Signals &amp; commands <small>Functional Logic Matrix</small></h4><div class="tblwrap np"><table class="dt"><thead><tr><th class="tl">Device</th><th class="tl">Interface</th><th>Register</th><th class="tl">Name</th><th>Value</th></tr></thead><tbody>${m.seq.map(r => `<tr><td class="txt">${esc(r.dev)}</td><td class="txt">${esc(r.proto)}</td><td class="num">${esc(r.reg)}</td><td class="txt">${esc(r.name)}</td><td class="num">${esc(r.value)}</td></tr>`).join('')}</tbody></table></div>`;
}
function ctlContainer(s) {
  const u = unit(s), c = checks(s), pick = keys => c.filter(x => keys.includes(x.k)), B = u.banks, m = modeOf(s);
  const normal = u.mode === 'normal', maint = u.mode === 'maintenance', ready = s.site.status === 'Ready';
  const card1 = `<section class="ccard"><h3>${icon('power', { size: 18 })}Container <small>FL-01 Start / Stop · FL-10 Service &amp; maintenance</small></h3>${gate.html('cont', 'Container start / service')}
    <div class="cbtns">${gbtn('cont', 'startup', `${icon('power', { size: 16 })}Start`, 'btn-primary', ready || !normal)}</div><p class="dsub">Stop: <b>■ Stop</b> in the status line at the top (one place for every screen).</p>
    <div class="cbtns">${gbtn('cont', 'maintEnter', 'Enter service / maintenance', 'btn-warn', !normal)}${gbtn('cont', 'maintExit', 'Exit service / maintenance', '', !maint)}</div>
    <p class="dsub">Start conditions and container state: <button type="button" class="link" data-view="overview">Overview › status card</button>.</p></section>`;
  const cbRow = (b, i) => { const cl = b.dcb === 'closed', flow = Math.abs(b.idc) > 5;
    return `<div class="crow"><div><b>CB-${i + 1}</b><small>DC BUS#${i + 1} · ${esc(UN.bus.dcCB)}</small></div><span class="cpill ${cl ? 'on' : 'off'}">${cl ? 'CLOSED' : 'OPEN'}</span>
      <span class="cbtns sm">${gbtn('dcsw', `dcb:${b.id}:1`, 'Close', 'sm', cl)}${gbtn('dcsw', `dcb:${b.id}:0`, 'Open', 'sm btn-warn', !cl || flow, flow ? 'Current flowing – stop charge / discharge first' : '')}</span></div>`; };
  const card2 = `<section class="ccard"><h3>${icon('bolt', { size: 18 })}DC switches <small>CB-1 / CB-2 · control-panel remote I/O (coil pulse)</small></h3>${gate.html('dcsw', 'DC switches CB-1 / CB-2')}${B.map(cbRow).join('')}
    <p class="dsub">Open is refused while DC current flows (&gt; 5 A). Close is refused while the container is stopped by a fault.</p><h4 class="c-h4">I/O</h4><table class="dt"><tbody>${['cb-1', 'cb-2'].map((k, i) => `<tr><td class="txt">CB-${i + 1}</td><td class="txt">Close coil 1 · Open coil 0 (pulse) · feedback DI Is Closed / Is Open</td></tr>`).join('')}</tbody></table></section>`;
  const sel = ui.rsel ?? (ui.rsel = { A: [], B: [] });
  const bscBlock = (b, i) => { const manual = b.bscState === 5, flow = Math.abs(b.idc) > 5, emer = b.bscState === 6;
    return `<div class="cbsc"><div class="crow"><div><b>BSC-${b.id}</b><small>DC BUS#${i + 1} · ${esc(b.bscStateText)}${manual ? ' · manual mode' : ''}</small></div><span class="cpill ${b.online ? 'on' : 'off'}">${b.online}/8 closed</span>
      <span class="cbtns sm">${gbtn('rack', `mc:${b.id}:1`, manual ? 'Close selected' : 'Close all', 'sm', emer || (!manual && b.online === 8) || (manual && !sel[b.id].length), manual && !sel[b.id].length ? 'Select racks first' : '')}${gbtn('rack', `mc:${b.id}:0`, 'Open all', 'sm btn-warn', emer || !b.online || flow, flow ? 'BSC refuses while current flows (0x0A)' : '')}</span></div>
      <div class="rchips">${b.rk.map((r, j) => { const no = i * 8 + j + 1, on = r.mc, ck = sel[b.id].includes(j + 1);
        return `<button type="button" class="rchip ${on ? 'on' : ''} ${ck ? 'sel' : ''}" ${manual ? `data-rsel="${b.id}:${j + 1}"` : 'disabled'} title="Rack#${no} · MC ${on ? 'closed' : 'open'}${manual ? ' · click to select' : ''}"><b>R${no}</b><small>${on ? 'MC closed' : 'MC open'}</small></button>`; }).join('')}</div></div>`; };
  const card3 = `<section class="ccard wide"><h3>${icon('battery', { size: 18, level: 0.6 })}Rack contactors <small>BSC Modbus · 40010 = 0x0005 close / 0x0004 open · manual mode: 40011/40012 rack select</small></h3>${gate.html('rack', 'Rack contactors')}${B.map(bscBlock).join('')}
    <p class="dsub">Normal mode: all 8 racks of a BSC together. Per-rack selection works in service / maintenance (BSC manual mode 0x0006). BSC refuses to open while current flows and in Emergency mode.</p></section>`;
  return `<div class="cgrid">${card1}${card2}${card3}</div>`;
}
function ctlHvac(s) {
  const u = unit(s), c = u.ctrl;
  const modeOfH = h => !h.powered ? ['no supply', 'alarm'] : h.on === false ? ['off', 'muted'] : h.forced ? ['forced standby', 'warn'] : h.force === 'cool' ? ['forced cooling', 'info'] : h.force === 'heat' ? ['forced heating', 'info'] : h.comp ? ['auto · cooling', ''] : h.heater ? ['auto · heating', ''] : ['auto · fan', ''];
  const G = gate.on('hvac'), mSel = (i, h) => `<select data-hmode="${i}" ${!G || !h.powered || h.on === false ? 'disabled' : ''}>${[['auto', 'Auto'], ['cool', 'Forced cool'], ['heat', 'Forced heat'], ['stby', 'Forced standby']].map(([k, t]) => `<option value="${k}" ${((h.forced ? 'stby' : h.force) ?? 'auto') === k ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  return `<div class="mgate-row">${gate.html('hvac', 'HVAC units')}<span class="dsub">setpoints, on / off and forced modes of the 8 units</span></div><div class="cgrid">
    <section class="ccard"><h3>${icon('thermo', { size: 18 })}Setpoints <small>written to all 8 units</small></h3>
      <div class="params"><label class="fld"><span>Cooling setpoint (°C)</span><span class="inl"><input id="hCool" type="number" min="18" max="35" step="0.5" value="${ui.hCool ?? c.coolSet}"></span><small>now ${f(c.coolSet)} °C · cooling stops 1 °C below</small></label>
      <label class="fld"><span>Heating setpoint (°C)</span><span class="inl"><input id="hHeat" type="number" min="5" max="25" step="0.5" value="${ui.hHeat ?? c.heatSet}"></span><small>now ${f(c.heatSet)} °C · heating stops 1 °C above</small></label></div>
      <div class="cbtns">${gbtn('hvac', 'hvacSet', 'Write setpoints', 'btn-primary', !can('configure'), can('configure') ? '' : 'Engineer or Admin role needed')}</div><p class="okmsg">${esc(ui.hMsg ?? '')}</p></section>
    <section class="ccard"><h3>${icon('units', { size: 18 })}All units</h3>
      <div class="cbtns">${gbtn('hvac', 'hvAll:on', 'All on', 'sm')}${gbtn('hvac', 'hvAll:off', 'All off', 'sm btn-warn')}</div>
      <div class="cbtns">${gbtn('hvac', 'hvMode:auto', 'All automatic', 'sm btn-primary')}${gbtn('hvac', 'hvMode:cool', 'All forced cooling', 'sm')}${gbtn('hvac', 'hvMode:heat', 'All forced heating', 'sm')}${gbtn('hvac', 'hvMode:stby', 'All forced standby', 'sm btn-warn')}</div>
      <p class="dsub">Forced modes override the automatic control until set back to Auto. Measured values: Equipment › HVAC.</p></section>
    <section class="ccard wide"><h3>${icon('thermo', { size: 18 })}Units <small>Envicool MC90 · Modbus RTU</small></h3><div class="tblwrap np"><table class="dt"><thead><tr><th class="tl">Unit</th><th class="tl">Section</th><th class="tl">State</th><th class="tl">Mode</th><th></th></tr></thead><tbody>${u.hvac.map((h, i) => { const [mt, mc] = modeOfH(h);
      return `<tr><td class="txt"><b>HVAC-${h.id}</b></td><td class="txt">${h.section} · Rack#${(h.section - 1) * 4 + 1}–${h.section * 4}</td><td class="txt"><span class="c-${mc || 'fg'}">${mt}</span></td><td class="txt">${mSel(i, h)}</td><td><button type="button" class="btn sm" data-hvac="${N}:${i}:${h.on === false ? 1 : 0}" ${h.powered && G ? '' : 'disabled'}>${h.on === false ? 'Turn on' : 'Turn off'}</button></td></tr>`; }).join('')}</tbody></table></div></section>
</div>`;
}
function ctlCal(s) {
  const u = unit(s), m = EMS_MANEUVERS.find(x => x.key === 'calib');
  return `<div class="cgrid"><section class="ccard"><h3>${icon('calib', { size: 18 })}Calibration <small>FL-04</small></h3>
    <dl class="kv"><dt>Last</dt><dd>${f(u.cal.daysSince, 0)} days ago</dd><dt>Next due</dt><dd>${u.cal.dueIn < 0 ? '<span class="c-alarm">overdue – charge / discharge refused</span>' : `in ${f(u.cal.dueIn, 1)} days`}</dd><dt>Cell ΔV</dt><dd>${u.banks.map(b => `${b.id} ${f(b.dvmV, 0)} mV`).join(' · ')} (trigger 20 mV)</dd><dt>Status</dt><dd>${esc(u.cal.status === 'running' ? u.cal.step : u.cal.status ?? '—')}</dd></dl>
    ${gate.html('cal', 'Calibration')}<div class="cbtns">${gbtn('cal', 'calNow', 'Start calibration now', 'btn-primary', u.cal.status === 'running' || u.mode !== 'normal')}</div>
    <p class="dsub">The PCS steps (0.25 CP → 0.05 CP) are requested from the upper level.</p></section>
    <section class="ccard"><h3>Procedure</h3><p class="dsub">${esc(m.summary)}</p><ul class="mon">${m.checks.map(c => `<li>${esc(c)}</li>`).join('')}</ul></section>
    <section class="ccard wide">${seqTable(m)}</section></div>`;
}
function liveAuto(m, s) {
  const u = unit(s);
  switch (m.key) {
    case 'tms': return `<dl class="kv">${u.banks.map(b => `<dt>BSC-${b.id}</dt><dd class="num">cell ${f(b.tmin)}–${f(b.tmax)} °C · ΔT ${f(b.tmax - b.tmin)} °C</dd>`).join('')}<dt>HVAC</dt><dd>${u.hvac.filter(h => h.comp).length} cooling · ${u.hvac.filter(h => h.heater).length} heating · room ${f(u.ctrl.room)} °C</dd></dl>`;
    case 'scf': return `<dl class="kv">${u.banks.map(b => `<dt>DC BUS#${b.id === 'A' ? 1 : 2}</dt><dd class="num">${f(b.vdc, 0)} V · ${f(b.idc, 0)} A · ${f(b.vdc * b.idc / 1000, 0)} kW</dd>`).join('')}</dl>`;
    case 'imd': return `<dl class="kv">${u.banks.map(b => `<dt>DC BUS#${b.id === 'A' ? 1 : 2}</dt><dd class="num">${f((b.imdK ?? 3000) / 1000, 2)} MΩ</dd>`).join('')}</dl>`;
    case 'aux': return `<dl class="kv"><dt>AUX</dt><dd class="num">${s.aux.live && !hasFault(s, 'aux') ? `${f(s.aux.v, 0)} V · ${f(s.aux.hz, 2)} Hz · ${f(u.auxKW?.total ?? 0, 1)} kW` : 'LOST'}</dd></dl>`;
    case 'door': return `<dl class="kv"><dt>Battery door</dt><dd>${hasFault(s, 'door') ? '<b class="c-alarm">OPEN</b>' : 'closed'}</dd><dt>Panel door</dt><dd>${ui.doorP ? '<b class="c-warn">OPEN</b>' : 'closed'}</dd></dl>`;
    case 'fss': return `<dl class="kv"><dt>Sigma XT</dt><dd>${hasFault(s, 'fss') ? '<b class="c-alarm">FIRE</b>' : `normal · ${u.fss.mode}`}</dd>${(u.fss.det ?? []).map((d, i) => `<dt>Detector ${i + 1}</dt><dd class="num">H₂ ${f(d.lel)} %LEL · ${f(d.t)} °C</dd>`).join('')}</dl>`;
    case 'comm': return `<dl class="kv"><dt>PPC link</dt><dd>${hasFault(s, 'comm') ? '<b class="c-warn">lost</b>' : 'online'}</dd><dt>BSC heartbeat</dt><dd class="num">30035 = ${Math.floor(s.t) % 65536}</dd></dl>`;
    case 'estop': return `<dl class="kv"><dt>Button</dt><dd>${u.mode === 'estop' ? '<b class="c-alarm">PRESSED</b>' : 'released'}</dd></dl>`;
    default: return '';
  }
}
function ctlAuto(s) {
  const list = EMS_MANEUVERS.filter(m => m.trigger === 'auto'); if (!list.some(m => m.id === ui.auto)) ui.auto = list[0].id;
  const m = list.find(x => x.id === ui.auto), act0 = active(s);
  const st = x => { const k = { aux: 'aux', estop: 'estop', tms: 'rack-ot', door: 'door', scf: 'scf', comm: 'comm', imd: 'imd', fss: 'fss' }[x.key]; return act0.some(f0 => f0.kind === k) ? 'alarm' : 'ok'; };
  const thr = m.thresholds ? `<h4 class="c-h4">Thresholds</h4><table class="dt"><tbody>${m.thresholds.map(([k, v]) => `<tr><td class="txt"><b>${esc(k)}</b></td><td class="txt">${esc(v)}</td></tr>`).join('')}</tbody></table>` : '';
  const chk = m.checks ? `<h4 class="c-h4">Logic</h4><ul class="mon">${m.checks.map(c => `<li>${esc(c)}</li>`).join('')}</ul>` : '';
  return `<div class="agrid"><nav class="alist">${list.map(x => `<button type="button" data-auto="${x.id}" aria-pressed="${x.id === m.id}"><i class="dot ${st(x)}"></i><b>${x.id} · ${esc(x.title)}</b><small>${st(x) === 'alarm' ? 'TRIGGERED' : 'monitoring'}</small></button>`).join('')}</nav>
    <section class="ccard"><h3>${icon(m.icon, { size: 18 })}${m.id} · ${esc(m.title)} <small>priority ${m.prio}</small></h3><p class="dsub">${esc(m.summary)}</p><h4 class="c-h4">Live</h4>${liveAuto(m, s)}${thr}${chk}${seqTable(m)}</section></div>`;
}
function renderControl(s) {
  document.querySelectorAll('[data-ct]').forEach(b => b.setAttribute('aria-pressed', b.dataset.ct === ui.ct));
  const h = ui.ct === 'hvac' ? ctlHvac(s) : ui.ct === 'cal' ? ctlCal(s) : ui.ct === 'auto' ? ctlAuto(s) : ctlContainer(s);
  const keep = document.activeElement?.id; setHTML($('cBody'), h); if (keep && $(keep) && document.activeElement !== $(keep)) $(keep).focus();
}
function renderSeqs(s) {
  setHTML($('seqs'), s.seqs.length ? s.seqs.slice(0, 6).map(q => `<li class="${q.status}"><b>${esc(q.label.replace(/BESS#1/g, 'Container'))}</b><ol class="seqmini">${q.steps.map(st => `<li class="${st.done ? 'done' : ''}">${st.done ? icon('check', { size: 12 }) : ''}${esc(st.label)}</li>`).join('')}</ol>${q.status === 'await' ? `<button type="button" class="btn sm" data-run="confirm:${q.id}">Confirm manual step</button>` : ''}</li>`).join('') : '<li class="empty">No sequences yet.</li>');
}

/* ════════ faults ════════ */
const CLEAR = {
  aux: ['Check the AUX supply and the AUX panel breakers', 'Confirm the AUX analyser shows normal voltage', 'Mark resolved → EMS closes the DC switches and contactors, container back to Idle'],
  scf: ['Do not re-energise – wait for service', 'Inspect DC busbars, fuses and cables; read the DC meter log', 'Mark resolved after the inspection report'],
  imd: ['Read and back up the IMD log (warranty)', 'Locate the insulation fault (racks, cables, PCS DC side)', 'Mark resolved when the insulation is above the limit'],
  door: ['Close the battery room door', 'Mark resolved – charge / discharge is accepted again'],
  comm: ['Check the network link to the PPC / upper level', 'Mark resolved when the heartbeat returns'],
  estop: ['Find the reason, release the E-stop button', 'Authorisation: mark resolved to start the recovery'],
  fss: ['Follow the fire procedure – do not enter before clearance', 'Reset the Sigma XT panel, refill the agent', 'Mark resolved'],
  gas: ['Ventilate, find the source of H₂', 'Mark resolved when below the alarm level'],
  'rack-ot': ['Check HVAC and rack fans, find the hot rack', 'Mark resolved when temperatures are back in band'],
  bsc: ['Read the BSC diagnosis registers 30043–30048 and look the code up in Faults › BSC diagnosis codes', 'Remove the cause (some codes: LGES personnel only)', 'Mark resolved → EMS sends Event Clear (40010 = 0x0009) and waits for 30030 = Done'],
  pcs: ['Read the PCS fault words (via upper level)', 'Mark resolved'],
};
function renderFaults(s) {
  const sevOf = x => (x.sev === 'alarm' ? 'alarm' : x.sev === 'warn' ? 'warn' : 'info');
  const list = s.faults.filter(x => (ui.ff === 'all' || x.state === ui.ff) && (ui.fsv === 'all' || sevOf(x) === ui.fsv)).sort((a, b) => b.t - a.t);
  $('fCount').textContent = `${list.length} of ${s.faults.length} faults`;
  if (!ui.fsel || !s.faults.find(x => x.id === ui.fsel)) ui.fsel = (list[0] ?? s.faults[0])?.id ?? null;
  const nm = t => esc(String(t).replace(/BESS#1/g, 'Container'));
  setHTML($('fList'), list.length ? list.map(x => `<li><button type="button" data-fsel="${x.id}" aria-pressed="${ui.fsel === x.id}"><span class="bar b-${x.state === 'active' ? x.sev : 'info'}"></span><span class="ttl">${tag(x.state === 'active' ? x.sev : null, x.state === 'active' ? 'ACTIVE' : 'RESOLVED')}${esc(x.id)} · ${nm(x.title)}</span><time>${dm(x.t)} ${hhmm(x.t)}</time><span class="dsc">${esc(x.source)}${x.state === 'active' ? (x.ack ? `<span class="ackchip">ACK · ${esc(x.ack.by)}</span>` : '<span class="ackchip no">NOT ACKNOWLEDGED</span>') : x.resolvedBy ? ` · resolved by ${esc(x.resolvedBy)}` : ''}</span></button></li>`).join('') : `<li class="empty">No faults.</li>`);
  const x = s.faults.find(y => y.id === ui.fsel);
  if (!x) { setHTML($('fDetail'), '<p class="empty">Select a fault.</p>'); return; }
  setHTML($('fDetail'), `<div class="dh"><h3>${esc(x.id)}</h3>${tag(x.state === 'active' ? x.sev : 'ok', x.state === 'active' ? 'ACTIVE' : 'RESOLVED')}</div><h2 class="ftitle">${nm(x.title)}</h2>
    <dl class="kv"><dt>Raised</dt><dd class="num">${dmy(x.t)} ${hms3(x.t)}</dd><dt>Acknowledged</dt><dd>${x.ack ? `<span class="num">${dmy(x.ack.t)} ${hms3(x.ack.t)}</span> · ${esc(x.ack.by)}` : x.state === 'active' ? `<button type="button" class="btn sm" data-ack="${x.id}">Acknowledge</button>` : '—'}</dd><dt>Source</dt><dd>${esc(x.source)}</dd><dt>Signal</dt><dd><code>${esc(x.reg)}</code></dd>${x.state === 'resolved' ? `<dt>Resolved</dt><dd><span class="num">${dmy(x.resolvedAt)} ${hms3(x.resolvedAt)}</span> · ${esc(x.resolvedBy ?? 'operator')}${x.note ? ` · “${esc(x.note)}”` : ''}</dd>` : ''}</dl>
    <p>${nm(x.detail)}</p>${x.isolation ? `<div><h4>Automatic actions</h4><ul class="mon">${x.isolation.map(t => `<li>${nm(t.replace('Group MV breaker RMU H02 open (motor)', 'Container isolated (upper level opens the MV side)'))}</li>`).join('')}</ul></div>` : ''}
    <div><h4>Steps to clear</h4><ol class="clear">${(CLEAR[x.kind] ?? ['Find and remove the cause', 'Mark resolved']).map(t => `<li>${esc(t)}</li>`).join('')}</ol></div>
    ${x.state === 'active' ? `<div class="resolve"><label class="fld"><span>Resolution note</span><textarea id="fNote" rows="2" placeholder="What was done"></textarea></label><button type="button" class="btn btn-primary" data-resolve="${x.id}">${icon('check', { size: 16 })}Mark resolved</button><p class="okmsg">${esc(ui.fMsg ?? '')}</p></div>` : ''}`);
}

/* ════════ BSC diagnosis codes (Faults › BSC diagnosis codes) ════════ */
function renderDiag() {
  const cats = [...new Set(BSC_DIAGNOSIS.map(d => d.cat))], q = (ui.dq ?? '').toLowerCase();
  const list = BSC_DIAGNOSIS.filter(d => (!ui.dcat || d.cat === ui.dcat) && (!q || (d.code + d.name + d.det).toLowerCase().includes(q)));
  const lv = l => /Fault 2|MFRD/.test(l) ? 'alarm' : /Fault|Failure|Loss|RCF|COF/.test(l) ? 'warn' : 'info';
  const keep = document.activeElement?.id;
  setHTML($('fDiag'), `<div class="ffilt"><label><span>Category</span><select id="dCat"><option value="">All</option>${cats.map(c => `<option ${ui.dcat === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label><input type="search" id="dQ" class="logq" placeholder="Code or name…" value="${esc(ui.dq ?? '')}"><span class="dsub">${list.length} of ${BSC_DIAGNOSIS.length} conditions · LGES Diagnosis JF1 1CP v1.1.0 · registers 30043–30048 (BSC) and rack +68…+130 · release "Event Clear" = 40010 0x0009</span></div>
    <div class="tblwrap pad"><table class="dt"><thead><tr><th class="tl">Code</th><th class="tl">Name</th><th class="tl">Level</th><th class="tl">By</th><th class="tl">Detection</th><th class="tl">Release</th><th class="tl">Scope</th><th class="tl">Action</th></tr></thead><tbody>${list.map(d => `<tr title="${esc(d.rem)}"><td class="txt"><b>${esc(d.code)}</b></td><td class="txt">${esc(d.name)}</td><td class="txt">${tag(lv(d.lvl), d.lvl)}</td><td class="txt">${esc(d.by)}</td><td class="txt">${esc(d.det)}</td><td class="txt">${esc(d.rel || '—')}</td><td class="txt">${esc(d.scope)}</td><td class="txt">${esc(d.act)}</td></tr>`).join('')}</tbody></table></div>`);
  if (keep === 'dQ' && $('dQ') && document.activeElement !== $('dQ')) { const el = $('dQ'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
}
/* ════════ users & roles (user chip › Users, Admin only) ════════ */
function usersAdminHtml() {
  const roleSel = (u, i) => `<select data-urole="${i}" aria-label="Role of ${esc(u.name)}" ${u.name === USER.name ? 'disabled title="You cannot change your own role"' : ''}>${ROLES.map(r => `<option ${r === u.role ? 'selected' : ''}>${r}</option>`).join('')}</select>`;
  return `<div class="usr"><section><h4>Users</h4><table class="dt"><thead><tr><th>User</th><th>Role</th><th></th></tr></thead><tbody>${USERS.map((u, i) => `<tr><td class="txt"><b>${esc(u.name)}</b>${u.name === USER.name ? ' <small>(you)</small>' : ''}</td><td>${roleSel(u, i)}</td><td>${u.name === USER.name ? '' : `<button type="button" class="link" data-udel="${i}">Remove</button>`}</td></tr>`).join('')}</tbody></table>
    <div class="row usr-add"><input id="uNew" type="text" placeholder="new user name" aria-label="New user name"><select id="uNewRole" aria-label="Role of the new user">${ROLES.map(r => `<option ${r === 'Viewer' ? 'selected' : ''}>${r}</option>`).join('')}</select><button type="button" class="btn sm" data-uadd>Add user</button></div><p class="okmsg">${esc(ui.uMsg ?? '')}</p>
    <p class="dsub">Stored in this browser for the demo. In the product, users, passwords and roles live in the backend (management service) and every sign-in is audited.</p></section>
    <section><h4>What each role can do</h4><table class="dt"><thead><tr><th>Permission</th>${ROLES.map(r => `<th>${r}</th>`).join('')}</tr></thead><tbody>${Object.keys(PERM_TXT).map(p => `<tr><td class="txt">${PERM_TXT[p]}</td>${ROLES.map(r => `<td>${PERMS[r].includes(p) ? '✓' : '—'}</td>`).join('')}</tr>`).join('')}</tbody></table></section></div>`;
}
const saveUsers = () => { store.set('users', USERS); if ($('usrDlg').open) setHTML($('usrBody'), usersAdminHtml()); };

/* ════════ render loop ════════ */
function render() {
  if (!USER.name && ui.view !== 'overview') { ui.pendView = ui.view; ui.view = 'overview'; openLogin(); }   // only Overview without sign-in
  const s = sim.getState();
  renderTop(s); renderStBar(s); kpis(s);
  for (const v of ['overview', 'container', 'devices', 'control', 'faults', 'hist']) $('v' + v.charAt(0).toUpperCase() + v.slice(1)).hidden = ui.view !== v;
  if (ui.view === 'overview') {
    renderReady(s); setHTML($('lySvg'), layoutSvg(s, ui, L)); renderLog(s);
    const t0 = Math.max(s.t - 4 * 3600, s.hist[0]?.t ?? s.t - 3600), d = { samples: s.hist, phases: s.phases, t0, t1: Math.max(s.t, t0 + 600) }; Object.values(charts).forEach(c => c.render(d));
  }
  if (ui.view === 'container') { renderEqTree(s); devices.render(s); }
  if (ui.view === 'devices') { const d = devById(ui.dev) ?? DEVICES[0]; $('dvCount').textContent = `${DEVICES.length} devices`; renderDevList($('dvList'), s, d.id, health); renderDevDetail($('dvBody'), s, d, { ...ui.dv, doorP: ui.doorP }, health, can); }
  if (ui.view === 'control') { renderControl(s); renderSeqs(s); }
  if (ui.view === 'faults') { $('fMain').hidden = $('fDetCard').hidden = ui.fv === 'diag'; $('fDiagCard').hidden = ui.fv !== 'diag'; if (ui.fv === 'diag') renderDiag(); else renderFaults(s); }
  if (ui.view === 'hist') hist.render(s);
  annotateSvgs();
  if ($('fNote') && document.activeElement !== $('fNote')) $('fNote').value = ui.fNote ?? '';
}

/* ════════ actions ════════ */
let cfAction = null;
function confirmDlg(title, text, fn) { cfAction = fn; $('cfTitle').textContent = title; setHTML($('cfBody'), `<p>${esc(text)}</p><div class="row"><button type="button" class="btn btn-primary" data-cfyes>Confirm</button><button type="button" class="btn" data-cfno>Cancel</button></div>`); $('cfDlg').showModal(); }
function run(kind) {
  if (kind === 'startup') return confirmDlg('FL-01 · Start', 'Check the start conditions and send BSC Start (40010 = 0x0002) to both BSC?', () => act(() => sim.command({ type: 'startup' })));
  ui.cfStop = kind === 'shutdown';
  if (kind === 'shutdown') return confirmDlg('FL-01 · Stop', 'Stop the container: PCS to zero and stop (via upper level), rack contactors open (0x0004), DC switches open, BSC Stop (0x0003)?', () => act(() => sim.command({ type: 'shutdown' })));
  if (kind === 'maintEnter') return confirmDlg('FL-10 · Enter maintenance', 'Save history, inform the upper level, refuse charge / discharge, open the rack contactors (BSC manual mode) and the DC switches?', () => act(() => sim.command({ type: 'maintEnter', unit: N, ems: true })));
  if (kind === 'maintExit') return confirmDlg('FL-10 · Exit maintenance', 'Close the DC switches, BSC exit manual mode and close the rack contactors, container back to Idle?', () => act(() => sim.command({ type: 'maintExit', unit: N, ems: true })));
  if (kind === 'calNow') return confirmDlg('FL-04 · Calibration', 'Start the calibration now? The upper level will be asked for PCS & grid availability.', () => act(() => sim.command({ type: 'calSchedule', units: [N] })));
  const say = (r, ok) => { if (!r?.ok) toast(r?.reason ?? 'Refused'); else if (ok) toast(ok, true); };
  if (kind.startsWith('dcb:')) { const [, bk, c] = kind.split(':'), i = bk === 'A' ? 1 : 2, close = c === '1';
    return confirmDlg(`DC switch CB-${i} · ${close ? 'Close' : 'Open'}`, `${close ? 'Close' : 'Open'} CB-${i} (DC BUS#${i}) via the control-panel remote I/O (${close ? 'Close' : 'Open'} coil pulse)?`, () => say(act(() => sim.command({ type: 'dcb', unit: N, bank: bk, close }))));
  }
  if (kind.startsWith('mc:')) { const [, bk, c] = kind.split(':'), close = c === '1', racks = (ui.rsel?.[bk] ?? []).slice().sort((x, y) => x - y);
    const st = sim.getState(), b = unit(st).banks.find(x => x.id === bk), manual = b.bscState === 5;
    const txt = close ? (manual ? `Write 40011 = rack select (Rack ${racks.map(r => (bk === 'A' ? 0 : 8) + r).join(', ')}), then 40010 = 0x0005 Close contactors on BSC-${bk}?` : `Send 40010 = 0x0005 (Close contactors) to BSC-${bk} – all 8 racks?`) : `Send 40010 = 0x0004 (Open all contactors) to BSC-${bk}?`;
    return confirmDlg(`BSC-${bk} rack contactors · ${close ? 'Close' : 'Open'}`, txt, () => { say(act(() => sim.command({ type: 'contactor', unit: N, bank: bk, close, racks: manual && close ? racks : undefined }))); if (ui.rsel) ui.rsel[bk] = []; });
  }
  if (kind === 'hvacSet') { const r2 = act(() => sim.command({ type: 'hvacSet', unit: N, coolSet: ui.hCool != null ? +ui.hCool : undefined, heatSet: ui.hHeat != null ? +ui.hHeat : undefined })); ui.hMsg = r2.ok ? 'Setpoints written to HVAC-1…8.' : ''; if (!r2.ok) toast(r2.reason); else { ui.hCool = ui.hHeat = undefined; } }
  if (kind.startsWith('hvAll:')) { const on = kind.endsWith('on'); unit(sim.getState()).hvac.forEach((h, i) => act(() => sim.command({ type: 'hvac', unit: N, idx: i, on }))); }
  if (kind.startsWith('hvMode:')) say(act(() => sim.command({ type: 'hvacMode', unit: N, idx: 'all', mode: kind.slice(7) })));
  if (kind.startsWith('confirm:')) act(() => sim.confirmManual(kind.slice(8)));
  render();
}
function onClick(e) {
  const t = e.target;
  if (e.type === 'click' && t.closest?.('#lySvg')) return;   // layout handled on pointerdown (it redraws every tick)
  if (t.closest('[data-signout]')) return signOut();
  if (t.closest('[data-signin]')) return openLogin();
  if (t.closest('#lgBack')) { $('loginDlg').close(); ui.pendView = null; return; }
  const opEl = t.closest(OPERATE_SEL);
  if (opEl && !can('operate')) {
    const stopOk = opEl.matches('[data-stop]') || (opEl.matches('[data-cfyes]') && ui.cfStop);   // ■ Stop works without signing in
    if (!stopOk) return USER.name ? flashRO(opEl) : openLogin();
  }
  if (gate.handle(t)) return;
  const v = t.closest('[data-view]'); if (v && !v.hidden) { ui.view = v.dataset.view; return render(); }
  const rg = t.closest('[data-regt]'); if (rg) { applyReg(rg.dataset.regt === 'tip' ? { tip: !ui.regTip, inline: ui.regInline } : { tip: ui.regTip, inline: !ui.regInline }); return render(); }
  if (t.closest('#usrBtn')) { setHTML($('usrBody'), usersAdminHtml()); $('usrDlg').showModal(); return; }
  if (t.closest('#usrClose')) { $('usrDlg').close(); return; }
  if (ui.view === 'hist' && t.closest('#vHist') && hist.click(t)) return render();
  const fv = t.closest('[data-fv]'); if (fv) { ui.fv = fv.dataset.fv; ui.view = 'faults'; return render(); }
  const th = t.closest('[data-theme-set]'); if (th) return applyTheme(th.dataset.themeSet);
  if (t.closest('[data-stop]')) { if (sim.getState().site.status !== 'Ready') return toast('Container is not running – nothing to stop'); return run('shutdown'); }
  const ct = t.closest('[data-ct]'); if (ct) { ui.ct = ct.dataset.ct; ui.testMsg = ''; return render(); }
  const au = t.closest('[data-auto]'); if (au) { ui.auto = au.dataset.auto; ui.testMsg = ''; return render(); }
  const rsel = t.closest('[data-rsel]'); if (rsel) { const [bk, r] = rsel.dataset.rsel.split(':'); ui.rsel = ui.rsel ?? { A: [], B: [] }; const L0 = ui.rsel[bk], k = +r; ui.rsel[bk] = L0.includes(k) ? L0.filter(x => x !== k) : [...L0, k]; return render(); }
  if (t.closest('[data-cfyes]')) { $('cfDlg').close(); const fn = cfAction; cfAction = null; fn?.(); return render(); }
  if (t.closest('[data-cfno]')) { $('cfDlg').close(); cfAction = null; return; }
  const rn = t.closest('[data-run]'); if (rn && !rn.disabled) return run(rn.dataset.run);
  const hv = t.closest('[data-hvac]'); if (hv && !hv.disabled) { const [n, i, on] = hv.dataset.hvac.split(':').map(Number); act(() => sim.command({ type: 'hvac', unit: n, idx: i, on: !!on })); return render(); }
  if (t.closest('#logCsv')) return exportLogCsv(sim.getState());
  const lf = t.closest('[data-lf]'); if (lf) { ui.lf = lf.dataset.lf; document.querySelectorAll('[data-lf]').forEach(b => b.setAttribute('aria-pressed', b === lf)); return render(); }
  const fl = t.closest('[data-fault]'); if (fl) { ui.fsel = fl.dataset.fault; ui.view = 'faults'; return render(); }
  const ff = t.closest('[data-ff]'); if (ff) { ui.ff = ff.dataset.ff; document.querySelectorAll('[data-ff]').forEach(b => b.setAttribute('aria-pressed', b === ff)); ui.fsel = null; return render(); }
  const fs = t.closest('[data-fsel]'); if (fs) { ui.fsel = fs.dataset.fsel; ui.fNote = ''; ui.fMsg = ''; return render(); }
  const ak = t.closest('[data-ack]'); if (ak) { act(() => sim.ackFault(ak.dataset.ack)); return render(); }
  const rs = t.closest('[data-resolve]'); if (rs) { const r = act(() => sim.resolveFault(rs.dataset.resolve, ui.fNote ?? '')); ui.fMsg = r.ok ? 'Resolved – recovery started.' : r.reason; ui.fNote = ''; return render(); }
  const dv = t.closest('[data-dev]'); if (dv) { ui.dev = dv.dataset.dev; ui.dv = { rack: dv.dataset.devrack ? +dv.dataset.devrack : 0, q: '', tbl: '' }; ui.view = 'devices'; window.scrollTo({ top: 0 }); return render(); }
  const eq = t.closest('[data-eq]'); if (eq) { const k = eq.dataset.eq; devices.open(k === 'aux' ? 'aux' : `u${N}:${k}`); return render(); }
  const dn = t.closest('[data-dnav]'); if (dn) { devices.open(dn.dataset.dnav); ui.view = 'container'; return render(); }
  const pk = t.closest('[data-pack]'); if (pk) { devices.setPack(+pk.dataset.pack); return render(); }
  const rk = t.closest('[data-rack]'); if (rk) { const [bk, r] = rk.dataset.rack.split(':'); devices.setRack(bk, +r); ui.rack = { bank: bk, r: +r }; if (ui.view === 'overview') { devices.open(`u${N}:battery:${bk}`); devices.setRack(bk, +r); ui.view = 'container'; } return render(); }
  if (t.closest('[data-rackclose]')) { devices.setRack(null); ui.rack = null; return render(); }
  const tb = t.closest('[data-thbank]'); if (tb) { devices.setThBank(tb.dataset.thbank); return render(); }
  const ua = t.closest('[data-uadd]'); if (ua && can('users')) { const n = ($('uNew').value || '').trim().toLowerCase(); ui.uMsg = !n ? 'Enter a user name.' : USERS.some(u => u.name === n) ? `${n} already exists.` : ''; if (n && !ui.uMsg) { USERS.push({ name: n, role: $('uNewRole').value }); ui.uMsg = `${n} added.`; saveUsers(); } return render(); }
  const ud = t.closest('[data-udel]'); if (ud && can('users')) { const u = USERS[+ud.dataset.udel]; if (u && u.name !== USER.name) { USERS.splice(+ud.dataset.udel, 1); ui.uMsg = `${u.name} removed.`; saveUsers(); } return render(); }
}
document.addEventListener('click', onClick);
$('lySvg').addEventListener('pointerdown', e => { if (e.button === 0) onClick(e); });
document.addEventListener('input', e => {
  const id = e.target.id;
  if (id === 'hCool') { ui.hCool = e.target.value; return; }
  if (id === 'hHeat') { ui.hHeat = e.target.value; return; }
  if (id === 'fNote') { ui.fNote = e.target.value; return; }
  if (id === 'logQ') { ui.logQ = e.target.value; render(); }
  if (id === 'dvQ') { ui.dv.q = e.target.value; return render(); }
  if (id === 'dQ') { ui.dq = e.target.value; render(); const el = $('dQ'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }
});
document.addEventListener('change', e => {
  if (e.target.closest?.('#vHist') && hist.change(e.target)) return render();
  const hm = e.target.closest?.('[data-hmode]'); if (hm && can('operate')) { const r = act(() => sim.command({ type: 'hvacMode', unit: N, idx: +hm.dataset.hmode, mode: hm.value })); if (!r.ok) toast(r.reason); return render(); }
  if (e.target.id === 'dvRack') { ui.dv.rack = +e.target.value; return render(); }
  if (e.target.id === 'dvTbl') { ui.dv.tbl = e.target.value; return render(); }
  if (e.target.id === 'dCat') { ui.dcat = e.target.value; return render(); }
  if (e.target.id === 'fSev') { ui.fsv = e.target.value; ui.fsel = null; return render(); }
  const ur = e.target.closest?.('[data-urole]'); if (ur && can('users')) { const u = USERS[+ur.dataset.urole]; if (u && u.name !== USER.name) { u.role = ur.value; ui.uMsg = `${u.name} is now ${u.role}.`; saveUsers(); } render(); }
});

function toast(msg, ok) { const t = $('roToast') ?? Object.assign(document.body.appendChild(document.createElement('div')), { id: 'roToast', className: 'ro-toast' }); t.textContent = msg; t.classList.toggle('okt', !!ok); t.classList.add('on'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('on'), 2800); }
/* ════════ sign-in ════════ */
function flashRO(el) { el?.classList.add('ro-shake'); setTimeout(() => el?.classList.remove('ro-shake'), 500); const t = $('roToast') ?? Object.assign(document.body.appendChild(document.createElement('div')), { id: 'roToast', className: 'ro-toast' }); t.textContent = `${USER.role}: read-only – this account cannot send commands`; t.classList.add('on'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('on'), 2200); }
function openLogin() {
  setHTML($('lgAccounts'), '<p class="dsub">Users and roles come from the backend; sign in with your web-service account.</p>');
  $('lgErr').textContent = ''; $('lgUser').value = ''; $('lgPass').value = '';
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
  USER = { name: u.name, role: u.role }; act(() => sim.note('info', `${USER.name} signed in (${USER.role})`)); $('loginDlg').close(); if (ui.pendView) { ui.view = ui.pendView; ui.pendView = null; } render();
}
function signOut() { act(() => sim.note('info', `${USER.name} signed out`)); backendLogout().catch(() => undefined); USER = GUEST; ui.view = 'overview'; render(); }
$('loginForm').addEventListener('submit', e => { e.preventDefault(); signIn($('lgUser').value, $('lgPass').value); });
$('loginDlg').addEventListener('cancel', () => { ui.pendView = null; });   // Escape: back to Overview without signing in
document.addEventListener('click', e => { const p = e.target.closest('[data-lgpick]'); if (p) { $('lgUser').value = p.dataset.lgpick; $('lgPass').focus(); } });
(async () => { const s = await backendSession().catch(() => null); if (s) { USER = { name: s.name, role: s.role }; render(); } })();

/* sticky header compact line */
(() => { const k = $('kpis'); if (!('IntersectionObserver' in window)) return; new IntersectionObserver(([en]) => document.body.classList.toggle('compact', !en.isIntersecting && en.boundingClientRect.top < 0), { threshold: 0 }).observe(k); })();

/* ════════ loop ════════ */
let last = performance.now();
function frame(now) {
  sim.advance(Math.min(0.5, (now - last) / 1000)); last = now;
  // Tek bir render hatası döngüyü ÖLDÜRMEMELİ (canlı veri kenar durumları).
  try { render(); } catch (err) { if (!window.__emsRenderErr) { window.__emsRenderErr = String(err?.message ?? err); console.error(err); } }
  setTimeout(() => requestAnimationFrame(frame), 250);
}
applyReg(store.get('regsrc', { tip: false, inline: false }));
render(); requestAnimationFrame(frame);   // Overview is open to everyone; other screens and commands ask for sign-in
