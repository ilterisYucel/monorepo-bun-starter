/**
 * Default UI data-point → Modbus register mapping (edited in Admin › Data mapping).
 * device: 'bsc' (one LGES Flex BSC per battery section = per PCS DC input) | 'pcs' (Wattox) | 'cmd-bsc' | 'cmd-pcs'.
 * register: id from BSC_REGISTERS / BSC_RACK_REGISTERS / PCS_REGISTERS.
 */
export const DEFAULT_MAPPING = [
  // ── Battery section (BSC) ──
  { key: 'bank.soc', label: 'Bank SOC', shownOn: 'Site layout · KPI · Charts · Unit detail', device: 'bsc', register: 'bsc.soc' },
  { key: 'bank.soh', label: 'Bank SOH', shownOn: 'Site layout · KPI · Unit detail', device: 'bsc', register: 'bsc.soh' },
  { key: 'bank.vdc', label: 'DC voltage', shownOn: 'Site layout · Unit detail', device: 'bsc', register: 'bsc.vdc' },
  { key: 'bank.idc', label: 'DC current', shownOn: 'Unit detail', device: 'bsc', register: 'bsc.idc' },
  { key: 'bank.state', label: 'Battery state', shownOn: 'Unit detail · Operations permissives', device: 'bsc', register: 'bsc.state' },
  { key: 'bank.online', label: 'Online racks (contactors)', shownOn: 'Site layout (DC breaker) · Unit detail', device: 'bsc', register: 'bsc.onlineRacks' },
  { key: 'bank.chgLimit', label: 'Charge power limit', shownOn: 'Operations dispatch · Unit detail', device: 'bsc', register: 'bsc.chgLimit' },
  { key: 'bank.disLimit', label: 'Discharge power limit', shownOn: 'Operations dispatch · Unit detail', device: 'bsc', register: 'bsc.disLimit' },
  { key: 'bank.tmax', label: 'Max pack temperature', shownOn: 'Site layout · KPI · Charts · Faults', device: 'bsc', register: 'bsc.tMax' },
  { key: 'bank.tmin', label: 'Min pack temperature', shownOn: 'KPI · Charts · Unit detail', device: 'bsc', register: 'bsc.tMin' },
  { key: 'bank.cellVmax', label: 'Max cell voltage', shownOn: 'Unit detail', device: 'bsc', register: 'bsc.cellVmax' },
  { key: 'bank.cellVmin', label: 'Min cell voltage', shownOn: 'Unit detail', device: 'bsc', register: 'bsc.cellVmin' },
  { key: 'bank.recal', label: 'Racks requiring recalibration', shownOn: 'Operations › Calibration', device: 'bsc', register: 'bsc.recalRacks' },
  { key: 'bank.info', label: 'Alarm / warning / fault flags', shownOn: 'Faults · Site layout', device: 'bsc', register: 'bsc.info' },
  { key: 'bank.heartbeat', label: 'Heartbeat (comm. health)', shownOn: 'Top bar comm. status', device: 'bsc', register: 'bsc.heartbeat' },
  { key: 'rack.tmax', label: 'Rack temperature (heat strip)', shownOn: 'Site layout racks · Unit detail', device: 'bsc', register: 'rack.tMax' },
  { key: 'rack.soc', label: 'Rack SOC', shownOn: 'Unit detail', device: 'bsc', register: 'rack.soc' },
  // ── PCS ──
  { key: 'pcs.state', label: 'PCS state', shownOn: 'Site layout · Unit detail', device: 'pcs', register: 'pcs.opStatus' },
  { key: 'pcs.p', label: 'Active power', shownOn: 'Site layout · Unit detail · Charts', device: 'pcs', register: 'pcs.p' },
  { key: 'pcs.q', label: 'Reactive power', shownOn: 'Unit detail', device: 'pcs', register: 'pcs.q' },
  { key: 'pcs.vac', label: 'AC voltage (690 V side)', shownOn: 'Unit detail', device: 'pcs', register: 'pcs.vab' },
  { key: 'pcs.freq', label: 'Grid frequency', shownOn: 'Unit detail', device: 'pcs', register: 'pcs.freq' },
  { key: 'pcs.vdc', label: 'PCS DC voltage', shownOn: 'Unit detail', device: 'pcs', register: 'pcs.vdc' },
  { key: 'pcs.igbt', label: 'IGBT temperature', shownOn: 'Site layout · Unit detail', device: 'pcs', register: 'pcs.igbtA1' },
  { key: 'pcs.fault', label: 'Fault status', shownOn: 'Faults · Site layout', device: 'pcs', register: 'pcs.fault' },
  { key: 'pcs.faultWord', label: 'Fault word (decoded)', shownOn: 'Faults', device: 'pcs', register: 'pcs.faultWord2' },
  { key: 'pcs.acCB', label: 'AC breaker', shownOn: 'Unit detail · permissives', device: 'pcs', register: 'pcs.acCB' },
  { key: 'pcs.dcCB', label: 'DC breaker', shownOn: 'Site layout (DC) · permissives', device: 'pcs', register: 'pcs.dcCB1' },
  { key: 'pcs.estop', label: 'Emergency stop', shownOn: 'Faults · FL-05', device: 'pcs', register: 'pcs.estop' },
  { key: 'pcs.allowChg', label: 'Allowable charge power', shownOn: 'Operations dispatch', device: 'pcs', register: 'pcs.allowChgP' },
  { key: 'pcs.allowDis', label: 'Allowable discharge power', shownOn: 'Operations dispatch', device: 'pcs', register: 'pcs.allowDisP' },
  // ── HVAC (MC90HDNC1R-L, Modbus RTU via the container gateway) ──
  { key: 'hvac.status', label: 'HVAC working status', shownOn: 'Devices › HVAC · AUX panel', device: 'hvac', register: 'hvac.status' },
  { key: 'hvac.comp', label: 'Compressor status', shownOn: 'Devices › HVAC / Battery (cooling shading)', device: 'hvac', register: 'hvac.comp' },
  { key: 'hvac.heater', label: 'Electric heater status', shownOn: 'Devices › HVAC', device: 'hvac', register: 'hvac.heater' },
  { key: 'hvac.supplyT', label: 'Supply air temperature', shownOn: 'Devices › Battery (container model)', device: 'hvac', register: 'hvac.supplyT' },
  { key: 'hvac.returnT', label: 'Return air temperature', shownOn: 'Devices › Battery (container model)', device: 'hvac', register: 'hvac.returnT' },
  { key: 'hvac.outsideT', label: 'Outside temperature', shownOn: 'Devices › HVAC', device: 'hvac', register: 'hvac.outsideT' },
  { key: 'hvac.acV', label: 'AC input voltage', shownOn: 'Devices › HVAC · AUX panel', device: 'hvac', register: 'hvac.acV' },
  // ── Commands ──
  { key: 'cmd.pcs.source', label: 'Take control (EMS)', shownOn: 'FL-01 Start-up', device: 'cmd-pcs', register: 'pcs.cmdSource' },
  { key: 'cmd.pcs.p', label: 'Active power setpoint', shownOn: 'FL-02 Charge/Discharge', device: 'cmd-pcs', register: 'pcs.pSet' },
  { key: 'cmd.pcs.start', label: 'Start', shownOn: 'FL-02', device: 'cmd-pcs', register: 'pcs.cmdStart' },
  { key: 'cmd.pcs.standby', label: 'Standby', shownOn: 'FL-03', device: 'cmd-pcs', register: 'pcs.cmdStandby' },
  { key: 'cmd.pcs.stop', label: 'Stop', shownOn: 'FL-01 shut-down · FL-05 · FL-11', device: 'cmd-pcs', register: 'pcs.cmdStop' },
  { key: 'cmd.pcs.reset', label: 'Fault reset', shownOn: 'Faults › Resolve (FL-06)', device: 'cmd-pcs', register: 'pcs.cmdReset' },
  { key: 'cmd.bsc.cmd', label: 'Battery command request', shownOn: 'FL-01 · FL-05 · FL-11 · Faults', device: 'cmd-bsc', register: 'bsc.cmd' },
  { key: 'cmd.hvac.tmax', label: 'Server max temperature (control mode 4)', shownOn: 'Background, every scan', device: 'cmd-hvac', register: 'hvac.srvTmax' },
  { key: 'cmd.hvac.tmin', label: 'Server min temperature (control mode 4)', shownOn: 'Background, every scan', device: 'cmd-hvac', register: 'hvac.srvTmin' },
  { key: 'cmd.hvac.onoff', label: 'HVAC on / off', shownOn: 'Devices › HVAC', device: 'cmd-hvac', register: 'hvac.cmdOnOff' },
  { key: 'cmd.bsc.hb', label: 'Controller heartbeat', shownOn: 'Background, 1 s', device: 'cmd-bsc', register: 'bsc.ctrlHeartbeat' },
];

/** Modbus TCP device list (Admin › Devices). Addressing is a proposal – edit to the site IP plan. */
export function defaultDevices(units = 9, first = 1, net = 10) {
  const out = [];
  for (let n = first; n < first + units; n++) for (const [i, b] of ['A', 'B'].entries()) {
    out.push({ id: `BSC-${n}${b}`, kind: 'bsc', unit: n, bank: b, ip: `10.${net}.${n}.${11 + i}`, port: 502, unitId: 1 });
    out.push({ id: `PCS-${n}${b}`, kind: 'pcs', unit: n, bank: b, ip: `10.${net}.${n}.${21 + i}`, port: 502, unitId: 1 });
    out.push({ id: `HVAC-${n}.${i + 1}`, kind: 'hvac', unit: n, bank: b, ip: `10.${net}.${n}.30`, port: 502, unitId: i + 1 });   // RS485 → Modbus TCP gateway, slave 1/2
  }
  return out;
}
