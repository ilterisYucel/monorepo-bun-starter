/**
 * Projects home: portfolio map (Natural Earth country outlines, Türkiye + part of Europe) with project markers,
 * live hover card (power, SOC, SOH, available energy), project card, PTF card, compact "new project".
 */
import { GEO, project } from '../src/geo-europe.js';
import { MARKET, getMarketDay, arbitragePlan } from '../src/market.js';
import { PROJECTS, SOURCE_TYPES } from '../src/projects.js';
import { icon } from '../src/icons.js';

const f = (v, d = 1) => Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toFixed(d) : '—';
const tl = v => Math.round(v).toLocaleString('en-US');
const setHTML = (el, html) => { if (el && el._h !== html) { el.innerHTML = html; el._h = html; } };

/** Portfolio – one entry per project (src/projects.js). GD-1: Polatlı / Ankara · GD-2: Antalya. */
export const PORTFOLIO = PROJECTS.map((p, i) => ({ i, id: p.id, name: p.name, lat: p.lat, lon: p.lon, city: p.city, live: true }));
// [name, lat, lon, minor?] – minor labels appear when zoomed in
const CITIES = [['İstanbul', 41.01, 28.98], ['İzmir', 38.42, 27.14], ['Antalya', 36.90, 30.70], ['Konya', 37.87, 32.48], ['Kayseri', 38.72, 35.48], ['Trabzon', 41.00, 39.72],
  ['Athens', 37.98, 23.73], ['Sofia', 42.70, 23.32], ['Bucharest', 44.43, 26.10], ['Budapest', 47.50, 19.04], ['Vienna', 48.21, 16.37], ['Berlin', 52.52, 13.40], ['Rome', 41.90, 12.50],
  ['Munich', 48.14, 11.58], ['Belgrade', 44.79, 20.45], ['Kyiv', 50.45, 30.52], ['Tbilisi', 41.72, 44.79], ['Warsaw', 52.23, 21.01], ['Prague', 50.08, 14.44], ['Paris', 48.86, 2.35],
  ['London', 51.51, -0.13], ['Madrid', 40.42, -3.70], ['Amsterdam', 52.37, 4.90], ['Milan', 45.46, 9.19], ['Moscow', 55.76, 37.62], ['Baku', 40.41, 49.87], ['Tehran', 35.69, 51.39], ['Cairo', 30.04, 31.24],
  ['Eskişehir', 39.78, 30.52, 1], ['Bursa', 40.19, 29.06, 1], ['Adana', 37.00, 35.32, 1], ['Mersin', 36.81, 34.64, 1], ['Gaziantep', 37.07, 37.38, 1], ['Samsun', 41.29, 36.33, 1], ['Diyarbakır', 37.91, 40.24, 1],
  ['Erzurum', 39.90, 41.27, 1], ['Van', 38.50, 43.38, 1], ['Sivas', 39.75, 37.02, 1], ['Denizli', 37.78, 29.09, 1], ['Çanakkale', 40.15, 26.41, 1], ['Kırıkkale', 39.85, 33.51, 1], ['Ankara', 39.93, 32.86, 1],
  ['Thessaloniki', 40.64, 22.94, 1], ['Varna', 43.21, 27.91, 1], ['Odesa', 46.48, 30.72, 1], ['Zagreb', 45.81, 15.98, 1], ['Bratislava', 48.15, 17.11, 1], ['Hamburg', 53.55, 9.99, 1], ['Frankfurt', 50.11, 8.68, 1]];
/** Initial view: Türkiye and south-east / central Europe. */
const HOME_VIEW = { lon0: 7, lon1: 46, lat0: 34, lat1: 51 };

export function createHomeView({ $, plants, market, open }) {
  const H = { tip: null };
  const svg = $('homeMap'), wrap = $('mapWrap');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
  let g = `<rect class="map-sea" x="0" y="0" width="${GEO.W}" height="${GEO.H}"/>`;
  for (let lo = -10; lo <= 50; lo += 5) { const [x] = project(lo, 45); g += `<line class="map-grat" x1="${x}" x2="${x}" y1="0" y2="${GEO.H}"/>`; }
  for (let la = 30; la <= 60; la += 5) { const [, y] = project(20, la); g += `<line class="map-grat" x1="0" x2="${GEO.W}" y1="${y}" y2="${y}"/>`; }
  g += GEO.countries.map(c => `<path class="map-land ${c.id === '792' ? 'tr' : ''}" d="${c.d}"><title>${c.n}</title></path>`).join('');
  g += CITIES.map(([n, la, lo, minor]) => { const [x, y] = project(lo, la); return `<g class="map-cg ${minor ? 'minor' : ''}" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><g class="sc"><circle class="map-city" r="2.2"/><text class="map-ct" x="4.5" y="-3">${n}</text></g></g>`; }).join('');
  g += PORTFOLIO.map(p => { const [x, y] = project(p.lon, p.lat);
 return `<g class="map-site" data-site="${p.i}" tabindex="0" role="button" aria-label="${p.name} – open project" transform="translate(${x.toFixed(1)} ${y.toFixed(1)})"><g class="sc">
      <circle class="map-pulse" r="12"/><circle class="map-dot" r="8"/><path class="map-bolt" d="M0.9 -5L-3 0.9H0L-0.9 5L3 -0.9H0Z"/>
      <text class="map-lbl" x="12" y="-8">${p.name}</text></g></g>`; }).join('');
  svg.innerHTML = g;

  /* ── pan & zoom (viewBox): wheel / pinch / drag / double-click / buttons ── */
  const [hx0, hy1] = project(HOME_VIEW.lon0, HOME_VIEW.lat0), [hx1, hy0] = project(HOME_VIEW.lon1, HOME_VIEW.lat1);
  const home = { x: hx0, y: hy0, w: hx1 - hx0, h: hy1 - hy0 }, ZMAX = 14;
  let vb = { ...home };
  const aspect = () => { const r = svg.getBoundingClientRect(); return r.width && r.height ? r.width / r.height : home.w / home.h; };
  function apply() {
    // keep the viewBox aspect equal to the element so pan limits are exact
    const a = aspect(); vb.h = vb.w / a;
    if (vb.w > GEO.W) { vb.w = GEO.W; vb.h = vb.w / a; }
    if (vb.h > GEO.H) { vb.h = GEO.H; vb.w = vb.h * a; }
    vb.x = Math.min(Math.max(vb.x, 0), GEO.W - vb.w); vb.y = Math.min(Math.max(vb.y, 0), GEO.H - vb.h);
    svg.setAttribute('viewBox', `${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.w.toFixed(2)} ${vb.h.toFixed(2)}`);
    const k = vb.w / home.w;                       // < 1 when zoomed in
    svg.style.setProperty('--k', k.toFixed(4));
    svg.classList.toggle('zin', k < 0.55);
    const z = $('mapZoomLvl'); if (z) z.textContent = `${(home.w / vb.w).toFixed(1)}×`;
  }
  const toSvg = (cx, cy) => { const m = svg.getScreenCTM(); if (!m) return { x: vb.x + vb.w / 2, y: vb.y + vb.h / 2 }; const pt = new DOMPoint(cx, cy).matrixTransform(m.inverse()); return { x: pt.x, y: pt.y }; };
  function zoomAt(f, cx, cy) {
    const p = cx == null ? { x: vb.x + vb.w / 2, y: vb.y + vb.h / 2 } : toSvg(cx, cy);
    const nw = Math.min(GEO.W, Math.max(home.w / ZMAX, vb.w / f)), kk = nw / vb.w;
    vb = { x: p.x - (p.x - vb.x) * kk, y: p.y - (p.y - vb.y) * kk, w: nw, h: vb.h * kk };
    hideTip(); apply();
  }
  const resetView = () => { vb = { ...home }; hideTip(); apply(); };
  svg.addEventListener('wheel', e => { e.preventDefault(); zoomAt(Math.pow(1.0018, -e.deltaY * (e.deltaMode === 1 ? 30 : 1)), e.clientX, e.clientY); }, { passive: false });
  svg.addEventListener('dblclick', e => { if (!e.target.closest('.map-site')) zoomAt(e.shiftKey ? 1 / 2 : 2, e.clientX, e.clientY); });
  const ptrs = new Map(); let drag = null, moved = false, pinch = null;
  svg.addEventListener('pointerdown', e => {
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 1) { drag = { x: e.clientX, y: e.clientY, vb: { ...vb } }; moved = false; }
    if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), vb: { ...vb } }; drag = null; }
  });
  svg.addEventListener('pointermove', e => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const scale = vb.w / svg.getBoundingClientRect().width * (aspect() >= vb.w / vb.h ? 1 : 1);
    if (pinch && ptrs.size === 2) {
      const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      vb = { ...pinch.vb }; zoomAt(d / pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2); moved = true; return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    if (!moved) { moved = true; svg.setPointerCapture?.(e.pointerId); svg.classList.add('panning'); hideTip(); }
    vb = { ...drag.vb, x: drag.vb.x - dx * scale, y: drag.vb.y - dy * scale }; apply();
  });
  const up = e => { ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null; if (!ptrs.size) { drag = null; svg.classList.remove('panning'); } };
  svg.addEventListener('pointerup', up); svg.addEventListener('pointercancel', up);
  wrap.addEventListener('click', e => { const z = e.target.closest('[data-mapz]'); if (!z) return; const k = z.dataset.mapz; if (k === 'in') zoomAt(1.6); else if (k === 'out') zoomAt(1 / 1.6); else if (k === 'home') resetView(); else if (k === 'site') { const pts = PORTFOLIO.map(p => project(p.lon, p.lat)), xs = pts.map(q => q[0]), ys = pts.map(q => q[1]); const w = Math.max(home.w / 6, (Math.max(...xs) - Math.min(...xs)) * 2.2), h = Math.max(home.h / 6, (Math.max(...ys) - Math.min(...ys)) * 2.2); vb = { x: (Math.min(...xs) + Math.max(...xs)) / 2 - w / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 - h / 2, w, h }; hideTip(); apply(); } });
  svg.addEventListener('keydown', e => { if (e.target.closest('.map-site')) return; const st = vb.w * 0.1;
    if (e.key === '+' || e.key === '=') zoomAt(1.4); else if (e.key === '-') zoomAt(1 / 1.4); else if (e.key === 'ArrowLeft') { vb.x -= st; apply(); } else if (e.key === 'ArrowRight') { vb.x += st; apply(); } else if (e.key === 'ArrowUp') { vb.y -= st; apply(); } else if (e.key === 'ArrowDown') { vb.y += st; apply(); } else return; e.preventDefault(); });
  new ResizeObserver(() => apply()).observe(svg);
  apply();

  const tipEl = $('mapTip');
  const showTip = (id, el) => {
    H.tip = id;
    const r = el.getBoundingClientRect(), wr = $('mapWrap').getBoundingClientRect();
    const mx = r.left - wr.left + r.width / 2; tipEl.style.left = `${mx + 350 < wr.width ? mx + 18 : Math.max(8, mx - 348)}px`;
    tipEl.hidden = false; render();
    const th = tipEl.offsetHeight, my = r.top - wr.top + r.height / 2;
    tipEl.style.top = `${Math.max(8, Math.min(wr.height - th - 8, my - th / 2))}px`;
  };
  function hideTip() { H.tip = null; tipEl.hidden = true; }
  svg.addEventListener('pointerover', e => { const s = e.target.closest('.map-site'); if (s) showTip(s.dataset.site, s); });
  svg.addEventListener('pointerout', e => { const s = e.target.closest('.map-site'); if (s && !s.contains(e.relatedTarget)) hideTip(); });
  svg.addEventListener('focusin', e => { const s = e.target.closest('.map-site'); if (s) showTip(s.dataset.site, s); });
  svg.addEventListener('focusout', hideTip);
  svg.addEventListener('click', e => { const m = e.target.closest('.map-site'); if (m && !moved) open(+m.dataset.site); });
  svg.addEventListener('keydown', e => { const m = e.target.closest('.map-site'); if ((e.key === 'Enter' || e.key === ' ') && m) { e.preventDefault(); open(+m.dataset.site); } });

  const modeOf = ps => (ps.bess > 0.05 ? 'BESS discharging' : ps.bess < -0.05 ? 'BESS charging' : 'BESS standby');
  const srcTxt = ps => (ps.layout.src.type === 'none' ? 'Standalone BESS' : `${SOURCE_TYPES[ps.layout.src.type].short} ${ps.layout.src.cap} ${ps.layout.src.capUnit} + BESS`);
  function render() {
    const all = plants.map(p => p.getState()), t = all[0].t;
    // marker state
    svg.querySelectorAll('.map-site').forEach(m => { const ps = all[+m.dataset.site]; m.setAttribute('class', `map-site ${ps.faults ? 'alarm' : ps.poi > 0.05 ? 'dis' : ps.poi < -0.05 ? 'chg' : ''}`); });
    if (H.tip != null) { const ps = all[+H.tip], P = PROJECTS[+H.tip];
      setHTML(tipEl, `<b>${ps.name}</b><small>${ps.location} · ${ps.id}</small>
      <dl><dt>Rated</dt><dd>${ps.connMW} MWe · ${f(ps.groups * 3.568, 1)} MWh</dd>
      <dt>SOC</dt><dd>${f(ps.soc)} %</dd>
      <dt>Charge power</dt><dd class="${ps.bess < -0.05 ? 'c-chg' : ''}">${f(Math.max(0, -ps.bess), 2)} MW</dd>
      <dt>Discharge power</dt><dd class="${ps.bess > 0.05 ? 'c-dis' : ''}">${f(Math.max(0, ps.bess), 2)} MW</dd>
      ${ps.faults ? `<dt>Faults</dt><dd class="c-alarm">${ps.faults} active</dd>` : ''}</dl><em>Click to open the project${P ? '' : ''}</em>`); }
    // project cards
    setHTML($('projects'), all.map((ps, i) => `
      <button type="button" class="pcard" data-proj="${i}">
        <span class="pc-top"><span class="ki">${icon('folder')}</span><span class="pc-st ${ps.faults ? 'c-alarm' : 'c-ok'}"><i></i>${ps.status}${ps.faults ? ` · ${ps.faults} active fault${ps.faults > 1 ? 's' : ''}` : ''}</span></span>
        <b class="pc-name">${ps.name}</b>
        <span class="pc-sub">${ps.location} · ${ps.connMW} MWe · ${srcTxt(ps)} · ${f(ps.groups * 3.568, 1)} MWh · ${ps.id}</span>
        <span class="pc-kpis"><span><small>POI</small><b class="num">${f(Math.abs(ps.poi))} MW</b><em>${modeOf(ps).toLowerCase()}</em></span><span><small>SOC · SOH</small><b class="num">${f(ps.soc)} %</b><em>SOH ${f(ps.soh)} %</em></span><span><small>Capacity</small><b class="num">${f(ps.eNow, 1)} MWh</b><em>${f(ps.eDis, 1)} dischargeable</em></span></span>
        <span class="pc-open">Open project →</span>
      </button>`).join(''));
    renderAssets(all, t);
    const s = { t };
  }
  /* ── Asset management: per-project revenue today + market panel ── */
  function renderAssets(all, t) {
    const dayIdx = Math.floor(t / 86400), day = getMarketDay(dayIdx);
    const rows = all.map(ps => {
      let e = 0, eOut = 0, eIn = 0, val = 0, srcE = 0;
      ps.hist.forEach((x, i) => { if (!i || Math.floor(x.t / 86400) !== dayIdx) return; const dt = (x.t - ps.hist[i - 1].t) / 3600, pr = day.hours[Math.floor((x.t % 86400) / 3600)].ptf; e += x.poi * dt; val += x.poi * dt * pr; if (x.poi > 0) eOut += x.poi * dt; else eIn -= x.poi * dt; srcE += (x.src ?? 0) * dt; });
      const plan = arbitragePlan(day, { n: 2, energyMWh: ps.groups * 3.568 * 0.9, powerMW: Math.min(ps.connMW, ps.layout.bessMW) });
      return { ps, e, eOut, eIn, val, srcE, plan };
    });
    const tot = rows.reduce((a, r) => a + r.val, 0);
    setHTML($('amProjects'), `<div class="tblwrap"><table class="dt am-tbl"><thead><tr><th class="tl">Project</th><th class="tl">Main source</th><th>Connection</th><th>BESS</th><th>Mode</th><th>POI now</th><th>Source today</th><th>Exported · imported today</th><th>Revenue today at PTF</th><th>Day-ahead arbitrage plan (1 cycle)</th><th>Availability</th></tr></thead><tbody>
      ${rows.map((r, i) => { const ps = r.ps; return `<tr><td class="txt"><button type="button" class="link" data-proj="${i}"><b>${ps.name}</b></button><small>${ps.location}</small></td><td class="txt">${srcTxt(ps).replace(' + BESS', '')}</td><td>${ps.connMW} MWe</td><td>${f(ps.groups * 3.568, 1)} MWh</td>
        <td class="txt">${ps.layout.src.type !== 'none' && ps.control.mode === 'peak' ? `Peak shaving ${ps.control.peakMW} MW` : 'Manual'}</td><td class="${ps.poi > 0.05 ? 'c-dis' : ps.poi < -0.05 ? 'c-chg' : ''}">${f(ps.poi, 1)} MW</td>
        <td>${ps.layout.src.type !== 'none' ? `${f(r.srcE, 1)} MWh` : '—'}</td><td>${f(r.eOut, 1)} · ${f(r.eIn, 1)} MWh</td><td class="${r.val < 0 ? 'sev-warn' : ''}"><b>${tl(r.val / 1000)} k TL</b></td>
        <td>${tl(r.plan.revenueTL / 1000)} k TL<small>chg ${r.plan.cheap.map(x => String(x).padStart(2, '0')).join(', ')} · dis ${r.plan.dear.map(x => String(x).padStart(2, '0')).join(', ')}</small></td><td>${ps.eligible} / ${ps.groups} groups</td></tr>`; }).join('')}
      <tr class="tot"><td class="txt"><b>Portfolio</b></td><td></td><td>${all.reduce((a, p) => a + p.connMW, 0)} MWe</td><td>${f(all.reduce((a, p) => a + p.groups * 3.568, 0), 1)} MWh</td><td></td><td>${f(all.reduce((a, p) => a + p.poi, 0), 1)} MW</td><td></td><td>${f(rows.reduce((a, r) => a + r.eOut, 0), 1)} · ${f(rows.reduce((a, r) => a + r.eIn, 0), 1)} MWh</td><td><b>${tl(tot / 1000)} k TL</b></td><td>${tl(rows.reduce((a, r) => a + r.plan.revenueTL, 0) / 1000)} k TL</td><td>${all.reduce((a, p) => a + p.eligible, 0)} / ${all.reduce((a, p) => a + p.groups, 0)}</td></tr></tbody></table></div>
      <p class="dsub">Revenue = energy at each project's POI meter × hourly PTF (today, from 00:00 of the simulation). Day-ahead arbitrage plan: planned margin from the whole day's PTF, 2 cheapest → 2 dearest later hours, 90 % usable energy, 87 % round trip. YEKDEM / bilateral contracts not modelled.</p>`);
    market.renderMarket(t, all.map(ps => ({ name: ps.name, hist: ps.hist, energyMWh: ps.groups * 3.568, powerMW: Math.min(ps.connMW, ps.layout.bessMW) })));
  }
  return { render };
}
