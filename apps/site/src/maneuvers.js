/**
 * GD-PMS maneuver catalogue (GD-PMS_Manevra_Logic_Explanation REV.01, 25 Aug 2026) with the Modbus actions
 * the backend sequencer performs. `frontEnd: false` = runs automatically in the backend only (per document highlights).
 */
import { BSC_COMMAND } from './registers/lges-flex-bsc-jf1.js';
import { SITE_TOPOLOGY } from './topology.js';

const bsc = (cmd, label) => ({ dev: 'BSC', fc: 6, addr: 40010, value: cmd, text: `Command Request = ${label}` });
const pcs = (addr, value, text) => ({ dev: 'PCS', fc: 6, addr, value, text });
const mv = (text) => ({ dev: 'MV', fc: 'DO', text });

/** Operations tabs (GD-PMS REV.01 maneuvers regrouped, Nov 2026). */
export const OP_TABS = [
  { id: 'chgdis', title: 'Charge-Discharge', ids: ['FL-02'] },
  { id: 'market', title: 'Market Operations', ids: ['MK-ARB', 'MK-PS'] },
  { id: 'adv', title: 'Advanced Operations', ids: ['ADV-Q', 'ADV-PF', 'ADV-QU', 'ADV-VSG', 'FL-08', 'FL-09'] },
  { id: 'mgmt', title: 'Management', ids: ['FL-01', 'FL-04', 'FL-11', 'DEV-ADD'] },
];

export const MANEUVERS = [
  { id: 'FL-01', key: 'startup', title: 'Start-Up / Shut-Down', frontEnd: true, icon: 'power',
    summary: 'Site-wide availability check (devices online, AUX supply, MV grid) → site Ready. Shut-down brings everything to a safe stop.',
    actions: {
      startup: [bsc(BSC_COMMAND.START, 'Start (0x0002)'), bsc(BSC_COMMAND.CLOSE_CONTACTORS, 'Close Contactors (0x0005)'), pcs(0x0e00, 1, 'S01 Command source = EMS'), pcs(0x0e01, 0, 'S02 Operation mode = on-grid'), pcs(0x0e02, 0, 'S03 On-grid control = P-Q'), pcs(0x0e27, 'clock', 'S20–S23 Time sync from PMS clock (YYYY, MMDD, hhmm, s) – repeated hourly'), pcs(0x0e17, 1, 'S19 Standby (soft start: AC/DC relays closed, no IGBT pulses) → A26 = 1')],
      shutdown: [pcs(0x0e19, 0, 'S06 Active power = 0'), pcs(0x0e15, 1, 'S17 Stop'), bsc(BSC_COMMAND.OPEN_ALL_CONTACTORS, 'Open All Contactors (0x0004)'), bsc(BSC_COMMAND.STOP, 'Stop (0x0003)')],
    },
    monitor: ['All devices online (BSC 30035 heartbeat, PCS comm.)', 'PCS A26 0x2F7D = 1 Standby, A28 0x2F43 fault = 0, S01 read-back = 1 EMS', 'AUX transformer energy analyzer within thresholds', 'MV metering cell (H03) voltage / frequency / phase within thresholds'] },
  { id: 'FL-02', key: 'chgdis', title: 'Charge / Discharge', frontEnd: true, icon: 'bolt',
    summary: 'Plant-level or group-level active power. Requested power is split equally among online, available PCS; each PCS is capped by the BSC charge/discharge power limit and by its own allowable power. S16 Start first, then S06 – Wattox applies the power command only in the running state.',
    actions: { run: [pcs(0x0e14, 1, 'S16 Start'), pcs(0x0e19, '±kW', 'S06 Active power (+dis / −chg)')] },
    monitor: ['MV metering cell P vs request', 'BSC 30063 / 30065 power limits', 'PCS allowable power A22 / A23 (0x2F2E / 0x2F2F) – each PCS share ≤ min(BSC limit, PCS allowable)', 'PCS A26 0x2F7D ∈ {2 charging, 3 discharging, 4 zero-power} after S16 – still 1 = start not accepted', 'MV breaker positions', 'Earthing switches (never closed)'],
    sub: ['Active Power Control', 'P/Q Control (pending)', 'Reactive Power / PF Control (pending)'] },
  { id: 'FL-03', key: 'standby', title: 'Idle / Standby', frontEnd: false, icon: 'stby',
    summary: 'Automatic: entered when a charge / discharge program completes or is ended by the operator – active power to zero, S19 Standby, verify flow below threshold; PCS stay energised and available.',
    actions: { run: [pcs(0x0e19, 0, 'S06 Active power = 0'), pcs(0x0e17, 1, 'S19 Standby')] },
    monitor: ['MV metering P < threshold', 'Group availability'] },
  { id: 'FL-04', key: 'calib', title: 'Calibration', frontEnd: true, icon: 'calib',
    summary: 'PMS manages the lifecycle: trigger → operator notification → schedule → start → monitor → complete / fail. The internal sequence runs in the DC block.',
    actions: { run: [{ dev: 'DC block', fc: '-', text: 'Calibration start request to DC block controller (register TBD by GD DC-block map)' }] },
    monitor: ['BSC 30107 No. of recalibration racks', 'Rack 30271 calibration information', 'DC block "Calibration complete" status'] },
  { id: 'FL-05', frontEndButton: true, key: 'estop', title: 'Emergency Stop', frontEnd: false, icon: 'stop',
    summary: 'Container E-stop: hardwired EPO to the PCS (Wattox has no Modbus EPO), software stop as backup, contactors open, group MV breaker opened and earthed.',
    actions: { run: [{ dev: 'PCS', fc: 'DO', text: 'EPO dry contact (hardwired) → IGBT pulses blocked, AC/DC breakers open, A26 = 6 Fault' }, pcs(0x0e19, 0, 'S06 Active power = 0 (software backup)'), pcs(0x0e15, 1, 'S17 Stop (software backup)'), bsc(BSC_COMMAND.EMERGENCY, 'Emergency (0x0001)'), mv('RMU H02 OPEN'), mv('RMU earthing switch CLOSE (manual)')] },
    monitor: ['PCS A26 0x2F7D = 6 Fault, 0x2F60 E-stop bits', 'PCS A53 0x2F5B AC breaker = 1 Open', 'BSC 30038 online racks = 0', 'RMU H02 / ES position'] },
  { id: 'FL-06', key: 'recovery', title: 'Recovery', frontEnd: false,
    summary: 'Runs automatically after a fault is marked resolved: reset, re-close, back to Standby. No charge/discharge is restored automatically. PCS manual recovery is enabled at commissioning, so the PCS stays in Fault until S18 (it does not return by itself).',
    actions: { run: [pcs(0x0e16, 1, 'S18 Fault reset'), bsc(BSC_COMMAND.EVENT_CLEAR, 'Event Clear (0x0009)'), mv('RMU H02 CLOSE'), bsc(BSC_COMMAND.CLOSE_CONTACTORS, 'Close Contactors (0x0005)'), pcs(0x0e17, 1, 'S19 Standby')] } },
  { id: 'FL-07', key: 'commloss', title: 'Communication Loss', frontEnd: false, summary: 'Backend only. Wattox has no heartbeat register: the EMS poll itself keeps the link; the EMS timeout (C08 0x0A08 RS485 / C24 0x0A19 Ethernet, 0–60 s) is set on the PCS HMI and must be ≤ 10 s, because the BSC drops its power limits to 0 % after 10 s. PCS action on timeout to be confirmed with Wattox.' },
  { id: 'FL-08', key: 'blackstart', title: 'Black Start', frontEnd: true, procOnly: true, icon: 'grid',
    summary: 'Grid-forming start of a de-energised MV network from the BESS (PCS control philosophy §10 – reference map). Precondition: grid incomer H01 open, all PCS fault-free.',
    actions: {
      'Synchronous start (large transformer inrush)': [pcs(0x0e00, 1, 'S01 Command source = EMS (all PCS)'), pcs(0x0e01, 1, 'S02 Operation mode = off-grid'), pcs(0x1200, 1, 'S32 Grid-forming enable'), pcs(0x0e23, 'V', 'S14 Off-grid line voltage RMS'), pcs(0x0e20, 'pu/s', 'S13 Off-grid acceleration rate'), pcs(0x0e17, 1, 'S19 Standby – wait until every PCS reports A26 = 1'), pcs(0x0e14, 1, 'S16 Start to all PCS together (≤ 100 ms apart)')],
      'Asynchronous start (small load)': [pcs(0x0e14, 1, 'S16 Start PCS one by one – next only after the previous is running (A26 = 5 off-grid)')],
    },
    monitor: ['PCS A26 = 5 Off-grid operation', 'MV busbar voltage / frequency (H03)', 'H01 grid incomer open during black start'] },
  { id: 'FL-09', key: 'microgrid', title: 'Microgrid', frontEnd: true, procOnly: true, icon: 'units',
    summary: 'Islanded operation with load sharing: grid-forming PCS with frequency / voltage droop or virtual synchronous generator (VSG) behaviour.',
    actions: {
      'Set-up (per PCS)': [pcs(0x0e01, 1, 'S02 Operation mode = off-grid'), pcs(0x1200, 1, 'S32 Grid-forming enable'), pcs(0x1208, 1, 'S33 Primary frequency control enable'), pcs(0x120a, 'Hz', 'S34 Frequency dead band'), pcs(0x1209, 'k', 'S35 Frequency droop coefficient'), pcs(0x120c, 1, 'S36 Primary voltage control enable'), pcs(0x120e, 'pu', 'S37 Voltage dead band'), pcs(0x120d, 'k', 'S38 Voltage droop coefficient'), pcs(0x1203, 'J', 'S39–S41 VSG inertia / damping / excitation')],
    },
    monitor: ['PCS A26 = 5 Off-grid operation', 'Load sharing across PCS (A40 P, A41 Q)', 'MV frequency / voltage within limits'] },
  { id: 'FL-10', key: 'islanding', title: 'Islanding / Grid Loss', frontEnd: false, summary: 'Backend only (procedure pending).' },
  { id: 'FL-11', key: 'maint', title: 'Maintenance Mode', frontEnd: true, icon: 'earth',
    summary: 'Isolate a group: DC block to maintenance, PCS stopped, contactors open, MV breaker open, earthing switch closed.',
    actions: {
      enter: [pcs(0x0e19, 0, 'S06 Active power = 0'), pcs(0x0e15, 1, 'S17 Stop'), bsc(BSC_COMMAND.OPEN_ALL_CONTACTORS, 'Open All Contactors (0x0004)'), bsc(BSC_COMMAND.ENTER_MANUAL, 'Enter Manual Mode (0x0006)'), mv('RMU H02 OPEN'), mv('RMU earthing switch CLOSE (manual)')],
      exit: [mv('RMU earthing switch OPEN (manual)'), mv('RMU H02 CLOSE'), bsc(BSC_COMMAND.EXIT_MANUAL, 'Exit Manual Mode (0x0007)'), bsc(BSC_COMMAND.CLOSE_CONTACTORS, 'Close Contactors (0x0005)'), pcs(0x0e17, 1, 'S19 Standby')],
    },
    monitor: ['BSC 30036 state = Manual', 'PCS stopped, AC breaker open', 'RMU H02 open, ES closed'] },
  { id: 'DEV-ADD', key: 'devadd', title: 'Add device', frontEnd: true, icon: 'units', soon: true,
    summary: 'Add a field device (PCS, battery, meter, switchgear …) to the project: type, connection, register map, place in the layout. Coming soon.' },
  /* ── Market Operations: plant-controller modes (one setpoint per MV station, split by available power) ── */
  { id: 'MK-ARB', key: 'arb', title: 'Arbitrage', frontEnd: true, icon: 'bolt', market: 'arb',
    summary: 'Conditional charge / discharge on PTF, SMF and the PoC measurement: if a condition is true, charge or discharge at its power. Switched on in Charge-Discharge.' },
  { id: 'MK-PS', key: 'peak', title: 'Peak Shaving', frontEnd: true, icon: 'bolt', market: 'peak',
    summary: 'Main-source output above the threshold charges the BESS; below it the BESS discharges up to the threshold. Needs a main source. Switched on in Charge-Discharge.' },
  /* ── Advanced Operations: PCS functions. Keys are brand-agnostic; the registers are the current reference map (Wattox MPCS),
       the Power Electronics map replaces them without changing the screen. ── */
  { id: 'ADV-Q', key: 'adv', fn: 'q', title: 'Reactive Power / PF Control', frontEnd: true, icon: 'grid',
    summary: 'Constant reactive power or constant power factor at the PCS terminals.',
    params: [{ k: 'mode', label: 'Mode', type: 'seg', opts: [['q', 'Constant Q'], ['pf', 'Constant PF']], def: 'q' },
      { k: 'q', label: 'Reactive power per PCS (kVar, + export)', get min() { return -SITE_TOPOLOGY.unit.pcsKVA; }, get max() { return SITE_TOPOLOGY.unit.pcsKVA; }, step: 10, def: 0, when: { mode: 'q' } },
      { k: 'pf', label: 'Power factor (−1 … 1)', min: -1, max: 1, step: 0.01, def: 0.95, when: { mode: 'pf' } },
      { k: 'prio', label: 'Priority at the kVA limit', type: 'seg', opts: [['0', 'Proportional'], ['1', 'P first'], ['2', 'Q first']], def: '0' }],
    writes: v => [[0x0e04, v.mode === 'pf' ? 1 : 0, `S04 Reactive power mode = ${v.mode === 'pf' ? '1 constant PF' : '0 constant Q'}`], [0x0e06, +v.prio, `S05 Preferred power mode = ${v.prio}`], v.mode === 'pf' ? [0x0e1b, Math.round(v.pf * 1000), `S08 Power factor = ${v.pf}`] : [0x0e1a, Math.round(v.q), `S07 Reactive power = ${v.q} kVar`]] },
  { id: 'ADV-PF', key: 'adv', fn: 'pf', title: 'Primary Frequency Response (P-f droop)', frontEnd: true, icon: 'grid',
    summary: 'Active power follows grid frequency outside the dead band with the set droop coefficient (grid-following, on-grid).',
    params: [{ k: 'on', label: 'Function', type: 'seg', opts: [['1', 'Enable'], ['0', 'Disable']], def: '1' },
      { k: 'db', label: 'Dead band (Hz)', min: 0, max: 0.1, step: 0.01, def: 0.03 }, { k: 'kf', label: 'Droop coefficient', min: 0, max: 65535, step: 1, def: 50 }],
    writes: v => [[0x1208, +v.on, `S33 Primary frequency control = ${v.on === '1' ? 'enable' : 'disable'}`], [0x120a, Math.round(v.db * 100), `S34 Dead band = ${v.db} Hz`], [0x1209, Math.round(v.kf), `S35 Droop coefficient = ${v.kf}`]] },
  { id: 'ADV-QU', key: 'adv', fn: 'qu', title: 'Primary Voltage Control (Q-U droop)', frontEnd: true, icon: 'grid',
    summary: 'Reactive power follows terminal voltage outside the dead band with the set coefficient.',
    params: [{ k: 'on', label: 'Function', type: 'seg', opts: [['1', 'Enable'], ['0', 'Disable']], def: '1' },
      { k: 'db', label: 'Dead band (pu)', min: 0, max: 0.1, step: 0.01, def: 0 }, { k: 'kv', label: 'Coefficient', min: 0, max: 100, step: 0.1, def: 5 }],
    writes: v => [[0x120c, +v.on, `S36 Primary voltage control = ${v.on === '1' ? 'enable' : 'disable'}`], [0x120e, Math.round(v.db * 100), `S37 Dead band = ${v.db} pu`], [0x120d, Math.round(v.kv * 10), `S38 Coefficient = ${v.kv}`]] },
  { id: 'ADV-VSG', key: 'adv', fn: 'vsg', title: 'Grid Forming · Virtual Synchronous Generator', frontEnd: true, icon: 'grid',
    summary: 'Grid-forming control with virtual inertia, damping and excitation – synthetic inertia for weak grids, islands and black start.',
    params: [{ k: 'on', label: 'Grid forming', type: 'seg', opts: [['1', 'Enable'], ['0', 'Disable']], def: '1' },
      { k: 'j', label: 'Virtual inertia', min: 0, max: 65535, step: 10, def: 100 }, { k: 'd', label: 'Virtual damping', min: 0, max: 65535, step: 10, def: 200 }, { k: 'e', label: 'Virtual excitation', min: 0, max: 65535, step: 10, def: 1200 }],
    writes: v => [[0x1200, +v.on, `S32 Grid-forming function = ${v.on === '1' ? 'enable' : 'disable'}`], [0x1203, Math.round(v.j), `S39 Virtual inertia = ${v.j}`], [0x1204, Math.round(v.d), `S40 Virtual damping = ${v.d}`], [0x1205, Math.round(v.e), `S41 Virtual excitation = ${v.e}`]] },
];

/** Hard rules from "Very Important Highlights". */
export const RULES = [
  'Charge / discharge is never accepted while any breaker or disconnector in the path is in the earthed position.',
  'MV equipment without a motor operator: the operator is asked to switch it manually and confirm the position.',
  'Recovery, Communication Loss and Islanding are not shown in the front-end.',
  'The BSC charge / discharge power limit registers cap every PCS setpoint while charging or discharging.',
];
