/**
 * Minimal time-series trend chart (SVG, no dependencies) with phase shading and hover read-out.
 *
 *   const c = createTrendChart(hostDiv, {
 *     title: 'SOC', unit: '%', yMin: 0, yMax: 100, yTicks: [0, 25, 50, 75, 100], decimals: 1,
 *     limits: [{ value: 3.5, label: 'Min 3,5 %' }, { value: 97, label: 'Maks 97 %' }],
 *     series: [{ key: 'socAvg', label: 'Ortalama', cls: 'c-soc' },
 *              { band: ['socMin', 'socMax'], label: 'Min–maks', cls: 'c-soc-band' }],
 *   });
 *   c.render({ samples, phases, t0, t1 });   // samples: [{ t, ...keys }], t in seconds of day
 *
 * Colours come from CSS classes (see nova-charts.css section in app.css) so the host theme applies.
 *
 * Data-source honesty (backend alignment):
 *   series[].src  = { kind: 'reg' | 'calc' | 'nomap' | 'model', text }  → legend chip (R / Σ / — / S) + tooltip line
 *   null / undefined / NaN samples are gaps (e.g. LGES SOC is only valid while racks are online)
 *   values outside yMin…yMax are clamped and marked with a small edge triangle (never silently flattened)
 *   series[].step = true draws a step line (status / setpoint values that change in jumps)
 *   cfg.unitLabel shows the unit above the y axis
 */
import { hhmm } from './clock.js';

const NS = 'http://www.w3.org/2000/svg';
const fmt = (v, d) => (Math.round(v * 10 ** d) / 10 ** d).toFixed(d);
const SRC_CHIP = { reg: 'R', calc: 'Σ', nomap: '—', model: 'S' };
const SRC_TXT = { reg: 'register', calc: 'PMS calculation', nomap: 'no register map', model: 'simulation only' };
const escH = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function createTrendChart(host, cfg) {
  const H = cfg.height ?? 168, M = { l: 38, r: 10, t: (cfg.unitLabel ?? cfg.unit) ? 18 : 12, b: 22 };
  host.classList.add('tc');
  host.innerHTML = `<div class="tc-head"><span class="tc-title">${cfg.title}</span><span class="tc-legend">${
    cfg.series.filter(s => !s.hideLegend).map(s => `<span${s.src ? ` title="${escH(SRC_TXT[s.src.kind] + (s.src.text ? ' · ' + s.src.text : ''))}"` : ''}><i class="tc-key ${s.cls}${s.band ? ' tc-key-band' : ''}${s.dash ? ' tc-key-dash' : ''}"></i>${s.label}${s.src ? `<sup class="tc-src k-${s.src.kind}">${SRC_CHIP[s.src.kind]}</sup>` : ''}</span>`).join('')}</span></div>
    <div class="tc-plot"><svg role="img" aria-label="${cfg.title}"></svg><div class="tc-tip" hidden></div></div>`;
  const svg = host.querySelector('svg'), tip = host.querySelector('.tc-tip'), plot = host.querySelector('.tc-plot');
  let last = null, hoverX = null;

  function render(data) {
    last = data;
    const W = Math.max(260, plot.clientWidth || 600);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('width', W); svg.setAttribute('height', H);
    const { samples, phases = [], t0, t1 } = data;
    const iw = W - M.l - M.r, ih = H - M.t - M.b;
    const x = t => M.l + ((t - t0) / (t1 - t0)) * iw;
    const y = v => M.t + (1 - (Math.min(cfg.yMax, Math.max(cfg.yMin, v)) - cfg.yMin) / (cfg.yMax - cfg.yMin)) * ih;
    const ok = v => v != null && !Number.isNaN(v);
    let h = cfg.unitLabel ?? cfg.unit ? `<text class="tc-ax tc-unit" x="${M.l - 6}" y="${M.t - 7}" text-anchor="end">${escH(cfg.unitLabel ?? cfg.unit)}</text>` : '';
    // phase shading (rest periods), clipped to window
    for (const p of phases) {
      if (!cfg.shade?.includes(p.kind)) continue;
      const a = Math.max(t0, p.t0), b = Math.min(t1, p.t1 ?? t1);
      if (b <= a) continue;
      h += `<rect class="tc-phase tc-ph-${p.kind}" x="${x(a)}" y="${M.t}" width="${x(b) - x(a)}" height="${ih}"/>`;
      if (x(b) - x(a) > 54) h += `<text class="tc-phl" x="${x(a) + 4}" y="${M.t + ih - 5}">${cfg.shadeLabel?.[p.kind] ?? p.kind}</text>`;
    }
    // grid + y labels
    for (const v of cfg.yTicks) h += `<line class="tc-grid${v === 0 ? ' tc-zero' : ''}" x1="${M.l}" x2="${W - M.r}" y1="${y(v)}" y2="${y(v)}"/><text class="tc-ax" x="${M.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${fmt(v, cfg.tickDecimals ?? 0)}</text>`;
    // x ticks: every 30 min or hour depending on width
    const span = t1 - t0, step = span / 3600 > 12 ? (iw < 700 ? 6 * 3600 : 3 * 3600) : span / 3600 > 3 && iw < 700 ? 3600 : 1800;
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) h += `<line class="tc-grid tc-vgrid" x1="${x(t)}" x2="${x(t)}" y1="${M.t}" y2="${M.t + ih}"/><text class="tc-ax" x="${x(t)}" y="${H - 6}" text-anchor="middle">${hhmm(t)}</text>`;
    // limits
    for (const L of cfg.limits ?? []) h += `<line class="tc-limit ${L.cls ?? ''}" x1="${M.l}" x2="${W - M.r}" y1="${y(L.value)}" y2="${y(L.value)}"/><text class="tc-limt" x="${W - M.r - 4}" y="${y(L.value) - 4}" text-anchor="end">${L.label}</text>`;
    // series — son gerçek örnek 5 dk içindeyse t1'e (şimdi) taşı (LOCF canlı uç);
    // daha eskiyse boşluk korunur (yanıltıcı düz çizgi çizilmez).
    let vis = samples.filter(s => s.t >= t0 - 60 && s.t <= t1 + 60);
    const lastSample = vis[vis.length - 1];
    if (lastSample && t1 - lastSample.t > 0 && t1 - lastSample.t <= 300) {
      vis = [...vis, { ...lastSample, t: t1 }];
    }
    for (const s of cfg.series) {
      if (!vis.length) break;
      if (s.band) {
        // band: one polygon per run of valid samples (gaps stay empty)
        let run = [];
        const flush = () => { if (run.length > 1) { const top = run.map(p => `${x(p.t).toFixed(1)},${y(p[s.band[1]]).toFixed(1)}`), bot = run.slice().reverse().map(p => `${x(p.t).toFixed(1)},${y(p[s.band[0]]).toFixed(1)}`); h += `<polygon class="tc-band ${s.cls}" points="${top.concat(bot).join(' ')}"/>`; } run = []; };
        for (const p of vis) { if (ok(p[s.band[0]]) && ok(p[s.band[1]])) run.push(p); else flush(); }
        flush();
        continue;
      }
      // line / area: gaps on null, optional step, area closed per run
      const base = y(Math.max(cfg.yMin, Math.min(cfg.yMax, 0)));
      let d = '', a = '', pen = false, prevY = null, runStart = null, lastX = null;
      const closeArea = () => { if (s.area && runStart != null) a += `L${lastX} ${base}L${runStart} ${base}Z`; runStart = null; };
      for (const p of vis) {
        const v = p[s.key];
        if (!ok(v)) { pen = false; closeArea(); continue; }
        const px = x(p.t).toFixed(1), py = y(v).toFixed(1);
        if (!pen) { d += `M${px} ${py}`; if (s.area) { a += `M${px} ${base}L${px} ${py}`; runStart = px; } }
        else { const seg = s.step ? `L${px} ${prevY}L${px} ${py}` : `L${px} ${py}`; d += seg; if (s.area) a += seg; }
        pen = true; prevY = py; lastX = px;
        if (v > cfg.yMax || v < cfg.yMin) { const up = v > cfg.yMax, ey = up ? M.t : M.t + ih; h += `<path class="tc-clip ${s.cls}" d="M${(+px - 4).toFixed(1)} ${(up ? ey + 6 : ey - 6)}L${(+px + 4).toFixed(1)} ${(up ? ey + 6 : ey - 6)}L${px} ${ey}Z"><title>${escH(s.label)}: ${fmt(v, cfg.decimals)} ${escH(cfg.unit)} (off scale)</title></path>`; }
      }
      closeArea();
      if (s.area && a) h += `<path class="tc-area ${s.cls}" d="${a}"/>`;
      h += `<path class="tc-line ${s.cls}${s.dash ? ' tc-dash' : ''}" d="${d}"/>`;
    }
    // endpoint emphasis
    const endS = cfg.series.find(s => s.key && !s.dash);
    if (vis.length && endS && vis.at(-1)[endS.key] != null) { const e = vis.at(-1); h += `<circle class="tc-end ${endS.cls}" cx="${x(e.t)}" cy="${y(e[endS.key])}" r="3.5"/>`; }
    h += `<line class="tc-cross" x1="0" x2="0" y1="${M.t}" y2="${M.t + ih}" visibility="hidden"/><rect class="tc-hit" x="${M.l}" y="${M.t}" width="${iw}" height="${ih}"/>`;
    svg.innerHTML = h;
    svg._geo = { x, y, t0, t1, iw, vis, W };
    if (hoverX != null) hover(hoverX);
  }

  function hover(px) {
    const g = svg._geo; if (!g || !g.vis.length) return;
    hoverX = px;
    const t = g.t0 + ((px - M.l) / g.iw) * (g.t1 - g.t0);
    let best = g.vis[0];
    for (const s of g.vis) if (Math.abs(s.t - t) < Math.abs(best.t - t)) best = s;
    const cx = g.x(best.t), cross = svg.querySelector('.tc-cross');
    cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.setAttribute('visibility', 'visible');
    svg.querySelectorAll('.tc-dot').forEach(d => d.remove());
    let rows = '';
    for (const s of cfg.series) {
      const chip = s.src ? `<sup class="tc-src k-${s.src.kind}">${SRC_CHIP[s.src.kind]}</sup>` : '';
      if (s.band) { const lo = best[s.band[0]], hi = best[s.band[1]]; rows += `<div><i class="tc-key tc-key-band ${s.cls}"></i>${s.label}${chip}<b>${lo == null || hi == null ? '—' : `${fmt(lo, cfg.decimals)}–${fmt(hi, cfg.decimals)} ${cfg.unit}`}</b></div>`; continue; }
      if (best[s.key] == null || Number.isNaN(best[s.key])) { rows += `<div><i class="tc-key ${s.cls}"></i>${s.label}${chip}<b>—</b></div>`; continue; }
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('class', `tc-dot ${s.cls}`); c.setAttribute('cx', cx); c.setAttribute('cy', g.y(best[s.key])); c.setAttribute('r', 4);
      svg.appendChild(c);
      rows += `<div><i class="tc-key ${s.cls}${s.dash ? ' tc-key-dash' : ''}"></i>${s.label}${chip}<b>${cfg.valueFormat ? cfg.valueFormat(best[s.key]) : fmt(best[s.key], cfg.decimals) + ' ' + cfg.unit}</b></div>`;
    }
    const srcs = cfg.series.filter(s => s.src?.text).map(s => `<li><sup class="tc-src k-${s.src.kind}">${SRC_CHIP[s.src.kind]}</sup>${escH(s.label)} · ${escH(s.src.text)}</li>`).join('');
    tip.innerHTML = `<time>${hhmm(best.t)}</time>${rows}${srcs ? `<ul class="tc-srcs">${srcs}</ul>` : ''}`;
    tip.hidden = false;
    const left = cx + 12 + 190 > g.W ? cx - 12 - tip.offsetWidth : cx + 12;
    tip.style.left = `${Math.max(0, left)}px`;
  }
  const rect = () => svg.getBoundingClientRect();
  plot.addEventListener('pointermove', e => { const r = rect(); hover((e.clientX - r.left) * (svg._geo?.W ?? r.width) / r.width); });
  plot.addEventListener('pointerleave', () => { hoverX = null; tip.hidden = true; svg.querySelector('.tc-cross')?.setAttribute('visibility', 'hidden'); svg.querySelectorAll('.tc-dot').forEach(d => d.remove()); });
  const ro = new ResizeObserver(() => last && render(last)); ro.observe(plot);

  return { render, destroy: () => ro.disconnect() };
}
