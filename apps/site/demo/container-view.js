/**
 * Battery container top view (PMS › Devices › Battery container › Thermal management / Safety systems).
 * Not to scale: 4 sections of 4 racks (Rack#1–16), cold aisle in front of the racks, hot aisle behind,
 * 2 × MC90 HVAC per section on the hot-aisle wall, control + FSS panel room at the right end.
 *   mode 'thermal' – HVAC mode, compressor %, return / supply air, animated air flow, rack max temperature, cold-aisle air
 *   mode 'safety'  – FSS panel, smoke / heat / H₂ detection, suppression, gas exhaust + ventilation, explosion vents, doors, E-stop
 */
const f = (v, d = 1) => (v == null || !Number.isFinite(+v) ? '—' : (Math.round(v * 10 ** d) / 10 ** d).toFixed(d));
const tCls = (t, L) => (t > L.tempMax + 5 ? 'hot2' : t > L.tempMax ? 'hot' : t < L.tempMin - 4 ? 'cold2' : t < L.tempMin ? 'cold' : 'ok');
const hvMode = h => (!h.powered || h.on === false ? 'off' : h.status === 3 ? 'fault' : h.forced ? 'stby' : h.comp ? 'cool' : h.heater ? 'heat' : 'fan');
const MODE_TXT = { off: 'OFF', fault: 'FAULT', stby: 'FORCED STBY', cool: 'COOL', heat: 'HEAT', fan: 'FAN' };

export function containerSvg(u, s, mode, { UN, L }) {
  const X0 = 20, XB = 1180, XE = 1380, Y0 = 44, Y1 = 334;
  const CZ = [54, 96], RK = [96, 200], HZ = [200, 236], HV = [248, 312];
  const GW = 264, RW = GW / 4, gx = g => X0 + 22 + g * (GW + 20);
  const act = s.faults.filter(x => x.state === 'active' && x.unit === u.n), has = k => act.some(x => x.kind === k);
  const F = u.fss, fire = F.status === 'fire' || F.firstStage || F.released, doorOpen = has('door'), estop = u.mode === 'estop';
  const T = mode === 'thermal';
  const o = [`<svg class="cv ${T ? 'cv-th' : 'cv-sf'}" style="--cvd:-${((Date.now() % 1400) / 1000).toFixed(2)}s" viewBox="0 0 1400 362" role="img" aria-label="BESS#${u.n} container ${T ? 'thermal management' : 'safety systems'}">`,
    `<defs><marker id="cvAr" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L8 4L0 8z" class="cv-arh"/></marker></defs>`];
  // shell
  o.push(`<rect x="${X0}" y="${Y0}" width="${XB - X0}" height="${Y1 - Y0}" class="cv-room ${fire && !T ? 'fire' : ''}"/><rect x="${XB}" y="${Y0}" width="${XE - XB}" height="${Y1 - Y0}" class="cv-room panel"/>`);
  o.push(`<rect x="${X0}" y="${Y0}" width="${XE - X0}" height="${Y1 - Y0}" rx="5" class="cv-shell"/><line x1="${XB}" y1="${Y0}" x2="${XB}" y2="${Y1}" class="cv-wall"/>`);
  o.push(`<text x="${X0}" y="${Y0 - 14}" class="cv-h">BATTERY ROOM · ${UN.container}${!T && fire ? ' · FIRE' : ''}</text><text x="${XB + 8}" y="${Y0 - 14}" class="cv-h">CONTROL · FSS PANEL</text>`);
  if (T) o.push(`<text x="${X0 + 300}" y="${Y0 - 14}" class="cv-h">· OUTSIDE AMBIENT ${f(s.amb)} °C</text>`);

  UN.sections.forEach((sc, g) => {
    const x = gx(g), b = u.banks.find(bb => bb.id === sc.bank), air = b.sec?.[g % 2]?.air;
    o.push(`<rect x="${x}" y="${CZ[0]}" width="${GW}" height="${CZ[1] - CZ[0] - 2}" class="cv-cz"/><text x="${x + GW / 2}" y="${CZ[0] + 17}" text-anchor="middle" class="cv-zt">Cold aisle${T && air != null ? ` · ${f(air)} °C` : ''}</text>`);
    o.push(`<rect x="${x}" y="${HZ[0] + 2}" width="${GW}" height="${HZ[1] - HZ[0] - 2}" class="cv-hz"/><text x="${x + GW / 2}" y="${HZ[0] + 22}" text-anchor="middle" class="cv-zt">Hot aisle</text>`);
    o.push(`<text x="${x}" y="${HV[1] + 14}" class="cv-st">SECTION ${sc.id} · Rack#${sc.racks[0]}–${sc.racks.at(-1)}</text>`);
    sc.racks.forEach((no, k) => {
      const rk = b.rk[(no - 1) % UN.racksPerBank], rx = x + k * RW;
      o.push(`<g class="cv-rk ${T ? 't-' + tCls(rk.tmax, L) : 'neutral'}" data-dnav="u${u.n}:battery" role="button" tabindex="0"><rect x="${rx + 2}" y="${RK[0]}" width="${RW - 4}" height="${RK[1] - RK[0]}" rx="2"/>
        <text x="${rx + RW / 2}" y="${RK[0] + 18}" text-anchor="middle" class="cv-b">Rack#${no}</text>${T ? `<text x="${rx + RW / 2}" y="${RK[0] + 40}" text-anchor="middle" class="cv-v">${f(rk.tmax)} °C</text><text x="${rx + RW / 2}" y="${RK[0] + 56}" text-anchor="middle" class="cv-s">max</text>` : ''}</g>`);
      if (T) o.push(`<path d="M${rx + RW / 2} ${RK[0] + 66}V${RK[1] + 14}" class="cv-flow rack ${u.ctrl.comp || u.hvac.some(h => h.inFan) ? 'on' : ''}" marker-end="url(#cvAr)"/>`);
    });
    sc.hvac.forEach((id, j) => {
      const h = u.hvac[id - 1], m = hvMode(h), hx = j ? x + GW - 124 : x + 4, cx = hx + 60;
      o.push(`<g class="cv-hv ${m}" data-dnav="u${u.n}:hvac" role="button" tabindex="0"><rect x="${hx}" y="${HV[0]}" width="120" height="${HV[1] - HV[0]}" rx="3"/>
        <text x="${hx + 7}" y="${HV[0] + 15}" class="cv-b">HVAC-${id}</text><text x="${hx + 113}" y="${HV[0] + 15}" text-anchor="end" class="cv-m">${MODE_TXT[m]}</text>
        ${T ? `<text x="${hx + 7}" y="${HV[0] + 33}" class="cv-s">Ret ${f(h.returnT)} · Sup ${f(h.supplyT)} °C</text><text x="${hx + 7}" y="${HV[0] + 50}" class="cv-s">Comp ${h.comp ? f(h.pct * 100, 0) + ' %' : 'off'}${h.heater ? ' · heater on' : ''}</text>` : ''}</g>`);
      if (T) {
        const duct = j ? x + GW - 6 : x + 6, cold = m === 'heat' ? 'heat' : m === 'cool' ? 'cool' : m === 'fan' ? 'fan' : 'off';
        o.push(`<path d="M${cx} ${HV[0]}V${HV[0] - 6}H${duct}V${CZ[0] + 22}H${j ? duct - 70 : duct + 70}" class="cv-flow sup ${cold}" marker-end="url(#cvAr)"/>`);
        o.push(`<path d="M${cx + (j ? -34 : 34)} ${HZ[0] + 12}V${HV[0] - 2}" class="cv-flow ret ${m === 'off' || m === 'fault' ? 'off' : 'on'}" marker-end="url(#cvAr)"/>`);
      }
    });
    if (!T) {
      const z = name => F.zones.find(q => q.name.toLowerCase().includes(name))?.state ?? 'normal';
      const det = (dx, label, st) => `<g class="cv-det ${st}"><circle cx="${dx}" cy="${CZ[0] + 30}" r="7"/><text x="${dx}" y="${CZ[0] + 33}" text-anchor="middle" class="cv-dl">${label}</text></g>`;
      o.push(det(x + 70, 'S', z('smoke')) + det(x + GW - 70, 'H', z('heat')));
      o.push(`<g class="cv-agent ${F.released ? 'rel' : ''}"><rect x="${x + 22}" y="${HZ[0] + 11}" width="40" height="15" rx="2"/><text x="${x + 42}" y="${HZ[0] + 22}" text-anchor="middle" class="cv-dl">agent</text>${F.released ? `<path d="M${x + 42} ${HZ[0] + 11}l-30 -60M${x + 42} ${HZ[0] + 11}l0 -70M${x + 42} ${HZ[0] + 11}l30 -60" class="cv-spray"/>` : ''}</g>`);
    }
  });

  if (!T) {
    // H₂ detectors (ceiling, hot aisle)
    F.det.forEach((d, k) => {
      const dx = gx(k === 0 ? 1 : 3) + GW - 48, st = d.alarm ? 'alarm' : d.fault ? 'fault' : 'normal';
      o.push(`<g class="cv-det gas ${st}"><rect x="${dx - 38}" y="${HZ[0] + 9}" width="76" height="18" rx="9"/><text x="${dx}" y="${HZ[0] + 22}" text-anchor="middle" class="cv-dl">H₂ ${f(d.lel, 1)} %LEL</text></g>`);
    });
    // gas exhaust (extract fan) + ventilation on the end walls, explosion vents on the roof
    const fan = (fx, fy, on, label) => `<g class="cv-fan ${on ? 'on' : ''}"><circle cx="${fx}" cy="${fy}" r="11"/><path d="M${fx} ${fy}m-7 0a7 7 0 0 1 14 0M${fx} ${fy}m0 -7a7 7 0 0 1 0 14" class="cv-blade" style="transform-origin:${fx}px ${fy}px"/><text x="${fx}" y="${fy - 18}" text-anchor="middle" class="cv-s">${label} · ${on ? 'ON' : 'off'}</text></g>`;
    o.push(fan(gx(0) + GW + 10, Y0, F.extract, 'Gas exhaust') + fan(gx(2) + GW + 10, Y0, F.vent, 'Ventilation'));
    [0, 1, 2, 3].forEach(g => o.push(`<rect x="${gx(g) + GW / 2 - 26}" y="${Y0 - 5}" width="52" height="9" rx="2" class="cv-vent ${F.vents === 'intact' ? '' : 'open'}"/>`));
    o.push(`<text x="${gx(1) + GW + 10}" y="${Y0 - 14}" class="cv-s" text-anchor="middle">Explosion vents (roof) · ${F.vents}</text>`);
    // doors: battery room door on the left end, panel door on the right end
    const door = (dx, open, label) => `<g class="cv-door ${open ? 'open' : ''}"><line x1="${dx}" y1="${170}" x2="${dx}" y2="${226}" class="cv-gap"/>${open ? `<line x1="${dx}" y1="170" x2="${dx + (dx < 700 ? 44 : -44)}" y2="150" class="cv-leaf"/>` : `<line x1="${dx}" y1="170" x2="${dx}" y2="226" class="cv-leaf"/>`}
      <text x="${dx + (dx < 700 ? 8 : -8)}" y="242" text-anchor="${dx < 700 ? 'start' : 'end'}" class="cv-s">${label} · ${open ? 'OPEN' : 'closed'}</text></g>`;
    o.push(door(X0, doorOpen, 'Battery door') + door(XE, false, 'Panel door'));
    // FSS panel + E-stop in the panel room
    const fst = F.released ? 'RELEASED' : F.imminent ? `RELEASE IN ${F.countdown ?? 0} s` : F.status.toUpperCase();
    o.push(`<g class="cv-fss ${F.status}" data-dnav="u${u.n}:fss"><rect x="${XB + 16}" y="${Y0 + 16}" width="168" height="70" rx="4"/><text x="${XB + 26}" y="${Y0 + 34}" class="cv-b">FSS · ${UN.fss.panel.split(' (')[0]}</text>
      <text x="${XB + 26}" y="${Y0 + 54}" class="cv-m">${fst}</text><text x="${XB + 26}" y="${Y0 + 72}" class="cv-s">${F.mode === 'auto' ? 'Automatic & manual' : 'Manual only'}</text></g>`);
    o.push(`<g class="cv-estop ${estop ? 'on' : ''}"><circle cx="${XB + 40}" cy="${Y0 + 116}" r="15"/><text x="${XB + 66}" y="${Y0 + 112}" class="cv-b">E-stop</text><text x="${XB + 66}" y="${Y0 + 128}" class="cv-s">${estop ? 'PRESSED' : 'released'}</text></g>`);
    o.push(`<g class="cv-cp"><rect x="${XB + 16}" y="${Y0 + 144}" width="168" height="36" rx="4"/><text x="${XB + 26}" y="${Y0 + 166}" class="cv-b">Control panel · GD-EMS</text></g>`);
  } else {
    o.push(`<g class="cv-cp"><rect x="${XB + 16}" y="${Y0 + 16}" width="168" height="40" rx="4"/><text x="${XB + 26}" y="${Y0 + 40}" class="cv-b">Control panel · GD-EMS</text></g>`);
    o.push(`<g class="cv-cp"><rect x="${XB + 16}" y="${Y0 + 70}" width="168" height="40" rx="4"/><text x="${XB + 26}" y="${Y0 + 94}" class="cv-b">FSS panel</text></g>`);
    o.push(`<text x="${XB + 16}" y="${Y0 + 140}" class="cv-s">HVAC control: ${u.ctrl.comp ? `cooling ${f(u.ctrl.pct * 100, 0)} %` : u.ctrl.heat ? 'heating' : 'fans only'}</text><text x="${XB + 16}" y="${Y0 + 156}" class="cv-s">all 8 units synchronised</text>`);
  }
  o.push('</svg>');
  const leg = T ? `<div class="cv-leg"><span><i class="k-flow cool"></i>Cold supply air</span><span><i class="k-flow heat"></i>Warm supply air (heating)</span><span><i class="k-flow ret"></i>Return air</span><span><i class="k-rk ok"></i>Rack ${L.tempMin}–${L.tempMax} °C</span><span><i class="k-rk hot"></i>above</span><span><i class="k-rk cold"></i>below</span></div>`
    : `<div class="cv-leg"><span><i class="k-det"></i>S smoke · H heat detector</span><span><i class="k-det gas"></i>H₂ gas detector</span><span><i class="k-ag"></i>Suppression agent</span><span><i class="k-fan"></i>Fan running</span><span><i class="k-vent"></i>Explosion vent</span></div>`;
  return `<div class="cv-wrap">${o.join('')}</div>${leg}`;
}
