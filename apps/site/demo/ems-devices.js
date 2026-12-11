/**
 * EMS › Devices – every device in the container with its backend register map and the live (simulated) value.
 * Register maps: monorepo container device-configs (src/ems-device-configs.js). Devices the backend has not configured yet
 * (DC meter, AUX analyser, IMD-2, HVAC-2…8) use our register catalogue and are flagged.
 */
import { CONTAINER_CONFIGS as C } from '../src/ems-device-configs.js';
import { AUX_DEVICES, AUX_REGISTERS } from '../src/registers/aux-devices.js';
import { PCS_REGISTERS, PCS_DEVICE, PCS_OP_STATUS } from '../src/registers/wattox-mpcs.js';
import { BSC_STATE, BSC_REQUEST_ACK, BSC_COMMAND_TEXT, RACK_STATE } from '../src/registers/lges-flex-bsc-jf1.js';
import { HVAC_STATUS } from '../src/registers/hvac-mc90.js';

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fx = (v, d) => (Math.round(v * 10 ** d) / 10 ** d).toFixed(d);
const TBL = { IR: 'Input reg. (FC 04)', HR: 'Holding reg. (FC 03/06)', DI: 'Discrete input (FC 02)', CO: 'Coil (FC 01/05)' };
const PRIO = { 0: 'fast', 1: 'essential', 2: 'normal', 3: 'slow' };
const auxTel = fam => AUX_REGISTERS.filter(r => r.fam === fam).map(r => [r.name, r.addr, r.fc === 4 ? 'IR' : r.fc === 2 ? 'DI' : r.fc === 1 ? 'CO' : 'HR', String(r.type).toUpperCase(), 1, r.unit ?? '', r.note ?? '', 1, 0]);
const pcsTel = PCS_REGISTERS.map(r => [r.name, r.addr, r.fc === 4 ? 'IR' : 'HR', String(r.type ?? '').toUpperCase(), r.scale ?? 1, r.unit ?? '', r.note ?? '', 1, 0, r.id]);

/* ── device list ── */
const bscTel = C['bsc-1'].tel, bscCmds = C['bsc-1'].cmds, hv = C['hvac-1'];
const dev = (o) => ({ ip: '10.10.1.' + o.ipx, ...o });
export const DEVICES = [
  dev({ id: 'BSC-1', grp: 'Battery', title: 'BSC-A · DC BUS#1', type: 'bsc', bank: 0, mfr: 'LGES', model: 'Flex BSC JF1', proto: 'Modbus TCP', port: C['bsc-1'].port, slave: 1, poll: C['bsc-1'].poll, tel: bscTel, cmds: bscCmds, src: 'container/device-configs/bsc-1.json', ipx: 11 }),
  dev({ id: 'BSC-2', grp: 'Battery', title: 'BSC-B · DC BUS#2', type: 'bsc', bank: 1, mfr: 'LGES', model: 'Flex BSC JF1', proto: 'Modbus TCP', port: C['bsc-2'].port, slave: 1, poll: C['bsc-2'].poll, tel: bscTel, cmds: bscCmds, src: 'container/device-configs/bsc-2.json', ipx: 12 }),
  ...['cb-1', 'cb-2'].map((k, i) => dev({ id: C[k].id, grp: 'DC switching', title: `DC switch ${i ? 'B' : 'A'} · SYW6GZ-4000`, type: 'cb', bank: i, mfr: 'Remote I/O', model: C[k].model, proto: 'Modbus (remote I/O)', port: C[k].port, slave: C[k].slave, poll: C[k].poll, tel: C[k].tel, cmds: C[k].cmds, src: `container/device-configs/${k}.json`, ipx: 40 })),
  dev({ id: 'DC-METER-1', grp: 'Measurement', title: 'DC energy meter', type: 'dcm', mfr: AUX_DEVICES.DCM.vendor, model: AUX_DEVICES.DCM.model, proto: AUX_DEVICES.DCM.protocol, port: AUX_DEVICES.DCM.port, slave: 1, poll: 1000, tel: auxTel('DCM'), cmds: {}, missing: 'G-18', ipx: 40 }),
  dev({ id: 'PM5340-1', grp: 'Measurement', title: 'AUX analyser (400 V)', type: 'auxm', mfr: AUX_DEVICES.AUXM.vendor, model: AUX_DEVICES.AUXM.model, proto: AUX_DEVICES.AUXM.protocol, port: AUX_DEVICES.AUXM.port, slave: 1, poll: 1000, tel: auxTel('AUXM'), cmds: {}, missing: 'G-18', ipx: 41 }),
  dev({ id: 'IMD-1', grp: 'Measurement', title: 'IMD · DC BUS#1', type: 'imd', bank: 0, mfr: 'Bender', model: C['imd-1'].model, proto: 'Modbus RTU → TCP', port: C['imd-1'].port, slave: 1, poll: C['imd-1'].poll, tel: C['imd-1'].tel, cmds: {}, src: 'container/device-configs/imd-1.json', ipx: 40 }),
  dev({ id: 'IMD-2', grp: 'Measurement', title: 'IMD · DC BUS#2', type: 'imd', bank: 1, mfr: 'Bender', model: C['imd-1'].model, proto: 'Modbus RTU → TCP', port: C['imd-1'].port, slave: 2, poll: C['imd-1'].poll, tel: C['imd-1'].tel, cmds: {}, missing: 'only IMD-1 configured', ipx: 40 }),
  ...Array.from({ length: 8 }, (_, i) => dev({ id: `HVAC-${i + 1}`, grp: 'HVAC', title: `HVAC-${i + 1} · section ${Math.floor(i / 2) + 1}`, type: 'hvac', idx: i, mfr: 'Envicool', model: hv.model, proto: 'Modbus RTU → TCP gateway', port: hv.port, slave: i + 1, poll: hv.poll, tel: hv.tel, cmds: hv.cmds, src: i ? null : 'container/device-configs/hvac-1.json', missing: i ? 'G-19 (copy of HVAC-1)' : null, ipx: 30 })),
  dev({ id: 'FSS-1', grp: 'Safety', title: 'Fire suppression · Sigma XT', type: 'fss', mfr: C['fss-1'].mfr, model: C['fss-1'].model, proto: 'Modbus', port: C['fss-1'].port, slave: 1, poll: C['fss-1'].poll, tel: C['fss-1'].tel, cmds: {}, src: 'container/device-configs/fss-1.json', ipx: 40 }),
  dev({ id: 'CONTROL-PANEL-IO-1', grp: 'Safety', title: 'Control panel I/O (doors, lights)', type: 'cpio', mfr: 'Remote I/O', model: C['control-panel-io-1'].model, proto: 'Modbus (remote I/O)', port: C['control-panel-io-1'].port, slave: 1, poll: C['control-panel-io-1'].poll, tel: C['control-panel-io-1'].tel, cmds: C['control-panel-io-1'].cmds, src: 'container/device-configs/control-panel-io-1.json', ipx: 40 }),
  ...['dc-output-1', 'dc-output-2'].map((k, i) => dev({ id: C[k].id, grp: 'Auxiliary supply', title: `DC output ${i + 1} · 48 V`, type: 'dcout', idx: i, mfr: 'Generic', model: C[k].model, proto: 'Modbus', port: C[k].port, slave: 1, poll: C[k].poll, tel: C[k].tel, cmds: C[k].cmds, src: `container/device-configs/${k}.json`, ipx: 40 })),
  ...['A', 'B'].map((b, i) => dev({ id: `PCS-${b}`, grp: 'Read via upper level', title: `PCS-${b} · ${PCS_DEVICE.model}`, type: 'pcs', bank: i, mfr: PCS_DEVICE.vendor, model: PCS_DEVICE.model, proto: PCS_DEVICE.protocol + ' (field tier)', port: PCS_DEVICE.port, slave: PCS_DEVICE.unitId, poll: 1000, tel: pcsTel, cmds: {}, field: true, ipx: 21 + i })),
];
export const devById = id => DEVICES.find(d => d.id === id);

/* ── live values from the simulator (engineering value; enums as text) ── */
const rackNo = name => +(name.match(/ R(\d+)/) ?? [])[1] || 0;
function bscVal(name, rk, b, s, u) {
  const R = rk || 0, r = R ? b.rk[R - 1] : null, racks = b.rk, ag = (k, f) => f(...racks.map(x => x[k]));
  const avg = k => racks.reduce((a, x) => a + x[k], 0) / racks.length;
  const argm = (k, f) => racks.reduce((bi, x, i) => (f(x[k], racks[bi][k]) ? i : bi), 0) + 1;
  if (r) {
    const base = name.replace(/ R\d+.*$/, '');
    const M = { 'Rack State': [b.online ? 9 : 10, RACK_STATE], 'Rack Heartbeat': Math.floor(s.t * 1) % 256, 'Live Unit Count': 17, 'Balancing Time': 0, 'Rack SOC': r.soc, 'Rack SOH': r.soh,
      'Rack Charge Power Limit': b.chgLimit * 1000 / 8, 'Rack Discharge Power Limit': b.disLimit * 1000 / 8, 'Rack Cell Sum Voltage': r.v, 'Rack Current': r.i, 'Rack Max Cell Voltage': r.cvmax, 'Rack Min Cell Voltage': r.cvmin,
      'Rack Avg Cell Voltage': (r.cvmax + r.cvmin) / 2, 'Rack Max Cell Location': `pack ${r.cvLoc.max.pack} · cell ${r.cvLoc.max.cell}`, 'Rack Min Cell Location': `pack ${r.cvLoc.min.pack} · cell ${r.cvLoc.min.cell}`, 'Rack Max Pack Temp': r.tmax, 'Rack Min Pack Temp': r.tmin,
      'Rack Avg Pack Temp': r.tavg, 'Rack Max Temp Location': `pack ${r.tLoc.max} · sensor ${r.tLoc.smax}`, 'Rack Min Temp Location': `pack ${r.tLoc.min} · sensor ${r.tLoc.smin}`, 'Rack Max Diff Temp': r.tmax - r.tmin, 'Rack Max Diff Temp Pack': Math.max(...r.mods) - Math.min(...r.mods),
      'Rack MC Open Count': 140 + R * 3, 'Rack Calibration Info': 0, 'Rack Non-Balancing Period': 0, 'Pack Count': 17, 'BMIC Count': 2, 'Temp Sensor Count': 4, 'PCB Temp Sensor Count': 2, 'Pack Voltage Sensor Count': 24, 'Voltage Sensor Count': 24,
      'Rack Disabled': 0, 'Rack Online': b.online ? 1 : 0, 'Rack Alarm': 0, 'Rack Warning': 0, 'Rack Fault': 0, 'Rack Non-balancing': 0, 'RBMS SW Version': '2.3.1', 'Updater Version': '1.1.0', 'Boot Selector Version': '1.0.2', 'Pack Type': 'JF1 1CP 24S3P', 'Current Sensor Type': 'Hall', 'Relay Close Current': 0 };
    return M[base] ?? M[name];
  }
  const M = {
    'BSC SW Version': '1.4.2', 'Total Rack No': 8, 'Request Acknowledge': [0, BSC_REQUEST_ACK], 'Last Accepted Req': [0, BSC_COMMAND_TEXT], 'Heartbeat': Math.floor(s.t) % 65536, 'BSC State': [b.bscState, BSC_STATE], 'Online Rack No': b.online,
    'DC Voltage Anticipated': b.online ? null : b.vdc, 'BSC SOC': b.soc, 'BSC SOH': b.soh, 'BSC DC Voltage': b.online ? b.vdc : 0, 'BSC DC Current': b.idc, 'Charge Power Limit': b.chgLimit * 1000, 'Discharge Power Limit': b.disLimit * 1000,
    'Max SOC': ag('soc', Math.max), 'Avg SOC': avg('soc'), 'Min SOC': ag('soc', Math.min), 'Rack Max SOC': argm('soc', (a, c) => a > c), 'Rack Min SOC': argm('soc', (a, c) => a < c), 'Recalibration Racks': b.recal ?? 0,
    'Max SOH': ag('soh', Math.max), 'Avg SOH': avg('soh'), 'Min SOH': ag('soh', Math.min), 'Rack Max SOH': argm('soh', (a, c) => a > c), 'Rack Min SOH': argm('soh', (a, c) => a < c),
    'Max Cell Sum Voltage': ag('v', Math.max), 'Avg Cell Sum Voltage': avg('v'), 'Min Cell Sum Voltage': ag('v', Math.min), 'Rack Max Voltage': argm('v', (a, c) => a > c), 'Rack Min Voltage': argm('v', (a, c) => a < c),
    'Max Current': ag('i', Math.max), 'Avg Current': avg('i'), 'Min Current': ag('i', Math.min), 'Rack Max Current': argm('i', (a, c) => a > c), 'Rack Min Current': argm('i', (a, c) => a < c),
    'Max Cell Voltage': ag('cvmax', Math.max), 'Avg Cell Voltage': (avg('cvmax') + avg('cvmin')) / 2, 'Min Cell Voltage': ag('cvmin', Math.min), 'Rack Max Cell V': argm('cvmax', (a, c) => a > c), 'Rack Min Cell V': argm('cvmin', (a, c) => a < c),
    'Max Pack Temp': ag('tmax', Math.max), 'Avg Pack Temp': avg('tavg'), 'Min Pack Temp': ag('tmin', Math.min), 'Rack Max Temp': argm('tmax', (a, c) => a > c), 'Rack Min Temp': argm('tmin', (a, c) => a < c),
    'Controller Heartbeat': Math.floor(s.t) % 256, 'Command Request': [0, BSC_COMMAND_TEXT],
  };
  if (name in M) return M[name];
  if (/^Pack (Max|Min)|^Cell (Max|Min)|^Sensor (Max|Min)/.test(name)) { const mx = /Max/.test(name), k = /Temp/.test(name) ? 'tmax' : 'cvmax'; const i = argm(mx ? k : k.replace('max', 'min'), (a, c) => (mx ? a > c : a < c)); const rr = racks[i - 1]; return /Pack/.test(name) ? (/Temp/.test(name) ? rr.tLoc[mx ? 'max' : 'min'] : rr.cvLoc[mx ? 'max' : 'min'].pack) : /Cell/.test(name) ? rr.cvLoc[mx ? 'max' : 'min'].cell : rr.tLoc[mx ? 'smax' : 'smin']; }
  if (/^Manual Racks|^Disabled|^Controller Heartbeat \d/.test(name)) return 0;
  return undefined;
}
function hvacVal(name, h, s) {
  const st = !h.powered ? 1 : h.status;
  const M = {
    'Equipment Status': [st, HVAC_STATUS], 'Electric Heating On': h.heater ? 1 : 0, 'Indoor Fan Status': [h.inFan ? 2 : 1, HVAC_STATUS], 'Supply Temp': h.supplyT, 'Outdoor Fan Status': [h.outFan ? 2 : 1, HVAC_STATUS], 'Return Humidity': h.rh,
    'Compressor Status': [h.comp ? 2 : 1, HVAC_STATUS], 'Current Temp': h.returnT, 'Outside Temp': s.amb, 'Condenser Temp': h.condT, 'Evaporator Temp': h.evapT, 'Internal Fan Speed': h.inRpm, 'External Fan Speed': h.outRpm, 'AC Input Voltage': h.acV,
    'Equipment Runtime': h.runH, 'Compressor Runtime': h.compH, 'Internal Fan Runtime': h.runH * 0.98, 'Compressor Action Count': h.compStarts, 'Slave Address': h.addr, 'Baud Rate': 9600, 'Monitor Temp Mode': 0, 'Cooling Setpoint': 25, 'Humidity Control Mode': 1,
    'Cooling Sensitivity': 2, 'Dehumidification Setpoint': 75, 'High Temp Alarm Set': 29, 'Dehumidification Sensitivity': 15, 'Low Temp Alarm Set': 10, 'Return Air High Humidity Setpoint': 85, 'Heating Setpoint': 17, 'Heating Sensitivity': 3,
    'Remote On/Off': h.on === false ? 2 : 1, 'Restore Factory Parameters': 0, 'Forced Enable Switch': h.forced ? 1 : 0, 'Forced Cooling': 0, 'Forced Air Supply': 0, 'Forced Standby': h.forced ? 1 : 0, 'Forced Heating': 0,
    'Server Temp Max': null, 'Server Temp Min': null, 'Server Temp Avg': null, 'Server Humidity': null,
  };
  if (name in M) return M[name];
  if (/Alarm|Failure|Fault/.test(name)) return (h.alarms ?? []).some(a => String(a).toLowerCase().includes(name.split(' ')[0].toLowerCase())) ? 1 : 0;
  return undefined;
}
export function valueOf(d, row, s, ui = {}) {
  const u = s.units[0], name = row[0], act = s.faults.filter(x => x.state === 'active'), has = k => act.some(x => x.kind === k);
  const banks = u.banks, b = banks[d.bank ?? 0];
  switch (d.type) {
    case 'bsc': return bscVal(name, row[8], b, s, u);
    case 'hvac': return hvacVal(name, u.hvac[d.idx], s);
    case 'cb': return { 'Is Closed': b.dcb === 'closed', 'Is Open': b.dcb !== 'closed', Open: false, Close: false }[name];
    case 'imd': { const k = b.imdK ?? 3000; return { 'Insulation Resistance': k * 1000, 'Insulation Prewarning': k < 1500 ? 4 : 0, 'Insulation Alarm': has('imd') ? 4 : 0, 'Device Error': 0 }[name]; }
    case 'fss': { const F = u.fss, z = i => ({ normal: 0, fire: 1, fault: 2 }[F.zones?.[i]?.state] ?? 0), dt = i => F.det?.[i] ?? {};
      return { 'Panel Status': [has('fss') ? 1 : 0, { 0: 'Normal', 1: 'Fire', 2: 'Fault', 3: 'Disabled', 4: 'Test' }], 'First Stage': F.firstStage ? 1 : 0, 'Second Stage': F.imminent ? 1 : 0, Released: F.released ? 1 : 0, Countdown: F.countdown ?? 0, Mode: [F.mode === 'auto' ? 0 : 1, { 0: 'Auto', 1: 'Manual only' }],
        'Zone 1 State': z(0), 'Zone 2 State': z(1), 'Zone 3 State': z(2), 'Detector 1 H2': dt(0).lel, 'Detector 1 VOC': dt(0).voc, 'Detector 1 RH': dt(0).rh, 'Detector 1 Temp': dt(0).t, 'Detector 2 H2': dt(1).lel, 'Detector 2 VOC': dt(1).voc, 'Detector 2 RH': dt(1).rh, 'Detector 2 Temp': dt(1).t,
        'Extract Fan': F.extract ? 1 : 0, Ventilation: F.vent ? 1 : 0, Buzzer: F.buzzer ? 1 : 0, 'Vents Open': F.vents === 'intact' ? 0 : 1 }[name] ?? (/^Disable/.test(name) ? 0 : undefined); }
    case 'cpio': { const door = has('door'), mt = ['maintenance', 'maint-pending', 'maint-exit'].includes(u.mode);
      return { 'Battery Door Open': door || !!ui.doorB, 'Panel Door Open': mt || !!ui.doorP, 'Battery Room Light': door || mt || !!u.lights, 'Panel Room Light': mt || !!ui.doorP, 'System OK': !has('fss'), Fault: false, Discharged: !!u.fss.released, '2nd Stage': !!u.fss.imminent, Fire: has('fss'), 'First Stage': !!u.fss.firstStage }[name]; }
    case 'dcout': { const v = 48.1 + d.idx * 0.1, i = 18 + (u.auxKW?.ctl ?? 1.5) * 4 + d.idx * 2; return { 'Is On': true, Fault: false, 'Actual Voltage': v, 'Actual Current': i, 'Actual Power': v * i, Temperature: 31 + d.idx, 'Energy Counter H': 0, 'Energy Counter L': Math.floor(s.t / 36) % 65536, 'Voltage Setpoint': 48, 'Current Limit': 100, 'OV Threshold': 56, 'OC Threshold': 110 }[name]; }
    case 'dcm': { const v = (banks[0].vdc + banks[1].vdc) / 2, i = banks[0].idc + banks[1].idc; return { 'Alarm Word': 0, 'DC Voltage': v, 'DC Current': i, 'DC Power': v * i / 1000 }[name]; }
    case 'auxm': { const A = s.aux, kw = u.auxKW?.total ?? A.kW, v = A.live ? A.v : 0, ia = v ? kw * 1000 / (1.732 * v * 0.95) : 0, n = name.toLowerCase();
      if (/voltage l-l/.test(n)) return /thd/.test(n) ? 1.8 : v; if (/voltage l-n/.test(n)) return /thd/.test(n) ? 1.9 : v / 1.732; if (/^current (a|b|c|avg)$/.test(n)) return ia * (1 + ('abc'.indexOf(n.slice(-1)) - 1) * 0.02);
      if (n === 'current n') return ia * 0.04; if (/unbalance/.test(n)) return 1.3; if (/thd current/.test(n)) return 4.2; if (/^active power total/.test(n)) return kw; if (/^active power/.test(n)) return kw / 3; if (/reactive power total/.test(n)) return kw * 0.33; if (/reactive power/.test(n)) return kw * 0.11;
      if (/apparent power total/.test(n)) return kw / 0.95; if (/apparent power/.test(n)) return kw / 2.85; if (/power factor/.test(n)) return 0.95; if (n === 'frequency') return A.hz; if (/active energy delivered/.test(n)) return A.eKWh; if (/energy/.test(n)) return 0; if (/demand power/.test(n)) return kw * (/peak/.test(n) ? 1.6 : 1); if (/demand current/.test(n)) return ia; return undefined; }
    case 'pcs': { const p = u.pcs[d.bank], sign = p.state === 'chg' ? -1 : 1, run = p.state === 'chg' || p.state === 'dis'; const id = row[9];
      const op = { stop: 0, stby: 1, chg: 2, dis: 3, fault: 6 }[p.state] ?? 1;
      const M = { 'pcs.opStatus': [op, PCS_OP_STATUS], 'pcs.p': run ? sign * p.pMW * 1000 : 0, 'pcs.q': p.q ?? 0, 'pcs.vab': p.vac, 'pcs.vbc': p.vac, 'pcs.vca': p.vac, 'pcs.freq': 50, 'pcs.vdc': banks[d.bank].vdc, 'pcs.idc': run ? sign * p.pMW * 1e6 / banks[d.bank].vdc : 0, 'pcs.pdc': run ? sign * p.pMW * 1000 / 0.985 : 0,
        'pcs.igbtA1': p.igbt?.[0], 'pcs.igbtB1': p.igbt?.[1], 'pcs.igbtC1': p.igbt?.[2], 'pcs.igbtA2': p.igbt?.[3], 'pcs.reactorT1': p.reactorT, 'pcs.cavityT': p.cavityT, 'pcs.ambientT': s.amb, 'pcs.insulation1': p.insulK, 'pcs.estop': p.estop, 'pcs.fault': p.state === 'fault' ? 1 : 0, 'pcs.ratedPower': 1725, 'pcs.ratedVoltage': 690 };
      if (id in M) return M[id]; if (/^pcs\.faultWord(\d+)/.test(id)) return p.faultWords?.[+id.match(/\d+/)[0] - 1] ?? 0; return undefined; }
  }
  return undefined;
}
/** [raw, shown] for one row. */
export function fmt(row, v) {
  const sc = row[4] || 1, unit = row[5];
  if (v === undefined) return ['—', '<span class="dv-ns">not simulated</span>'];
  if (v === null) return ['0x8000', '<span class="dv-ns">invalid / n.a.</span>'];
  if (Array.isArray(v)) { const [k, en] = v; return [k, `${k} · ${esc(en?.[k] ?? '?')}`]; }
  if (typeof v === 'boolean') return [v ? 1 : 0, v ? '<b>ON / 1</b>' : 'OFF / 0'];
  if (typeof v === 'string') return ['—', esc(v)];
  const raw = Math.round(v / sc), d = sc < 1 ? Math.min(4, Math.round(-Math.log10(sc))) : 0;
  return [raw, `${fx(raw * sc, d)}${unit ? ' ' + esc(unit) : ''}`];
}

/* ── render ── */
export function renderDevList(el, s, sel, health) {
  const groups = [...new Set(DEVICES.map(d => d.grp))];
  const html = groups.map(g => `<div class="tg"><h4>${g}</h4>${DEVICES.filter(d => d.grp === g).map(d => { const hs = health(d, s); return `<button type="button" class="ti ${sel === d.id ? 'on' : ''}" data-dev="${d.id}"><b>${d.id}</b><i class="dot ${hs.cls}"></i><small>${esc(d.title)}</small></button>`; }).join('')}</div>`).join('');
  if (el._h !== html) { el.innerHTML = html; el._h = html; }
}
export function renderDevDetail(el, s, d, st, health, can) {
  const rows0 = d.tel.filter(r => d.type !== 'bsc' || !r[8] || r[8] === st.rack || st.rack === 0);
  const q = (st.q ?? '').toLowerCase(), tb = st.tbl ?? '';
  const rows = rows0.filter(r => (!q || (r[0] + ' ' + r[6] + ' ' + r[1]).toLowerCase().includes(q)) && (!tb || r[2] === tb));
  const hs = health(d, s), tables = [...new Set(d.tel.map(r => r[2]))];
  const rackSel = d.type === 'bsc' ? `<label><span>Rack</span><select id="dvRack"><option value="0" ${st.rack === 0 ? 'selected' : ''}>all</option><option value="-1" ${st.rack === -1 ? 'selected' : ''}>BSC only</option>${Array.from({ length: 8 }, (_, i) => `<option value="${i + 1}" ${st.rack === i + 1 ? 'selected' : ''}>Rack#${d.bank * 8 + i + 1} (R${i + 1})</option>`).join('')}</select></label>` : '';
  const shown = rows.filter(r => !(d.type === 'bsc' && st.rack === -1 && r[8]));
  const cmds = Object.entries(d.cmds ?? {});
  const body = `<div class="dv-head"><div><h2>${d.id} <small>${esc(d.title)}</small></h2><p class="dsub">${esc(d.mfr)} ${esc(d.model)} · ${esc(d.proto)} · ${d.ip}:${d.port} · unit ${d.slave ?? '—'} · poll ${d.poll ? d.poll + ' ms' : '—'}</p></div>
      <div class="dv-st">${`<span class="tag c-${hs.sev}">${esc(hs.txt)}</span>`}${d.missing ? `<span class="tag c-warn" title="Backend has no device config for this yet">not in backend configs · ${esc(d.missing)}</span>` : ''}${d.field ? '<span class="tag c-info">field tier · read via PMS</span>' : ''}</div></div>
    <p class="dsub">Register map: ${d.src ? `<code>${esc(d.src)}</code> (monorepo, read only)` : d.type === 'pcs' ? 'Wattox MPCS protocol V1.0 (our catalogue)' : 'our catalogue (src/registers/aux-devices.js)'} · ${d.tel.length} points${d.type === 'bsc' ? ' (BSC + 8 rack blocks)' : ''}</p>
    <div class="ffilt dv-filt">${rackSel}<label><span>Table</span><select id="dvTbl"><option value="">all</option>${tables.map(t => `<option value="${t}" ${tb === t ? 'selected' : ''}>${TBL[t] ?? t}</option>`).join('')}</select></label><input type="search" id="dvQ" class="logq" placeholder="Name, address…" value="${esc(st.q ?? '')}"><span class="dsub">${shown.length} shown</span></div>
    <div class="tblwrap dv-tbl"><table class="dt"><thead><tr><th>Address</th><th class="tl">Table</th><th class="tl">Type</th><th class="tl">Name</th><th>Raw</th><th>Value</th><th>Scale</th><th class="tl">Description</th></tr></thead><tbody>${shown.slice(0, 400).map(r => { const [raw, val] = fmt(r, valueOf(d, r, s, st)); return `<tr><td class="num">${r[1]}</td><td class="txt">${r[2]}</td><td class="txt">${esc(r[3])}</td><td class="txt"><b>${esc(r[0])}</b></td><td class="num">${esc(raw)}</td><td class="num dv-v">${val}</td><td class="num">${r[4] === 1 ? '1' : r[4]}</td><td class="txt dsub">${esc(r[6])}</td></tr>`; }).join('')}</tbody></table>${shown.length > 400 ? '<p class="dsub">First 400 rows – narrow with the filters.</p>' : ''}</div>
    ${cmds.length ? `<h4 class="dv-h4">Commands <small>defined in the backend config · sent by the EMS functions (Maneuvers), not from this page</small></h4><div class="tblwrap"><table class="dt"><thead><tr><th class="tl">Command</th><th class="tl">Label</th><th class="tl">Writes</th><th class="tl">Verified by</th><th>Timeout</th></tr></thead><tbody>${cmds.map(([k, c]) => `<tr><td class="txt"><code>${esc(k)}</code></td><td class="txt">${esc(c.label)}</td><td class="txt">${c.writes.map(w => `${esc(w[0])} = ${esc(w[1])}`).join(' · ')}${c.pulse ? ' (pulse)' : ''}</td><td class="txt">${c.check.map(w => `${esc(w[0])} = ${esc(w[1])}`).join(' · ') || '—'}</td><td class="num">${c.timeoutMs ?? '—'} ms</td></tr>`).join('')}</tbody></table></div>` : ''}`;
  if (el._h !== body) { const a = document.activeElement?.id; el.innerHTML = body; el._h = body; if (a === 'dvQ') { const i = document.getElementById('dvQ'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
}
