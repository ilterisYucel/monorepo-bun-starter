/**
 * LGES Flex BSC – JF1 rack – Modbus TCP map (source: 20250730_Flex_BSC_Modbusmap_JF1_Rev_AF.xlsx).
 * Only the points the PMS needs. `prio`: 'essential' (poll 1 s, drives control), 'summary' (1 s, display),
 * 'rack' (per-rack, 1–5 s), 'nameplate' (on connect), 'command' (C2B, write).
 *
 * Function codes: Input registers 0x04 (B2C 30000…), Holding 0x03/0x06/0x10 (C2B 40000…), Discrete inputs 0x02 (rack flags).
 * Unit ID 1. 32-bit values: high word first at the lower address.
 */
export const BSC_DEVICE = {
  id: 'bsc', vendor: 'LGES', model: 'Flex BSC · JF1 rack', protocol: 'Modbus TCP', port: 502, unitId: 1,
  doc: '20250730_Flex_BSC_Modbusmap_JF1_Rev_AF',
};

export const BSC_STATE = { 0: 'None', 1: 'Not Initialized', 2: 'Initializing', 3: 'Normal', 4: 'NPS (Normal Power Saving)', 5: 'Manual', 6: 'Emergency' };
export const BSC_REQUEST_ACK = {
  0x00: 'None', 0x01: 'In Progress', 0x02: 'Done', 0x05: 'BMS Not Connected', 0x06: 'BMS Already Connected', 0x07: 'Under BSC Initializing',
  0x08: 'All Contactors Already Opened', 0x09: 'BSC Already Online', 0x0a: 'Current Flows', 0x0b: 'BSC Manual mode', 0x0c: 'BSC Emergency mode',
  0x0d: 'BSC Normal Power Saving mode', 0x0e: 'BSC Normal mode', 0x0f: 'BSC Warning or Fault', 0x10: 'Under Contactor control',
  0x11: 'Over Voltage (or SOC) Deviation', 0x12: 'Within Cooldown Time', 0x13: 'Target Rack Not Exist', 0x30: 'Invalid Request', 0x31: 'Invalid Argument',
};
export const BSC_COMMAND = {
  NONE: 0x0000, EMERGENCY: 0x0001, START: 0x0002, STOP: 0x0003, OPEN_ALL_CONTACTORS: 0x0004, CLOSE_CONTACTORS: 0x0005,
  ENTER_MANUAL: 0x0006, EXIT_MANUAL: 0x0007, EVENT_CLEAR: 0x0009, RESET: 0x000a,
};
export const BSC_COMMAND_TEXT = { 0: 'None', 1: 'Emergency', 2: 'Start', 3: 'Stop', 4: 'Open All Contactors', 5: 'Close Contactors', 6: 'Enter Manual Mode', 7: 'Exit Manual Mode', 9: 'Event Clear', 10: 'Reset' };

/** 3-bit diagnostic groups (BSC-level words 30043…30048): [Alarm, Warning, Fault] starting at `bit`. */
const diag = (name, bit) => ({ name, bits: [bit, bit + 1, bit + 2] });
/** 4-bit diagnostic groups (rack-level words +68…+82, +130): [Alarm, Warning, Fault1, Fault2] from the low bit up (map B2C(Rack Data) rows 118…). */
const rdiag = (name, bit) => ({ name, bits: [bit, bit + 1, bit + 2, bit + 3] });
/** Invalid-value encodings (map › Common): SINT16 0x7FFF / 0x8000, UINT16 0xFFFF – shown as "—", never as a number. */
export const INVALID = { sint16: [0x7fff, 0x8000], uint16: [0xffff] };

export const BSC_REGISTERS = [
  // ── Nameplate ──
  { id: 'bsc.swVersion', name: 'BSC S/W Version', addr: 30000, fc: 4, type: 'uint32', prio: 'nameplate' },
  { id: 'bsc.totalRacks', name: 'No. of total racks', addr: 30005, fc: 4, type: 'uint16', unit: 'ea', prio: 'nameplate' },
  // ── Request acknowledge ──
  { id: 'bsc.requestAck', name: 'Request Acknowledge', addr: 30030, fc: 4, type: 'uint16', enum: BSC_REQUEST_ACK, prio: 'essential', note: 'Read back after every 40010 command' },
  { id: 'bsc.lastAccepted', name: 'Last Accepted Request', addr: 30031, fc: 4, type: 'uint16', enum: BSC_COMMAND_TEXT, prio: 'essential' },
  // ── Essential ──
  { id: 'bsc.heartbeat', name: 'BSC Heartbeat', addr: 30035, fc: 4, type: 'uint16', prio: 'essential', note: 'Must change every 1 s – stale = communication loss (FL-07)' },
  { id: 'bsc.state', name: 'BSC State', addr: 30036, fc: 4, type: 'uint16', enum: BSC_STATE, prio: 'essential', note: 'Normal (3) required for charge/discharge' },
  { id: 'bsc.info', name: 'BSC Information', addr: 30037, fc: 4, type: 'bit16', prio: 'essential',
    bits: { 0: 'BSC Alarm', 1: 'BSC Warning', 2: 'BSC Fault', '4-5': 'Charge status (00 none / 01 charge / 10 discharge / 11 idle)', 10: 'PreVPC applied', 11: 'VPC applied', 12: 'SPC applied (SOC power limit)', 13: 'TPC applied (temperature power limit)' } },
  { id: 'bsc.onlineRacks', name: 'No. of online racks', addr: 30038, fc: 4, type: 'uint16', unit: 'ea', prio: 'essential', note: '0 = contactors open' },
  { id: 'bsc.rackOnline', name: 'Rack Online Flag (rack k → DI N + k, N = 8: DI 9–16)', addr: 9, fc: 2, type: 'bit × 8', prio: 'essential', enum: { 0: 'Offline rack', 1: 'Online rack' }, note: 'B2C(BSC Flag) discrete inputs N+1 … 2N · read with FC2 from address N+1 (racks of this BSC)' },
  { id: 'bsc.diag1', name: 'Diagnosis: Controller LOC / Under SOC / Over SOC / Over Discharge Power', addr: 30043, fc: 4, type: 'bit16', prio: 'essential',
    diags: [diag('Controller ↔ BSC LOC', 0), diag('Under SOC', 6), diag('Over SOC', 9), diag('Over Discharge Power', 12)] },
  { id: 'bsc.diag2', name: 'Diagnosis: Over Charge Power', addr: 30044, fc: 4, type: 'bit16', prio: 'essential', diags: [diag('Over Charge Power', 0)] },
  { id: 'bsc.diag3', name: 'Diagnosis: System Logging Failure', addr: 30045, fc: 4, type: 'bit16', prio: 'essential', diags: [diag('SLF (System Logging Failure)', 6)] },
  { id: 'bsc.diag5', name: 'Diagnosis: MFRD / Over Offline Rack', addr: 30047, fc: 4, type: 'bit16', prio: 'essential', diags: [diag('MFRD', 3), diag('Over Offline Rack', 9)] },
  { id: 'bsc.diag6', name: 'Diagnosis: RBMS SW Version Mismatch', addr: 30048, fc: 4, type: 'bit16', prio: 'essential', diags: [diag('RBMS SW Version Mismatch', 0)] },
  { id: 'bsc.soc', name: 'BSC SOC (online racks)', addr: 30055, fc: 4, type: 'uint16', scale: 0.01, unit: '%', prio: 'essential' },
  { id: 'bsc.soh', name: 'BSC SOH (online racks)', addr: 30056, fc: 4, type: 'uint16', scale: 0.01, unit: '%', prio: 'essential' },
  { id: 'bsc.vAnticipated', name: 'Anticipated DC Voltage (no online rack)', addr: 30057, fc: 4, type: 'uint32', scale: 0.0001, unit: 'V', prio: 'essential', note: 'Valid only with all contactors open – use for PCS pre-charge check' },
  { id: 'bsc.vdc', name: 'BSC DC Voltage (online racks)', addr: 30059, fc: 4, type: 'uint32', scale: 0.0001, unit: 'V', prio: 'essential' },
  { id: 'bsc.idc', name: 'BSC DC Current', addr: 30061, fc: 4, type: 'sint32', scale: 0.001, unit: 'A', prio: 'essential' },
  { id: 'bsc.chgLimit', name: 'BSC DC Charge Power Limit', addr: 30063, fc: 4, type: 'uint32', scale: 0.001, unit: 'kW', prio: 'essential', note: 'PMS caps PCS charge setpoint to this (must be met within 5 s)' },
  { id: 'bsc.disLimit', name: 'BSC DC Discharge Power Limit', addr: 30065, fc: 4, type: 'uint32', scale: 0.001, unit: 'kW', prio: 'essential', note: 'PMS caps PCS discharge setpoint to this (must be met within 5 s)' },
  // ── Summary ──
  { id: 'bsc.socMax', name: 'Max SOC (online racks)', addr: 30100, fc: 4, type: 'uint16', scale: 0.01, unit: '%', prio: 'summary' },
  { id: 'bsc.socAvg', name: 'Average SOC (online racks)', addr: 30101, fc: 4, type: 'uint16', scale: 0.01, unit: '%', prio: 'summary' },
  { id: 'bsc.socMin', name: 'Min SOC (online racks)', addr: 30102, fc: 4, type: 'uint16', scale: 0.01, unit: '%', prio: 'summary' },
  { id: 'bsc.recalRacks', name: 'No. of recalibration racks', addr: 30107, fc: 4, type: 'uint16', unit: 'ea', prio: 'summary', note: '> 0 raises a calibration request (FL-04)' },
  { id: 'bsc.sohMax', name: 'Max SOH', addr: 30109, fc: 4, type: 'uint16', scale: 0.01, unit: '%', prio: 'summary' },
  { id: 'bsc.sohAvg', name: 'Average SOH', addr: 30110, fc: 4, type: 'uint16', scale: 0.01, unit: '%', prio: 'summary' },
  { id: 'bsc.sohMin', name: 'Min SOH', addr: 30111, fc: 4, type: 'uint16', scale: 0.01, unit: '%', prio: 'summary' },
  { id: 'bsc.cellSumVmax', name: 'Max Cell Sum Voltage', addr: 30118, fc: 4, type: 'uint32', scale: 0.0001, unit: 'V', prio: 'summary' },
  { id: 'bsc.cellSumVmin', name: 'Min Cell Sum Voltage', addr: 30122, fc: 4, type: 'uint32', scale: 0.0001, unit: 'V', prio: 'summary' },
  { id: 'bsc.cellVmax', name: 'Max Cell Voltage', addr: 30138, fc: 4, type: 'uint16', scale: 0.001, unit: 'V', prio: 'summary' },
  { id: 'bsc.cellVavg', name: 'Average Cell Voltage', addr: 30139, fc: 4, type: 'uint16', scale: 0.001, unit: 'V', prio: 'summary' },
  { id: 'bsc.cellVmin', name: 'Min Cell Voltage', addr: 30140, fc: 4, type: 'uint16', scale: 0.001, unit: 'V', prio: 'summary' },
  { id: 'bsc.cellVmaxRack', name: 'Rack Location of Max Cell Voltage', addr: 30141, fc: 4, type: 'uint16', prio: 'summary' },
  { id: 'bsc.cellVminRack', name: 'Rack Location of Min Cell Voltage', addr: 30144, fc: 4, type: 'uint16', prio: 'summary' },
  { id: 'bsc.tMax', name: 'Max Pack Temperature', addr: 30149, fc: 4, type: 'sint16', scale: 0.1, unit: '°C', prio: 'summary' },
  { id: 'bsc.tAvg', name: 'Average Pack Temperature', addr: 30150, fc: 4, type: 'sint16', scale: 0.1, unit: '°C', prio: 'summary' },
  { id: 'bsc.tMin', name: 'Min Pack Temperature', addr: 30151, fc: 4, type: 'sint16', scale: 0.1, unit: '°C', prio: 'summary' },
  { id: 'bsc.tMaxRack', name: 'Rack Location of Max Pack Temperature', addr: 30152, fc: 4, type: 'uint16', prio: 'summary' },
  { id: 'bsc.tMinRack', name: 'Rack Location of Min Pack Temperature', addr: 30155, fc: 4, type: 'uint16', prio: 'summary' },
  { id: 'bsc.tMaxPack', name: 'Pack / Sensor Location of Max Pack Temperature', addr: 30153, fc: 4, type: 'uint16', prio: 'summary', note: '30153 pack ID · 30154 sensor ID' },
  { id: 'bsc.tMinPack', name: 'Pack / Sensor Location of Min Pack Temperature', addr: 30156, fc: 4, type: 'uint16', prio: 'summary', note: '30156 pack ID · 30157 sensor ID' },
  { id: 'bsc.cellVmaxPack', name: 'Pack / Cell Location of Max Cell Voltage', addr: 30142, fc: 4, type: 'uint16', prio: 'summary', note: '30142 pack ID · 30143 cell ID' },
  { id: 'bsc.cellVminPack', name: 'Pack / Cell Location of Min Cell Voltage', addr: 30145, fc: 4, type: 'uint16', prio: 'summary', note: '30145 pack ID · 30146 cell ID' },
  { id: 'bsc.iRackMax', name: 'Max Rack Current (online)', addr: 30128, fc: 4, type: 'sint32', scale: 0.001, unit: 'A', prio: 'summary', note: '30130 avg · 30132 min · 30134/30135 rack location – current imbalance' },
  { id: 'bsc.socMaxRack', name: 'Rack Location of Max / Min SOC', addr: 30103, fc: 4, type: 'uint16', prio: 'summary', note: '30103 max · 30105 min' },
  // ── Controller → BSC (holding) ──
  { id: 'bsc.ctrlHeartbeat', name: 'Controller Heartbeat', addr: 40000, fc: 6, type: 'uint16', access: 'W', prio: 'command', note: 'Write every 1 s (0…255 cycling recommended)' },
  { id: 'bsc.cmd', name: 'Command Request', addr: 40010, fc: 6, type: 'uint16', access: 'W', enum: BSC_COMMAND_TEXT, prio: 'command', note: 'Handshake (map › Sequence): write command → wait 30030 = In Progress (0x01) and 30031 = command → write 0x0000 → verify state (30036 / 30038), 30030 = Done (0x02, back to None after 3 s). On a reject ack (≥ 0x05) also write 0x0000 and report the ack text.' },
  { id: 'bsc.manualRackSel', name: 'Selected Rack Flags in Manual Mode (racks 1–16)', addr: 40011, fc: 16, type: 'bit16', access: 'W', prio: 'command' },
  { id: 'bsc.disableRacks', name: 'Rack Flags to be disabled (racks 1–16)', addr: 40020, fc: 16, type: 'bit16', access: 'W', prio: 'command', note: 'Applied only at Start' },
];

/** Rack periodic data: rack N block starts at 30170 + (N-1)*150 (nameplate 50 regs + summary 100 regs). */
export const BSC_RACK_BASE = 30170, BSC_RACK_STRIDE = 150;
export const rackAddr = (rack, offset) => BSC_RACK_BASE + (rack - 1) * BSC_RACK_STRIDE + offset;
export const RACK_STATE = { 0: 'Initialization', 1: 'ID Set', 2: 'ID Set Complete', 3: 'BMIC Init', 4: 'Pack SOH Read Fail', 5: 'BMIC Wake Fail', 7: 'No Configuration', 8: 'Initial Diag', 9: 'Normal', 10: 'Normal Power Saving', 11: 'Protective Power Saving', 12: 'Manual', 13: 'Emergency' };
/** offset = address of Rack#1 − 30170 */
export const BSC_RACK_REGISTERS = [
  // ── rack nameplate (read on connect) ──
  { id: 'rack.packCount', name: 'Pack Count', offset: 23, type: 'uint16', unit: 'ea', note: '17 packs per rack' },
  { id: 'rack.bmicCount', name: 'BMIC Count per Pack', offset: 24, type: 'uint16', unit: 'ea', note: 'PBMS: 2 BMIC × 12 cells' },
  { id: 'rack.tSensorCount', name: 'Temperature Sensor Count per Pack', offset: 25, type: 'uint16', unit: 'ea', note: 'range of the sensor ID in +92/+93 – 4 (TH1–TH4, one per CMA)' },
  { id: 'rack.pcbTCount', name: 'PCB Temperature Sensor Count per Pack', offset: 27, type: 'uint16', unit: 'ea', note: '2' },
  { id: 'rack.cellVCount', name: 'Voltage (Cell) Sensor Count per Pack', offset: 29, type: 'uint16', unit: 'ea', note: '24' },
  // ── rack summary ──
  { id: 'rack.state', name: 'Rack State', offset: 50, type: 'uint16', enum: RACK_STATE },
  { id: 'rack.statusFlags', name: 'Rack Status Flags', offset: 51, type: 'bit16', bits: { 0: 'Cell balancing', 1: 'Warning', 2: 'Fault', '3-4': 'Chg/Dis status (00 idle · 01 discharge · 10 charge – reverse of 30037)', '5-6': 'Critical event (00 normal · 10 MDVF · 11 RDVF)', 7: 'DC line closed', 8: 'Ready to connect', 9: 'Charge power de-rating', 10: 'Current sensor (1 network · 0 hall)' } },
  { id: 'rack.componentSt', name: 'Component Status (PC/MC+/MC−/CB, pack fans, BPU fan)', offset: 52, type: 'bit16', note: 'b1–0 PC · b3–2 MC(+) · b5–4 MC(−) · b7–6 CB · b9–8 pack fan 1 · b11–10 pack fan 2 · b13–12 BPU fan (00 no use, 10 open/idle, 11 closed/running) – JF1 1CP BPU: no PC, no CB' },
  { id: 'rack.componentFb', name: 'Component Feedback (MC+/MC−/CB/fans/fuse)', offset: 53, type: 'bit16', note: 'b3–2 MC+ · b5–4 MC− · b7–6 CB · b9–8 pack fan 1 · b11–10 pack fan 2 · b13–12 BPU fan · b15–14 fuse · b1–0 reserved (no PC feedback)' },
  { id: 'rack.heartbeat', name: 'Heart Beat (from RBMS)', offset: 54, type: 'uint16' },
  { id: 'rack.liveUnits', name: 'Live Unit Count (awake PBMS)', offset: 55, type: 'uint16', unit: 'ea' },
  { id: 'rack.balTime', name: 'Remaining Balancing Time', offset: 56, type: 'uint32', unit: 's' },
  { id: 'rack.soc', name: 'Rack SOC', offset: 58, type: 'uint16', scale: 0.01, unit: '%' },
  { id: 'rack.soh', name: 'Rack SOH', offset: 59, type: 'uint16', scale: 0.01, unit: '%' },
  { id: 'rack.chgLimit', name: 'Rack Charge Power Limit', offset: 60, type: 'uint32', scale: 0.001, unit: 'kW' },
  { id: 'rack.disLimit', name: 'Rack Discharge Power Limit', offset: 62, type: 'uint32', scale: 0.001, unit: 'kW' },
  { id: 'rack.v', name: 'Rack Cell Sum Voltage', offset: 64, type: 'uint32', scale: 0.0001, unit: 'V' },
  { id: 'rack.i', name: 'Rack Current', offset: 66, type: 'sint32', scale: 0.001, unit: 'A' },
  { id: 'rack.diagVoltage', name: 'Diag: Rack/Pack Deviation, Under/Over Voltage', offset: 68, type: 'bit16', diags: [rdiag('Over Voltage', 0), rdiag('Under Voltage', 4), rdiag('Pack Deviation Voltage', 8), rdiag('Rack Deviation Voltage', 12)] },
  { id: 'rack.diag69', name: 'Diag: Rack Over Charge Current, Sudden Voltage Drop', offset: 69, type: 'bit16', diags: [rdiag('Sudden Voltage Drop', 0), rdiag('Rack Over Charge Current', 12)] },
  { id: 'rack.diagTemp', name: 'Diag: Under/Over Temperature, Over Discharge Current', offset: 70, type: 'bit16', diags: [rdiag('Rack Over Discharge Current', 0), rdiag('Over Temperature', 8), rdiag('Under Temperature', 12)], note: 'OT: b9 warning > 49 °C · b10 fault1 > 58 °C (Diagnosis v1.1.0)' },
  { id: 'rack.diag71', name: 'Diag: Rack Over Charge Power, Deviation Temperature', offset: 71, type: 'bit16', diags: [rdiag('Deviation Temperature', 0), rdiag('Rack Over Charge Power', 12)] },
  { id: 'rack.diag72', name: 'Diag: Under SOH, Rack Under/Over SOC, Over Discharge Power', offset: 72, type: 'bit16', diags: [rdiag('Rack Over Discharge Power', 0), rdiag('Rack Over SOC', 4), rdiag('Rack Under SOC', 8), rdiag('Under SOH', 12)] },
  { id: 'rack.diag73', name: 'Diag: Rack-BSC LOC, Rack-Pack LOC, Frequent Balancing, Cycle Count', offset: 73, type: 'bit16', diags: [rdiag('Cycle Count (warranty)', 0), rdiag('Frequent Balancing', 4), rdiag('Rack-Pack LOC', 8), rdiag('Rack-BSC LOC (by rack)', 12)] },
  { id: 'rack.diag76', name: 'Diag: MC feedback, temperature sensor, current sensor errors', offset: 76, type: 'bit16', diags: [rdiag('Current Sensor Error', 0), rdiag('Temperature Sensor Error', 4), rdiag('MC Feedback Error', 8)] },
  { id: 'rack.diag77', name: 'Diag: Contactor Open Failure, PBMS Fault, Pack Fan Error', offset: 77, type: 'bit16', diags: [rdiag('Pack Fan Error', 0), rdiag('PBMS Fault', 8), rdiag('Contactor Open Failure', 12)] },
  { id: 'rack.diag81', name: 'Diag: MC Open Over-Count, SBC fail-safe', offset: 81, type: 'bit16', diags: [rdiag('MC Open Over-Count', 12)] },
  { id: 'rack.cellVmax', name: 'Rack Max Cell Voltage', offset: 84, type: 'uint16', scale: 0.0001, unit: 'V' },
  { id: 'rack.cellVmin', name: 'Rack Min Cell Voltage', offset: 85, type: 'uint16', scale: 0.0001, unit: 'V' },
  { id: 'rack.cellVavg', name: 'Rack Avg Cell Voltage', offset: 86, type: 'uint16', scale: 0.0001, unit: 'V' },
  { id: 'rack.cellVmaxLoc', name: 'Max Cell Location (pack / cell)', offset: 87, type: 'uint16', note: 'b15–b8 pack ID · b7–b0 cell ID' },
  { id: 'rack.cellVminLoc', name: 'Min Cell Location (pack / cell)', offset: 88, type: 'uint16', note: 'b15–b8 pack ID · b7–b0 cell ID' },
  { id: 'rack.tMax', name: 'Rack Max Pack Temperature', offset: 89, type: 'sint16', scale: 0.1, unit: '°C' },
  { id: 'rack.tMin', name: 'Rack Min Pack Temperature', offset: 90, type: 'sint16', scale: 0.1, unit: '°C' },
  { id: 'rack.tAvg', name: 'Rack Avg Pack Temperature', offset: 91, type: 'sint16', scale: 0.1, unit: '°C' },
  { id: 'rack.tMaxLoc', name: 'Max Temperature Location (pack / sensor)', offset: 92, type: 'uint16', note: 'b15–b8 pack ID · b7–b0 temperature sensor ID' },
  { id: 'rack.tMinLoc', name: 'Min Temperature Location (pack / sensor)', offset: 93, type: 'uint16', note: 'b15–b8 pack ID · b7–b0 temperature sensor ID' },
  { id: 'rack.dTrack', name: 'Max Difference of Temperature in Rack', offset: 94, type: 'uint16', scale: 0.1, unit: '°C' },
  { id: 'rack.dTpack', name: 'Max Difference of Temperature in Pack', offset: 95, type: 'uint16', scale: 0.1, unit: '°C' },
  { id: 'rack.mcOpenCount', name: 'MC Open Count', offset: 100, type: 'uint16' },
  { id: 'rack.calInfo', name: 'Calibration Information', offset: 101, type: 'uint16', note: 'b15–b8 recalibration count (cyclic 0–9) · b7–b0 calibration request (0x01 = SOX recommends a full charge → FL-04)' },
  { id: 'rack.nonBalDays', name: 'Non-balancing Entry Period', offset: 103, type: 'uint16', unit: 'day' },
  { id: 'rack.diagBsc', name: 'Diag by BSC: Rack Connection Fault, Current Imbalance, Rack-BSC LOC', offset: 130, type: 'bit16', diags: [rdiag('Rack-BSC LOC (by BSC)', 0), rdiag('Current Imbalance Fault', 4), rdiag('Rack Connection Fault', 8)] },
];

/** Discrete inputs (FC 0x02), N = total racks: disabled 1…N, online N+1…2N, alarm, warning, fault, non-balancing. */
export const rackFlagAddr = (kind, rack, N) => ({ disabled: 0, online: 1, alarm: 2, warning: 3, fault: 4, nonBalancing: 5 }[kind]) * N + rack;

/** Suggested polling plan for the backend Device Service. */
export const BSC_POLL_PLAN = [
  { fc: 4, from: 30030, count: 40, every: '1 s', what: 'Request ack + Essential (30030–30069)' },
  { fc: 4, from: 30100, count: 58, every: '1 s', what: 'Summary (30100–30157)' },
  { fc: 2, from: 1, count: '6N', every: '1 s', what: 'Rack flags' },
  { fc: 4, from: 'rack(N)+23', count: 7, every: 'on connect', what: 'Rack nameplate counts (packs, BMIC, sensors)' },
  { fc: 4, from: 'rack(N)+50', count: 54, every: '1 s', what: 'Rack summary per rack (+50…+103, map: read every 1 s)' },
  { fc: 4, from: 'rack(N)+130', count: 1, every: '1 s', what: 'Rack diagnosis by BSC (RCF, CIF, LOC)' },
  { fc: 6, from: 40000, count: 1, every: '1 s', what: 'Controller heartbeat (write)' },
];

export function decodeRegister(def, words) {
  const u16 = words[0] & 0xffff;
  let v;
  if (def.type === 'uint32') v = ((words[0] & 0xffff) * 65536) + (words[1] & 0xffff);
  else if (def.type === 'sint32') { v = ((words[0] & 0xffff) << 16) | (words[1] & 0xffff); }
  else if (def.type === 'sint16') v = u16 > 0x7fff ? u16 - 0x10000 : u16;
  else v = u16;
  if ((def.type === 'sint16' && INVALID.sint16.includes(u16)) || (def.type === 'uint16' && INVALID.uint16.includes(u16))) return null;   // invalid / not available
  return def.scale ? v * def.scale : v;
}
