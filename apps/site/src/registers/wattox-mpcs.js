/**
 * Wattox MPCS series (1725 kW – 3.5 MW) PCS – Modbus protocol V1.0 (June 2026). Used over Modbus TCP/IP.
 * Read: FC 0x03 (holding). Write: FC 0x06 (single register). Word order high byte first.
 * Sign convention for S06 Active power setting: + discharge (to grid), − charge (range K01 max charging (neg) … K02 max discharging).
 */
export const PCS_DEVICE = {
  id: 'pcs', vendor: 'Wattox', model: 'MPCS-1725-S', protocol: 'Modbus TCP', port: 502, unitId: 1,
  doc: 'Wattox MPCS Series 1725kW to 3.5MW PCS Modbus Communication Protocol V1.0',
};

export const PCS_OP_STATUS = { 0: 'Stop', 1: 'Standby', 2: 'Grid-connected charging', 3: 'Grid-connected discharging', 4: 'Grid-connected zero power', 5: 'Off-grid operation', 6: 'Fault' };

export const PCS_REGISTERS = [
  // ── Ratings / limits ──
  { id: 'pcs.ratedPower', name: 'Rated power', addr: 0x2f08, type: 'U16', unit: 'kW', prio: 'nameplate', param: 'A09' },
  { id: 'pcs.ratedVoltage', name: 'Rated voltage', addr: 0x2f09, type: 'U16', unit: 'V', prio: 'nameplate', param: 'A10' },
  { id: 'pcs.maxChgP', name: 'Maximum charging power (K01)', addr: 0x0123, type: 'S16', unit: 'kW', prio: 'nameplate', param: 'A12' },
  { id: 'pcs.maxDisP', name: 'Maximum discharging power (K02)', addr: 0x0124, type: 'U16', unit: 'kW', prio: 'nameplate', param: 'A13' },
  { id: 'pcs.qMin', name: 'Reactive power lower limit (K03)', addr: 0x0125, type: 'S16', unit: 'kVar', prio: 'nameplate', param: 'A15' },
  { id: 'pcs.qMax', name: 'Reactive power upper limit (K04)', addr: 0x0126, type: 'U16', unit: 'kVar', prio: 'nameplate', param: 'A14' },
  { id: 'pcs.allowDisP', name: 'Current max allowable discharging power', addr: 0x2f2e, type: 'U16', unit: 'kW', prio: 'essential', param: 'A22' },
  { id: 'pcs.allowChgP', name: 'Current max allowable charging power', addr: 0x2f2f, type: 'U16', unit: 'kW', prio: 'essential', param: 'A23' },
  // ── Status ──
  { id: 'pcs.opStatus', name: 'PCS integrated operation status', addr: 0x2f7d, type: 'U16', enum: PCS_OP_STATUS, prio: 'essential', param: 'A26' },
  { id: 'pcs.opBits', name: 'PCS operation status – bit mode', addr: 0x2f5a, type: 'U16', prio: 'essential', param: 'A27',
    bits: { 0: 'Stop', 1: 'Standby', 2: 'Charging', 3: 'Discharging', 4: 'Zero power', 5: 'Off-grid', 6: 'Fault', 7: 'Alarm' } },
  { id: 'pcs.fault', name: 'PCS fault status', addr: 0x2f43, type: 'U16', enum: { 0: 'Normal', 1: 'Fault' }, prio: 'essential', param: 'A28' },
  { id: 'pcs.alarm', name: 'PCS alarm status', addr: 0x2f45, type: 'U16', enum: { 0: 'Normal', 1: 'Alarm' }, prio: 'essential', param: 'A29' },
  { id: 'pcs.derating', name: 'Derated operation', addr: 0x2f59, type: 'U16', prio: 'essential', param: 'A52',
    bits: { 0: 'Ambient temperature', 1: 'Coolant inlet temperature', 2: 'Fan', 3: 'Reactor temperature', 4: 'Master/slave' } },
  { id: 'pcs.acCB', name: 'AC circuit breaker status', addr: 0x2f5b, type: 'U16', enum: { 0: 'Closed', 1: 'Open' }, prio: 'essential', param: 'A53' },
  { id: 'pcs.acPrechg', name: 'AC pre-charge contactor status', addr: 0x2f5d, type: 'U16', enum: { 0: 'Closed', 1: 'Open' }, prio: 'summary', param: 'A54' },
  { id: 'pcs.dcCB1', name: 'DC circuit breaker status (module 1)', addr: 0x2f5c, type: 'U16', enum: { 0: 'Closed', 1: 'Open' }, prio: 'essential', param: 'A55' },
  { id: 'pcs.dcCB2', name: 'DC circuit breaker status (module 2)', addr: 0x2f84, type: 'U16', enum: { 0: 'Closed', 1: 'Open' }, prio: 'essential', param: 'A57' },
  { id: 'pcs.estop', name: 'Emergency stop button status', addr: 0x2f60, type: 'U16', prio: 'essential', param: 'A59', bits: { 0: 'Local E-stop', 1: 'Remote E-stop', 2: 'BMS E-stop' } },
  // ── DC / AC measurements ──
  { id: 'pcs.vdc', name: 'Battery voltage', addr: 0x2f48, type: 'S16', scale: 0.1, unit: 'V', prio: 'essential', param: 'A33' },
  { id: 'pcs.idc', name: 'DC current', addr: 0x2f49, type: 'S16', unit: 'A', prio: 'essential', param: 'A34' },
  { id: 'pcs.pdc', name: 'DC power', addr: 0x2f4d, type: 'S16', unit: 'kW', prio: 'summary', param: 'A36' },
  { id: 'pcs.p', name: 'Active power on the grid side', addr: 0x2f7e, type: 'S16', unit: 'kW', prio: 'essential', param: 'A40' },
  { id: 'pcs.q', name: 'Reactive power on the grid side', addr: 0x2f7f, type: 'S16', unit: 'kVar', prio: 'essential', param: 'A41' },
  { id: 'pcs.s', name: 'Total output apparent power', addr: 0x2f52, type: 'S16', unit: 'kVA', prio: 'summary', param: 'A42' },
  { id: 'pcs.pf', name: 'Output power factor', addr: 0x2f53, type: 'S16', scale: 0.001, prio: 'summary', param: 'A37' },
  { id: 'pcs.freq', name: 'Grid frequency', addr: 0x2f4e, type: 'U16', scale: 0.01, unit: 'Hz', prio: 'essential', param: 'A35' },
  { id: 'pcs.vab', name: 'Grid line voltage AB', addr: 0x2f4f, type: 'U16', scale: 0.1, unit: 'V', prio: 'essential', param: 'A43' },
  { id: 'pcs.vbc', name: 'Grid line voltage BC', addr: 0x2f50, type: 'U16', scale: 0.1, unit: 'V', prio: 'summary', param: 'A44' },
  { id: 'pcs.vca', name: 'Grid line voltage CA', addr: 0x2f51, type: 'U16', scale: 0.1, unit: 'V', prio: 'summary', param: 'A45' },
  { id: 'pcs.ia', name: 'Phase A current', addr: 0x2f4a, type: 'U16', unit: 'A', prio: 'summary', param: 'A46' },
  { id: 'pcs.ib', name: 'Phase B current', addr: 0x2f4b, type: 'U16', unit: 'A', prio: 'summary', param: 'A47' },
  { id: 'pcs.ic', name: 'Phase C current', addr: 0x2f4c, type: 'U16', unit: 'A', prio: 'summary', param: 'A48' },
  // ── Temperatures ──
  { id: 'pcs.igbtA1', name: 'A-phase IGBT temperature (module 1)', addr: 0x2f54, type: 'S16', scale: 0.1, unit: '°C', prio: 'essential', param: 'A60' },
  { id: 'pcs.igbtB1', name: 'B-phase IGBT temperature (module 1)', addr: 0x2f55, type: 'S16', scale: 0.1, unit: '°C', prio: 'summary', param: 'A61' },
  { id: 'pcs.igbtC1', name: 'C-phase IGBT temperature (module 1)', addr: 0x2f56, type: 'S16', scale: 0.1, unit: '°C', prio: 'summary', param: 'A62' },
  { id: 'pcs.igbtA2', name: 'A-phase IGBT temperature (module 2)', addr: 0x2f80, type: 'S16', scale: 0.1, unit: '°C', prio: 'summary', param: 'A63' },
  { id: 'pcs.reactorT1', name: 'Reactor temperature (module 1)', addr: 0x2f58, type: 'S16', scale: 0.1, unit: '°C', prio: 'summary', param: 'A66' },
  { id: 'pcs.cavityT', name: 'Internal cavity temperature', addr: 0x2027, type: 'S16', scale: 0.1, unit: '°C', prio: 'summary', param: 'A69' },
  { id: 'pcs.ambientT', name: 'Ambient temperature', addr: 0x2f57, type: 'S16', scale: 0.1, unit: '°C', prio: 'summary', param: 'A71' },
  { id: 'pcs.insulation1', name: 'Grounding insulation impedance (module 1)', addr: 0x2f6a, type: 'U16', unit: 'kΩ', prio: 'summary', param: 'A74' },
  // ── Energy ──
  { id: 'pcs.dailyDis', name: 'Daily discharge amount', addr: 0x2f68, type: 'U16', unit: 'kWh', prio: 'summary', param: 'A85' },
  { id: 'pcs.dailyChg', name: 'Daily charge amount', addr: 0x2f69, type: 'U16', unit: 'kWh', prio: 'summary', param: 'A86' },
  // ── BMS parameters as seen by the PCS ──
  { id: 'pcs.bmsStatus', name: 'BMS status word', addr: 0x0301, type: 'U16', prio: 'essential', param: 'B02',
    bits: { 0: 'BMS no communication', 1: 'BMS fault', 4: 'BMS charge prohibited', 5: 'BMS discharge prohibited', 6: 'Initializing', 7: 'BMS alarm', 8: 'Charge & discharge prohibited' } },
  { id: 'pcs.bmsSoc', name: 'Battery pack SOC (from BMS)', addr: 0x0304, type: 'U16', scale: 0.1, unit: '%', prio: 'summary', param: 'B05' },
  { id: 'pcs.bmsMaxChgP', name: 'Max charging power of battery pack', addr: 0x0308, type: 'U16', scale: 0.1, unit: 'kW', prio: 'summary', param: 'B09' },
  { id: 'pcs.bmsMaxDisP', name: 'Max discharging power of battery pack', addr: 0x0309, type: 'U16', scale: 0.1, unit: 'kW', prio: 'summary', param: 'B10' },
  // ── Communication ──
  { id: 'pcs.emsTimeout', name: 'EMS communication timeout interval', addr: 0x0a08, type: 'U16', unit: 's', prio: 'nameplate', param: 'C08' },
  { id: 'pcs.ethTimeout', name: 'Ethernet card communication timeout status', addr: 0x0a0b, type: 'U16', prio: 'summary', param: 'C11' },
  // ── Fault / alarm words (see PCS_FAULT_BITS) ──
  ...Array.from({ length: 10 }, (_, i) => ({ id: `pcs.faultWord${i + 1}`, name: `Fault status word ${i + 1}`, addr: 0x2fb5 + i, type: 'U16', prio: 'essential', param: `D${String(i + 1).padStart(2, '0')}` })),
  ...Array.from({ length: 8 }, (_, i) => ({ id: `pcs.alarmWord${i + 1}`, name: `Alarm status word ${i + 1}`, addr: 0x2fbf + i, type: 'U16', prio: 'summary', param: `D${i + 11}` })),
  // ── Setting parameters (R/W) ──
  { id: 'pcs.cmdSource', name: 'Command source (0 HMI / 1 EMS)', addr: 0x0e00, type: 'U16', access: 'RW', prio: 'command', param: 'S01' },
  { id: 'pcs.opMode', name: 'PCS operation mode (0 on-grid / 1 off-grid)', addr: 0x0e01, type: 'U16', access: 'RW', prio: 'command', param: 'S02' },
  { id: 'pcs.ctrlMode', name: 'On-grid control mode (0 P-Q / 1 const DC current / 2 const DC voltage)', addr: 0x0e02, type: 'U16', access: 'RW', prio: 'command', param: 'S03' },
  { id: 'pcs.qMode', name: 'Reactive power mode (0 const Q / 1 const PF / 2 Q-U)', addr: 0x0e04, type: 'U16', access: 'RW', prio: 'command', param: 'S04' },
  { id: 'pcs.prefMode', name: 'Preferred power mode', addr: 0x0e06, type: 'U16', access: 'RW', prio: 'command', param: 'S05' },
  { id: 'pcs.pSet', name: 'Active power setting (+dis / −chg)', addr: 0x0e19, type: 'S16', unit: 'kW', access: 'RW', prio: 'command', param: 'S06' },
  { id: 'pcs.qSet', name: 'Reactive power setting', addr: 0x0e1a, type: 'S16', unit: 'kVar', access: 'RW', prio: 'command', param: 'S07' },
  { id: 'pcs.pfSet', name: 'Power factor setting', addr: 0x0e1b, type: 'S16', scale: 0.001, access: 'RW', prio: 'command', param: 'S08' },
  { id: 'pcs.rampSet', name: 'Power change rate setting', addr: 0x0e1e, type: 'U16', unit: '% Pn/s', access: 'RW', prio: 'command', param: 'S11' },
  { id: 'pcs.cmdStart', name: 'Start command', addr: 0x0e14, type: 'U16', access: 'RW', prio: 'command', param: 'S16' },
  { id: 'pcs.cmdStop', name: 'Stop command', addr: 0x0e15, type: 'U16', access: 'RW', prio: 'command', param: 'S17' },
  { id: 'pcs.cmdReset', name: 'Fault reset', addr: 0x0e16, type: 'U16', access: 'RW', prio: 'command', param: 'S18' },
  { id: 'pcs.cmdStandby', name: 'Standby command', addr: 0x0e17, type: 'U16', access: 'RW', prio: 'command', param: 'S19' },
  { id: 'pcs.zeroPowerStandby', name: 'Zero power standby mode', addr: 0x0539, type: 'U16', access: 'RW', prio: 'command', param: 'S28' },
  { id: 'pcs.timeYear', name: 'Time sync YYYY', addr: 0x0e27, type: 'U16', access: 'RW', prio: 'command', param: 'S20' },
];

/** Fault status words (Appendix 2) – the bits the PMS treats as block-tripping are flagged `trip: true`. */
export const PCS_FAULT_BITS = {
  1: { 0: 'Storage battery polarity reversed', 1: 'Storage battery voltage too high', 2: 'Storage battery voltage too low', 5: 'BMS system fault', 6: 'BMS pre-charge fault', 7: 'BMS main contactor fault', 8: 'BMS insulation fault', 10: 'DC full-bus software overvoltage', 13: 'AC side hardware overcurrent', 14: 'AC side software overcurrent', 15: 'DC side hardware overcurrent' },
  2: { 0: 'DC side software overcurrent', 1: 'IGBT Desat fault', 2: 'IGBT block fault', 3: 'IGBT over-temperature', 9: 'DC side pre-charge contactor fault', 10: 'DC side switch fault', 11: 'AC side pre-charge contactor fault', 12: 'AC side switch fault', 14: 'Device overload', 15: 'Grid AC overvoltage' },
  3: { 0: 'Grid AC undervoltage', 1: 'Grid AC overfrequency', 2: 'Grid AC underfrequency', 3: 'Output phase loss', 5: 'Phase lock error', 6: 'Grid voltage imbalance', 9: 'Islanding fault', 15: 'Low insulation resistance' },
  4: { 1: 'Internal cavity over-temperature', 4: 'Filter capacitor over-temperature', 7: 'Auxiliary transformer over-temperature', 10: 'High ambient temperature', 13: 'IGBT module A-phase over-temperature', 14: 'IGBT module B-phase over-temperature', 15: 'IGBT module C-phase over-temperature' },
  5: { 0: 'IGBT temperature sampling error', 2: 'Reactor over-temperature', 5: 'Surge protection device fault', 9: 'Internal cavity fan fault', 12: 'IGBT fan fault', 15: 'HMI communication fault' },
  6: { 0: 'BMS communication fault', 5: 'EMS communication fault', 11: '220 V control power disconnected', 13: 'Residual abrupt leakage current overlimit', 15: 'Local emergency stop fault' },
  7: { 0: 'Remote emergency stop fault', 1: 'BMS emergency stop fault', 2: 'Phase-to-PE fault', 6: 'Temperature too high', 8: 'Fuse fault', 9: 'Cabinet door fault', 10: 'Water pump locked-rotor', 13: 'Water cooling system hydraulic fault', 15: 'Fan power disconnected' },
  8: { 0: 'Three-phase fan fault', 7: 'AC and DC voltage mismatch', 8: 'Grid voltage mismatch', 13: 'Power inconsistent between master and slave' },
  9: { 0: 'FPGA side fault', 2: 'Fiber communication interrupted', 7: 'PCS interaction fault' },
};
export function decodePcsFaults(words /* array of 10 U16 */) {
  const out = [];
  words.forEach((w, i) => { for (let b = 0; b < 16; b++) if (w & (1 << b)) out.push({ word: i + 1, bit: b, addr: 0x2fb5 + i, name: PCS_FAULT_BITS[i + 1]?.[b] ?? `Fault word ${i + 1} bit ${b}` }); });
  return out;
}

export const PCS_POLL_PLAN = [
  { fc: 3, from: 0x2f2e, count: 2, every: '1 s', what: 'Allowable charge/discharge power' },
  { fc: 3, from: 0x2f43, count: 0x2f87 - 0x2f43 + 1, every: '1 s', what: 'Status, breakers, measurements, temperatures (0x2F43–0x2F87)' },
  { fc: 3, from: 0x2fb5, count: 18, every: '1 s', what: 'Fault + alarm words' },
  { fc: 3, from: 0x0300, count: 0x17, every: '2 s', what: 'BMS parameters' },
  { fc: 3, from: 0x0e00, count: 0x2b, every: '5 s', what: 'Setting read-back' },
];

export const hex = a => '0x' + a.toString(16).toUpperCase().padStart(4, '0');
