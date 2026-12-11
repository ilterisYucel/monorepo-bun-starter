/**
 * GD-PMS demo backend (simulator + maneuver sequencer + fault handling).
 * In production this logic lives in the Management/Device services; the UI only consumes getState() and calls the
 * command functions. Every Modbus write the real sequencer would perform is recorded in `trace`.
 */
import { SITE_TOPOLOGY, listUnits } from '../src/topology.js';
import { computeEnergization, computeEarthing, defaultUnitStatus } from '../src/mimic.js';
import { BSC_COMMAND, BSC_COMMAND_TEXT, BSC_STATE } from '../src/registers/lges-flex-bsc-jf1.js';
import { hex } from '../src/registers/wattox-mpcs.js';
import { estimateHvacKW, HVAC_STATUS } from '../src/registers/hvac-mc90.js';
import { moduleTemps, spreadFor, packTemps } from '../src/thermal.js';

const hms = s => [Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, Math.floor(s) % 60].map(v => String(v).padStart(2, '0')).join(':');
export const mmss = s => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(x).padStart(2, '0'); };
const f1 = (v, d = 1) => v.toFixed(d);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const DAY = 86400;
const hm = t => `${String(Math.floor(t / 3600) % 24).padStart(2, '0')}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}`;
/** JF1 (LFP) open-circuit voltage per cell vs SOC – typical LFP shape inside the 2.5–3.65 V window (pack spec: 3.22 V nominal, 87.6 V / 24 = 3.65 V end of charge). */
const OCV = [[0, 2.90], [3, 3.05], [8, 3.18], [15, 3.22], [30, 3.26], [50, 3.29], [70, 3.31], [90, 3.33], [97, 3.38], [100, 3.45]];
export const ocv = soc => { const x = clamp(soc, 0, 100); for (let i = 1; i < OCV.length; i++) if (x <= OCV[i][0]) { const [a, va] = OCV[i - 1], [b, vb] = OCV[i]; return va + (vb - va) * (x - a) / (b - a); } return 3.45; };

/**
 * opt.scenario: demo state for this station ('ndges' | 'unsal1' | 'unsal2' | null – defaults to topo.scenario)
 * opt.preroll:  false = no built-in pre-roll (the plant controller runs it, see demo/plant.js)
 * opt.t0, opt.soc0: start time (s of day) and start SOC when there is no built-in pre-roll
 */
export function createSim(topo = SITE_TOPOLOGY, opt = {}) {
  const scenario = opt.scenario ?? topo.scenario ?? 'ndges';
  const L = topo.limits, UN = topo.unit;
  const BANK_MWH = UN.containerMWh / UN.banks.length, PMAX = UN.pcsMaxMW, ETA = topo.poiEfficiency ?? 0.985, HV = UN.hvac;
  let seed = opt.seed ?? topo.seed ?? 20302;
  const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  const S = {
    t: opt.t0 ?? 12 * 3600 + 20 * 60, speed: 15, plantLock: null, site: { status: 'Ready', since: 6 * 3600 },
    station: { H01: 'closed', H02: 'closed', H04: 'closed', H05: 'closed', es: { H01: false, H04: false, H05: false }, kV: 34.6, hz: 50, iA: {} },
    meter: { iA: [0, 0, 0], vkV: [0, 0, 0], pMW: 0, qMvar: 0, pf: 1, hz: 50, eExpMWh: 18412.6, eImpMWh: 19880.3 },
    aux: { v: 400, hz: 50, live: true, kW: 40, kvar: 12, eKWh: 612.4, stationKW: 2.4 }, amb: 20, trim: 0,
    units: [], prog: null, seqs: [], faults: [], trace: [], phases: [], hist: [], log: [], lastFull: { max: null, min: null },
    sampleAcc: 0, seqId: 0, faultId: 0, hb: 0,
    /** Operator / admin parameters (Admin › Site parameters). */
    params: { restOn: false, restH: 2, ambMode: 'profile', ambC: 22, ambSwing: 6, solar: true, qGenMaxKW: UN.thermal.qGenMaxKW, coolKW: UN.thermal.coolKW, genExp: UN.thermal.genExp },
  };
  let actor = null;   // signed-in user for operator-initiated actions (audit); null = automatic (PMS)
  const log = (sev, msg) => { S.log.unshift({ t: S.t, sev, msg, by: actor ?? 'PMS' }); if (S.log.length > 1000) S.log.length = 1000; };
  const trace = (dev, fc, addr, value, text) => { S.trace.unshift({ t: S.t, dev, fc, addr: typeof addr === 'number' ? (addr >= 30000 ? String(addr) : hex(addr)) : addr ?? '', value, text }); if (S.trace.length > 120) S.trace.length = 120; };
  const U = n => S.units.find(u => u.n === n);
  /** Thermal readiness: a group may run when every rack is inside 19–25 °C – also before the rest timer has run out. */
  const thermalOk = u => u.banks.every(b => b.tmin >= L.tempMin && b.tmax <= L.tempMax);
  const restInfo = u => {
    const rs = u.banks.map(b => b.restSince).filter(x => x != null), need = S.params.restH * 3600;
    if (!rs.length) return null;
    const el = S.t - Math.min(...rs);
    return { since: Math.min(...rs), elapsed: el, need, done: el >= need };
  };
  /* ── Fire suppression (Sigma XT extinguishant control panel + VIGI-DT1 gas detectors + explosion vents) ── */
  function newFss() {
    return { mode: 'auto', status: 'normal', zones: UN.fss ? UN.fss.zones.map((name, k) => ({ id: k + 1, name, state: 'normal' })) : [],
      firstStage: false, imminent: false, countdown: null, released: false, extract: false, vent: false, buzzer: false, releaseAt: null,
      dis: { dE: false, dt: false, dc: false, dP: false, dA: false, db: false }, power: 'mains', vents: 'intact',
      det: Array.from({ length: UN.fss?.detectors ?? 2 }, (_, k) => ({ id: k + 1, lel: 0.2 + rnd() * 0.3, voc: 70 + rnd() * 40, rh: 40, t: 21, alarm: false, fault: false, ramp: 0 })) };
  }
  function fssStep(u, dt) {
    const F = u.fss, now = S.t;
    F.det.forEach((d, k) => {
      const b = u.banks[k % u.banks.length];
      d.t = b.Ta + (rnd() - 0.5) * 0.1; d.rh = u.hvac[k * 4]?.rh ?? 40;
      if (d.ramp && d.lel >= 22) d.ramp = 0, d.hold = true;
      d.lel = clamp(d.hold ? d.lel + (rnd() - 0.5) * 0.2 : d.ramp ? d.lel + d.ramp * dt : d.lel + (0.3 - d.lel) * Math.min(1, dt / 120) + (rnd() - 0.5) * 0.03, 0, 100);
      d.voc = clamp(d.voc + (d.ramp ? 1.5 * dt : (90 - d.voc) * Math.min(1, dt / 300)) + (rnd() - 0.5), 0, 500);
      const al = d.lel >= UN.fss.h2AlarmLEL;
      if (al && !d.alarm) { log('alarm', `BESS#${u.n} gas detector ${d.id}: H₂ ${f1(d.lel)} %LEL ≥ ${UN.fss.h2AlarmLEL} %LEL`); F.vent = true; F.zones[2].state = 'fire'; }
      d.alarm = al;
    });
    if (F.releaseAt != null && !F.released) {
      F.countdown = Math.max(0, Math.ceil(F.releaseAt - now));
      if (now >= F.releaseAt) { F.released = true; F.imminent = false; F.countdown = 0; log('alarm', `BESS#${u.n} Sigma XT: extinguishant RELEASED (display EEE)`); trace(`FSS-${u.n}`, 'DI', 'REL', '1', 'Extinguishant released'); }
    }
    F.status = F.zones.some(z => z.state === 'fire') || F.firstStage ? 'fire' : F.zones.some(z => z.state === 'fault') ? 'fault' : Object.values(F.dis).some(Boolean) || F.zones.some(z => z.state === 'disabled') ? 'disabled' : F.zones.some(z => z.state === 'test') ? 'test' : 'normal';
  }

  for (const meta of listUnits(topo)) {
    const banks = UN.banks.map(id => {
      const soh = 97.1 + rnd() * 1.3;
      // 8 racks on one DC busbar: small SOC offsets, internal-resistance spread (current sharing), thermal gain by distance from the HVAC
      const so = Array.from({ length: UN.racksPerBank }, () => (rnd() - 0.5) * 0.7), som = so.reduce((a, b) => a + b, 0) / so.length;
      const ri = Array.from({ length: UN.racksPerBank }, () => 1 + (rnd() - 0.5) * 0.08), g = ri.map(x => 1 / x), gm = g.reduce((a, b) => a + b, 0) / g.length;
      const rk = so.map((x, r) => ({ no: (id === 'A' ? 0 : UN.racksPerBank) + r + 1, cvLoc: { max: { pack: (r * 7 + 3) % 17 + 1, cell: (r * 5 + 2) % 24 + 1 }, min: { pack: (r * 11 + 9) % 17 + 1, cell: (r * 3 + 17) % 24 + 1 } }, packs: [], tLoc: { max: 1, min: 1 }, pos: (rnd() - 0.5) * 0.3, so: x - som, w: g[r] / gm, gain: 0.75 + 0.5 * r / (UN.racksPerBank - 1) + (rnd() - 0.5) * 0.12, sohOff: (rnd() - 0.5) * 0.6, Tm: 22.4 + r * 0.08, mods: [], soc: 0, v: 0, i: 0, tmax: 0, tmin: 0, tavg: 0, cvmax: 0, cvmin: 0, state: 9 }));
      return { id, soc: opt.soc0 != null ? opt.soc0 + (rnd() - 0.5) * 2 : 96.6 + rnd() * 0.4, soh, cap: BANK_MWH * soh / 100, vdc: 0, idc: 0, tmax: 22, tmin: 20.6, tavg: 21.5, air: 21, Tb: 21.6, Ta: 21.2, qGen: 0, qCool: 0, qHeat: 0, sec: [0, 1].map(() => ({ air: 21, off: (rnd() - 0.5) * 0.3 })), loadF: 0, cd: 0, hd: 0, imdK: 2600 + rnd() * 900,
        hot: -1, off: 0, rk, racks: [], hist: [], dTdt10: 0, dvmV: 16 + rnd() * 12, bscState: 3, online: UN.racksPerBank, cb: true, tripped: false,
        restSince: null, chgLimit: PMAX, disLimit: PMAX, recal: 0 };
    });
    // 8 × MC90HDNC1R per container: every 2 units serve 4 racks (section 1: HVAC 1–2 → Rack#1–4 … section 4: HVAC 7–8 → Rack#13–16)
    const hvac = Array.from({ length: HV.perContainer }, (_, i) => ({ id: i + 1, section: Math.floor(i / 2) + 1, zone: UN.banks[Math.floor(i / (HV.perContainer / UN.banks.length))], addr: i + 1, powered: true, on: true, forced: false, status: 2,
      comp: false, pct: 0, heater: false, inFan: true, outFan: false, supplyT: 21, returnT: 21.8, rh: 38 + rnd() * 6, condT: 22, evapT: 21, inRpm: 1450, outRpm: 0, acV: 230,
      runH: 6120 + Math.floor(rnd() * 400), compH: 2310 + Math.floor(rnd() * 300), compStarts: 4100 + Math.floor(rnd() * 600), lastSw: -1e9, kW: 0, alarms: [] }));
    S.units.push({ ...meta, mode: 'normal', rmu: { H01: 'closed', H02: 'closed', H03: meta.last ? null : 'closed', es: false }, banks,
      pcs: UN.banks.map(id => ({ id, state: 'rest', p: 0, pt: 0, igbtC: 31, limited: false, alarm: '', faultWords: Array(10).fill(0), vac: 690, estop: 0,
        q: 0, igbt: [31, 31, 31, 31], reactorT: 32, cavityT: 30, insulK: 2400 + rnd() * 1200, eDis: 1800 + rnd() * 400, eChg: 2100 + rnd() * 300, eff: 0, h: [], pump: true, fans: 1 })),
      hvac, ctrl: { coolSet: HV.control.coolStartC, heatSet: HV.control.heatStartC, cd: 0, hd: 0, comp: false, heat: false, pct: 0, lastSw: -1e9, room: 21, roomMin: 21 }, fss: newFss(), auxKW: { hvac: 0, fans: 0, ctl: 0, dccb: 0, light: 0, total: 0 }, auxKWh: 30 + rnd() * 20, th: [],
      cal: { lastT: 0, request: null, schedule: null, status: 'idle', step: '' } });
  }
  // demo scenario (per station)
  S.units.forEach((u, i) => { u.banks.forEach(b => (b.cap = BANK_MWH * b.soh / 100)); u.cal.lastT = S.t - (4 + ((i * 7) % 24)) * DAY; });
  const G0 = S.units[0].n - 1, UR = k => U(G0 + k);            // UR(k) = k-th group of this station
  const enterMaint = u => { u.mode = 'maintenance'; Object.assign(u.rmu, { H02: 'open', es: true }); u.pcs.forEach(p => (p.state = 'off')); u.banks.forEach((b, i) => { Object.assign(b, { bscState: 5, online: 0, cb: false, soc: 71.2 - i * 0.4 }); b.rk.forEach(r => (r.mc = false)); }); };
  if (scenario === 'ndges') {
    UR(5).banks[0].soh = 93.8; UR(5).banks[1].soh = 94.3;
    UR(2).banks[0].dvmV = 63; UR(2).banks[0].recal = 1;
    Object.assign(UR(3).banks[1], { hot: 4, off: 0.6 });                  // rack 5 of busbar B runs hot
    Object.assign(UR(9).fss, { mode: 'manual' }); UR(9).fss.dis.dE = true;   // crew inside: panel in manual only, extinguishant control disabled
    UR(5).cal.lastT = S.t - 28 * DAY;           // periodic calibration due soon
    UR(2).cal.request = 'Cell voltage deviation (BSC 30107 recalibration racks = 1)';
    enterMaint(UR(9));
  } else if (scenario === 'unsal1') {
    UR(3).cal.lastT = S.t - 28.5 * DAY;
    Object.assign(UR(6).banks[0], { hot: 2, off: 0.5 });
    UR(8).banks[1].soh = 94.6;
  } else if (scenario === 'unsal2') {
    Object.assign(UR(6).fss, { mode: 'manual' }); UR(6).fss.dis.dE = true;
    enterMaint(UR(6));                                                    // BESS#15: crew inside
    UR(2).banks[0].dvmV = 58; UR(2).banks[0].recal = 1; UR(2).cal.request = 'Cell voltage deviation (BSC 30107 recalibration racks = 1)';
  }
  S.units.forEach(u => u.banks.forEach(b => (b.cap = BANK_MWH * b.soh / 100)));

  /* ════════ permissives ════════ */
  const isEarthedPath = (u, G) => G.feeders[u.feeder] || u.rmu.es || G.units[u.n].trE;
  function groupCheck(u, E, G) {
    const why = [];
    if (u.mode === 'maintenance' || u.mode === 'maint-pending' || u.mode === 'maint-exit') why.push('in maintenance');
    if (u.mode === 'isolated' || u.mode === 'estop') why.push('isolated by fault');
    if (u.mode === 'calibration') why.push('calibration running');
    if (S.faults.some(f => f.unit === u.n && f.state === 'active' && f.isolate !== false)) why.length || why.push('active fault');
    const blk = S.faults.find(f => f.unit === u.n && f.state === 'active' && f.block); if (blk) why.push(blk.blockText ?? blk.title);
    if (isEarthedPath(u, G)) why.push('earthing switch closed in path');
    if (!E.units[u.n].trLive) why.push('MV path open');
    if (u.banks.every(b => b.online === 0 || b.bscState !== 3)) why.push('battery not online');
    if (u.pcs.every(p => p.state === 'fault' || p.state === 'off')) why.push('no PCS ready');
    if (S.t - u.cal.lastT > L.calibrationIntervalDays * DAY) why.push('calibration overdue');
    const ri = S.params.restOn ? restInfo(u) : null;
    if (ri && !ri.done) why.push(`rest time running · ${Math.ceil((ri.need - ri.elapsed) / 60)} min left`);
    if (!why.length && !thermalOk(u)) why.push(`temperature outside ${L.tempMin}–${L.tempMax} °C`);
    if (u.fss.status === 'fire' || u.fss.det.some(d => d.alarm)) why.push('FSS alarm');
    return why;
  }
  function permissives(cmd) {
    const E = computeEnergization(topo, S), G = computeEarthing(topo, S);
    const scope = (cmd.scope ?? []).map(U);
    const list = [];
    list.push({ label: 'Site status Ready', ok: S.site.status === 'Ready', detail: S.site.status });
    if (cmd.type === 'chgdis') list.push({ label: 'Plant controller in Manual (no automatic plant mode)', ok: !S.plantLock, detail: S.plantLock ? `${S.plantLock} – switch the plant to Manual in Site layout` : 'Manual' });
    if (cmd.type === 'chgdis' || cmd.type === 'calib') {
      const earthed = scope.filter(u => isEarthedPath(u, G)).map(u => `BESS#${u.n}`);
      list.push({ label: 'No earthing switch closed in the path', ok: !earthed.length, hard: true, detail: earthed.length ? earthed.join(', ') : 'all clear' });
      const mvOpen = scope.filter(u => !E.units[u.n].trLive).map(u => `BESS#${u.n}`);
      list.push({ label: 'MV path closed (H01 · feeder CB · RMU)', ok: !mvOpen.length, detail: mvOpen.length ? mvOpen.join(', ') : `H01 ${S.station.H01}, H04 ${S.station.H04}, H05 ${S.station.H05}` });
      const dcb = scope.filter(u => u.banks.every(b => b.online === 0 || b.bscState !== 3)).map(u => `BESS#${u.n}`);
      list.push({ label: 'DC block available (BSC Normal, racks online)', ok: !dcb.length, detail: dcb.length ? dcb.join(', ') : 'BSC 30036 = Normal' });
      const pcsBad = scope.filter(u => u.pcs.every(p => p.state === 'fault' || p.state === 'off')).map(u => `BESS#${u.n}`);
      list.push({ label: 'PCS ready (not faulted / stopped)', ok: !pcsBad.length, detail: pcsBad.length ? pcsBad.join(', ') : `${scope.reduce((a, u) => a + u.pcs.filter(p => p.state !== 'fault' && p.state !== 'off').length, 0)} PCS ready` });
      const blocked = scope.filter(u => ['maintenance', 'isolated', 'estop'].includes(u.mode)).map(u => `BESS#${u.n}`);
      list.push({ label: 'No group in fault or maintenance', ok: !blocked.length, detail: blocked.length ? blocked.join(', ') : 'none' });
      const over = scope.filter(u => S.t - u.cal.lastT > L.calibrationIntervalDays * DAY).map(u => `BESS#${u.n}`);
      list.push({ label: 'Calibration not overdue', ok: !over.length, detail: over.length ? over.join(', ') : 'all within interval' });
    }
    if (cmd.type === 'chgdis') {
      if (cmd.basis === 'pcs') {
        // branch dispatch: the entered total is the Σ PCS setpoint, split equally over the available PCS of the selection
        const avail = availableMW(cmd.scope, cmd.dir);
        list.push({ label: 'Requested Σ PCS power ≤ available (Σ min(PCS max, BSC 30063/30065 limit))', ok: cmd.sp > 0 && cmd.sp <= avail + 1e-6, detail: `${f1(cmd.sp)} / ${f1(avail)} MW` });
      } else {
        const avail = availablePoiMW(cmd.scope, cmd.dir);
        list.push({ label: 'Requested power at POI ≤ available (PCS max ∩ BSC limit, after losses and AUX)', ok: cmd.sp > 0 && cmd.sp <= avail + 1e-6, detail: `${f1(cmd.sp)} / ${f1(avail)} MW` });
      }
    }
    return list;
  }
  function availableMW(scope, dir = 'dis') {
    const E = computeEnergization(topo, S), G = computeEarthing(topo, S);
    return (scope ?? S.units.map(u => u.n)).map(U).filter(u => !groupCheck(u, E, G).length)
      .reduce((a, u) => a + u.pcs.reduce((x, p, i) => x + (p.state === 'fault' || p.state === 'off' || u.banks[i].online === 0 ? 0 : Math.min(PMAX * (p.limited ? 0.5 : 1), dir === 'chg' ? u.banks[i].chgLimit : u.banks[i].disLimit)), 0), 0);
  }
  /** Power deliverable at the POI meter: PCS capability less TR/cable losses and the auxiliary load. */
  function availablePoiMW(scope, dir = 'dis') { const a = availableMW(scope, dir), aux = S.aux.live ? S.aux.kW / 1000 : 0; return Math.max(0, dir === 'chg' ? a / ETA + aux : a * ETA - aux); }
  const eligibleGroups = () => { const E = computeEnergization(topo, S), G = computeEarthing(topo, S); return S.units.filter(u => !groupCheck(u, E, G).length).map(u => u.n); };

  /* ════════ register-level actions (recorded in trace) ════════ */
  const pcsW = (u, p, addr, v, txt) => trace(`PCS-${u.n}${p.id}`, 6, addr, v, txt);
  const bscCmd = (u, b, cmd) => { trace(`BSC-${u.n}${b.id}`, 6, 40010, '0x' + cmd.toString(16).padStart(4, '0'), `Command Request = ${BSC_COMMAND_TEXT[cmd]}`); b.reqAck = 1; b.lastCmd = cmd; };
  const mvDo = (dev, txt) => trace(dev, 'DO', '', '', txt);
  const pcsStop = u => u.pcs.forEach(p => { if (p.state === 'fault') return; pcsW(u, p, 0x0e19, 0, 'S06 Active power = 0'); pcsW(u, p, 0x0e15, 1, 'S17 Stop'); p.state = 'off'; p.pt = 0; });
  const pcsStandby = u => u.pcs.forEach(p => { if (p.state === 'fault') return; pcsW(u, p, 0x0e19, 0, 'S06 Active power = 0'); pcsW(u, p, 0x0e17, 1, 'S19 Standby'); p.state = 'stby'; p.pt = 0; });
  const bscOpen = (u, cmd = BSC_COMMAND.OPEN_ALL_CONTACTORS) => u.banks.forEach(b => { bscCmd(u, b, cmd); b.online = 0; b.cb = false; b.rk.forEach(r => (r.mc = false)); if (cmd === BSC_COMMAND.EMERGENCY) b.bscState = 6; });
  const bscClose = u => u.banks.forEach(b => { bscCmd(u, b, BSC_COMMAND.CLOSE_CONTACTORS); b.online = UN.racksPerBank; b.cb = true; b.rk.forEach(r => (r.mc = true)); b.bscState = 3; b.tripped = false; });

  /* ════════ sequences (step lists, some steps wait for the operator) ════════ */
  function runSeq(kind, label, units, steps) {
    const q = { id: ++S.seqId, kind, label, units, steps, idx: 0, stepStart: S.t, status: 'running', startedAt: S.t, entered: false };
    S.seqs.unshift(q); if (S.seqs.length > 12) S.seqs.length = 12;
    return q;
  }
  function tickSeqs() {
    for (const q of S.seqs) {
      if (q.status !== 'running' && q.status !== 'await') continue;
      const st = q.steps[q.idx];
      if (!st) { q.status = 'done'; q.doneAt = S.t; q.onDone?.(); if (q.fault) fh(faultOf(q.fault), q.kind === 'FL-06' ? 'recovery' : 'auto', `${q.label} complete`, 'PMS'); continue; }
      if (!q.entered) { q.entered = true; q.stepStart = S.t; st.do?.(); if (st.manual) { q.status = 'await'; log('maint', `${q.label}: ${st.manual}`); } }
      if (q.status === 'await') continue;
      if (S.t - q.stepStart >= (st.dur ?? 4) && (!st.until || st.until())) { st.done = true; q.idx++; q.entered = false; if (q.fault) fh(faultOf(q.fault), q.kind === 'FL-06' ? 'recovery' : 'auto', st.label, 'PMS'); }
    }
  }
  function confirmManual(seqId) {
    const q = S.seqs.find(x => x.id === seqId); if (!q || q.status !== 'await') return { ok: false };
    const st = q.steps[q.idx]; st.confirm?.(); st.done = true; q.idx++; q.entered = false; q.status = 'running';
    if (q.fault) fh(faultOf(q.fault), 'manual', `confirmed on site: ${st.label}`);
    log('info', `${q.label}: operator confirmed – ${st.label}`);
    return { ok: true };
  }

  /* ════════ faults ════════ */
  /** Fault history: who / what / when for every fault (raised, automatic actions, acknowledged, manual steps, resolved, recovery). */
  const fh = (f, ev, txt, by) => { if (f) (f.history ??= []).push({ t: S.t, ev, txt, by: by ?? actor ?? 'PMS' }); };
  const faultOf = id => S.faults.find(x => x.id === id);
  function raiseFault(u, f) {
    const rec = { id: `F-${String(++S.faultId).padStart(4, '0')}`, unit: u.n, t: S.t, state: 'active', sev: 'alarm', ...f };
    S.faults.unshift(rec);
    fh(rec, 'raised', `${rec.title} · source ${rec.source ?? '—'}${rec.reg ? ' · ' + rec.reg : ''}`, 'PMS');
    log('alarm', `${rec.id} BESS#${u.n}: ${rec.title}`);
    if (f.isolate !== false) isolate(u, rec);
    return rec;
  }
  function isolate(u, rec) {
    if (u.mode === 'isolated' || u.mode === 'estop') return;
    u.mode = rec.kind === 'estop' || rec.kind === 'fss' ? 'estop' : 'isolated';
    if (S.prog) S.prog.scope = S.prog.scope.filter(n => n !== u.n);
    const steps = [
      rec.kind === 'estop' || rec.kind === 'fss'
        ? { label: 'EPO dry contact to the PCS (hardwired) + S06 = 0, S17 as backup → PCS Fault (A26 = 6), AC/DC breakers open', do: () => { u.pcs.forEach((p, i) => trace(`PCS-${u.n}${'AB'[i]}`, 'DO', 'EPO', '1', 'EPO dry contact → pulses blocked, AC/DC breakers open')); pcsStop(u); }, dur: 1 }
        : { label: 'PCS power to zero and stop (S06 = 0, S17)', do: () => pcsStop(u), dur: 1 },
      { label: rec.kind === 'estop' || rec.kind === 'fss' ? 'Battery Emergency (40010 = 0x0001) – contactors open' : 'Battery contactors open (40010 = 0x0004)', do: () => bscOpen(u, rec.kind === 'estop' || rec.kind === 'fss' ? BSC_COMMAND.EMERGENCY : BSC_COMMAND.OPEN_ALL_CONTACTORS), dur: 2 },
      { label: 'Group MV breaker RMU H02 open (motor)', do: () => { u.rmu.H02 = 'tripped'; mvDo(`RMU-${u.n} H02`, 'TRIP / OPEN'); }, dur: 1 },
    ];
    if (rec.kind === 'gas') steps.push({ label: 'Ventilation fans on (explosion prevention)', do: () => { u.fss.vent = true; trace(`FSS-${u.n}`, 'DO', 'VENT', '1', 'Ventilation fans ON'); }, dur: 1 });
    if (rec.kind === 'estop' || rec.kind === 'fss') steps.push({ label: 'Close RMU earthing switch', manual: `BESS#${u.n} RMU earthing switch has no motor – close it locally and confirm`, confirm: () => { u.rmu.es = true; mvDo(`RMU-${u.n} ES`, 'CLOSED (manual, confirmed)'); } });
    steps.push({ label: 'Verify: PCS stopped, contactors open, H02 open', dur: 2, do: () => log('warn', `BESS#${u.n} isolated – feeder ${u.feeder} stays in service through RMU H01/H03`) });
    runSeq(rec.kind === 'estop' ? 'FL-05' : 'ISOLATE', `${rec.kind === 'estop' ? 'Emergency stop' : 'Block isolation'} · BESS#${u.n}`, [u.n], steps).fault = rec.id;
    rec.isolation = steps.map(s => s.label);
  }
  function resolveFault(id, note, meta = {}) {   // meta: { tech, fixedAt, photos: [{ name, url }] } from Event & Fault › resolution
    const f = S.faults.find(x => x.id === id); if (!f || f.state !== 'active') return { ok: false, reason: 'Fault not active' };
    if (f.kind === 'cal-overdue' && S.t - U(f.unit).cal.lastT > L.calibrationIntervalDays * DAY) return { ok: false, reason: 'Complete a calibration first.' };
    f.state = 'resolved'; f.resolvedAt = S.t; f.note = note || ''; f.resolvedBy = actor ?? 'operator';
    f.tech = meta.tech || ''; f.fixedAt = meta.fixedAt ?? null; f.photos = (meta.photos ?? []).map(p => ({ name: p.name, url: p.url }));
    if (!f.ack) { f.ack = { by: f.resolvedBy, t: S.t }; fh(f, 'ack', 'acknowledged (with resolution)'); }
    const hm = t => { const d = ((t % DAY) + DAY) % DAY; return `${String(Math.floor(d / 3600)).padStart(2, '0')}:${String(Math.floor(d % 3600 / 60)).padStart(2, '0')}`; };
    const fix = [f.tech && `technician ${f.tech}`, f.fixedAt != null && `fixed ${hm(f.fixedAt)}`, f.photos.length && `${f.photos.length} photo${f.photos.length > 1 ? 's' : ''}`].filter(Boolean).join(', ');
    fh(f, 'resolved', `marked resolved${fix ? ` – ${fix}` : ''}${note ? ` – “${note}”` : fix ? '' : ' (no note)'}`);
    log('info', `${f.id} marked resolved${note ? ` – "${note}"` : ''}`);
    const u = U(f.unit);
    // clear the physical cause in the simulation
    if (f.kind === 'pcs') { const p = u.pcs.find(x => x.id === f.pcs); p.faultWords = Array(10).fill(0); p.alarm = ''; p.igbtC = 45; }
    if (f.kind === 'rack-ot') { const b = u.banks.find(x => x.id === f.bank); b.off = 0.3; b.offMax = undefined; b.rk.forEach(r => (r.Tm = Math.min(r.Tm, b.air + 1))); }
    if (f.kind === 'estop') u.pcs.forEach(p => (p.estop = 0));
    if (f.kind === 'door') u.lights = false;
    if (f.kind === 'bsc') u.banks.forEach(b => (b.bscFault = false));
    if (f.kind === 'fss' || f.kind === 'gas') {
      const keep = u.fss.mode; u.fss = newFss(); u.fss.mode = keep;
      u.hvac.forEach(h => (h.forced = false)); trace(`HVAC-${u.n}.*`, 6, 0x2103, '0', 'Forced standby off – HVAC back to automatic');
      log('info', `BESS#${u.n} Sigma XT reset${f.kind === 'fss' ? ' · extinguishant cylinders to be refilled before the panel goes back to automatic' : ''}`);
    }
    if (!S.faults.some(x => x.unit === u.n && x.state === 'active') && (u.mode === 'isolated' || u.mode === 'estop')) recovery(u, f);
    else if (S.faults.some(x => x.unit === u.n && x.state === 'active')) fh(f, 'info', 'recovery waits – other faults on this group are still active', 'PMS');
    return { ok: true };
  }
  /** Operator acknowledges a fault (seen / taken over) – separate from resolving it. */
  function ackFault(id) {
    const f = S.faults.find(x => x.id === id); if (!f || f.state !== 'active') return { ok: false, reason: 'Fault not active' };
    if (f.ack) return { ok: true };
    f.ack = { by: actor ?? 'operator', t: S.t }; log('info', `${f.id} acknowledged`); fh(f, 'ack', 'acknowledged');
    return { ok: true };
  }
  function recovery(u, f) {
    const steps = [
      { label: 'PCS fault reset (S18 = 1)', do: () => u.pcs.forEach(p => { pcsW(u, p, 0x0e16, 1, 'S18 Fault reset'); if (p.state === 'fault') p.state = 'off'; }), dur: 2 },
      { label: 'Battery event clear (40010 = 0x0009)', do: () => u.banks.forEach(b => { bscCmd(u, b, BSC_COMMAND.EVENT_CLEAR); b.bscState = 3; }), dur: 2 },
    ];
    if (u.rmu.es) steps.push({ label: 'Open RMU earthing switch', manual: `BESS#${u.n} RMU earthing switch has no motor – open it locally and confirm`, confirm: () => { u.rmu.es = false; mvDo(`RMU-${u.n} ES`, 'OPEN (manual, confirmed)'); } });
    steps.push(
      { label: 'Close RMU H02 (motor)', do: () => { u.rmu.H02 = 'closed'; mvDo(`RMU-${u.n} H02`, 'CLOSE'); }, dur: 2 },
      { label: 'Close battery contactors (40010 = 0x0005)', do: () => bscClose(u), dur: 3 },
      { label: 'PCS to Standby (S19) – no charge/discharge restored', do: () => { pcsStandby(u); u.mode = 'normal'; }, dur: 1 },
    );
    const q = runSeq('FL-06', `Recovery · BESS#${u.n}`, [u.n], steps); if (f) q.fault = f.id;
    q.onDone = () => log('info', `BESS#${u.n} recovered to Standby – a new command is required to include it`);
  }
  function injectFault(n, kind) {
    const u = U(n); if (!u || u.mode !== 'normal') return { ok: false, reason: 'Group is not in normal operation' };
    if (kind === 'pcs') { const p = u.pcs[1]; p.faultWords[1] = 1 << 3; p.state = 'fault'; p.alarm = 'IGBT over-temperature'; p.igbtC = 92;
      raiseFault(u, { kind: 'pcs', pcs: p.id, title: `PCS-${u.n}${p.id} IGBT over-temperature`, source: `PCS-${u.n}${p.id}`, reg: 'Fault status word 2 (0x2FB6) bit 3', detail: 'PCS tripped on IGBT over-temperature. Check cooling (water pump 0x2F61, fans 0x2F62/63) and IGBT temperatures 0x2F54–56.' }); }
    if (kind === 'rack-ot') { const b = u.banks[0]; if (b.hot < 0) b.hot = 2; b.offMax = 20; b.off = L.tripC - b.Tb + 0.5;
      raiseFault(u, { kind: 'rack-ot', bank: b.id, title: `BESS#${u.n}-${b.id} rack over-temperature`, source: `BSC-${u.n}${b.id}`, reg: 'PMS rule: rack max pack temperature (rack +89) ≥ trip limit – BSC flags OT only from 49 °C (+70 b9)', detail: `Rack max pack temperature above ${L.tripC} °C. Check HVAC, rack fans and the hot rack before re-energising.` }); }
    if (kind === 'estop') { u.pcs.forEach(p => (p.estop = 1));
      raiseFault(u, { kind: 'estop', title: `BESS#${u.n} container emergency stop pressed`, source: `PCS-${u.n}A/B`, reg: 'PCS 0x2F60 bit0 Local E-stop · Fault word 6 (0x2FBA) bit 15', detail: 'E-stop button activated on the container. Find the reason, release the button, then resolve.' }); }
    if (kind === 'fss') {
      const F = u.fss; F.zones[0].state = 'fire'; F.zones[1].state = 'fire'; F.firstStage = true; F.imminent = true; F.buzzer = true;
      F.releaseAt = S.t + UN.fss.releaseDelayS; F.countdown = UN.fss.releaseDelayS;
      u.hvac.forEach(h => (h.forced = true)); trace(`HVAC-${u.n}.*`, 6, 0x2103, '1', 'Forced standby (keep agent concentration)');
      trace(`FSS-${u.n}`, 'DI', 'FIRE', '1', 'Sigma XT fire · zones 1+2 · 1st stage · release imminent');
      raiseFault(u, { kind: 'fss', title: `BESS#${u.n} FIRE · Sigma XT zones 1 + 2 · release in ${UN.fss.releaseDelayS} s`, source: `FSS-${u.n} Sigma XT`, reg: 'Sigma XT relay outputs → container DI (fire, 1st stage, release)', detail: 'Two detection zones in alarm: the panel started the release countdown. PMS: emergency stop of the group, H02 open, HVAC forced to standby. Keep personnel out until the area is declared safe.' });
    }
    if (kind === 'gas') {
      const d = u.fss.det[0]; d.ramp = 0.08;
      raiseFault(u, { kind: 'gas', title: `BESS#${u.n} H₂ gas detected · detector 1`, source: `VIGI-DT1 #1`, reg: 'VIGI-DT1 Modbus RTU H₂ %LEL · alarm relay', detail: `Hydrogen concentration rising above the ${UN.fss.h2AlarmLEL} %LEL alarm threshold. PMS: group stopped and isolated, ventilation fans on. Check the battery for off-gassing before resolving.` });
    }
    /* EMS (container) events – GD-EMS FL-02 / FL-07 / FL-08 / FL-09 / FL-11 */
    const stopRun = why => { if (S.prog && S.prog.scope.includes(u.n)) { S.prog.scope = S.prog.scope.filter(x => x !== u.n); if (!S.prog.scope.length) S.prog = null; } pcsStandby(u); log('warn', `BESS#${u.n}: ${why} – charge / discharge stopped`); };
    if (kind === 'aux') raiseFault(u, { kind: 'aux', title: `BESS#${u.n} AUX supply lost`, source: 'AUX panel analyser', reg: 'AUX panel network analyser – energy status', detail: 'Charge / Discharge: only control equipment stays energised (UPS). Upper-level EMS stops the PCS, DC switches open, battery contactors open; the container waits in Idle until AUX returns – safe shutdown if the loss continues.' });
    if (kind === 'scf') raiseFault(u, { kind: 'scf', title: `BESS#${u.n} DC short-circuit / limit violation`, source: 'DC meter (Acrel)', reg: 'DC meter V / I / P – limits 1000–1500 V · 1680 A · 1784 kW', detail: 'DC values out of limits. DC switch opened, battery contactors opened, PCS stopped. Wait for service – do not re-energise before inspection.' });
    if (kind === 'imd') raiseFault(u, { kind: 'imd', title: `BESS#${u.n} insulation resistance low (IMD)`, source: 'Bender IMD', reg: 'IMD insulation resistance / alarm 1-2', detail: 'Maintenance: insulation value below the limit. System stopped until the condition expires. IMD data logged for warranty.' });
    if (kind === 'door') { raiseFault(u, { kind: 'door', sev: 'warn', isolate: false, block: true, blockText: 'battery door open', title: `BESS#${u.n} battery room door open`, source: 'Control panel IO · door switch', reg: 'CP-IO DI · battery door', detail: 'Communication loss: door opened – lights on, charge / discharge stopped and not accepted while the door is open. Access, user and actions are logged.' }); u.lights = true; stopRun('battery door open'); }
    if (kind === 'comm') { raiseFault(u, { kind: 'comm', sev: 'warn', isolate: false, block: true, blockText: 'PPC / upper-level communication lost', title: `BESS#${u.n} PPC communication lost`, source: 'EMS ↔ PPC link', reg: 'Heartbeat / Modbus TCP timeout', detail: 'Microgrid: connection to the upper-level controller lost – the container waits in Idle and does not execute charge / discharge until the link returns.' }); stopRun('PPC communication lost'); }
    if (kind === 'bsc') { u.banks.forEach(b => (b.bscFault = true));
      raiseFault(u, { kind: 'bsc', title: `BESS#${u.n} battery section fault`, source: `BSC-${u.n}A`, reg: 'BSC 30037 bit2 BSC Fault', detail: 'Battery section controller reports a fault. Read the diagnosis registers 30043–30048 and the rack diagnosis words.' }); }
    return { ok: true };
  }

  /** Automatic Idle / Standby after a program completes or is ended: S06 = 0, S19 Standby, verify flow (FL-03 is no longer an operator maneuver). */
  function autoStandby(scope, why, sev = 'info') {
    scope.map(U).filter(u => u.mode === 'normal').forEach(pcsStandby);
    log(sev, `${why} · Idle / Standby (S06 = 0, S19) · BESS#${scope.join(', #')}`);
    runSeq('FL-03', 'Auto Idle / Standby', scope, [{ label: `Verify flow below ${L.zeroPowerMW} MW (H03 metering)`, dur: 3, until: () => Math.abs(S.poiMW ?? 0) < L.zeroPowerMW || !!S.prog }]);
  }
  /* ════════ operator commands ════════ */
  function command(cmd) {
    if (cmd.type === 'chgdis') {
      const perm = permissives(cmd), bad = perm.filter(x => !x.ok);
      if (bad.length) { log('warn', `Charge / Discharge rejected: ${bad.map(x => x.label).join('; ')}`); return { ok: false, reason: bad.map(x => `${x.label} – ${x.detail}`).join(' · ') }; }
      // stop condition: target SOC (default) · end time · energy (Σ PCS MWh); the SOC limit always applies as a backstop
      const stop = cmd.stop && cmd.stop.kind !== 'soc' ? cmd.stop : { kind: 'soc' };
      const target = clamp(stop.kind === 'soc' ? cmd.target ?? (cmd.dir === 'chg' ? L.socMax : L.socMin) : (cmd.dir === 'chg' ? L.socMax : L.socMin), L.socMin, L.socMax);
      S.trim = 0;
      const old = S.prog;
      if (old && old.type === 'chgdis' && old.phase === 'run') { const drop = old.scope.filter(n => !cmd.scope.includes(n)); log('info', `Charge / Discharge ${old.label} replaced by a new command`); if (drop.length) autoStandby(drop, 'Groups left out of the new program'); }
      S.prog = { type: 'chgdis', dir: cmd.dir, sp: cmd.sp, basis: cmd.basis ?? 'poi', branches: cmd.branches ?? null, stop, e: 0, rq: cmd.rq ?? { mode: 'none' }, scope: cmd.scope.slice().sort((a, b) => a - b), target, startedAt: S.t, phase: 'run', phaseStart: S.t, label: `${cmd.dir === 'chg' ? 'Charge' : 'Discharge'} ${f1(cmd.sp)} MW${cmd.basis === 'pcs' ? ' Σ PCS' : ''}` };
      S.prog.scope.forEach(n => U(n).banks.forEach(b => (b.restSince = null)));
      // reactive power set-up per PCS (Wattox S04 mode, S05 priority, S07 Q / S08 PF, S11 ramp) before the start command
      const rq = S.prog.rq;
      S.prog.scope.forEach(n => { const u = U(n); u.pcs.forEach(p => { if (p.state === 'fault' || p.state === 'off') return;
        pcsW(u, p, 0x0e04, rq.mode === 'pf' ? 1 : 0, `S04 Reactive power mode = ${rq.mode === 'pf' ? '1 constant PF' : '0 constant Q'}`);
        pcsW(u, p, 0x0e06, rq.prio ?? 0, `S05 Preferred power mode = ${['0 proportional derating', '1 active power preferred', '2 reactive power preferred'][rq.prio ?? 0]}`);
        if (rq.mode === 'pf') pcsW(u, p, 0x0e1b, Math.round(rq.pf * 1000), `S08 Power factor = ${rq.pf.toFixed(3)}`);
        else pcsW(u, p, 0x0e1a, Math.round((rq.mode === 'q' ? rq.qEach : 0) * 1000), `S07 Reactive power = ${Math.round((rq.mode === 'q' ? rq.qEach : 0) * 1000)} kVar`);
        if (rq.ramp) pcsW(u, p, 0x0e1e, rq.ramp, `S11 Power change rate = ${rq.ramp}`);
        pcsW(u, p, 0x0e14, 1, 'S16 Start'); trace(`PCS-${u.n}${'AB'[u.pcs.indexOf(p)]}`, 3, 0x2f7d, '2/3/4', 'A26 read-back: running (S06 power command follows)'); }); });
      log('info', `Charge / Discharge ${S.prog.label} → ${stop.kind === 'time' ? `until ${hm(stop.at)} (SOC limit ${f1(target)} %)` : stop.kind === 'energy' ? `${f1(stop.mwh)} MWh (SOC limit ${f1(target)} %)` : `SOC ${f1(target)} %`} · ${S.prog.branches ? `branches ${S.prog.branches.join(', ')} · ` : ''}groups BESS#${S.prog.scope.join(', #')}`);
      return { ok: true };
    }
    if (cmd.type === 'schedule') {
      S.sched ??= [];
      S.sched.push({ id: cmd.id, at: cmd.at, cmd: cmd.cmd, label: cmd.label });
      log('info', `Charge / Discharge scheduled · ${cmd.label}`);
      return { ok: true };
    }
    if (cmd.type === 'unschedule') {
      const x = (S.sched ?? []).find(y => y.id === cmd.id); if (!x) return { ok: false, reason: 'Not found' };
      S.sched = S.sched.filter(y => y !== x); log('info', `Scheduled ${x.label} cancelled`); return { ok: true };
    }
    if (cmd.type === 'end') {
      // operator ends the running FL-02 program → the groups drop to Idle / Standby automatically
      if (!S.prog || S.prog.type === 'plant') return { ok: false, reason: 'No running charge / discharge program' };
      const P = S.prog; S.prog = null;
      autoStandby(P.scope, `Charge / Discharge ${P.label} ended by operator`);
      return { ok: true };
    }
    if (cmd.type === 'standby') {
      const scope = cmd.scope?.length ? cmd.scope : S.units.map(u => u.n);
      // Stop button: a running calibration is interrupted as well – the group returns to normal Idle / Standby (nothing is switched off)
      if (cmd.stop) scope.map(U).filter(u => u.mode === 'calibration').forEach(u => { u.mode = 'normal'; u.cal.status = 'idle'; u.cal.step = 'Stopped by operator (Stop)'; log('warn', `Calibration stopped by operator · BESS#${u.n}`); });
      scope.map(U).filter(u => u.mode === 'normal').forEach(pcsStandby);
      if (S.prog) { S.prog.scope = S.prog.scope.filter(n => !scope.includes(n)); if (!S.prog.scope.length) S.prog = null; }
      log('info', `${cmd.stop ? 'Stop → Idle/Standby' : 'Idle/Standby'} · ${cmd.scope?.length ? 'BESS#' + scope.join(', #') : 'site'} · power to 0, verifying flow < ${L.zeroPowerMW} MW`);
      runSeq('FL-03', 'Idle / Standby', scope, [{ label: `Verify site flow below ${L.zeroPowerMW} MW (H03 metering)`, dur: 3, until: () => Math.abs(S.poiMW ?? 0) < L.zeroPowerMW || !!S.prog }]);
      return { ok: true };
    }
    if (cmd.type === 'startup') {
      if (S.site.status === 'Ready') return { ok: false, reason: 'Site is already Ready' };
      S.site.status = 'Starting';
      const ok = () => { S.site.status = 'Ready'; S.site.since = S.t; log('info', 'Start-up complete · site Ready, commands accepted'); };
      const groups = S.units.filter(u => u.mode === 'normal');
      runSeq('FL-01', 'Start-up', groups.map(u => u.n), [
        { label: 'All devices online (BSC heartbeat 30035, PCS comm.)', dur: 3 },
        { label: `AUX analyzer within limits (${f1(S.aux.v, 0)} V, ${f1(S.aux.hz, 2)} Hz)`, dur: 2 },
        { label: `MV grid within limits (H03: ${f1(S.station.kV, 2)} kV, ${f1(S.station.hz, 2)} Hz)`, dur: 2, until: () => S.station.H01 === 'closed' },
        { label: 'Battery Start + Close contactors (40010 = 0x0002, 0x0005)', do: () => groups.forEach(u => u.banks.forEach(b => { bscCmd(u, b, BSC_COMMAND.START); })) || groups.forEach(bscClose), dur: 4 },
        { label: 'PCS: command source EMS (S01), on-grid (S02), P-Q mode (S03), time sync (S20–S23), Standby (S19)', do: () => groups.forEach(u => u.pcs.forEach(p => { if (p.state === 'fault') return; pcsW(u, p, 0x0e00, 1, 'S01 Command source = EMS'); pcsW(u, p, 0x0e01, 0, 'S02 On-grid'); pcsW(u, p, 0x0e02, 0, 'S03 P-Q mode'); pcsW(u, p, 0x0e27, 2026, `S20–S23 Time sync ${hm(S.t)}`); pcsW(u, p, 0x0e17, 1, 'S19 Standby'); p.state = 'stby'; })), dur: 3 },
      ]).onDone = ok;
      return { ok: true };
    }
    if (cmd.type === 'shutdown') {
      S.prog = null; S.site.status = 'Shutting down';
      const groups = S.units.filter(u => u.mode === 'normal');
      runSeq('FL-01', 'Shut-down', groups.map(u => u.n), [
        { label: 'Active power to zero (S06 = 0)', do: () => groups.forEach(u => u.pcs.forEach(p => { if (p.state !== 'fault') { pcsW(u, p, 0x0e19, 0, 'S06 Active power = 0'); p.pt = 0; } })), dur: 3, until: () => Math.abs(S.poiMW ?? 0) < L.zeroPowerMW },
        { label: 'PCS stop (S17)', do: () => groups.forEach(pcsStop), dur: 2 },
        { label: 'Battery Open contactors + Stop (40010 = 0x0004, 0x0003)', do: () => groups.forEach(u => { bscOpen(u); u.banks.forEach(b => { bscCmd(u, b, BSC_COMMAND.STOP); b.bscState = 1; }); }), dur: 3 },
      ]).onDone = () => { S.site.status = 'Shut down'; S.site.since = S.t; log('info', 'Shut-down complete'); };
      return { ok: true };
    }
    if (cmd.type === 'estop') {
      const u = U(cmd.unit); if (!u) return { ok: false, reason: 'Select a group' };
      u.pcs.forEach(p => (p.estop = 2));
      raiseFault(u, { kind: 'estop', title: `BESS#${u.n} emergency stop (operator, Emergency stop)`, source: 'PMS operator', reg: 'PCS 0x2F60 bit1 Remote E-stop', detail: 'Emergency stop issued from the PMS. Confirm the reason before resolving.' });
      return { ok: true };
    }
    if (cmd.type === 'maintEnter') {
      const u = U(cmd.unit); if (!u || u.mode !== 'normal') return { ok: false, reason: 'Group must be in normal operation' };
      u.mode = 'maint-pending';
      if (S.prog) S.prog.scope = S.prog.scope.filter(n => n !== u.n);
      if (cmd.ems) {   // GD-EMS Islanding (container): no MV switching – that is the PMS's job
        runSeq('FL-10', 'Enter service / maintenance', [u.n], [
          { label: 'Save history (embedded SSD + cloud) · inform upper level', dur: 2 },
          { label: 'Refuse charge / discharge · PCS idle (via upper level)', do: () => pcsStop(u), dur: 2 },
          { label: 'Open rack contactors + BSC manual mode (40010 = 0x0004, 0x0006)', do: () => u.banks.forEach(b => { bscCmd(u, b, BSC_COMMAND.OPEN_ALL_CONTACTORS); bscCmd(u, b, BSC_COMMAND.ENTER_MANUAL); b.online = 0; b.rk.forEach(r => (r.mc = false)); b.bscState = 5; }), dur: 3 },
          { label: 'Open DC switches CB-1 / CB-2 (remote I/O)', do: () => { u.banks.forEach((b, i) => { b.cb = false; trace(`CB-${i + 1}`, 5, 0, '1 (pulse)', 'Open DC switch'); }); u.mode = 'maintenance'; log('maint', 'Container in service / maintenance – ready for safe work'); }, dur: 2 },
        ]);
        return { ok: true };
      }
      runSeq('FL-11', `Enter maintenance · BESS#${u.n}`, [u.n], [
        { label: 'PCS power to zero and stop (S06 = 0, S17)', do: () => pcsStop(u), dur: 2 },
        { label: 'Battery open contactors + Manual mode (40010 = 0x0004, 0x0006)', do: () => u.banks.forEach(b => { bscCmd(u, b, BSC_COMMAND.OPEN_ALL_CONTACTORS); bscCmd(u, b, BSC_COMMAND.ENTER_MANUAL); b.online = 0; b.cb = false; b.rk.forEach(r => (r.mc = false)); b.bscState = 5; }), dur: 3 },
        { label: 'Open RMU H02 (motor)', do: () => { u.rmu.H02 = 'open'; mvDo(`RMU-${u.n} H02`, 'OPEN'); }, dur: 2 },
        { label: 'Close RMU earthing switch', manual: `BESS#${u.n} RMU earthing switch has no motor – close it locally and confirm`, confirm: () => { u.rmu.es = true; mvDo(`RMU-${u.n} ES`, 'CLOSED (manual, confirmed)'); } },
        { label: 'Verify safe isolation', dur: 2, do: () => { u.mode = 'maintenance'; log('maint', `BESS#${u.n} safely isolated for maintenance`); } },
      ]);
      return { ok: true };
    }
    if (cmd.type === 'maintExit') {
      const u = U(cmd.unit); if (!u || u.mode !== 'maintenance') return { ok: false, reason: 'Group is not in maintenance' };
      u.mode = 'maint-exit';
      if (cmd.ems) {
        runSeq('FL-10', 'Exit service / maintenance', [u.n], [
          { label: 'Close DC switches CB-1 / CB-2 (remote I/O)', do: () => u.banks.forEach((b, i) => { b.cb = true; trace(`CB-${i + 1}`, 5, 1, '1 (pulse)', 'Close DC switch'); }), dur: 2 },
          { label: 'BSC exit manual + close contactors (0x0007, 0x0005)', do: () => { u.banks.forEach(b => bscCmd(u, b, BSC_COMMAND.EXIT_MANUAL)); bscClose(u); }, dur: 3 },
          { label: 'Inform upper level · container Idle', do: () => { pcsStandby(u); u.mode = 'normal'; log('info', 'Container back in service (Idle)'); }, dur: 1 },
        ]);
        return { ok: true };
      }
      runSeq('FL-11', `Exit maintenance · BESS#${u.n}`, [u.n], [
        { label: 'Open RMU earthing switch', manual: `BESS#${u.n} RMU earthing switch has no motor – open it locally and confirm`, confirm: () => { u.rmu.es = false; mvDo(`RMU-${u.n} ES`, 'OPEN (manual, confirmed)'); } },
        { label: 'Close RMU H02 (motor)', do: () => { u.rmu.H02 = 'closed'; mvDo(`RMU-${u.n} H02`, 'CLOSE'); }, dur: 2 },
        { label: 'Battery exit manual + close contactors (0x0007, 0x0005)', do: () => { u.banks.forEach(b => bscCmd(u, b, BSC_COMMAND.EXIT_MANUAL)); bscClose(u); }, dur: 3 },
        { label: 'PCS Standby (S19)', do: () => { pcsStandby(u); u.mode = 'normal'; log('info', `BESS#${u.n} back in service (Standby)`); }, dur: 1 },
      ]);
      return { ok: true };
    }
    if (cmd.type === 'calSchedule') {
      const at = cmd.at ?? S.t;
      cmd.units.forEach(n => { const u = U(n); u.cal.schedule = at; u.cal.status = 'scheduled'; u.cal.step = ''; });
      log('info', `Calibration scheduled · BESS#${cmd.units.join(', #')} at ${hms(at).slice(0, 5)}`);
      return { ok: true };
    }
    if (cmd.type === 'hvac') {
      const u = U(cmd.unit), h = u?.hvac[cmd.idx]; if (!h) return { ok: false, reason: 'Unknown HVAC' };
      if (!h.powered) return { ok: false, reason: 'HVAC has no AC supply' };
      h.on = !!cmd.on; trace(`HVAC-${u.n}.${h.id}`, 6, 0x202, cmd.on ? '0x0001' : '0x0002', `Remote ${cmd.on ? 'on' : 'off'}`);
      log(cmd.on ? 'info' : 'warn', `HVAC-${u.n}.${h.id} switched ${cmd.on ? 'on' : 'off'} by operator`);
      return { ok: true };
    }
    if (cmd.type === 'dcb') {   // DC switch (CB-1 / CB-2) via the control-panel remote I/O
      const u = U(cmd.unit), bi = u.banks.findIndex(x => x.id === cmd.bank), b = u.banks[bi]; if (!b) return { ok: false, reason: 'Unknown DC switch' };
      if (!cmd.close && Math.abs(b.idc) > 5) return { ok: false, reason: `Current flowing (${Math.round(b.idc)} A) – stop charge / discharge first` };
      if (cmd.close && (u.mode === 'estop' || u.mode === 'isolated')) return { ok: false, reason: 'Container stopped by fault / E-stop – resolve first' };
      if (!!cmd.close === b.cb) return { ok: false, reason: `CB-${bi + 1} already ${b.cb ? 'closed' : 'open'}` };
      b.cb = !!cmd.close; trace(`CB-${bi + 1}`, 5, cmd.close ? 1 : 0, '1 (pulse)', `${cmd.close ? 'Close' : 'Open'} DC switch (remote I/O coil)`);
      log(cmd.close ? 'info' : 'warn', `DC switch CB-${bi + 1} (DC BUS#${bi + 1}) ${cmd.close ? 'closed' : 'opened'}`);
      return { ok: true };
    }
    if (cmd.type === 'contactor') {   // BSC rack contactors: 40010 = 0x0005 close / 0x0004 open; manual mode: 40011/40012 rack select
      const u = U(cmd.unit), b = u.banks.find(x => x.id === cmd.bank); if (!b) return { ok: false, reason: 'Unknown BSC' };
      if (b.bscState === 6) return { ok: false, reason: 'BSC in Emergency mode (0x0C) – resolve and Event Clear first' };
      if (!cmd.close) {
        if (Math.abs(b.idc) > 5) return { ok: false, reason: `BSC refuses: Current Flows (0x0A) – ${Math.round(b.idc)} A` };
        if (b.online === 0) return { ok: false, reason: 'All Contactors Already Opened (0x08)' };
        bscCmd(u, b, BSC_COMMAND.OPEN_ALL_CONTACTORS); b.online = 0; b.rk.forEach(r => (r.mc = false));
        log('warn', `BSC-${b.id} rack contactors opened (40010 = 0x0004)`); return { ok: true };
      }
      const manual = b.bscState === 5, sel = manual && cmd.racks?.length ? cmd.racks : null;
      if (!manual && b.online === UN.racksPerBank) return { ok: false, reason: 'BSC Already Online (0x09)' };
      if (sel) { const bits = sel.reduce((a, r) => a | (1 << (r - 1)), 0); trace(`BSC-${u.n}${b.id}`, 16, 40011, '0x' + bits.toString(16).toUpperCase().padStart(4, '0'), `Manual mode rack select: Rack ${sel.join(', ')}`); }
      bscCmd(u, b, BSC_COMMAND.CLOSE_CONTACTORS);
      b.rk.forEach((r, i) => (r.mc = sel ? sel.includes(i + 1) : true)); b.online = b.rk.filter(r => r.mc).length; if (!manual) b.bscState = 3;
      log('info', `BSC-${b.id} contactors closed (40010 = 0x0005)${sel ? ` · manual mode, Rack ${sel.join(', ')}` : ''}`); return { ok: true };
    }
    if (cmd.type === 'hvacMode') {   // auto / forced cooling / forced heating / forced standby (MC90 forced-control registers)
      const u = U(cmd.unit), list = cmd.idx === 'all' ? u.hvac : [u.hvac[cmd.idx]].filter(Boolean); if (!list.length) return { ok: false, reason: 'Unknown HVAC' };
      if (cmd.mode !== 'stby' && S.faults.some(x => x.state === 'active' && x.unit === u.n && (x.kind === 'fss' || x.kind === 'gas'))) return { ok: false, reason: 'FSS event active – HVAC stays in forced standby' };
      list.forEach(h => { h.force = cmd.mode === 'auto' || cmd.mode === 'stby' ? null : cmd.mode; h.forced = cmd.mode === 'stby';
        trace(`HVAC-${u.n}.${h.id}`, 6, 0x2100, cmd.mode === 'auto' ? '0' : '1', `Forced enable ${cmd.mode === 'auto' ? 'off – automatic' : '· ' + { cool: 'forced cooling', heat: 'forced heating', stby: 'forced standby' }[cmd.mode]}`); });
      log(cmd.mode === 'auto' ? 'info' : 'warn', `HVAC ${cmd.idx === 'all' ? '1–8' : list[0].id} → ${{ auto: 'automatic', cool: 'forced cooling', heat: 'forced heating', stby: 'forced standby' }[cmd.mode]}`);
      return { ok: true };
    }
    if (cmd.type === 'pcsParam') {   // Advanced Operations: PCS function parameters (brand-agnostic keys, reference-map registers)
      const scope = (cmd.scope?.length ? cmd.scope : S.units.map(u => u.n)).map(U).filter(u => u && u.mode === 'normal');
      if (!scope.length) return { ok: false, reason: 'No group in normal mode in the selection' };
      scope.forEach(u => u.pcs.forEach(p => { if (p.state === 'fault') return; cmd.writes.forEach(([a, v, t]) => pcsW(u, p, a, v, t)); }));
      S.adv = { ...(S.adv ?? {}), [cmd.fn]: { on: cmd.on !== false, params: { ...(cmd.params ?? {}) }, scope: scope.map(u => u.n), t: S.t } };
      log('info', `${cmd.label} · ${cmd.on === false ? 'disabled' : 'applied'} · BESS#${scope.map(u => u.n).join(', #')} · ${cmd.writes.length} register write${cmd.writes.length === 1 ? '' : 's'} per PCS`);
      return { ok: true };
    }
    if (cmd.type === 'hvacSet') {   // container setpoints written to all 8 units (cooling 0x2001-ish / heating setpoint holding registers)
      const u = U(cmd.unit), c = u.ctrl;
      if (cmd.coolSet != null) { if (cmd.coolSet < 18 || cmd.coolSet > 35) return { ok: false, reason: 'Cooling setpoint 18–35 °C' }; c.coolSet = +cmd.coolSet; }
      if (cmd.heatSet != null) { if (cmd.heatSet < 5 || cmd.heatSet > 25) return { ok: false, reason: 'Heating setpoint 5–25 °C' }; c.heatSet = +cmd.heatSet; }
      if (c.heatSet >= c.coolSet - 1) return { ok: false, reason: 'Heating setpoint must be at least 1 °C below cooling' };
      u.hvac.forEach(h => trace(`HVAC-${u.n}.${h.id}`, 6, 0x2002, String(c.coolSet), `Setpoints cool ${c.coolSet} °C · heat ${c.heatSet} °C`));
      log('info', `HVAC setpoints → cooling ${c.coolSet} °C · heating ${c.heatSet} °C (8 units)`); return { ok: true };
    }
    if (cmd.type === 'calCancel') { cmd.units.forEach(n => { const u = U(n); if (u.cal.status === 'scheduled') { u.cal.status = 'idle'; u.cal.schedule = null; } }); return { ok: true }; }
    return { ok: false, reason: 'Unknown command' };
  }

  /* ════════ station / RMU switching (operator) ════════ */
  const cellOf = id => topo.station.cells.find(c => c.id === id);
  function canOperate(target, action) {
    // target: 'H01'…'H05' (station) or 'U3' (RMU of group 3)
    if (target.startsWith('U')) {
      const u = U(+target.slice(1));
      if (action === 'h2_open') return u.rmu.H02 === 'closed' ? { ok: true, motor: true } : { ok: false, reason: 'H02 already open' };
      if (action === 'h2_close') {
        if (u.rmu.H02 === 'closed') return { ok: false, reason: 'H02 already closed' };
        if (u.rmu.es) return { ok: false, reason: 'Interlock: earthing switch closed' };
        if (S.faults.some(f => f.unit === u.n && f.state === 'active')) return { ok: false, reason: 'Interlock: active fault on this group – resolve it in Faults' };
        return { ok: true, motor: true };
      }
      if (action === 'es_close') return u.rmu.es ? { ok: false, reason: 'Already earthed' } : u.rmu.H02 === 'closed' ? { ok: false, reason: 'Interlock: H02 closed – open it first' } : { ok: true, motor: false };
      if (action === 'es_open') return u.rmu.es ? { ok: true, motor: false } : { ok: false, reason: 'Already open' };
      return { ok: false, reason: 'Unknown action' };
    }
    const c = cellOf(target), st = S.station;
    if (!c || c.kind !== 'cb') return { ok: false, reason: 'Not remotely operable' };
    if (action === 'cb_close') { if (st[target] === 'closed') return { ok: false, reason: 'Already closed' }; if (st.es[target]) return { ok: false, reason: 'Interlock: earthing switch closed – open it first' }; return { ok: true, motor: c.motor }; }
    if (action === 'cb_open') return st[target] === 'closed' ? { ok: true, motor: c.motor } : { ok: false, reason: 'Already open' };
    if (action === 'es_close') {
      if (st.es[target]) return { ok: false, reason: 'Already earthed' };
      if (st[target] === 'closed') return { ok: false, reason: 'Interlock: breaker closed – open it first' };
      if (c.role === 'incomer') return { ok: false, reason: 'Interlock: incoming cable is live from the POI. Earthing needs the remote end opened and voltage absence confirmed.' };
      return { ok: true, motor: c.esMotor };
    }
    if (action === 'es_open') return st.es[target] ? { ok: true, motor: c.esMotor } : { ok: false, reason: 'Already open' };
    return { ok: false, reason: 'Unknown action' };
  }
  function operate(target, action) {
    const chk = canOperate(target, action); if (!chk.ok) return chk;
    if (target.startsWith('U')) {
      const u = U(+target.slice(1));
      if (action === 'h2_open') { u.rmu.H02 = 'open'; mvDo(`RMU-${u.n} H02`, 'OPEN'); pcsStop(u); if (S.prog) S.prog.scope = S.prog.scope.filter(n => n !== u.n); log('warn', `BESS#${u.n} RMU H02 opened by operator`); }
      if (action === 'h2_close') { u.rmu.H02 = 'closed'; mvDo(`RMU-${u.n} H02`, 'CLOSE'); log('info', `BESS#${u.n} RMU H02 closed`); }
      if (action === 'es_close') { u.rmu.es = true; mvDo(`RMU-${u.n} ES`, 'CLOSED (manual, confirmed)'); log('maint', `BESS#${u.n} RMU earthing switch closed (manual)`); }
      if (action === 'es_open') { u.rmu.es = false; mvDo(`RMU-${u.n} ES`, 'OPEN (manual, confirmed)'); log('info', `BESS#${u.n} RMU earthing switch opened (manual)`); }
      return { ok: true, manual: chk.motor === false };
    }
    const st = S.station, c = cellOf(target);
    const what = c.role === 'incomer' ? 'whole site' : `Feeder ${c.feeder} (BESS#${topo.feeders[c.feeder].units.join(', #')})`;
    if (action === 'cb_open') { st[target] = 'open'; mvDo(`MV-${target}`, 'OPEN'); log('warn', `${target} opened · ${what} de-energised`); if (S.prog) log('info', 'Dispatcher recalculated the setpoint over the remaining PCS'); }
    if (action === 'cb_close') { st[target] = 'closed'; mvDo(`MV-${target}`, 'CLOSE'); log('info', `${target} closed · ${what} energised`); }
    if (action === 'es_close') { st.es[target] = true; mvDo(`MV-${target} ES`, `CLOSED${c.esMotor ? '' : ' (manual, confirmed)'}`); log('maint', `${target} earthing switch closed · ${what} cable earthed`); }
    if (action === 'es_open') { st.es[target] = false; mvDo(`MV-${target} ES`, `OPEN${c.esMotor ? '' : ' (manual, confirmed)'}`); log('info', `${target} earthing switch opened`); }
    return { ok: true, manual: chk.motor === false };
  }

  /* ════════ physics + control step ════════ */
  function step(dt) {
    S.t += dt; S.hb = (S.hb + dt) % 65536;
    tickSeqs();
    // scheduled FL-02 programs: start at their time (permissives are checked again at start)
    S.sched ??= [];
    for (const x of S.sched.filter(x => S.t >= x.at)) {
      S.sched = S.sched.filter(y => y !== x);
      const r = command(x.cmd);
      log(r.ok ? 'info' : 'warn', `Scheduled ${x.label} ${r.ok ? 'started' : 'NOT started – ' + r.reason}`);
    }
    const E = computeEnergization(topo, S), G = computeEarthing(topo, S);
    // BSC limits (SPC near SOC limits, TPC above 27 °C)
    S.units.forEach(u => u.banks.forEach(b => {
      const tpc = b.tmax > 27 ? clamp(1 - (b.tmax - 27) / 6, 0.3, 1) : 1;
      b.chgLimit = b.online ? PMAX * clamp((L.socMax - b.soc) / 1.5, 0, 1) * tpc : 0;
      b.disLimit = b.online ? PMAX * clamp((b.soc - L.socMin) / 1.5, 0, 1) * tpc : 0;
    }));
    // calibration scheduler (FL-04): start when time reached and the group is available
    S.units.forEach(u => {
      if (u.cal.status === 'scheduled' && S.t >= u.cal.schedule) {
        const why = groupCheck(u, E, G).filter(w => w !== 'calibration overdue' && w !== 'calibration running');
        if (why.length) { u.cal.step = `Waiting: ${why.join(', ')}`; return; }
        u.cal.status = 'running'; u.cal.phase = 'checks'; u.cal.phaseStart = S.t; u.mode = 'calibration';
        if (S.prog) S.prog.scope = S.prog.scope.filter(n => n !== u.n);
        trace(`DC-${u.n}`, '-', '', 1, 'Calibration start request → DC block');
        log('info', `Calibration started · BESS#${u.n} (DC block sequence)`);
      }
      if (u.cal.status === 'running') {
        const c = u.cal, el = S.t - c.phaseStart;
        if (u.mode !== 'calibration') { c.status = 'failed'; c.step = 'Aborted (group left calibration)'; log('alarm', `Calibration failed · BESS#${u.n}`); return; }
        if (c.phase === 'checks') { c.step = 'DC block: checking avg cell voltage, pack temperature, PBMS status'; if (el > 60) { c.phase = 'idle'; c.phaseStart = S.t; } }
        else if (c.phase === 'idle') { c.step = `DC block: minimum idle time ${mmss(Math.max(0, 900 - el))} left`; if (el > 900) { c.phase = 'charge'; c.phaseStart = S.t; } }
        else if (c.phase === 'charge') { c.step = 'DC block: upper-area calibration charge (low current)'; if (u.banks.every(b => b.soc >= L.socMax - 0.05 || b.online === 0)) { c.phase = 'hold'; c.phaseStart = S.t; } }
        else if (c.phase === 'hold') { c.step = `DC block: upper-area hold ${mmss(Math.max(0, 1200 - el))}`; if (el > 1200) {
          c.status = 'done'; c.lastT = S.t; c.request = null; c.schedule = null; c.step = 'Calibration complete (reported by DC block)';
          u.banks.forEach(b => { b.recal = 0; b.dvmV = 14 + rnd() * 8; b.restSince = S.t; }); u.mode = 'normal'; pcsStandby(u);
          S.faults.filter(f => f.unit === u.n && f.kind === 'cal-overdue' && f.state === 'active').forEach(f => { f.state = 'resolved'; f.resolvedAt = S.t; f.note = 'Calibration completed'; f.resolvedBy = 'PMS (automatic)'; fh(f, 'resolved', 'cleared automatically – calibration completed', 'PMS'); });
          log('info', `Calibration successful · BESS#${u.n} · status stored`); } }
      }
      // calibration overdue → fault, inhibit (no isolation)
      if (S.t - u.cal.lastT > L.calibrationIntervalDays * DAY && !S.faults.some(f => f.unit === u.n && f.kind === 'cal-overdue' && f.state === 'active') && u.mode !== 'maintenance')
        raiseFault(u, { kind: 'cal-overdue', sev: 'warn', isolate: false, title: `BESS#${u.n} calibration overdue`, source: 'PMS', reg: 'PMS calibration register', detail: 'Periodic calibration interval exceeded. Charge/discharge is inhibited until calibration completes.' });
      if (u.banks.some(b => b.recal > 0) && !u.cal.request && u.cal.status !== 'running') u.cal.request = 'Cell voltage deviation (BSC 30107)';
    });
    // dispatcher (FL-02) – POI closed loop: the setpoint is what the H03 meter must read
    const P = S.prog, dir = P?.dir, auxMW = S.aux.live ? S.aux.kW / 1000 : 0;
    let eligible = [];
    if (P && P.phase === 'run') {
      const ok = P.scope.map(U).filter(u => u.mode === 'normal' && E.units[u.n].trLive && !G.units[u.n].trE);
      ok.forEach(u => u.pcs.forEach((p, i) => {
        const b = u.banks[i];
        if (p.state === 'fault' || p.state === 'off' || b.online === 0 || !b.cb) return;
        const notDone = dir === 'chg' ? b.soc < P.target - 0.005 : b.soc > P.target + 0.005;
        if (notDone) eligible.push([u, p, b]);
      }));
      // feed-forward: POI = Σ PCS · η (export) or Σ PCS / η (import), minus the AUX load; trim integrates the residual H03 error
      const spPoi = dir === 'dis' ? P.sp : -P.sp, gross = spPoi + auxMW;
      const settled = eligible.every(([, p]) => Math.abs(p.p - p.pt) < 0.005 && (p.state === dir));
      if (settled && eligible.length && S.poiMW != null) S.trim = clamp(S.trim + (spPoi - S.poiMW) * Math.min(1, dt / 20), -0.6, 0.6);
      // basis 'pcs' (branch dispatch): the setpoint is the Σ PCS power itself – no loss / AUX correction, no H03 trim
      if (P.basis === 'pcs') S.trim = 0;
      const pcsTotal = P.basis === 'pcs' ? P.sp : Math.abs((gross >= 0 ? gross / ETA : gross * ETA) + S.trim);
      const qE = P.rq?.mode === 'q' ? Math.abs(P.rq.qEach) : 0, sMax = PMAX;    // PCS apparent power 1.725 MVA
      const caps = eligible.map(([, p, b]) => Math.min(PMAX * (p.limited ? 0.5 : 1), dir === 'chg' ? b.chgLimit : b.disLimit, P.rq?.prio === 2 ? Math.sqrt(Math.max(0, sMax ** 2 - qE ** 2)) : Infinity));
      const order = caps.map((c, i) => i).sort((a, b) => caps[a] - caps[b]);
      let rem = pcsTotal, left = order.length; const alloc = new Array(caps.length).fill(0);
      for (const i of order) { const g = Math.min(caps[i], rem / left); alloc[i] = g; rem -= g; left--; }
      P.pcsTotal = pcsTotal;
      eligible.forEach(([u, p], i) => { const kw = Math.round(alloc[i] * 1000) * (dir === 'chg' ? -1 : 1); if (Math.abs(kw - (p.lastKw ?? 0)) > 25) { pcsW(u, p, 0x0e19, kw, `S06 Active power = ${kw} kW`); p.lastKw = kw; } p.pt = alloc[i]; });
    }
    S.units.forEach(u => u.pcs.forEach((p, i) => {
      const b = u.banks[i];
      if (p.state === 'fault' || p.state === 'off') { p.pt = 0; return; }
      if (!E.units[u.n].trLive) { p.state = 'stby'; p.pt = 0; return; }
      if (u.mode === 'calibration' && u.cal.phase === 'charge' && b.soc < L.socMax - 0.005 && b.online) { p.state = 'chg'; p.pt = Math.min(0.45, b.chgLimit); return; }
      if (eligible.find(x => x[1] === p)) { p.state = dir; return; }
      p.pt = 0;
      const inScope = P && P.scope.includes(u.n);
      p.state = inScope && (P.phase === 'rest' || b.restSince != null) ? 'rest' : 'stby';
    }));
    // ambient (outside cabinet, HVAC 0x100C): diurnal, peak ~15:00
    // ambient: fixed value, or a daily profile around the set mean (peak 15:00) – both set in Admin › Site parameters
    S.amb = S.params.ambMode === 'fixed' ? S.params.ambC : S.params.ambC + S.params.ambSwing / 2 * Math.sin(2 * Math.PI * (S.t / DAY - 0.375));
    S.aux.live = E.aux;
    // integrate
    S.units.forEach(u => u.pcs.forEach((p, i) => {
      const b = u.banks[i], run = p.state === 'chg' || p.state === 'dis';
      p.p += (p.pt - p.p) * Math.min(1, dt / 3); if (!run) p.p = 0;
      const pw = run ? p.p : 0;
      if (P && run && P.scope?.includes(u.n)) P.e = (P.e ?? 0) + pw * dt / 3600;
      if (p.state === 'dis') b.soc -= pw * dt / 3600 / b.cap * 100 / 0.975;
      if (p.state === 'chg') b.soc += pw * dt / 3600 / b.cap * 100 * 0.975;
      const before = b.restSince;
      if (b.soc >= L.socMax - 0.01) { b.soc = Math.min(b.soc, L.socMax); if (S.params.restOn && (p.state === 'chg' || (P?.dir === 'chg' && P.scope.includes(u.n) && P.target >= L.socMax))) b.restSince ??= S.t; }
      if (b.soc <= L.socMin + 0.01) { b.soc = Math.max(b.soc, L.socMin); if (S.params.restOn && (p.state === 'dis' || (P?.dir === 'dis' && P.scope.includes(u.n) && P.target <= L.socMin))) b.restSince ??= S.t; }
      if (before == null && b.restSince != null && P && P.scope.includes(u.n) && eligible.length) log('info', `BESS#${u.n}-${b.id} reached SOC ${f1(b.soc)} % · PCS-${u.n}${b.id} resting, power redistributed`);
      const iRack = pw * 1e6 / Math.max(1000, b.vdc || 1300) / UN.racksPerBank;                       // A per rack (3 parallel cells)
      b.vdc = clamp(UN.cellsSeries * (ocv(b.soc) + (p.state === 'chg' ? 1 : p.state === 'dis' ? -1 : 0) * iRack / 3 * 1.7e-3) + (rnd() - 0.5) * 0.3, UN.dcRangeV[0], UN.dcRangeV[1]);
      b.idc = (p.state === 'chg' ? -1 : 1) * pw * 1e6 / b.vdc;
      p.vac = E.units[u.n].trLive ? UN.pcsAcV * (1 + (rnd() - 0.5) * 0.004) : 0;

      /* ── thermal: racks ↔ zone air ↔ HVAC (4 × MC90 inverter units per busbar zone) ── */
      const load = pw / PMAX;
      b.loadF += (load * load - b.loadF) * Math.min(1, dt / 900);                 // I²R heat, lagged by the rack thermal mass
      b.off = b.hot >= 0 ? clamp(b.off + (pw > 0.9 ? 0.0006 : -0.0010) * dt, 0.3, b.offMax ?? 4.5) : 0;
      /* ── linear thermal model (per DC bus: battery node Tb + air node Ta, see topology.unit.thermal) ── */
      const TH = UN.thermal, PR = S.params, NB = UN.banks.length, RPB = UN.racksPerBank, SPB = RPB / 2, C = HV.control, c = u.ctrl, powered = S.aux.live;
      const qGen = PR.qGenMaxKW / NB * Math.pow(Math.min(1, pw / PMAX), PR.genExp);
      b.qGen = qGen; b.loadF = Math.min(1, pw / PMAX);
      // HVAC – all 8 units synchronised: one demand for the container, computed once from both buses
      if (i === 0) {
        const tbMax = Math.max(...u.banks.map(x => x.tmax)), tbMin = Math.min(...u.banks.map(x => x.tmin));
        const taMax = Math.max(...u.banks.map(x => x.Ta)), taMin = Math.min(...u.banks.map(x => x.Ta));
        const tCtl = Math.max(tbMax, taMax);                                   // keep cells and room ≤ 25 °C
        const cs = c.coolSet ?? C.coolStartC, hs = c.heatSet ?? C.heatStartC;
        let cdT = clamp((tCtl - cs) / 2, 0, 1);
        if (tCtl <= cs - 1) cdT = 0;
        if (taMin <= L.tempMin + 0.2 || tbMin <= L.tempMin + 0.2) cdT = 0;       // never cool below 19 °C
        const tLow = Math.min(taMin, tbMin);
        let hdT = tLow < hs ? clamp((hs - tLow) / 1.5, 0.25, 1) : tLow >= hs + 1 ? 0 : c.hd;
        if (cdT > 0.02) hdT = 0;
        c.cd += (cdT - c.cd) * Math.min(1, dt / 60); c.hd += (hdT - c.hd) * Math.min(1, dt / 60);
        const wantC = c.cd >= 0.05, wantH = !wantC && c.hd >= 0.12;
        if ((wantC !== c.comp || wantH !== c.heat) && S.t - c.lastSw >= 180) { c.comp = wantC; c.heat = wantH; c.lastSw = S.t; }
        c.pct = c.comp ? clamp(c.cd, C.minPct, 1) : 0; c.room = taMax; c.roomMin = taMin;
        const cop = clamp(2.6 * (1 + 0.025 * (35 - S.amb)), 1.5, 5);
        u.hvac.forEach(h => {
          h.powered = powered;
          if (!powered) { h.status = 3; h.comp = h.heater = h.inFan = h.outFan = false; h.pct = 0; h.qc = h.qh = 0; if (!h.alarms.includes('AC power failure')) h.alarms = ['AC power failure']; h.kW = 0; return; }
          h.alarms = h.alarms.filter(x => x !== 'AC power failure'); h.status = h.forced ? 1 : h.on ? 2 : 1; h.inFan = h.on && !h.forced;
          const fc = h.force === 'cool', fh = h.force === 'heat';
          const comp = h.on && !h.forced && (fc || (c.comp && !fh)); if (comp && !h.comp) h.compStarts++;
          h.comp = comp; h.pct = comp ? (fc ? 1 : c.pct) : 0; h.heater = h.on && !h.forced && (fh || (c.heat && !fc)); h.outFan = h.comp;
          h.qc = h.comp ? PR.coolKW / HV.perContainer * h.pct : 0;            // thermal kW removed by this unit
          h.qh = h.heater ? TH.heatKW / HV.perContainer : 0;
          h.kW = 0.03 + (h.inFan ? 0.2 : 0) + (h.comp ? Math.max(0.4, h.qc / cop) : 0) + (h.heater ? HV.heaterKW : 0);
          h.cop = h.comp ? h.qc / Math.max(0.4, h.qc / cop) : 0;
        });
      }
      const hvB = u.hvac.filter(h => h.zone === b.id);
      const qCool = hvB.reduce((a, h) => a + h.qc, 0), qHeat = hvB.reduce((a, h) => a + h.qh, 0);
      const sun = Math.max(0, Math.sin(Math.PI * ((S.t / 3600 % 24) - 6) / 12));
      const Cb = TH.cBattKJK / NB, Ca = TH.cAirKJK / NB, UAba = TH.uaBattAirKWK / NB, UAw = TH.uaWallKWK / NB;
      const qBA = UAba * (b.Tb - b.Ta);
      b.Tb += (qGen - qBA) / Cb * dt;
      b.Ta += (qBA + UAw * (S.amb - b.Ta) + (PR.solar ? TH.solarKW / NB * sun : 0) + TH.intKW / NB - qCool + qHeat) / Ca * dt;
      b.qCool = qCool; b.qHeat = qHeat; b.air = b.Ta; b.cd = c.cd; b.hd = c.hd;
      // sections (2 HVAC + 4 racks each) share the bus nodes – the target is that every rack and every HVAC does the same thing
      b.sec.forEach((sc, j) => { sc.air = b.Ta + sc.off; });
      hvB.forEach(h => {
        const sa = b.sec[(h.id - 1) % 2].air;
        h.supplyT = h.comp ? sa - h.qc / TH.airflowKWK : h.heater ? sa + h.qh / TH.airflowKWK : sa + 0.2;
        h.evapT += ((h.comp ? h.supplyT - 3.5 : sa) - h.evapT) * Math.min(1, dt / 60);
        h.condT += ((h.comp ? S.amb + 6 + 8 * h.pct : S.amb + 1) - h.condT) * Math.min(1, dt / 60);
        h.returnT = sa + (rnd() - 0.5) * 0.1;
        h.inRpm = h.inFan ? 1450 + Math.round((rnd() - 0.5) * 20) : 0; h.outRpm = h.outFan ? Math.round(700 + 650 * h.pct + (rnd() - 0.5) * 20) : 0;
        h.acV = h.powered ? 230 + (rnd() - 0.5) * 2 : 0; h.rh = clamp(h.rh + (h.comp ? -0.002 * h.pct : 0.001) * dt, 28, 55);
        if (h.inFan) h.runH += dt / 3600; if (h.comp) h.compH += dt / 3600;
      });
      // racks: bus battery temperature + small fixed position offset + load-dependent spread (JF1) + demo hot spot
      b.off = b.hot >= 0 ? clamp(b.off + (pw > 0.9 ? 0.0006 : -0.0010) * dt, 0.3, b.offMax ?? 4.5) : 0;
      const dLoad = qGen / UAba;                                              // battery-to-air rise at this load
      const spread = spreadFor(b.loadF, true);
      b.rk.forEach((rk, r) => {
        const hotOff = r === b.hot ? b.off : 0, sp = spread * (r === b.hot ? 1.35 : 1);
        rk.Tm = b.Tb + rk.pos + (rk.gain - 1) * 0.4 * dLoad + hotOff;
        rk.packs = packTemps(rk.Tm, sp, UN.rack.packs, rk.no);
        let iMax = 0, iMin = 0; rk.packs.forEach((t, k) => { if (t > rk.packs[iMax]) iMax = k; if (t < rk.packs[iMin]) iMin = k; });
        rk.tmax = rk.packs[iMax] + sp * 0.18; rk.tmin = rk.packs[iMin] - sp * 0.12; rk.tavg = rk.packs.reduce((a, x) => a + x, 0) / rk.packs.length;
        rk.tLoc = { max: iMax + 1, min: iMin + 1, smax: 1 + ((rk.no * 3 + iMax) % 4), smin: 1 + ((rk.no + iMin * 5) % 4) };   // sensor ID TH1–TH4 (rack +25 = 4 per pack)
        rk.mods = moduleTemps(rk.packs[iMax], sp);
      });
      b.tmax = Math.max(...b.rk.map(r => r.tmax)); b.tmin = Math.min(...b.rk.map(r => r.tmin)); b.tavg = b.rk.reduce((a, r) => a + r.tavg, 0) / b.rk.length;
      b.racks = b.rk.map(r => r.tmax);
      // hot-rack protection (EMS rule: limit the PCS to 50 % above derateC, release below derateReleaseC)
      if (b.hot >= 0) {
        const rackT = b.rk[b.hot].tmax;
        if (!p.limited && rackT >= L.derateC && u.mode === 'normal') { p.limited = true; log('alarm', `BESS#${u.n}-${b.id} rack ${b.hot + 1} ${f1(rackT)} °C > ${L.derateC} °C`); log('warn', `PMS: PCS-${u.n}${b.id} limited to 50 %`); }
        if (p.limited && rackT < L.derateReleaseC) { p.limited = false; log('info', `BESS#${u.n}-${b.id} rack ${b.hot + 1} below ${L.derateReleaseC} °C · PCS-${u.n}${b.id} limit released`); }
      }
      if (b.tmax >= L.tripC && u.mode === 'normal') {
        raiseFault(u, { kind: 'rack-ot', bank: b.id, title: `BESS#${u.n}-${b.id} rack over-temperature ${f1(b.tmax)} °C`, source: `BSC-${u.n}${b.id}`, reg: 'PMS rule: rack max pack temperature (rack +89) ≥ trip limit – BSC flags OT only from 49 °C (+70 b9)', detail: `Rack temperature above the ${L.tripC} °C trip limit. Check HVAC and the hot rack before resolving.` });
      }
      /* ── racks on the busbar: SOC, current sharing, voltage ── */
      const n = b.online;
      b.rk.forEach((rk, r) => {
        rk.soc = clamp(b.soc + rk.so * (0.4 + 0.6 * Math.abs(b.soc - 50) / 50), 0, 100);
        rk.i = n && rk.mc !== false ? b.idc / n * rk.w : 0;
        rk.v = n ? b.vdc + rk.i * 0.004 + (rnd() - 0.5) * 0.3 : UN.cellsSeries * ocv(rk.soc);
        const cv = rk.v / UN.cellsSeries, dv = b.dvmV / 1000 * (0.55 + 0.45 * ((r * 37) % 8) / 7);
        rk.cvmax = cv + dv * 0.55; rk.cvmin = cv - dv * 0.45; rk.soh = b.soh + rk.sohOff;
        rk.state = b.bscState === 6 ? 13 : n ? 9 : 11;
      });
      b.dvmV = clamp(b.dvmV + (rnd() - 0.5) * 0.4 * Math.sqrt(dt / 10), b.dvmV > 50 ? 55 : 12, b.dvmV > 50 ? 70 : 32);
      const it = run ? 38 + pw * 7 : p.state === 'fault' ? 62 : 28;
      p.igbtC += (it - p.igbtC) * Math.min(1, dt / (p.state === 'fault' ? 1500 : 120)) + (rnd() - 0.5) * 0.1;
      // further PCS measurements (Wattox map A33…A86): phase IGBTs, reactor, cavity, Q, efficiency, daily energy
      p.igbt = [p.igbtC, p.igbtC + 0.9 * pw / PMAX + 0.3, p.igbtC - 0.5, p.igbtC + 0.4 * pw / PMAX - 0.2];
      p.reactorT += ((run ? 34 + 30 * (pw / PMAX) ** 1.5 : S.amb + 4) - p.reactorT) * Math.min(1, dt / 600);
      p.cavityT += ((run ? S.amb + 9 + 7 * pw / PMAX : S.amb + 4) - p.cavityT) * Math.min(1, dt / 900);
      // Q: S07 constant Q or S08 constant PF of the running FL-02 (else 0), limited by the 1.725 MVA rating per S05 priority
      let qs = 0; const rq = run && P?.scope?.includes(u.n) ? P.rq : null;
      if (rq?.mode === 'q') qs = rq.qEach; else if (rq?.mode === 'pf' && Math.abs(rq.pf) < 1) qs = Math.sign(rq.pf) * pw * Math.tan(Math.acos(Math.abs(rq.pf)));
      if (run && Math.hypot(pw, qs) > PMAX) { if ((rq?.prio ?? 0) === 1) qs = Math.sign(qs) * Math.sqrt(Math.max(0, PMAX ** 2 - pw ** 2)); else if ((rq?.prio ?? 0) === 0) qs *= PMAX / Math.hypot(pw, qs); }
      p.q = run ? qs + (rnd() - 0.5) * 0.012 : 0;
      p.eff = run ? 0.985 - 0.012 * (1 - pw / PMAX) ** 2 - 0.004 * (1 - Math.min(1, pw / 0.2)) : 0;   // conversion efficiency AC/DC
      if (p.state === 'dis') p.eDis += pw * 1000 * dt / 3600; if (p.state === 'chg') p.eChg += pw * 1000 * dt / 3600;
      p.pump = p.state !== 'off'; p.fans = run ? (pw > 0.9 ? 2 : 1) : 0;
      if (!p.h.length || S.t - p.h[p.h.length - 1].t >= 30) { p.h.push({ t: S.t, p: (p.state === 'chg' ? -1 : 1) * pw, sp: (p.state === 'chg' ? -1 : 1) * (run ? p.pt : 0), q: p.q, igbt: Math.max(...p.igbt), reactor: p.reactorT }); while (S.t - p.h[0].t > 4 * 3600) p.h.shift(); }
    }));
    S.units.forEach(u => u.banks.forEach(b => {
      const h = b.hist; if (!h.length || S.t - h[h.length - 1][0] >= 30) h.push([S.t, b.tmax]);
      while (h.length && S.t - h[0][0] > 660) h.shift();
      const ref = h.find(x => S.t - x[0] <= 600) || h[0];
      b.dTdt10 = ref ? (b.tmax - ref[1]) * (600 / Math.max(60, S.t - ref[0])) : 0;
    }));
    // program progression (the plant controller program never ends by itself)
    if (P && P.phase === 'run' && P.type !== 'plant') {
      const pool = P.scope.map(U).filter(u => u.mode === 'normal' && E.units[u.n].trLive && u.pcs.some((p, i) => p.state !== 'fault' && p.state !== 'off' && u.banks[i].online));
      if (!pool.length) { S.prog = null; autoStandby(P.scope, 'Charge / Discharge stopped: no available PCS left in scope', 'warn'); }
      else if (P.stop?.kind === 'time' && S.t >= P.stop.at) { S.prog = null; autoStandby(P.scope, `Charge / Discharge end time ${hm(P.stop.at)} reached · ${f1(P.e)} MWh`); }
      else if (P.stop?.kind === 'energy' && P.e >= P.stop.mwh - 1e-4) { S.prog = null; autoStandby(P.scope, `Charge / Discharge energy ${f1(P.stop.mwh)} MWh reached`); }
      else if (!pool.some(u => u.banks.some((b, i) => u.pcs[i].state !== 'fault' && u.pcs[i].state !== 'off' && b.online && (dir === 'chg' ? b.soc < P.target - 0.005 : b.soc > P.target + 0.005)))) {
        const full = P.target >= L.socMax ? 'max' : P.target <= L.socMin ? 'min' : null;
        if (full && !S.params.restOn) { S.lastFull[full] = S.t; S.prog = null; autoStandby(P.scope, `${full === 'max' ? 'Full charge' : 'Full discharge'} complete · SOC ${f1(P.target)} % · rest time not applied`); }
        else if (full) { S.lastFull[full] = S.t; P.phase = 'rest'; P.phaseStart = S.t; P.scope.forEach(n => U(n).banks.forEach(b => (b.restSince ??= S.t))); autoStandby(P.scope, `${full === 'max' ? 'Full charge' : 'Full discharge'} complete · SOC ${f1(P.target)} % · rest timer started`); }
        else { S.prog = null; autoStandby(P.scope, `Charge / Discharge target SOC ${f1(P.target)} % reached`); }
      }
    }
    S.units.forEach(u => fssStep(u, dt));
    // auxiliary consumption per container (AUX panel feeders) + station
    let auxKW = 0;
    S.units.forEach(u => {
      const live = S.aux.live, a = u.auxKW;
      // loads per container from GDESS Calculation_BESS_03.02.2026 › AUX Power Requirement (nominal kVA ≈ kW, PF ≥ 0.95)
      const AL = Object.fromEntries(UN.auxLoads.map(x => [x.key, x.kVA]));
      a.hvac = u.hvac.reduce((x, h) => x + h.kW, 0);
      a.fans = live ? u.banks.reduce((x, b) => x + AL.fans / UN.banks.length * (b.online ? 0.2 + 0.8 * Math.sqrt(b.loadF) : 0.05), 0) : 0;   // rack fans follow rack heat
      a.ctl = live ? (AL.rackCtl * 0.85 + AL.ctl * 0.6 + AL.bsc + AL.fss) * (1 + (rnd() - 0.5) * 0.02) : 0;                                 // UPS-backed control
      a.dccb = live ? AL.dccb * 0.15 : 0;                                                                                                // DC breaker controllers, standby
      a.light = live && ['maintenance', 'maint-pending', 'maint-exit'].includes(u.mode) ? AL.light : 0;                                   // lights on when crew is inside
      a.total = a.hvac + a.fans + a.ctl + a.dccb + a.light;
      u.auxKWh += a.total * dt / 3600; auxKW += a.total;
    });
    S.aux.stationKW = S.aux.live ? 2.4 + (rnd() - 0.5) * 0.1 : 0;
    auxKW += S.aux.stationKW;
    if (Math.floor((S.t - dt) / DAY) !== Math.floor(S.t / DAY)) S.units.forEach(u => { u.auxKWh = 0; u.pcs.forEach(p => (p.eDis = p.eChg = 0)); });
    S.aux.kW = auxKW; S.aux.kvar = S.aux.live ? auxKW * 0.32 : 0; S.aux.eKWh += auxKW * dt / 3600;
    S.aux.v = S.aux.live ? 400 + (rnd() - 0.5) * 3 - auxKW * 0.02 : 0;
    S.aux.iA = S.aux.live ? Math.hypot(auxKW, S.aux.kvar) * 1000 / (Math.sqrt(3) * S.aux.v) : 0;
    S.aux.pf = S.aux.live && auxKW ? auxKW / Math.hypot(auxKW, S.aux.kvar) : 1;
    // station measurements
    const sum = fn => S.units.filter(fn).reduce((a, u) => a + u.pcs.reduce((x, p) => x + (p.state === 'dis' ? p.p : p.state === 'chg' ? -p.p : 0), 0), 0);
    const pAll = sum(() => true), poi = (pAll >= 0 ? pAll * ETA : pAll / ETA) - (S.aux.live ? auxKW / 1000 : 0);
    const stn = S.station, m = S.meter;
    stn.kV = E.bus ? topo.station.nominalKV + 0.08 + poi * 0.003 + (rnd() - 0.5) * 0.04 : 0;
    // grid frequency: mean-reverting random walk (ENTSO-E-like noise ±20–40 mHz)
    S.fHz = (S.fHz ?? 50) + (50 - (S.fHz ?? 50)) * Math.min(1, dt / 90) + (rnd() - 0.5) * 0.012 * Math.sqrt(dt);
    stn.hz = E.bus ? S.fHz : 0;
    // reactive power at H03: cable charging (capacitive, +) minus transformer magnetising / leakage (grows with load²) plus the PCS Q
    const qPcs = S.units.reduce((a, u) => a + u.pcs.reduce((x, p) => x + p.q, 0), 0);
    const q = E.bus ? 0.32 - 0.06 * S.units.filter(u => E.units[u.n].trLive).length / S.units.length - 1.4 * (poi / (topo.powerMW || 30)) ** 2 + qPcs + (rnd() - 0.5) * 0.02 : 0;
    const amps = (pMW, qM = 0) => (stn.kV > 1 ? Math.hypot(pMW, qM) * 1e3 / (Math.sqrt(3) * stn.kV) : 0);
    const iT = amps(poi, q);
    stn.iA = { H01: iT, H03: iT, H02: S.aux.live ? amps(auxKW / 1000, S.aux.kvar / 1000) : 0 };
    S.feederMW = {};
    for (const [f, fd] of Object.entries(topo.feeders)) { const fp = sum(u => u.feeder === f) * 0.992; S.feederMW[f] = fp; stn.iA[fd.cell] = amps(fp, q / 2); }
    Object.assign(m, { pMW: poi, qMvar: q, hz: stn.hz, pf: iT ? Math.abs(poi) / Math.hypot(poi, q) : 1, iA: [1.004, 0.997, 0.999].map(x => iT * x), vkV: [1.001, 0.999, 1].map(x => stn.kV * x) });
    if (poi >= 0) m.eExpMWh += poi * dt / 3600; else m.eImpMWh += -poi * dt / 3600;
    S.poiMW = poi;
    S.aux.hz = stn.hz || 50;
    // per-container thermal history (Devices › Battery trend)
    S.units.forEach(u => {
      const th = u.th;
      if (!th.length || S.t - th[th.length - 1].t >= 30) th.push({ t: S.t, amb: S.amb, p: u.pcs.reduce((a, p) => a + (p.state === 'dis' ? p.p : p.state === 'chg' ? -p.p : 0), 0),
        b: u.banks.map(b => { const z = u.hvac.filter(h => h.zone === b.id), on = z.filter(h => h.comp || h.heater);   // per bus: mean of its 2 sections
          return { tmax: b.tmax, tavg: b.tavg, tmin: b.tmin, air: b.air, sup: on.length ? on.reduce((a, h) => a + h.supplyT, 0) / on.length : b.air, cool: b.cd, heat: b.hd, nC: z.filter(h => h.comp).length, nH: z.filter(h => h.heater).length }; }) });
      while (th.length && S.t - th[0].t > 4 * 3600) th.shift();
    });
    // phases + history
    const kind = !S.prog ? 'stby' : S.prog.phase === 'rest' ? 'rest' : S.prog.dir;
    const ph = S.phases[S.phases.length - 1];
    if (!ph || ph.kind !== kind) { if (ph) ph.t1 = S.t; S.phases.push({ t0: S.t, t1: null, kind }); }
    S.sampleAcc += dt;
    if (S.sampleAcc >= 30 || !S.hist.length) {
      S.sampleAcc = 0;
      // LGES: BSC SOC (30055) and pack temperatures (30149/30151) are computed "among online racks" –
      // a BSC with no online rack reports 0, so it is excluded; with no online BSC the sample is a gap.
      const onl = S.units.flatMap(u => u.banks).filter(b => b.online > 0), banks = onl.map(b => b.soc);
      const pcsSum = S.units.reduce((a, u) => a + u.pcs.reduce((x, p) => x + (p.state === 'dis' ? p.p : p.state === 'chg' ? -p.p : 0), 0), 0);
      const b0 = S.units[0]?.banks ?? [];   // first unit's two BSC – the EMS console trends SOC A / SOC B
      S.hist.push({ t: S.t, socA: b0[0]?.online > 0 ? b0[0].soc : null, socB: b0[1]?.online > 0 ? b0[1].soc : null, pdc: b0.reduce((a, b) => a + (b.online > 0 ? b.vdc * b.idc / 1e6 : 0), 0), socAvg: banks.length ? banks.reduce((a, b) => a + b, 0) / banks.length : null, socMin: banks.length ? Math.min(...banks) : null, socMax: banks.length ? Math.max(...banks) : null,
        p: poi, pcs: pcsSum, sp: kind === 'dis' ? S.prog.sp : kind === 'chg' ? -S.prog.sp : 0, q: S.meter.qMvar ?? 0, kv: S.station.kV, hz: S.station.hz, pf: Math.abs(poi) > 0.3 ? S.meter.pf ?? 1 : null,
        limDis: onl.reduce((a, b) => a + b.disLimit, 0), limChg: -onl.reduce((a, b) => a + b.chgLimit, 0),
        tmax: onl.length ? Math.max(...onl.map(b => b.tmax)) : null, tmin: onl.length ? Math.min(...onl.map(b => b.tmin)) : null, aux: S.aux.kW });
      while (S.hist.length && S.t - S.hist[0].t > 6 * 3600) S.hist.shift();
      while (S.phases.length > 1 && S.phases[1].t0 < S.t - 6 * 3600) S.phases.shift();
    }
  }
  function advance(realSec) { let left = realSec * S.speed; while (left > 1e-6) { const d = Math.min(5, left); step(d); left -= d; } }

  /* ════════ views ════════ */
  function unitStatus(u, E, G) {
    const af = S.faults.find(f => f.unit === u.n && f.state === 'active' && f.isolate !== false);
    if (u.mode === 'estop') return { text: af?.kind === 'fss' ? 'FIRE · ISOLATED' : 'E-STOP · ISOLATED', sev: 'alarm' };
    if (u.mode === 'isolated') return { text: `ISOLATED · ${af ? af.kind === 'pcs' ? 'PCS FAULT' : af.kind === 'rack-ot' ? 'OVER-TEMP' : af.kind === 'gas' ? 'GAS ALARM' : 'FAULT' : 'RECOVERING'}`, sev: 'alarm' };
    if (u.mode === 'maintenance' || u.mode === 'maint-pending' || u.mode === 'maint-exit') return { text: u.rmu.es ? 'MAINTENANCE · EARTHED' : 'MAINTENANCE', sev: 'maint' };
    if (u.mode === 'calibration') return { text: 'CALIBRATION', sev: 'info' };
    if (!E.units[u.n].trLive) {
      const fd = topo.feeders[u.feeder];
      const why = S.station.H01 !== 'closed' ? 'H01 OPEN' : S.station[fd.cell] !== 'closed' ? `${fd.cell} OPEN` : 'RMU OPEN';
      return { text: `DE-ENERGISED · ${why}${G.feeders[u.feeder] ? ' · EARTHED' : ''}`, sev: G.feeders[u.feeder] ? 'maint' : 'warn' };
    }
    const d = defaultUnitStatus(viewUnit(u), L);
    if (d.sev) return d;
    const rs = u.banks.map(b => b.restSince).filter(x => x != null);
    if (u.pcs.some(p => p.state === 'rest')) return { text: `REST · ${mmss(S.t - (rs.length ? Math.min(...rs) : S.prog?.phaseStart ?? S.t))}`, sev: null };
    return d;
  }
  const viewUnit = u => ({
    n: u.n, rmu: { ...u.rmu },
    banks: u.banks.map(b => ({ id: b.id, cap: b.cap, soc: b.soc, soh: b.soh, vdc: b.vdc, idc: b.idc, tmax: b.tmax, tmin: b.tmin, tavg: b.tavg, air: b.air, cd: b.cd, hd: b.hd, loadF: b.loadF, dTdt10: b.dTdt10, dvmV: b.dvmV, racks: b.racks.slice(),
      rk: b.rk.map(r => ({ no: r.no, packs: r.packs.slice(), tLoc: { ...r.tLoc }, cvLoc: r.cvLoc, soc: r.soc, soh: r.soh, v: r.v, i: r.i, tmax: r.tmax, tmin: r.tmin, tavg: r.tavg, mods: r.mods.slice(), cvmax: r.cvmax, cvmin: r.cvmin, state: r.state, mc: r.mc !== false && b.online > 0 })),
      Tb: b.Tb, Ta: b.Ta, qGen: b.qGen, qCool: b.qCool, qHeat: b.qHeat, imdK: b.imdK, sec: b.sec.map(x => ({ air: x.air })),
      dcb: b.cb ? 'closed' : 'open', online: b.online, bscState: b.bscState, bscStateText: BSC_STATE[b.bscState], restSince: b.restSince, hot: b.hot, chgLimit: b.chgLimit, disLimit: b.disLimit, recal: b.recal })),
    pcs: u.pcs.map(p => ({ id: p.id, state: p.state, pMW: p.p, ptMW: p.pt, igbtC: p.igbtC, limited: p.limited, alarm: p.alarm, vac: p.vac, estop: p.estop, faultWords: p.faultWords.slice(),
      q: p.q, igbt: p.igbt.slice(), reactorT: p.reactorT, cavityT: p.cavityT, insulK: p.insulK, eDis: p.eDis, eChg: p.eChg, eff: p.eff, pump: p.pump, fans: p.fans, h: p.h })),
    hvac: u.hvac.map(h => ({ ...h, statusText: HVAC_STATUS[h.status], alarms: h.alarms.slice() })),
    ctrl: { ...u.ctrl }, fss: JSON.parse(JSON.stringify(u.fss)), rest: restInfo(u), thermalOk: thermalOk(u),
    auxKW: { ...u.auxKW }, auxKWh: u.auxKWh,
  });
  function getState() {
    const E = computeEnergization(topo, S), G = computeEarthing(topo, S);
    const P = S.prog;
    return {
      t: S.t, clock: hms(S.t), speed: S.speed, plantLock: S.plantLock, adv: { ...(S.adv ?? {}) }, stationName: topo.station.name, params: { ...S.params }, site: { ...S.site }, aux: { ...S.aux }, amb: S.amb, trim: S.trim,
      station: { ...S.station, es: { ...S.station.es }, iA: { ...S.station.iA } }, meter: { ...S.meter },
      poiMW: S.poiMW ?? 0, feederMW: { ...(S.feederMW ?? {}) }, energization: E, earthing: G,
      units: S.units.map(u => ({ ...viewUnit(u), feeder: u.feeder, row: u.row, last: u.last, mode: u.mode, trLive: E.units[u.n].trLive, status: unitStatus(u, E, G),
        th: u.th, cal: { ...u.cal, daysSince: (S.t - u.cal.lastT) / DAY, dueIn: L.calibrationIntervalDays - (S.t - u.cal.lastT) / DAY }, blockers: groupCheck(u, E, G) })),
      program: P ? { ...P, phaseElapsed: S.t - P.phaseStart } : null, sched: (S.sched ?? []).map(x => ({ id: x.id, at: x.at, label: x.label })),
      seqs: S.seqs.map(q => ({ id: q.id, kind: q.kind, label: q.label, status: q.status, units: q.units, startedAt: q.startedAt, doneAt: q.doneAt, idx: q.idx,
        steps: q.steps.map((s, i) => ({ label: s.label, manual: s.manual, state: i < q.idx || s.done ? 'done' : i === q.idx && q.status !== 'done' ? (q.status === 'await' ? 'await' : 'active') : 'todo' })) })),
      faults: S.faults.map(f => ({ ...f, history: (f.history ?? []).slice() })), trace: S.trace, lastFull: { ...S.lastFull }, hist: S.hist, phases: S.phases, log: S.log,
    };
  }

  /* ════════ plant controller interface (demo/plant.js) ════════ */
  /** External POI setpoint for this station (MW at the station meter, + discharge / − charge). Replaces FL-02 while the plant runs an automatic mode. */
  function plantSetpoint(mw, label = 'Plant controller') {
    if (S.site.status !== 'Ready') return { ok: false };
    const sp = Math.abs(mw), dir = mw > 0 ? 'dis' : 'chg';
    if (sp < 0.05) {
      if (S.prog?.type === 'plant') { S.prog = null; S.units.forEach(u => u.pcs.forEach(p => { if (p.state === 'chg' || p.state === 'dis') { p.state = 'stby'; p.pt = 0; } })); }
      return { ok: true };
    }
    const scope = eligibleGroups();
    if (!S.prog || S.prog.type !== 'plant' || S.prog.dir !== dir) {
      S.trim = 0;
      S.prog = { type: 'plant', dir, sp, scope, target: dir === 'chg' ? L.socMax : L.socMin, startedAt: S.t, phase: 'run', phaseStart: S.t, label };
      scope.forEach(n => { const u = U(n); u.banks.forEach(b => (b.restSince = null)); u.pcs.forEach(p => { if (p.state !== 'fault' && p.state !== 'off') pcsW(u, p, 0x0e14, 1, 'S16 Start'); }); });
    } else Object.assign(S.prog, { sp, scope, label });
    return { ok: true };
  }
  function setPlantLock(label) { if ((label || null) !== S.plantLock) { S.plantLock = label || null; log('info', label ? `Plant controller: ${label} · station follows the plant setpoint` : 'Plant controller: Manual · station commands from Charge / Discharge'); if (!label && S.prog?.type === 'plant') plantSetpoint(0); } }
  /** Light-weight summary for the plant controller and the portfolio (no deep copies). */
  function summary() {
    const E = computeEnergization(topo, S), G = computeEarthing(topo, S);
    const ok = S.units.filter(u => !groupCheck(u, E, G).length).map(u => u.n);
    const live = S.units.filter(u => E.units[u.n].trLive && !u.rmu.es).flatMap(u => u.banks), all = S.units.flatMap(u => u.banks);
    const half = UN.containerMWh / UN.banks.length;
    return { t: S.t, poi: S.poiMW ?? 0, q: S.meter.qMvar ?? 0, kV: S.station.kV, hz: S.station.hz, status: S.site.status,
      soc: live.length ? live.reduce((a, b) => a + b.soc, 0) / live.length : 0, soh: all.reduce((a, b) => a + b.soh, 0) / all.length,
      eNow: live.reduce((a, b) => a + b.soc / 100 * half * b.soh / 100, 0), eDis: live.reduce((a, b) => a + Math.max(0, b.soc - L.socMin) / 100 * half * b.soh / 100, 0),
      eChg: live.reduce((a, b) => a + Math.max(0, L.socMax - b.soc) / 100 * half * b.soh / 100, 0),
      avD: availablePoiMW(ok, 'dis'), avC: availablePoiMW(ok, 'chg'), n: S.units.length, first: S.units[0].n, last: S.units[S.units.length - 1].n, eligible: ok.length,
      faults: S.faults.filter(f => f.state === 'active').length, prog: S.prog ? { type: S.prog.type, dir: S.prog.dir, sp: S.prog.sp, phase: S.prog.phase, label: S.prog.label } : null,
      run: S.units.reduce((a, u) => a + u.pcs.filter(p => p.state === 'chg' || p.state === 'dis').length, 0),
      us: S.units.map(u => ({ n: u.n, mode: u.mode, feeder: u.feeder, fault: S.faults.some(f => f.unit === u.n && f.state === 'active'), live: E.units[u.n].trLive,
        soc: u.banks.reduce((x, b) => x + b.soc, 0) / u.banks.length, p: u.pcs.reduce((x, p) => x + (p.state === 'dis' ? p.p : p.state === 'chg' ? -p.p : 0), 0),
        tmax: Math.max(...u.banks.map(b => b.tmax)), rest: u.banks.some(b => b.restSince != null) })),
      feederMW: { ...(S.feederMW ?? {}) }, iA: { ...S.station.iA }, H01: S.station.H01, auxKW: S.aux.kW, bscChg: all.reduce((x, b) => x + b.chgLimit, 0), bscDis: all.reduce((x, b) => x + b.disLimit, 0), bscN: all.length, tmax: Math.max(...all.filter(b => b.online > 0).map(b => b.tmax), -Infinity), cycles: S.units.reduce((x, u) => x + u.pcs.reduce((y, p) => y + p.eDis, 0), 0) / 1000 / (S.units.length * UN.containerMWh * 0.935) };
  }
  /** Step the simulation by `sec` simulated seconds (ignores the speed setting – used by the plant controller). */
  function run(sec, maxStep = 5) { let left = sec; while (left > 1e-6) { const d = Math.min(maxStep, left); step(d); left -= d; } }

  /* ════════ pre-roll (opens the screen in a realistic state) ════════ */
  if (opt.preroll !== false && scenario === 'ndges') {
    S.lastFull.max = 12 * 3600 + 5 * 60;
    if (S.params.restOn) {
      S.prog = { type: 'chgdis', dir: 'chg', sp: 20, scope: S.units.filter(u => u.mode === 'normal').map(u => u.n), target: L.socMax, startedAt: 10 * 3600 + 40 * 60, phase: 'rest', phaseStart: 12 * 3600 + 5 * 60, label: 'Charge 20.0 MW' };
      S.units.forEach(u => u.banks.forEach(b => { if (u.mode === 'normal') b.restSince = S.lastFull.max; }));
    }
    S.log.push({ t: 12 * 3600 + 5 * 60, sev: 'info', msg: `Full charge complete · SOC 97.0 % · ${S.params.restOn ? 'rest timer started' : 'rest time not applied'}` });
    S.log.unshift({ t: 12 * 3600 + 10 * 60, sev: 'maint', msg: `BESS#${UR(9).n} entered maintenance · H02 open, earthing switch closed` });
    const until = (t, fn) => { while (S.t < t) step(Math.min(5, t - S.t)); fn?.(); };
    until(13 * 3600 + 55 * 60, () => command({ type: 'chgdis', dir: 'dis', sp: 15, target: L.socMin, scope: eligibleGroups() }));
    until(14 * 3600 + 5 * 60 + 40, () => injectFault(UR(7).n, 'pcs'));
    until(14 * 3600 + 32 * 60 + 10);
  } else {
    S.units.filter(u => u.mode === 'maintenance').forEach(u => S.log.unshift({ t: S.t, sev: 'maint', msg: `BESS#${u.n} entered maintenance · H02 open, earthing switch closed` }));
  }

  return {
    advance, getState, command, permissives, availableMW, availablePoiMW, eligibleGroups, canOperate, operate, confirmManual, resolveFault, ackFault, injectFault, setActor: a => { actor = a || null; }, note: (sev, msg) => log(sev, msg),
    plantSetpoint, setPlantLock, summary, run, unitNumbers: () => S.units.map(u => u.n), getT: () => S.t,
    setSpeed: v => (S.speed = v), topo,
    params: () => ({ ...S.params }),
    /** Admin › Site parameters: restOn (apply rest time or not), restH, ambMode ('fixed' | 'profile'), ambC, ambSwing, solar, qGenMaxKW, coolKW, genExp. */
    setParams: (p, opt = {}) => { const k = Object.keys(p).filter(x => x in S.params); k.forEach(x => (S.params[x] = p[x]));
      if ('restOn' in p && !p.restOn) { S.units.forEach(u => u.banks.forEach(b => (b.restSince = null))); if (S.prog?.phase === 'rest') { const sc = S.prog.scope; S.prog = null; autoStandby(sc, 'Rest time switched off · groups released'); } } if (k.length && opt.log !== false) log('info', `Site parameters changed: ${k.map(x => `${x} = ${p[x]}`).join(', ')}`); return { ok: true }; },
  };
}
