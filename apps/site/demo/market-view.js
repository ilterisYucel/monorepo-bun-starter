/**
 * Market (home › Asset management) and Grid (project › TEİAŞ) panels.
 *  · Market (EPİAŞ): GÖP PTF, GİP AOF, SMF + system direction, TL/MWh, by the hour – synthetic until the API is defined (src/market.js).
 *  · TEİAŞ: telemetry list and set-point commands (İzleme ve Kontrol Usul ve Esasları Ek-1), PFK P–f characteristic and readiness
 *    (Yan Hizmetler Teknik Kriterler Art. 7, Ek-1), P–Q capability and frequency ranges (Şebeke Bağlantı ve Uyumluluk Kriterleri Art. 7, 11), LVRT (Art. 5).
 */
import { SITE_TOPOLOGY as TOPO } from '../src/topology.js';
import { MARKET, getMarketDay, arbitragePlan, dirText, lastPublishedHour, hourOf, hourRange } from '../src/market.js';
import * as RS from '../src/regsrc.js';

const f = (v, d = 1) => Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toFixed(d) : '—';
const tl = v => (Number.isFinite(v) ? Math.round(v).toLocaleString('en-US') : '—');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const setHTML = (el, html) => { if (el && el._h !== html) { el.innerHTML = html; el._h = html; } };

/* ── hourly price chart: PTF bars, GİP line, SMF markers ── */
function priceChart(day, hNow, plan, today) {
  const W = 900, H = 250, M = { l: 52, r: 12, t: 14, b: 26 }, iw = W - M.l - M.r, ih = H - M.t - M.b;
  const ymax = Math.ceil(MARKET.maxPrice * 1.1 / 500) * 500, bx = h => M.l + h * iw / 24, by = v => M.t + ih - v / ymax * ih;
  let g = `<svg class="mk-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Hourly prices">`;
  for (let v = 0; v <= ymax; v += 500) g += `<line class="tc-grid" x1="${M.l}" x2="${W - M.r}" y1="${by(v)}" y2="${by(v)}"/><text x="${M.l - 6}" y="${by(v) + 3}" text-anchor="end">${tl(v)}</text>`;
  g += `<line class="mk-cap" x1="${M.l}" x2="${W - M.r}" y1="${by(MARKET.maxPrice)}" y2="${by(MARKET.maxPrice)}"/><text class="mk-capt" x="${W - M.r}" y="${by(MARKET.maxPrice) - 4}" text-anchor="end">Max price ${tl(MARKET.maxPrice)}</text>`;
  day.hours.forEach(x => {
    const cls = plan.cheap.includes(x.h) ? 'chg' : plan.dear.includes(x.h) ? 'dis' : '';
    g += `<text x="${bx(x.h) + iw / 48}" y="${H - 8}" text-anchor="middle">${String(x.h).padStart(2, '0')}</text>`;
    if (x.ptf == null) return;   // yayınlanmamış saat boş kalır
    g += `<rect class="mk-bar ${cls} ${today && x.h === hNow ? 'now' : ''}" x="${bx(x.h) + 3}" y="${by(x.ptf)}" width="${iw / 24 - 6}" height="${M.t + ih - by(x.ptf)}"><title>${String(x.h).padStart(2, '0')}:00 PTF ${tl(x.ptf)} TL/MWh</title></rect>`;
  });
  const gipPts = day.hours.map((x, i) => [i, x.gip]).filter(([, v]) => v != null);
  if (gipPts.length > 1) {
    g += `<path class="mk-gip" d="${gipPts.map(([i], k) => `${k ? 'L' : 'M'}${(bx(day.hours[i].h) + iw / 48).toFixed(1)} ${by(day.hours[i].gip).toFixed(1)}`).join('')}"/>`;
  }
  day.hours.forEach(x => {
    if (x.smf == null) return;
    g += `<circle class="mk-smf ${x.dir}" cx="${bx(x.h) + iw / 48}" cy="${by(x.smf)}" r="3.4"><title>SMF ${tl(x.smf)} · ${x.dir}</title></circle>`;
  });
  if (today) g += `<line class="mk-now" x1="${bx(hNow + 0.5)}" x2="${bx(hNow + 0.5)}" y1="${M.t}" y2="${M.t + ih}"/>`;
  return g + '</svg>';
}

/* ── one hourly price series as bars (PTF or SMF); marks = { h: 'chg' | 'dis' } ── */
export function hourBars(day, key, { hNow = -1, marks = {}, height = 200, upTo = 23 } = {}) {
  const W = 900, H = height, M = { l: 52, r: 12, t: 12, b: 24 }, iw = W - M.l - M.r, ih = H - M.t - M.b;
  const ymax = Math.ceil(MARKET.maxPrice * 1.1 / 1000) * 1000, bx = h => M.l + h * iw / 24, by = v => M.t + ih - v / ymax * ih;
  let g = `<svg class="mk-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Hourly ${key.toUpperCase()}">`;
  for (let v = 0; v <= ymax; v += 1000) g += `<line class="tc-grid" x1="${M.l}" x2="${W - M.r}" y1="${by(v)}" y2="${by(v)}"/><text x="${M.l - 6}" y="${by(v) + 3}" text-anchor="end">${tl(v)}</text>`;
  g += `<line class="mk-cap" x1="${M.l}" x2="${W - M.r}" y1="${by(MARKET.maxPrice)}" y2="${by(MARKET.maxPrice)}"/>`;
  day.hours.forEach(x => {
    const v = x[key], cls = [key === 'smf' ? 'smf ' + x.dir : '', marks[x.h] ?? '', x.h === hNow ? 'now' : ''].join(' ');
    if (x.h % 2 === 0) g += `<text x="${bx(x.h) + iw / 48}" y="${H - 7}" text-anchor="middle">${String(x.h).padStart(2, '0')}</text>`;
    if (x.h > upTo || v == null) return;   // not published yet: the hour stays empty (never filled with 0)
    g += `<rect class="mk-bar ${cls}" x="${bx(x.h) + 3}" y="${by(v)}" width="${iw / 24 - 6}" height="${M.t + ih - by(v)}"><title>${hourRange(x.h)} ${key.toUpperCase()} ${tl(v)} TL/MWh${key === 'smf' ? ' · ' + dirText(x.dir) : ''}${marks[x.h] ? ' · ' + (marks[x.h] === 'chg' ? 'charge' : 'discharge') : ''}</title></rect>`;
  });
  if (hNow >= 0) g += `<line class="mk-now" x1="${bx(hNow + 0.5)}" x2="${bx(hNow + 0.5)}" y1="${M.t}" y2="${M.t + ih}"/>`;
  return g + '</svg>';
}

/* ── PFK P–f characteristic (YH Ek-1) with the live operating point ── */
function pfkChart(fHz, R) {
  const W = 420, H = 230, M = { l: 44, r: 12, t: 12, b: 28 }, iw = W - M.l - M.r, ih = H - M.t - M.b;
  const fx = v => M.l + (v - 49.7) / 0.6 * iw, py = p => M.t + ih / 2 - p / 130 * ih / 2;
  let g = `<svg class="mk-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="PFK characteristic">`;
  [-100, -50, 0, 50, 100].forEach(p => (g += `<line class="tc-grid" x1="${M.l}" x2="${W - M.r}" y1="${py(p)}" y2="${py(p)}"/><text x="${M.l - 5}" y="${py(p) + 3}" text-anchor="end">${p}</text>`));
  [49.7, 49.8, 49.9, 50, 50.1, 50.2, 50.3].forEach(v => (g += `<line class="tc-grid" x1="${fx(v)}" x2="${fx(v)}" y1="${M.t}" y2="${M.t + ih}"/><text x="${fx(v)}" y="${H - 10}" text-anchor="middle">${v.toFixed(1)}</text>`));
  g += `<rect class="mk-db" x="${fx(49.99)}" y="${M.t}" width="${fx(50.01) - fx(49.99)}" height="${ih}"/>`;
  g += `<path class="mk-pfmax" d="M${fx(49.7)} ${py(120)}H${fx(49.8)}L${fx(50.03)} ${py(0)}M${fx(49.97)} ${py(0)}L${fx(50.2)} ${py(-120)}H${fx(50.3)}"/>`;
  g += `<path class="mk-pf" d="M${fx(49.7)} ${py(100)}H${fx(49.8)}L${fx(50.2)} ${py(-100)}H${fx(50.3)}"/>`;
  const pExp = Math.max(-100, Math.min(100, (50 - fHz) / 0.2 * 100)), fc = Math.max(49.7, Math.min(50.3, fHz));
  g += `<circle class="mk-op" cx="${fx(fc)}" cy="${py(Math.abs(fHz - 50) <= 0.01 ? 0 : pExp)}" r="5"/>`;
  g += `<text class="mk-lbl" x="${M.l + 70}" y="${M.t + 12}">+ discharge</text><text class="mk-lbl" x="${M.l + 6}" y="${M.t + ih - 4}">− charge</text><text class="mk-lbl" x="${W - M.r - 4}" y="${M.t + 12}" text-anchor="end">% of PFK reserve${R ? ` (R = ${f(R, 1)} MW)` : ''}</text>`;
  return g + '</svg>';
}

/* ── P–Q capability (BU Şekil 6, standalone storage) ── */
export function pqChart(p, q) {
  const W = 300, H = 230, M = { l: 40, r: 12, t: 12, b: 28 }, iw = W - M.l - M.r, ih = H - M.t - M.b;
  const qx = v => M.l + (v + 1.1) / 2.2 * iw, py = v => M.t + ih / 2 - v / 1.1 * ih / 2;
  let g = `<svg class="mk-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="P–Q capability">`;
  [-1, -0.4, 0, 0.4, 1].forEach(v => (g += `<line class="tc-grid" x1="${qx(v)}" x2="${qx(v)}" y1="${M.t}" y2="${M.t + ih}"/><text x="${qx(v)}" y="${H - 10}" text-anchor="middle">${v}</text>`));
  [-1, -0.5, 0, 0.5, 1].forEach(v => (g += `<line class="tc-grid" x1="${M.l}" x2="${W - M.r}" y1="${py(v)}" y2="${py(v)}"/><text x="${M.l - 5}" y="${py(v) + 3}" text-anchor="end">${v}</text>`));
  g += `<path class="mk-pq" d="M${qx(-0.4)} ${py(1)}H${qx(0.4)}V${py(0.1)}H${qx(1)}V${py(-0.1)}H${qx(0.4)}V${py(-1)}H${qx(-0.4)}V${py(-0.1)}H${qx(-1)}V${py(0.1)}H${qx(-0.4)}Z"/>`;
  g += `<circle class="mk-op" cx="${qx(q)}" cy="${py(p)}" r="5"/><text class="mk-lbl" x="${W - M.r}" y="${H - 22}" text-anchor="end">Q (pu)</text><text class="mk-lbl" x="${M.l + 4}" y="${M.t + 10}">P (pu)</text>`;
  return g + '</svg>';
}

/* ── LVRT (BU Şekil 1) ── */
function lvrtChart() {
  const W = 300, H = 200, M = { l: 36, r: 10, t: 10, b: 26 }, iw = W - M.l - M.r, ih = H - M.t - M.b;
  const tx = t => M.l + (t + 200) / 2200 * iw, uy = u => M.t + ih - u / 1.2 * ih;
  let g = `<svg class="mk-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="LVRT">`;
  [0, 0.45, 0.7, 0.9, 1].forEach(v => (g += `<line class="tc-grid" x1="${M.l}" x2="${W - M.r}" y1="${uy(v)}" y2="${uy(v)}"/><text x="${M.l - 4}" y="${uy(v) + 3}" text-anchor="end">${v}</text>`));
  [0, 150, 700, 1500].forEach(t => (g += `<text x="${tx(t)}" y="${H - 9}" text-anchor="middle">${t}</text>`));
  g += `<path class="mk-pf" d="M${tx(-200)} ${uy(1)}H${tx(0)}V${uy(0.45)}H${tx(150)}V${uy(0.7)}H${tx(700)}L${tx(1500)} ${uy(0.9)}H${tx(2000)}"/>`;
  g += `<path class="mk-pfmax" d="M${tx(0)} ${uy(0)}H${tx(150)}L${tx(1500)} ${uy(0.9)}"/><text class="mk-lbl" x="${W - M.r}" y="${H - 22}" text-anchor="end">t (ms)</text><text class="mk-lbl" x="${M.l + 4}" y="${M.t + 10}">U (pu)</text>`;
  return g + '</svg>';
}

/** Source of each TEİAŞ telemetry point (register mode). */
function teleSrc(l, ps, s) {
  const n = s.units[0].n, meter = RS.nomap(ps.layout.collector ? `${ps.layout.collector} Q02 metering · energy meter` : 'H03 metering · energy meter', l);
  if (/energy|SOC|SoH/i.test(l)) return RS.calc(l, [RS.bsc(n, 'A', 'bank.soc'), RS.bsc(n, 'A', 'bank.soh')]);
  if (/Available power/.test(l)) return RS.calc(l, [RS.bsc(n, 'A', 'bank.disLimit'), RS.bsc(n, 'A', 'bank.chgLimit'), RS.pcs(n, 'A', 'pcs.allowDis')]);
  if (/^(Active power|Reactive power)$|^Voltage at|^System frequency/.test(l)) return meter;
  if (/output|Curtailment/.test(l)) return RS.nomap('PV central inverters', l);
  if (/Breaker/.test(l)) return RS.nomap(ps.layout.collector ? 'Q01 protection relay' : 'H01 protection relay', 'breaker position, trip');
  if (/Charging \/ discharging/.test(l)) return RS.calc(l, [RS.pcs(n, 'A', 'pcs.state')]);
  return RS.calc(`PMS state · ${l}`);
}

export function createMarketView({ $ }) {
  const V = { day: 'today', reserve: 10 };
  /**
   * Market panel (home › Asset management). pf = portfolio: [{ name, hist:[{t, poi}], energyMWh, powerMW }]
   */
  function renderMarket(t, pf) {
    const dayIdx = Math.floor(t / 86400), hNow = hourOf(t), dPub = hourOf(t) >= 14;
    const showTomorrow = V.day === 'tomorrow' && dPub, day = getMarketDay(dayIdx + (showTomorrow ? 1 : 0)), today = !showTomorrow;
    const eTot = pf.reduce((a, p) => a + p.energyMWh, 0), pTot = pf.reduce((a, p) => a + p.powerMW, 0);
    const eUse = eTot * 0.9, plan = arbitragePlan(day, { n: 2, energyMWh: eUse, powerMW: pTot });
    const cur = day.hours[hNow], ptfs = day.hours.filter(x => x.ptf != null);
    const avg = ptfs.length ? ptfs.reduce((a, x) => a + x.ptf, 0) / ptfs.length : null;
    const mx = ptfs.length ? ptfs.reduce((a, x) => (x.ptf > a.ptf ? x : a)) : null, mn = ptfs.length ? ptfs.reduce((a, x) => (x.ptf < a.ptf ? x : a)) : null;
    // portfolio energy per hour at the POI meters (MWh, + export / − import)
    const perH = Array(24).fill(0), hasH = Array(24).fill(false);
    pf.forEach(p => p.hist.forEach((x, i) => { if (Math.floor(x.t / 86400) !== dayIdx || !i) return; const dt = x.t - p.hist[i - 1].t, h = hourOf(x.t); hasH[h] = true; perH[h] += x.poi * dt / 3600; }));
    const val = perH.reduce((a, e, h) => a + e * day.hours[h].ptf, 0);
    const k = (l, v, sub, cls = '') => `<div class="${cls}"><small>${l}</small><b class="num">${v}</b><em>${sub}</em></div>`;
    const pubH = today ? lastPublishedHour(t) : -1, pub = pubH >= 0 ? day.hours[pubH] : null, isPub = h => today && h <= pubH;
    const planned = hs => hs.length ? hs.map(hourRange).join(', ') : '—';
    let h = `<div class="mgrid g6">
      ${today ? k(`PTF · ${hourRange(hNow)}`, `${tl(cur?.ptf ?? null)}`, 'TL/MWh · day-ahead (GÖP) · current delivery hour') : k('Day-ahead D+1', 'published', 'GÖP results for tomorrow')}
      ${today ? (pub ? k(`GİP AOF · ${hourRange(pubH)}`, `${tl(pub.gip)}`, 'TL/MWh · last published delivery hour') : k('GİP AOF', '—', 'not published yet today')) : k('Avg PTF D+1', tl(avg), 'TL/MWh')}
      ${today ? (pub ? k(`SMF · ${hourRange(pubH)}`, `${tl(pub.smf)}`, `TL/MWh · ${dirText(pub.dir)} · last published delivery hour`, pub.dir === 'YAL' ? 'sys-yal' : pub.dir === 'YAT' ? 'sys-yat' : '') : k('SMF', '—', 'not published yet today')) : k('Spread', tl(mx.ptf - mn.ptf), 'TL/MWh max − min')}
      ${k('Daily PTF avg · min · max', `${tl(avg)}`, `${mn ? tl(mn.ptf) + ' @' + String(mn.h).padStart(2, '0') : '—'} · ${mx ? tl(mx.ptf) + ' @' + String(mx.h).padStart(2, '0') : '—'}`)}
      ${k('Day-ahead arbitrage plan (1 cycle)', `${tl(plan.revenueTL / 1000)} k TL`, `planned arbitrage margin · planned charge ${planned(plan.cheap)} · planned discharge ${planned(plan.dear)} · whole-day PTF`)}
      ${today ? k('Portfolio today (at PTF)', `${tl(val / 1000)} k TL`, `${f(perH.reduce((a, e) => a + Math.max(0, e), 0), 1)} MWh out · ${f(-perH.reduce((a, e) => a + Math.min(0, e), 0), 1)} MWh in`) : k('Usable BESS energy', `${f(eUse, 1)} MWh`, `${pf.length} projects`)}</div>
      <div class="mk-legend"><span><i class="k-bar"></i>PTF (GÖP)</span><span><i class="k-smf yal"></i>SMF · YAL (energy deficit)</span><span><i class="k-smf yat"></i>SMF · YAT (energy surplus)</span><span><i class="k-smf bal"></i>Balanced</span><span><i class="k-bar chg"></i>Planned charge</span><span><i class="k-bar dis"></i>Planned discharge</span></div>
      <div class="mk-two"><div><h4>PTF · day-ahead (GÖP) · ${today ? 'today, 24 h published' : 'D+1, published'}</h4>${hourBars(day, 'ptf', { hNow: today ? hNow : -1, marks: Object.fromEntries([...plan.cheap.map(h => [h, 'chg']), ...plan.dear.map(h => [h, 'dis'])]) })}</div>
        <div><h4>SMF · realized (DGP) · ${pub ? `up to ${hourRange(pubH)}` : today ? 'no hour published yet' : 'D+1 not realized yet'}</h4>${hourBars(day, 'smf', { hNow: today ? hNow : -1, upTo: pubH })}</div></div>
      <p class="dsub">${esc(day.synthetic ? MARKET.source : day.source)}. Prices in ${MARKET.currency}, delivery hours in Europe/Istanbul. PTF is shown for the whole published day; realized SMF and GİP AOF end at the last published delivery hour (assumed 15 min after the hour), later hours stay empty. Missing hours are not published yet (shown as —). The arbitrage plan uses the whole day's PTF; planned hours stay in the plan after they pass.</p>
      <details class="mk-det"><summary>Hourly table · prices and portfolio energy</summary><div class="tblwrap"><table class="dt mk-tbl"><thead><tr><th>Hour</th><th>PTF</th><th>GİP AOF</th><th>SMF</th><th class="tl">System direction</th><th>GÖP vol. MWh</th><th class="tl">Plan</th>${today ? '<th>Portfolio MWh</th><th>Value TL</th>' : ''}</tr></thead><tbody>
      ${day.hours.map(x => `<tr class="${today && x.h === hNow ? 'focus' : today && x.h > hNow ? 'future' : ''}"><td>${hourRange(x.h)}</td><td>${tl(x.ptf)}</td><td>${isPub(x.h) ? tl(x.gip) : '—'}</td><td>${isPub(x.h) ? tl(x.smf) : '—'}</td><td class="txt ${isPub(x.h) ? 'dir-' + x.dir : ''}">${isPub(x.h) ? dirText(x.dir) : '—'}</td><td>${tl(x.ptfVolMWh)}</td>
        <td class="txt">${plan.cheap.includes(x.h) ? '<span class="tag c-info">PLANNED CHARGE</span>' : plan.dear.includes(x.h) ? '<span class="tag c-warn">PLANNED DISCHARGE</span>' : ''}</td>${today ? `<td>${x.h <= hNow ? (hasH[x.h] ? f(perH[x.h], 2) : '—') : ''}</td><td>${x.h <= hNow ? (hasH[x.h] ? tl(perH[x.h] * x.ptf) : '—') : ''}</td>` : ''}</tr>`).join('')}</tbody></table></div></details>`;
    setHTML($('amMarket'), h);
    setHTML($('amDaySeg'), `<button type="button" data-mkday="today" aria-pressed="${!showTomorrow}">Today</button><button type="button" data-mkday="tomorrow" aria-pressed="${showTomorrow}" ${dPub ? '' : 'disabled title="GÖP results are published at 14:00"'}>Tomorrow (D+1)</button>`);
  }

  /** TEİAŞ grid-code panel for the project (plant-level values at the connection point). s = active station state, ps = plant state. */
  function renderGrid(s, ps) {
    const PN = ps.connMW, E_NOM = ps.groups * TOPO.unit.containerMWh, hybrid = ps.layout.src.type !== 'none';
    const fHz = s.station.hz || 50, P = ps.poi, Q = ps.q ?? 0, avD = ps.eDis, avC = ps.eChg, socAvg = ps.soc;
    const rMax = Math.min(avD, avC) / 1.25, R = Math.min(V.reserve, PN), okE = Math.min(avD, avC) >= 1.25 * R;
    const sohE = E_NOM * ps.soh / 100;
    const ctl = ps.control.mode === 'peak' && hybrid ? `Peak shaving (threshold ${ps.control.peakMW} MW)` : 'Setpoint per station';
    const P_ = s.program, kv = s.station.kV;
    const tele = [
      ['Remaining usable energy (SoH based)', `${f(sohE, 2)} MWh`], ['Remaining usable energy ratio (SoH)', `${f(ps.soh, 1)} %`], ['SOC (instantaneous)', `${f(socAvg, 1)} %`],
      ['Instantaneous available energy', `${f(avD, 2)} MWh`], ['Available power · discharge to grid', `${f(ps.avD, 1)} MW`], ['Available power · charge from grid', `${f(ps.avC, 1)} MW`],
      ['Active power', `${f(P, 2)} MW`], ['Reactive power', `${f(Q, 2)} MVAr`], ['Voltage at connection point', `${f(kv, 2)} kV`],
      ['P / Q / U command feedback', ps.sp != null ? `P(BESS) = ${f(ps.sp, 1)} MW` : P_ ? `P = ${f(P_.dir === 'chg' ? -P_.sp : P_.sp, 1)} MW` : 'P = 0 MW'], ['Q / voltage control mode', 'Q control (Q = 0)'], ['Active power control mode', ctl],
      ['Remote control enabled', 'Yes · PMS'], ['System frequency', `${f(fHz, 3)} Hz`], ['Frequency support active', 'No (not contracted)'], ['Charging / discharging active', ps.bess > 0.2 ? 'Discharging' : ps.bess < -0.2 ? 'Charging' : 'No'],
      ['Low-frequency mode triggered (LFSM-U)', fHz < 49.8 ? 'YES' : 'No'], ['High-frequency mode triggered (LFSM-O)', fHz > 50.2 ? 'YES' : 'No'], ['Breaker status and faults', `${ps.layout.collector ? 'Q01' : 'H01'} closed · ${ps.faults} active`], ['Islanding detection (RoCoF)', 'Normal'],
    ];
    if (hybrid) tele.splice(9, 0, [`${ps.layout.src.label} output`, `${f(ps.src.p, 2)} MW (available ${f(ps.src.pAvail, 2)} MW)`], ['Curtailment (connection limit)', `${f(ps.src.curtail, 2)} MW`]);
    const cmds = [['Breaker open', '—'], ['Active power setpoint', ps.sp != null ? `${f(ps.sp, 1)} MW BESS (plant controller)` : P_ ? `${f(P_.dir === 'chg' ? -P_.sp : P_.sp, 1)} MW (local)` : '—'], ['Reactive power setpoint', '0 MVAr'], ['Voltage setpoint', `${f(TOPO.station.nominalKV, 1)} kV`], ['Voltage / Q control mode', 'Q'], ['Active power control on/off', 'On'], ['Ramp rate', '— % Pn/min'], ['Frequency support on/off', 'Off']];
    const fr = [['51.0 ≤ f < 51.5 Hz', '30 min'], ['49.0 ≤ f < 51.0 Hz', 'Continuous'], ['48.5 ≤ f < 49.0 Hz', '1 h'], ['47.5 ≤ f < 48.5 Hz', '30 min']];
    const inR = r => { const m = r.match(/([\d.]+) ≤ f < ([\d.]+)/); return m && fHz >= +m[1] && fHz < +m[2]; };
    const h = `<p class="dsub pad">${esc(ps.name)} · connection ${PN} MWe at 34.5 kV${ps.layout.collector ? ` · values at the ${ps.layout.collector} incomer (plant POI)` : ' · values at the MV station H03 meter'}${hybrid ? ` · hybrid plant: ${ps.layout.src.label} ${f(ps.layout.src.cap, 0)} ${ps.layout.src.capUnit} + BESS` : ' · standalone storage'}</p>
      <div class="mk-grid">
      <div><h4>Primary frequency control (PFK) · P–f characteristic</h4>${pfkChart(fHz, R)}
        <div class="mk-pfk"><dl class="kv2"><dt>Example reserve R</dt><dd class="num">${f(R, 1)} MW (set above)</dd><dt>Grid frequency</dt><dd class="num">${f(fHz, 3)} Hz · Δf ${f((fHz - 50) * 1000, 0)} mHz</dd><dt>Expected response</dt><dd class="num">${Math.abs(fHz - 50) <= 0.01 ? '0 (deadband ±10 mHz)' : `${f(Math.max(-1, Math.min(1, (50 - fHz) / 0.2)) * R, 2)} MW`}</dd>
        <dt>Max reserve now (E ≥ 1.25 h both ways)</dt><dd class="num">${f(rMax, 1)} MW</dd><dt>Energy check for R</dt><dd class="${okE ? 'c-ok' : 'c-alarm'}">${okE ? 'OK' : 'Not enough – katılmadı'}</dd></dl></div>
        <p class="dsub">YH Art. 7: deadband ≤ ±10 mHz, full reserve at ±200 mHz, 50 % ≤ 15 s, 100 % ≤ 30 s, sustain ≥ 15 min, delay ≤ 2 s, energy/reserve ≥ 1.25 h; SOC limits 5 / 95 %. Dashed: maximum curve (+20 %, method 3).</p></div>
      <div><h4>P–Q capability · ${hybrid ? 'plant at the POI' : 'standalone storage'}</h4>${pqChart(P / PN, Q / PN)}<p class="dsub">BU Art. 11 Şekil 6: |Q| ≤ 0.4 pu for |P| &gt; 0.1 pu, |Q| ≤ 1.0 pu near P = 0. Reactive power control (YH Art. 11) mandatory ≥ 30 MW, Q–U droop 2–7 %.</p>
        <h4>LVRT</h4>${lvrtChart()}<p class="dsub">BU Art. 5: stay connected above the curves; active power recovery ≥ 20 % Pn/s (region 1).</p></div>
      <div><h4>Frequency operating ranges (BU Tablo 1)</h4><table class="dt"><tbody>${fr.map(r => `<tr class="${inR(r[0]) ? 'focus' : ''}"><td class="txt">${r[0]}</td><td>${r[1]}</td></tr>`).join('')}</tbody></table>
        <h4>Commands from TEİAŞ / network operator (İK Ek-1 Tablo 2)</h4><table class="dt"><tbody>${cmds.map(r => `<tr><td class="txt">${r[0]}</td><td>${esc(r[1])}</td></tr>`).join('')}</tbody></table>
        <p class="dsub">Connection at 34.5 kV (confirmed). Data is sent at plant and unit level (İK Art. 5).</p></div></div>
      <h4>Telemetry to TEİAŞ SCADA (İK Ek-1 Tablo 1) · live</h4><div class="tblwrap"><table class="dt mk-tele"><thead><tr><th>#</th><th class="tl">Data point</th><th>Value</th></tr></thead><tbody>${tele.map((r, i) => `<tr><td>${i + 1}</td><td class="txt">${r[0]}</td><td>${RS.rv(esc(r[1]), teleSrc(r[0], ps, s))}</td></tr>`).join('')}</tbody></table></div>
      <p class="dsub">Protocol, update period and timestamps are not given in the three documents (to be agreed – typically IEC 60870-5-104).</p>`;
    setHTML($('mkGrid'), h);
  }
  return { renderMarket, renderGrid, state: V };
}
