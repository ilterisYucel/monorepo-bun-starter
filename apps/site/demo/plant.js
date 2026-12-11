/**
 * Plant = one project: BESS MV station simulators + main source (solar / wind / hydro) + collector + plant controller.
 *
 *   POI (collector incomer) = η_col · (Σ BESS station meters + source output)
 *   Grid limit:   POI ≤ connection power – the source is curtailed when the BESS cannot absorb the surplus.
 *   Modes:        manual       – BESS stations take FL-02 commands per station (Operations), source runs free (curtailed at the limit)
 *                 peak         – peak shaving: source output above the peak threshold charges the BESS; when the source is below the
 *                                threshold the BESS discharges (peak − source, ≤ discharge limit) until the reserve SOC.
 *                 arb          – arbitrage: operator conditions on PTF, SMF and the PoC measurement (C.rules). Checked every step in the
 *                                order PoC → SMF → PTF, first match wins → charge / discharge at its MW, capped by C.arbMW and the
 *                                SOC window (reserve … max SOC). No match → BESS setpoint 0.
 * The controller writes one POI setpoint per BESS station (sim.plantSetpoint), split by the available power of each station.
 */
import { createSim } from './sim.js';
import { stationTopo, plantLayout, SOURCE_TYPES } from '../src/projects.js';
import { getMarketDay, arbitragePlan, lastPublishedHour } from '../src/market.js';

const DAY = 86400, ETA_COL = 0.997;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const hms = s => [Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, Math.floor(s) % 60].map(v => String(v).padStart(2, '0')).join(':');

/* ── main source models ── */
function createSource(lay, seed) {
  let x = seed >>> 0 || 7; const rnd = () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296);
  const units = Array.from({ length: lay.units }, (_, i) => ({ i, id: `${lay.prefix}-${String(i + 1).padStart(2, '0')}`, station: lay.stations.findIndex(s => s.units.includes(i)),
    avail: 1, derate: 1, state: 'run', p: 0, pAvail: 0, pDc: 0, q: 0, t: 30, eDay: 0 }));
  if (lay.type === 'solar' && units[10]) { units[10].derate = 0.5; units[10].note = 'Derated 50 % · cooling fan fault'; }
  const S = { cloud: 1, cloudT: 1, wind: 8.5, flow: 0.72, irr: 0, tMod: 20, pAvail: 0, p: 0, curtail: 0, eDay: 0, eCurt: 0 };
  function step(dt, t, limitMW) {
    const h = (t % DAY) / 3600;
    let pu = 0;
    if (lay.type === 'solar') {
      // clear-sky (Antalya, October) × slow cloud process
      const sun = h > 6.6 && h < 17.9 ? Math.sin(Math.PI * (h - 6.6) / 11.3) : 0;
      if (rnd() < dt / 1800) S.cloudT = rnd() < 0.25 ? 0.55 + rnd() * 0.3 : 0.93 + rnd() * 0.07;
      S.cloud += (S.cloudT - S.cloud) * Math.min(1, dt / 240);
      S.irr = 1000 * Math.pow(sun, 1.25) * 0.88 * S.cloud;
      S.tMod += ((22 + S.irr * 0.03) - S.tMod) * Math.min(1, dt / 600);
      pu = S.irr / 1000 * (1 - 0.004 * Math.max(0, S.tMod - 25)) * 0.985;           // per MWp → AC before clipping
    } else if (lay.type === 'wind') {
      S.wind = clamp(S.wind + (9 - S.wind) * Math.min(1, dt / 3600) + (rnd() - 0.5) * 0.25 * Math.sqrt(dt), 0, 28);
      const v = S.wind; pu = v < 3 || v > 25 ? 0 : v >= 12.5 ? 1 : ((v - 3) / 9.5) ** 3;
    } else if (lay.type === 'hydro') {
      S.flow = clamp(S.flow + (0.72 - S.flow) * Math.min(1, dt / 7200) + (rnd() - 0.5) * 0.004 * Math.sqrt(dt), 0.3, 1);
      pu = S.flow;
    }
    // per unit available power
    let tot = 0;
    units.forEach(u => {
      const cap = lay.type === 'solar' ? lay.unitCap : lay.unitCap;
      u.pDc = lay.type === 'solar' ? cap * S.irr / 1000 : 0;
      u.pAvail = u.state === 'run' ? Math.min(lay.unitMVA * u.derate, cap * pu * (0.985 + ((u.i * 37) % 10) / 700)) : 0;
      tot += u.pAvail;
    });
    S.pAvail = tot;
    const lim = Math.max(0, limitMW), k = tot > lim && tot > 0 ? lim / tot : 1;
    S.p = 0;
    units.forEach(u => { u.p = u.pAvail * k; u.limited = k < 0.999 && u.pAvail > 0; if (lay.type === 'solar') u.pDc = Math.min(u.pDc, u.p / 0.982 + 0.0005); u.q = 0; u.t = 25 + 20 * (u.p / lay.unitMVA); u.eDay += u.p * dt / 3600; S.p += u.p; });
    S.curtail = tot - S.p;
    S.eDay += S.p * dt / 3600; S.eCurt += S.curtail * dt / 3600;
    if (Math.floor((t - dt) / DAY) !== Math.floor(t / DAY)) { S.eDay = S.eCurt = 0; units.forEach(u => (u.eDay = 0)); }
  }
  return { step, S, units, lay };
}

export function createPlant(P) {
  let lay = plantLayout(P);
  const pre = P.preroll;
  const stations = P.bess.map((b, k) => {
    const topo = stationTopo(P, k);
    return { k, key: `bess${k + 1}`, topo, sim: createSim(topo, { scenario: b.scenario, seed: b.seed, preroll: !pre, t0: pre?.t0, soc0: pre?.soc0 }) };
  });
  let src = createSource(lay.src, (P.bess[0].seed ?? 1) * 7 + 3);
  const C = { arbN: 2, arbMW: 20, arbSocMax: 95, rules: [
    { id: 'r1', on: true, sig: 'ptf', op: '<', val: 2000, act: 'chg', mw: 20 },
    { id: 'r2', on: true, sig: 'ptf', op: '>', val: 4000, act: 'dis', mw: 20 },
    { id: 'r3', on: false, sig: 'smf', op: '>', val: 4300, act: 'dis', mw: 15 },
    { id: 'r4', on: false, sig: 'poi0', op: '<', val: -5, act: 'dis', mw: 10 },
  ], ...P.control };
  const SIG_ORDER = { poi0: 0, src: 0, smf: 1, ptf: 2 };
  const S = { t: stations[0].sim.getT(), speed: 1, poi: 0, q: 0, bess: 0, sp: 0, hist: [], log: [], sampleAcc: 0, eExp: 0, eImp: 0, eChg: 0, eDis: 0, eAux: 0, lastSp: [], cyc: { cur: null, pend: null, lastChg: null, rte: null } };
  /** Round trip at the H03 meters: a charge period (Σ H03 import) followed by a discharge period (Σ H03 export).
   *  A period ends when the opposite direction starts; standby in between does not end it. RTE = export / import of the last completed pair. */
  const CYC_MW = 0.2, CYC_MIN = Math.max(1, 0.05 * P.bess.reduce((a, b) => a + (b.groups ?? 9), 0) * 3.568);   // a period counts from 5 % of the plant energy (≥ 1 MWh)
  function cycStep(bessMW, dt, t) {
    const c = S.cyc, dir = bessMW > CYC_MW ? 'dis' : bessMW < -CYC_MW ? 'chg' : null, e = Math.abs(bessMW) * dt / 3600;
    if (!dir) return;
    if (!c.cur) { c.cur = { dir, e, t0: t, t1: t }; return; }
    if (dir === c.cur.dir) {   // a short opposite burst (e.g. peak-shaving release) is netted out, it does not end the period
      if (c.pend) { c.cur.e -= c.pend.e; c.pend = null; }
      c.cur.e += e; c.cur.t1 = t; return;
    }
    c.pend = c.pend ?? { dir, e: 0, t0: t, t1: t }; c.pend.e += e; c.pend.t1 = t;
    if (c.pend.e < CYC_MIN) return;
    const done = c.cur;
    if (done.dir === 'chg') c.lastChg = done;
    else if (c.lastChg) c.rte = { in: c.lastChg.e, out: done.e, chg: { t0: c.lastChg.t0, t1: c.lastChg.t1 }, dis: { t0: done.t0, t1: done.t1 }, seed: !!c.lastChg.seed };
    c.cur = c.pend; c.pend = null;
  }

  const log = (sev, msg) => { S.log.unshift({ t: S.t, sev, msg }); if (S.log.length > 80) S.log.length = 80; };

  const modeLabel = () => (C.mode === 'peak' && lay.src.type !== 'none' ? 'Peak shaving' : C.mode === 'arb' ? 'Arbitrage' : null);
  function applyLock() { stations.forEach(st => st.sim.setPlantLock(modeLabel())); }
  /** Arbitrage plan of the simulated day (cached per day / parameters). */
  let arbCache = null;
  function arbPlanNow(t) {
    const d = Math.floor(t / DAY), k = `${d}|${C.arbN}|${C.arbMW}`;
    if (arbCache?.k !== k) { const n = stations.reduce((a, st) => a + st.sim.unitNumbers().length, 0); arbCache = { k, plan: arbitragePlan(getMarketDay(d), { n: C.arbN, energyMWh: n * 3.568 * 0.9, powerMW: C.arbMW }) }; }
    return arbCache.plan;
  }

  /** One controller + physics step of dt simulated seconds. */
  function tick(dt, maxStep = 5) {
    const sums = stations.map(st => st.sim.summary());
    const bessNow = sums.reduce((a, x) => a + x.poi, 0);
    // 1 · plant controller → BESS setpoint
    if (C.mode === 'peak' && lay.src.type !== 'none') {
      const sA = src.S.pAvail, avC = sums.reduce((a, x) => a + x.avC, 0), avD = sums.reduce((a, x) => a + x.avD, 0);
      const socOk = sums.reduce((a, x) => a + x.soc * x.n, 0) / Math.max(1, sums.reduce((a, x) => a + x.n, 0)) > C.reserveSoc;
      let want = 0;
      if (sA > C.peakMW + 0.3) want = -Math.min(sA - C.peakMW, avC);
      else if (sA < C.peakMW - 0.3 && socOk) want = Math.min(C.peakMW - sA, C.disMaxMW, avD, P.connMW - sA);
      if (Math.abs(want) < 0.3) want = 0;
      S.sp = want;
      const pool = sums.map(x => (want < 0 ? x.avC : x.avD)), tot = pool.reduce((a, b) => a + b, 0);
      stations.forEach((st, i) => { const v = tot > 0 ? want * pool[i] / tot : 0; st.sim.plantSetpoint(Math.abs(v) < 0.05 ? 0 : v, `Peak shaving · ${v < 0 ? 'charge' : 'discharge'} ${Math.abs(v).toFixed(1)} MW`); });
    } else if (C.mode === 'arb') {
      const day = getMarketDay(Math.floor(S.t / DAY)), h = Math.floor((S.t % DAY) / 3600);
      const avC = sums.reduce((a, x) => a + x.avC, 0), avD = sums.reduce((a, x) => a + x.avD, 0);
      const soc = sums.reduce((a, x) => a + x.soc * x.n, 0) / Math.max(1, sums.reduce((a, x) => a + x.n, 0));
      const ph = lastPublishedHour(S.t);
      S.sig = { ptf: day.hours[h].ptf, smf: ph >= 0 ? day.hours[ph].smf : null, poi0: S.poi - S.bess, src: src.S.p };   // SMF = last published (realized) hour   // poi0 = PoC before BESS (POI meter − BESS meters)
      const r = C.rules.filter(x => x.on).sort((a, b) => SIG_ORDER[a.sig] - SIG_ORDER[b.sig]).find(x => S.sig[x.sig] != null && (x.op === '<' ? S.sig[x.sig] < x.val : S.sig[x.sig] > x.val)
        && (x.act === 'chg' ? soc < C.arbSocMax : soc > C.reserveSoc));
      let want = !r ? 0 : r.act === 'chg' ? -Math.min(r.mw, C.arbMW, avC) : Math.min(r.mw, C.arbMW, avD, P.connMW);
      if (Math.abs(want) < 0.3) want = 0;
      S.sp = want; S.rule = r?.id ?? null;
      const pool = sums.map(x => (want < 0 ? x.avC : x.avD)), tot = pool.reduce((a, b) => a + b, 0);
      stations.forEach((st, i) => { const v = tot > 0 ? want * pool[i] / tot : 0; st.sim.plantSetpoint(Math.abs(v) < 0.05 ? 0 : v, `Arbitrage · ${v < 0 ? 'charge' : 'discharge'} ${Math.abs(v).toFixed(1)} MW (condition)`); });
    } else S.sp = null;
    // 2 · BESS stations
    stations.forEach(st => st.sim.run(dt, maxStep));
    // 3 · source, curtailed so that the POI stays within the connection power
    S.t = stations[0].sim.getT();
    const bess = stations.reduce((a, st) => a + st.sim.summary().poi, 0);
    src.step(dt, S.t, P.connMW / ETA_COL - bess);
    S.bess = bess;
    cycStep(bess, dt, S.t);
    const auxKW = stations.reduce((a, st) => a + st.sim.summary().auxKW, 0);
    S.eAux += auxKW * dt / 3600 / 1000;
    const raw = src.S.p + bess;
    S.poi = raw >= 0 ? raw * ETA_COL : raw / ETA_COL;
    S.q = stations.reduce((a, st) => a + st.sim.summary().q, 0) * 0.98;
    if (S.poi >= 0) S.eExp += S.poi * dt / 3600; else S.eImp -= S.poi * dt / 3600;
    if (bess >= 0) S.eDis += bess * dt / 3600; else S.eChg -= bess * dt / 3600;
    if (Math.floor((S.t - dt) / DAY) !== Math.floor(S.t / DAY)) S.eExp = S.eImp = S.eChg = S.eDis = S.eAux = 0;
    S.sampleAcc += dt;
    if (S.sampleAcc >= 30 || !S.hist.length) {
      S.sampleAcc = 0;
      S.hist.push({ t: S.t, poi: S.poi, src: src.S.p, srcAvail: src.S.pAvail, bess, sp: S.sp, peak: C.mode === 'peak' && lay.src.type !== 'none' ? C.peakMW : null, lim: P.connMW, irr: src.S.irr, ...plantMini() });
      while (S.hist.length && S.t - S.hist[0].t > 26 * 3600) S.hist.shift();
    }
  }
  /** Small trends under the plant power chart: plant SOC, H03 frequency, AUX load (H02 AUX TR analyzer), hottest BSC. */
  function plantMini() {
    const sm = stations.map(st => st.sim.summary()), n = sm.reduce((a, x) => a + x.n, 0);
    const tm = Math.max(...sm.map(x => x.tmax));
    return { soc: sm.reduce((a, x) => a + x.soc * x.n, 0) / Math.max(1, n), hz: sm[0].hz, aux: sm.reduce((a, x) => a + x.auxKW, 0), tmax: Number.isFinite(tm) ? tm : null };
  }
  function advance(realSec) { let left = realSec * S.speed; while (left > 1e-6) { const d = Math.min(5, left); tick(d); left -= d; } }

  // plant-level pre-roll (hybrid projects): run the controller from t0 to the common start time
  applyLock();
  src.step(0, S.t, Infinity);
  {  // demo start values (the real system reads them from the H02 analyzer energy register and the stored H03 history)
    const nG = stations.reduce((a, st) => a + st.sim.unitNumbers().length, 0), d0 = Math.floor(S.t / DAY) * DAY;
    S.eAux = stations.reduce((a, st) => a + st.sim.summary().auxKW, 0) * ((S.t - d0) / 3600) * 0.93 / 1000;
    const ein = nG * 3.568 * 0.9;
    S.cyc.rte = { in: ein, out: ein * 0.874, chg: { t0: d0 - DAY + 1.2 * 3600, t1: d0 - DAY + 2.9 * 3600 }, dis: { t0: d0 - DAY + 18.3 * 3600, t1: d0 - DAY + 19.8 * 3600 }, seed: true };
    S.cyc.lastChg = { dir: 'chg', e: nG * 3.568 * 0.88, t0: d0 + 1.1 * 3600, t1: d0 + 2.8 * 3600, seed: true };
  }
  if (!pre) {   // station pre-rolled on its own: take its POI history as plant history
    const h = stations[0].sim.getState().hist;
    S.hist = h.map(x => ({ t: x.t, poi: x.p, src: 0, srcAvail: 0, bess: x.p, sp: null, peak: null, lim: P.connMW, irr: 0, soc: x.socAvg, hz: x.hz, aux: x.aux, tmax: x.tmax }));
    const d0 = Math.floor(S.t / DAY) * DAY;
    h.forEach((x, i) => { if (!i) return; const dt = x.t - h[i - 1].t; cycStep(x.p, dt, x.t);
      if (x.t > d0) { const e = x.p * dt / 3600, ep = (x.p >= 0 ? x.p * ETA_COL : x.p / ETA_COL) * dt / 3600; if (x.p >= 0) { S.eDis += e; S.eExp += ep; } else { S.eChg -= e; S.eImp -= ep; } } });
    S.poi = S.bess = h.at(-1)?.p ?? 0;
  }
  if (pre) {
    const T1 = 14 * 3600 + 32 * 60 + 10;
    if (C.mode === 'peak') log('info', `Plant controller: Peak shaving · threshold ${C.peakMW} MW`);
    stations.forEach(st => st.sim.getState());
    while (S.t < T1) {
      tick(Math.min(10, T1 - S.t), 10);
      if (P.bess[1] && !S._f && S.t >= 12 * 3600 + 47 * 60) { S._f = 1; const st = stations[1]; st.sim.injectFault(st.sim.unitNumbers()[2], 'bsc'); }
    }
  }

  return {
    P, stations, get layout() { return lay; }, get source() { return src; }, control: C,
    advance, tick,
    setSpeed: v => (S.speed = v),
    /** Change the plant mode / parameters (Site layout › plant controller, Admin › Plant & source). */
    setControl(p) {
      const prev = { ...C }; Object.assign(C, p);
      if (p.mode && p.mode !== prev.mode) { log('info', `Plant controller → ${C.mode === 'peak' ? `Peak shaving (threshold ${C.peakMW} MW)` : C.mode === 'arb' ? `Arbitrage (${C.arbN} h × ${C.arbMW} MW, PTF plan)` : 'Manual'}`); stations.forEach(st => st.sim.plantSetpoint(0)); }
      else { const k = Object.keys(p).filter(x => p[x] !== prev[x]); if (k.length) log('info', `Plant parameters: ${k.map(x => x === 'rules' ? 'arbitrage conditions updated' : `${x} = ${p[x]}`).join(', ')}`); }
      applyLock();
    },
    /** Main-source assignment (Admin): type none | solar | wind | hydro, capacity in MWp / MW. */
    setSource(type, cap) {
      P.source = { type, cap: type === 'none' ? 0 : cap };
      lay = plantLayout(P); src = createSource(lay.src, (P.bess[0].seed ?? 1) * 7 + 3);
      stations.forEach(st => { const t = stationTopo(P, st.k); Object.assign(st.topo.station, t.station); st.topo.collector = t.collector; });
      if (type === 'none' && C.mode === 'peak') { C.mode = 'manual'; stations.forEach(st => st.sim.plantSetpoint(0)); }
      log('info', `Main source assigned: ${SOURCE_TYPES[type].label}${type !== 'none' ? ` ${cap} ${lay.src.capUnit} · ${lay.src.units} × ${lay.src.unitName.toLowerCase()} · ${lay.src.stations.length} MV station${lay.src.stations.length > 1 ? 's' : ''}` : ''} · collector ${lay.collector ?? 'none (BESS station = POI)'}`);
      applyLock();
    },
    getState() {
      const sums = stations.map(st => ({ key: st.key, name: st.topo.station.name, ...st.sim.summary() }));
      const n = sums.reduce((a, x) => a + x.n, 0);
      return {
        sig: S.sig ?? null, rule: C.mode === 'arb' ? S.rule ?? null : null,
        t: S.t, clock: hms(S.t), id: P.id, name: P.name, location: P.location, connMW: P.connMW, layout: lay, control: { ...C, rules: C.rules.map(r => ({ ...r })) },
        poi: S.poi, q: S.q, bess: S.bess, sp: S.sp, stations: sums, hist: S.hist, log: S.log, kV: sums[0].kV, hz: sums[0].hz,
        soc: sums.reduce((a, x) => a + x.soc * x.n, 0) / n, soh: sums.reduce((a, x) => a + x.soh * x.n, 0) / n,
        eNow: sums.reduce((a, x) => a + x.eNow, 0), eDis: sums.reduce((a, x) => a + x.eDis, 0), eChg: sums.reduce((a, x) => a + x.eChg, 0),
        avD: sums.reduce((a, x) => a + x.avD, 0), avC: sums.reduce((a, x) => a + x.avC, 0), faults: sums.reduce((a, x) => a + x.faults, 0), groups: n, eligible: sums.reduce((a, x) => a + x.eligible, 0),
        status: sums.every(x => x.status === 'Ready') ? 'Ready' : sums.find(x => x.status !== 'Ready').status,
        src: { ...src.S, units: src.units.map(u => ({ ...u })), lay: lay.src },
        energy: { exp: S.eExp, imp: S.eImp, chg: S.eChg, dis: S.eDis, src: src.S.eDay, curt: src.S.eCurt, aux: S.eAux },
        auxKW: sums.reduce((a, x) => a + x.auxKW, 0), bscChg: sums.reduce((a, x) => a + x.bscChg, 0), bscDis: sums.reduce((a, x) => a + x.bscDis, 0), bscN: sums.reduce((a, x) => a + x.bscN, 0),
        cyc: { rte: S.cyc.rte && { ...S.cyc.rte }, lastChg: S.cyc.lastChg && { ...S.cyc.lastChg }, cur: S.cyc.cur && { ...S.cyc.cur } },
      };
    },
  };
}
