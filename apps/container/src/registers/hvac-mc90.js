/**
 * Container HVAC – MC series MC90HDNC1R-L – Modbus RTU map (source: "MC90HDNC1R-L (Stop bit 2) - Modbus Protocol 20241016", rev A3).
 * RS485, 9600 bps, 8 data bits, no parity, 2 stop bits. Slave address 1…128 (one per HVAC on the bus).
 * FC 0x03 read, 0x06 write single, 0x10 write multiple. Temperatures / humidity / voltages are ×10.
 * Unused or invalid values read 0xFFFF. 32-bit counters: high word at the lower address.
 *
 * Note: the map has no electrical power register. HVAC power is taken from the AUX panel meter of the container feeder,
 * or estimated from compressor / fan / heater status (see `estimateHvacKW`).
 */
export const HVAC_DEVICE = {
  id: 'hvac', vendor: 'MC series', model: 'MC90HDNC1R-L', protocol: 'Modbus RTU · RS485', baud: 9600, frame: '8N2', unitIds: '1…128',
  doc: 'MC90HDNC1R-L (Stop bit 2) - Modbus Protocol 20241016 (A3)',
};

export const HVAC_STATUS = { 1: 'Standby', 2: 'Running', 3: 'Fault' };

export const HVAC_REGISTERS = [
  // ── 7.1 Information (FC 0x03) ──
  { id: 'hvac.status', name: 'Equipment working status', addr: 0x1000, fc: 3, type: 'sint16', enum: HVAC_STATUS, prio: 'essential', note: '1 standby (stopped by comm./dry contact or internal fan off) · 2 running · 3 fault' },
  { id: 'hvac.heater', name: 'Electric heating operation status', addr: 0x1001, fc: 3, type: 'sint16', prio: 'essential', note: '0 off · 1 on' },
  { id: 'hvac.inFan', name: 'Indoor fan status', addr: 0x1002, fc: 3, type: 'sint16', enum: HVAC_STATUS, prio: 'summary' },
  { id: 'hvac.supplyT', name: 'Air supply temperature', addr: 0x1003, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'essential' },
  { id: 'hvac.outFan', name: 'Outdoor fan status', addr: 0x1004, fc: 3, type: 'sint16', enum: HVAC_STATUS, prio: 'summary' },
  { id: 'hvac.returnRH', name: 'Return air humidity in the cabinet', addr: 0x1005, fc: 3, type: 'sint16', scale: 0.1, unit: '%', prio: 'summary' },
  { id: 'hvac.comp', name: 'Compressor status', addr: 0x1006, fc: 3, type: 'sint16', enum: HVAC_STATUS, prio: 'essential' },
  { id: 'hvac.returnT', name: 'Return air temperature in the cabinet', addr: 0x1008, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'essential' },
  { id: 'hvac.outsideT', name: 'Outside cabinet temperature', addr: 0x100c, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'summary' },
  { id: 'hvac.condT', name: 'Condenser temperature', addr: 0x100e, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'summary' },
  { id: 'hvac.evapT', name: 'Evaporator temperature', addr: 0x1010, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'summary' },
  { id: 'hvac.inFanRpm', name: 'Internal fan speed', addr: 0x1012, fc: 3, type: 'uint16', unit: 'rpm', prio: 'summary' },
  { id: 'hvac.outFanRpm', name: 'External fan speed', addr: 0x1014, fc: 3, type: 'uint16', unit: 'rpm', prio: 'summary' },
  { id: 'hvac.acV', name: 'AC input voltage', addr: 0x1016, fc: 3, type: 'uint16', scale: 0.1, unit: 'V', prio: 'summary' },
  { id: 'hvac.runH', name: 'Equipment runtime', addr: 0x101c, fc: 3, type: 'uint32', unit: 'h', prio: 'counter' },
  { id: 'hvac.compH', name: 'Compressor run time', addr: 0x1020, fc: 3, type: 'uint32', unit: 'h', prio: 'counter' },
  { id: 'hvac.inFanH', name: 'Internal fan run time', addr: 0x1024, fc: 3, type: 'uint32', unit: 'h', prio: 'counter' },
  { id: 'hvac.compStarts', name: 'Compressor action times', addr: 0x1028, fc: 3, type: 'uint32', prio: 'counter' },
  // ── 7.2 Setting parameters (FC 0x03 read / 0x06 write) ──
  { id: 'hvac.addr', name: 'Correspondence address', addr: 0x07, fc: 3, type: 'uint16', prio: 'setting', note: '1…128' },
  { id: 'hvac.tMode', name: 'Temperature control mode', addr: 0x09, fc: 3, type: 'uint16', prio: 'setting', enum: { 0: 'Return air average', 1: 'Supply air average', 2: 'Return air hot spot', 3: 'Supply air hot spot', 4: 'Monitoring temperature' }, note: 'PMS sets 4 – control on the cell temperature written to 0x2000/0x2001' },
  { id: 'hvac.coolSet', name: 'Cooling set temperature', addr: 0x0a, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'setting', note: 'default 23.0 · 7…50 · must be above heating set' },
  { id: 'hvac.hMode', name: 'Humidity control mode', addr: 0x0b, fc: 3, type: 'uint16', prio: 'setting' },
  { id: 'hvac.coolSens', name: 'Cooling setting sensitivity', addr: 0x0c, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'setting', note: '0.1…1.5' },
  { id: 'hvac.dehumSet', name: 'Dehumidification set point', addr: 0x0d, fc: 3, type: 'sint16', scale: 0.1, unit: '%', prio: 'setting' },
  { id: 'hvac.hiTAlarm', name: 'High temperature alarm point', addr: 0x0e, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'setting' },
  { id: 'hvac.loTAlarm', name: 'Low temperature alarm point', addr: 0x10, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'setting' },
  { id: 'hvac.heatSet', name: 'Heating set temperature', addr: 0x1c, fc: 3, type: 'sint16', scale: 0.1, unit: '°C', prio: 'setting', note: 'default 15.0 · below cooling set' },
  { id: 'hvac.heatSens', name: 'Heating setting sensitivity', addr: 0x1e, fc: 3, type: 'uint16', scale: 0.1, unit: '°C', prio: 'setting' },
  // ── 7.3 Control (FC 0x06) ──
  { id: 'hvac.cmdReset', name: 'Reset (restore factory parameters)', addr: 0x200, fc: 6, type: 'uint16', access: 'W', prio: 'command', note: '0x0001' },
  { id: 'hvac.cmdOnOff', name: 'Turn on / off remotely', addr: 0x202, fc: 6, type: 'uint16', access: 'W', prio: 'command', note: '0x0001 on · 0x0002 off' },
  { id: 'hvac.srvTmax', name: 'Maximum server-side temperature', addr: 0x2000, fc: 6, type: 'sint16', scale: 0.1, unit: '°C', access: 'W', prio: 'command', note: 'PMS writes BSC max pack temperature (30149) every scan · 32767 = sensor fault' },
  { id: 'hvac.srvTmin', name: 'Minimum server-side temperature', addr: 0x2001, fc: 6, type: 'sint16', scale: 0.1, unit: '°C', access: 'W', prio: 'command', note: 'PMS writes BSC min pack temperature (30151)' },
  { id: 'hvac.srvRH', name: 'Server humidity', addr: 0x2003, fc: 6, type: 'sint16', scale: 0.1, unit: '%', access: 'W', prio: 'command' },
  { id: 'hvac.forceEn', name: 'Forced mode enable', addr: 0x2100, fc: 6, type: 'uint16', access: 'W', prio: 'command', note: 'Set 1 before any forced mode' },
  { id: 'hvac.forceStby', name: 'Forced standby', addr: 0x2103, fc: 6, type: 'uint16', access: 'W', prio: 'command' },
  { id: 'hvac.forceHeat', name: 'Forced heating', addr: 0x2104, fc: 6, type: 'uint16', access: 'W', prio: 'command' },
];

/** Alarm registers 0x300… (00 normal, 01 alarm, 0xFF invalid). */
export const HVAC_ALARMS = [
  [0x300, 'High temperature'], [0x301, 'Internal fan failure'], [0x302, 'External fan failure'], [0x303, 'Compressor fault'],
  [0x304, 'Return air temperature probe failure'], [0x305, 'System high pressure'], [0x306, 'Low temperature'], [0x309, 'AC overvoltage'],
  [0x30a, 'AC undervoltage'], [0x30b, 'AC power failure'], [0x30c, 'Evaporator temp. sensor failure'], [0x30d, 'Condenser temp. sensor failure'],
  [0x30e, 'Ambient temp. sensor failure'], [0x30f, 'Evaporator freeze'], [0x310, 'Frequent high pressure'], [0x312, 'System low pressure'],
  [0x313, 'Frequent low pressure'], [0x31c, 'High humidity'], [0x31e, 'Humidity sensor failure'], [0x325, 'Exhaust over-temperature'],
  [0x326, 'Exhaust temp. sensor fault'], [0x327, 'Exhaust over-temperature lockout'],
].map(([addr, name]) => ({ id: 'hvac.alm' + addr.toString(16), name: name + ' alarm', addr, fc: 3, type: 'uint16', prio: 'alarm' }));

export const HVAC_POLL_PLAN = [
  { fc: 3, from: 0x1000, count: 0x2a, every: '2 s', what: 'Information block 0x1000–0x1029' },
  { fc: 3, from: 0x300, count: 0x28, every: '2 s', what: 'Alarm block 0x300–0x327' },
  { fc: 3, from: 0x07, count: 0x18, every: '60 s', what: 'Setting parameters' },
  { fc: 6, from: 0x2000, count: 2, every: '2 s', what: 'Write max / min cell temperature (mode 4)' },
];

/** Electrical demand estimate (kW) from status registers – replace with the AUX feeder meter when available.
 *  Datasheet MC90HDNC1R (20240827): 10.2 kW cooling and 4.1 kW input @L35/L35, heater 4 kW (3 kW heating), 2900 m³/h, 220 V, PF ≥ 0.95.
 *  `pct` = inverter compressor load 0…1 (not in the Modbus map – inferred from the outdoor fan speed 0x1014). */
export const HVAC_POWER = { coolKW: 10.2, ratedKW: 4.1, compMinKW: 0.35, inFanKW: 0.20, heaterKW: 4.0, controlKW: 0.03 };
export function estimateHvacKW(h, ambC = 35, P = HVAC_POWER) {
  if (!h.powered) return 0;
  let kw = P.controlKW + (h.inFan ? P.inFanKW : 0) + (h.heater ? P.heaterKW : 0);
  if (h.comp) kw += Math.max(0.4, (P.compMinKW + (P.ratedKW - P.inFanKW - P.compMinKW) * (h.pct ?? 1)) * (1 + (ambC - 35) * 0.012));
  return kw;
}
