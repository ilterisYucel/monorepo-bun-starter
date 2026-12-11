/**
 * EMS › Overview – top view of the GD-M1-40 battery room after the GA sketch (17.11.2026):
 * 4 groups of 4 racks (Rack#1–4 · 5–8 · 9–12 · 13–16), 2 door-mounted HVAC per group on the rear wall.
 * Rack#1–8 = DC BUS#1 / BSC-A, Rack#9–16 = DC BUS#2 / BSC-B. Not to scale.
 * Shows per DC bus: DC breaker CB-1 / CB-2 on the PCS feeder (remote I/O DI Is Closed / Is Open) and voltage (30059) · per rack: online flag (BSC Flag DI N+k), voltage (+64), charge / discharge / idle (+51 b3–b4) and current (+66)
 * · per HVAC: working status (0x1000 / compressor / heater) and room (return air) temperature (0x1008).
 * Every element carries data-dev (opens Devices) and data-rsk (source card in Tooltip / Inline mode).
 */
import * as RS from '../src/regsrc.js';
const f = (v, d = 1) => Number.isFinite(v) ? (Math.round(v * 10 ** d) / 10 ** d).toFixed(d) : '—';
const tCls = t => (t >= 30 ? 'lt-hot2' : t >= 25 ? 'lt-hot' : t < 15 ? 'lt-cold2' : t < 19 ? 'lt-cold' : 'lt-ok');
const src = s => RS.svgSrc(s);

export function layoutSvg(s, ui, L) {
  const u = s.units[0], n = u.n, act = s.faults.filter(x => x.state === 'active'), has = k => act.some(x => x.kind === k);
  const mt = ['maintenance', 'maint-pending', 'maint-exit'].includes(u.mode);
  const doorB = has('door') || !!ui.doorB, lightB = doorB || mt || !!u.lights, fire = has('fss') || u.fss.firstStage;
  const X0 = 30, XB = 1530, Y0 = 34, BUS = Y0 + 54, RK = [Y0 + 68, Y0 + 182], HV = [Y0 + 192, Y0 + 246], Y1 = Y0 + 254;
  const RW = 84, GW = RW * 4, gx = g => X0 + 40 + g * (GW + 36);
  const o = [];
  o.push(`<rect x="${X0}" y="${Y0}" width="${XB - X0}" height="${Y1 - Y0}" class="ly-room ${lightB ? 'lit' : ''} ${fire ? 'fire' : ''}"/><rect x="${X0}" y="${Y0}" width="${XB - X0}" height="${Y1 - Y0}" class="ly-shell"/>`);
  o.push(`<text x="${XB}" y="${Y0 - 12}" class="ly-room-t" text-anchor="end">BATTERY ROOM${lightB ? ' · LIGHT ON' : ''}${fire ? ' · FIRE' : ''}</text>`);
  // DC buses: BSC-A = groups 1–2, BSC-B = groups 3–4
  u.banks.forEach((b, bi) => {
    const x1 = gx(bi * 2), x2 = gx(bi * 2 + 1) + GW, live = b.online > 0, dev = `BSC-${bi + 1}`;
    o.push(`<g class="ly-bus ${live ? 'live' : 'dead'}" data-dev="${dev}"><line x1="${x1}" x2="${x2}" y1="${BUS}" y2="${BUS}"/>
      <text x="${x1}" y="${BUS - 8}" class="ly-b">DC BUS#${bi + 1} · BSC-${b.id}</text>
      <text x="${x2}" y="${BUS - 8}" class="ly-v" text-anchor="end"${src(RS.bsc(n, b.id, 'bank.vdc'))}>${live ? `${f(b.vdc, 0)} V` : `${f(b.vdc, 0)} V · no online rack`}</text></g>`);
    // DC breaker on the PCS feeder, entering the bus between its two rack groups
    const fx = gx(bi * 2 + 1) - 18, yc = Y0 + 22, cl = b.dcb === 'closed', cb = `CB-${bi + 1}`, D = RS.aux('DCSW', cb, 'dcsw.is_closed');
    o.push(`<g class="ly-cb ${cl ? 'closed' : 'open'}" data-dev="${cb}"><text x="${fx}" y="${Y0 - 12}" class="ly-s" text-anchor="middle">from PCS-${b.id}</text>
      <line x1="${fx}" x2="${fx}" y1="${Y0 - 6}" y2="${yc - 9}" class="ly-fd"/><line x1="${fx}" x2="${fx}" y1="${yc + 9}" y2="${BUS}" class="ly-fd ${cl && live ? 'live' : ''}"/>
      <rect x="${fx - 9}" y="${yc - 9}" width="18" height="18" class="ly-cbx"/>${cl ? `<line x1="${fx}" x2="${fx}" y1="${yc - 9}" y2="${yc + 9}" class="ly-blade"/>` : `<line x1="${fx}" x2="${fx + 8}" y1="${yc + 9}" y2="${yc - 7}" class="ly-blade"/>`}
      <text x="${fx + 15}" y="${yc - 2}" class="ly-b">${cb}</text><text x="${fx + 15}" y="${yc + 12}" class="ly-cbs"${src(D)}>${cl ? 'CLOSED' : 'OPEN'}</text></g>`);
  });
  for (let g = 0; g < 4; g++) {
    const x = gx(g), bi = g < 2 ? 0 : 1, b = u.banks[bi];
    for (let k = 0; k < 4; k++) {
      const r = g % 2 * 4 + k, rk = b.rk[r], no = g * 4 + k + 1, rx = x + k * RW, cx = rx + RW / 2, on = !!rk.mc, sel = ui.lyRack === no;
      const st = !on ? 'OFF' : rk.i > 1 ? 'DIS' : rk.i < -1 ? 'CHG' : 'IDLE';
      o.push(`<line x1="${cx}" x2="${cx}" y1="${BUS}" y2="${RK[0]}" class="ly-drop ${on ? 'live' : ''}"/>`);
      o.push(`<g class="ly-rack ${tCls(rk.tmax)} ${on ? '' : 'off'} ${sel ? 'sel' : ''}" data-dev="BSC-${bi + 1}" data-devrack="${r + 1}"><rect x="${rx + 1}" y="${RK[0]}" width="${RW - 2}" height="${RK[1] - RK[0]}"/>
        <text x="${cx}" y="${RK[0] + 18}" class="ly-b" text-anchor="middle">Rack#${no}</text>
        <text x="${cx}" y="${RK[0] + 38}" class="ly-on ${on ? 'on' : ''}" text-anchor="middle"${src(RS.bsc(n, b.id, 'bsc.rackOnline'))}>${on ? 'ONLINE' : 'OFFLINE'}</text>
        <text x="${cx}" y="${RK[0] + 60}" class="ly-v" text-anchor="middle"${src(RS.rack(n, b.id, r + 1, 'rack.v'))}>${f(rk.v, 0)} V</text>
        <text x="${cx}" y="${RK[0] + 80}" class="ly-st ${st.toLowerCase()}" text-anchor="middle"${src(RS.rack(n, b.id, r + 1, 'rack.statusFlags'))}>${st}</text>
        <text x="${cx}" y="${RK[0] + 100}" class="ly-v" text-anchor="middle"${src(RS.rack(n, b.id, r + 1, 'rack.i'))}>${f(Math.abs(rk.i), 0)} A</text></g>`);
    }
    // two HVAC per group (left / right end), as in the GA sketch
    [0, 1].forEach(j => {
      const i = g * 2 + j, h = u.hvac[i], hx = j ? x + GW - 160 : x, m = !h.powered || h.on === false ? 'off' : h.forced ? 'forced' : h.status === 3 ? 'fault' : h.comp ? 'cool' : h.heater ? 'heat' : 'fan';
      const txt = { off: 'OFF', forced: 'FORCED STANDBY', fault: 'FAULT', cool: 'COOLING', heat: 'HEATING', fan: 'FAN ONLY' }[m] + (h.force && !h.forced ? ' (forced)' : '');
      o.push(`<g class="ly-hv ${m}" data-dev="HVAC-${i + 1}"><rect x="${hx}" y="${HV[0]}" width="160" height="${HV[1] - HV[0]}" rx="2"/><text x="${hx + 8}" y="${HV[0] + 19}" class="ly-b">HVAC-${i + 1}</text>
        <text x="${hx + 152}" y="${HV[0] + 19}" class="ly-v" text-anchor="end"${src(RS.hvac(n, i, 'hvac.status'))}>${txt}</text>
        <text x="${hx + 8}" y="${HV[0] + 41}" class="ly-v"${src(RS.hvac(n, i, 'hvac.returnT'))}>room ${f(h.returnT)} °C</text></g>`);
    });
    o.push(`<text x="${x + GW / 2}" y="${Y1 + 22}" class="ly-s" text-anchor="middle">${bi ? 'BSC-B · DC BUS#2' : 'BSC-A · DC BUS#1'} · section ${g + 1}</text>`);
  }
  // battery room door on the left end wall
  const y = Y0 + 84, w = 110, ex = X0 - w * 0.75, ey = y + w * 0.66;
  o.push(`<g class="ly-door ${doorB ? 'open' : ''}" data-dev="CONTROL-PANEL-IO-1"><rect x="${X0 - w * 0.8}" y="${y - 4}" width="${w * 0.8 + 14}" height="${w + 8}" class="ly-door-hit"/>
    <path d="${doorB ? `M${X0} ${y} L${ex} ${ey}` : `M${X0} ${y} v${w}`}" class="ly-leaf"/>${doorB ? `<path d="M${X0} ${y + w} A ${w} ${w} 0 0 1 ${ex} ${ey}" class="ly-swing"/>` : ''}
    <text x="${X0}" y="${Y0 - 12}" class="ly-door-t">Battery door: ${doorB ? 'OPEN' : 'closed'}</text></g>`);
  return o.join('');
}
