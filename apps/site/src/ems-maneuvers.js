/**
 * GD-EMS (container) functional logic – FL-01 … FL-12.
 * Source: GDEMS › Engineering › EMS Manevralar (GD-EMS_FL-xx drawio flowcharts + Functional_Logic_Matrix_210626_MC_V1.xlsx).
 * Charge / discharge (former FL-06) is not an EMS control – the upper level (PMS / PPC) commands the PCS.
 * trigger: 'operator' = run from the EMS screen · 'upper' = command from the upper-level controller (PMS / PPC) · 'auto' = EMS monitoring.
 * seq rows: dev · proto · reg · name · value (as in the matrix). `test` = simulator event for the "test trigger" (engineer / admin only).
 */
const bsc = (reg, name, value = '') => ({ dev: 'BSC', proto: 'Modbus TCP', reg, name, value });
const hv = (reg, name, value = '') => ({ dev: 'HVAC', proto: 'Modbus RTU', reg, name, value });
const io = (dev, name, value = '') => ({ dev, proto: 'IO', reg: '—', name, value });

export const EMS_MANEUVERS = [
  { id: 'FL-01', key: 'start', title: 'Start', trigger: 'operator', icon: 'power', prio: 'P2',
    summary: 'Start conditions (DC switch, AUX supply, HVAC, FSS) are checked; when all are satisfied the BSC receives Start and the container waits in Idle, informing the upper-level controller.',
    checks: ['DC switch position read', 'AUX supply (AUX analyser energy status)', 'HVAC availability – 8 units (0x1000–0x1006)', 'FSS availability', 'Warning / fault → no charge / discharge, equipment control only', 'Alarm → stop, notify for troubleshooting'],
    seq: [io('DC switch', 'Position info (read)'), io('AUX analyser', 'Energy status (read)'), io('FSS', 'Availability (read)'), hv('0x1000', 'Equipment working status'), hv('0x1006', 'Compressor status'),
      bsc('40010', 'Command Request – Start', '0x0002'), bsc('30030', 'Request Acknowledge'), bsc('30036', 'BSC State → Normal'), bsc('30037', 'BSC Info'), bsc('30038', 'Online racks')] },
  { id: 'FL-02', key: 'aux', title: 'AUX loss', trigger: 'auto', icon: 'bolt', prio: 'P1', test: 'aux',
    summary: 'On AUX energy loss only control equipment stays energised (UPS). Upper level is informed and stops the PCS, DC switches open, battery contactors open; the container waits in Idle until AUX returns – safe shutdown if the loss continues.',
    checks: ['AUX analyser energy status = lost', 'Inform upper-level EMS & user', 'Upper level stops the PCS', 'Wait in Idle until AUX returns', 'Loss continues → safe shutdown'],
    seq: [io('AUX analyser', 'Energy status (read)'), io('DC switch', 'Open (de-energise)'), bsc('40010', 'Command Request – Open all contactors', '0x0004')] },
  { id: 'FL-03', key: 'estop', title: 'Stop button (dry contact)', trigger: 'auto', icon: 'stop', prio: 'P1', test: 'estop',
    summary: 'Physical stop button on the container: DC switch opens by dry contact (mechanical), external commands are blocked, BSC Emergency, light blinker on; upper level stops the PCS. Further operation needs authorisation and troubleshooting.',
    checks: ['DC switch opened by dry contact – check and log', 'Block external commands', 'Light blinker', 'Upper level closes the PCS – log', 'Authorisation required to continue'],
    seq: [io('DC switch', 'Position info (read) – opened by dry contact'), bsc('40010', 'Command Request – Emergency', '0x0001'), io('Control panel', 'Light blinker')] },
  { id: 'FL-04', key: 'calib', title: 'Calibration', trigger: 'operator', icon: 'calib', prio: 'P2',
    summary: 'Triggered at commissioning, monthly, after ≥ 3 months shutdown, manually, or when cell deviation in a rack reaches 20 mV. Upper area: charge 0.25 CP to avg cell ≥ 3.342 V, idle ≥ 10 min, pack 15–30 °C, then 0.05 CP. Lower area: discharge 0.25 CP to max OCV SOC < 20 %, idle ≥ 60 min, then 0.05 CP.',
    checks: ['Warn the user in week 3 to plan', 'Missed period → fault, no charge / discharge', 'PBMS on', 'Idle ≥ 10 min (upper) / ≥ 60 min (lower)', 'Pack max temperature 15–30 °C', 'Upper: avg cell ≥ 3.342 V · Lower: max OCV SOC < 20 %'],
    seq: [bsc('30271', 'Calibration information'), bsc('40010', 'Command Request'), { dev: 'PCS', proto: 'via upper level', reg: '—', name: 'Charge / discharge 0.25 CP → 0.05 CP', value: '' }, bsc('30138', 'Max cell voltage'), bsc('30139', 'Avg cell voltage'), bsc('30140', 'Min cell voltage'), bsc('30100', 'Max SOC')] },
  { id: 'FL-05', key: 'tms', title: 'Thermal management', trigger: 'auto', icon: 'thermo', prio: 'P1', test: 'rack-ot',
    summary: 'HVAC control on return air temperature and humidity; alarms on room / cell temperature and temperature spread stop charge / discharge and force the HVAC.',
    thresholds: [['Cooling on / off', 'return air ≥ 25 °C / < 23 °C'], ['Heating on / off', 'return air ≤ 17 °C / > 20 °C'], ['Dehumidification on / off', 'humidity ≥ 75 % / < 60 % · stop at 19 °C'],
      ['Overheat alarm', 'room > 29 °C 15 min · max cell > 50 °C 5 min · > 75 °C 45 s → force cooling, no charge / discharge'], ['Overcold alarm', 'room < 10 °C 15 min · min cell < 15 °C 5 min · < 5 °C 45 s → force heating, no charge / discharge'],
      ['Humidity alarm', 'humidity ≥ 85 % → no charge / discharge'], ['Temperature spread', 'rack / pack ΔT ≥ 5 °C warning · ≥ 10 °C overheat alarm, stop']],
    seq: [hv('0x1008', 'Return air temperature'), hv('0x1005', 'Return air humidity'), bsc('30149', 'Max pack temperature'), bsc('30150', 'Avg pack temperature'), bsc('30151', 'Min pack temperature'), bsc('30152–30157', 'Max / min temperature location'), bsc('30264', 'Max ΔT in rack'), bsc('30265', 'Max ΔT in pack'), bsc('30222', 'BPU / pack fan status')] },
  { id: 'FL-07', key: 'door', title: 'Door status', trigger: 'auto', icon: 'units', prio: 'P1', test: 'door',
    summary: 'Battery or panel door opened: warn the user, lights on (off when closed), check PCS / grid / BSC and stop charge / discharge; access, user, position and every action are logged.',
    checks: ['Battery door / panel door switch', 'Lights on in the opened room', 'Stop charge / discharge if running', 'Log access, user, actions with timestamp'],
    seq: [io('Control panel', 'Door switches (read)'), io('Control panel', 'Room lights on / off'), { dev: 'PCS', proto: 'via upper level', reg: '—', name: 'Status (read) · stop charge / discharge', value: '' }, bsc('40010', 'Command Request (as needed)')] },
  { id: 'FL-08', key: 'scf', title: 'DC monitoring · short circuit', trigger: 'auto', icon: 'bolt', prio: 'P1', test: 'scf',
    summary: 'DC meter monitored continuously: voltage > 1500 V or < 1000 V, current > 1680 A or power > 1784 kW opens the DC switch and the battery contactors and stops the PCS. Recurring → short-circuit fault, wait for service.',
    thresholds: [['Voltage', '< 1000 V or > 1500 V'], ['Current', '> 1680 A'], ['Power', '> 1784 kW']],
    seq: [io('DC meter', 'Voltage / current (read)'), io('DC switch', 'Open (de-energise)'), bsc('40010', 'Command Request – Open all contactors', '0x0004'), { dev: 'PCS', proto: 'via upper level', reg: '—', name: 'Stop charge / discharge', value: '' }] },
  { id: 'FL-09', key: 'comm', title: 'Communication loss', trigger: 'auto', icon: 'units', prio: 'P2', test: 'comm',
    summary: 'PPC connection lost → no charge / discharge, wait in Idle, inform and log. A device connection lost → continue everything except charge / discharge. Normal operation resumes when the link returns.',
    checks: ['Heartbeat / response of every device and of the PPC', 'PPC lost → Idle', 'Device lost → no charge / discharge', 'Back to normal when the condition expires'],
    thresholds: [['EMS → BSC heartbeat', '40000 written every 1 s (0…255 cyclic)'], ['BSC side (EMSBSCLOC)', 'no heartbeat change 10 s → charge / discharge limit 0 %, E-LINK DS open after 2 s, all racks MC1 / MC2 open'], ['EMS side (BSCEMSLOC)', 'BSC heartbeat 30035 frozen 20 s → BSC comm fault, PCS stop (delay 10 s, configurable)']],
    seq: [bsc('40000', 'Controller heartbeat (write, 1 s)'), bsc('30035', 'BSC heartbeat (read, 1 s)'), { dev: 'All devices', proto: 'Modbus', reg: '—', name: 'Availability / heartbeat', value: '' }] },
  { id: 'FL-10', key: 'maint', title: 'Service & maintenance', trigger: 'operator', icon: 'earth', prio: 'P2',
    summary: 'Manual maintenance / service, an alarm, or the GDE calendar. Data are saved (SSD + cloud), upper level informed, charge / discharge refused, PCS idle and grid normal checked, then BSC contactors open and DC CB opens – ready for safe shutdown.',
    checks: ['Save history (embedded SSD + cloud)', 'Inform upper level, wait for verification', 'No charge / discharge accepted', 'PCS idle · grid normal', 'Open BSC contactors → open DC CB'],
    seq: [bsc('40010', 'Command Request – Open all contactors', '0x0004'), io('DC switch', 'Open'), bsc('40010', 'Enter / exit manual mode', '0x0006 / 0x0007'), bsc('40011–40012', 'Selected racks in manual mode (bit flags, rack 1–32)'), bsc('40010', 'Close contactors (selected racks)', '0x0005')] },
  { id: 'FL-11', key: 'imd', title: 'Ground resistance (IMD)', trigger: 'auto', icon: 'health', prio: 'P2', test: 'imd',
    summary: 'IMD data monitored and logged continuously. Insulation below the limit or IMD communication loss stops the system until the condition expires; alarm logged for warranty.',
    seq: [{ dev: 'IMD', proto: 'Modbus', reg: '—', name: 'Insulation resistance · alarms (read all, back up)', value: '' }, bsc('40010', 'Command Request – Open all contactors', '0x0004')] },
  { id: 'FL-12', key: 'fss', title: 'Fire suppression', trigger: 'auto', icon: 'stop', prio: 'P1', test: 'fss',
    summary: 'Sigma XT fire panel events (detection, 1st stage, release) – the container is stopped and isolated, HVAC forced to standby to keep the agent concentration. Detailed flow to be completed in the GD-EMS FL-12 document.',
    seq: [io('FSS', 'Fire / 1st stage / release (read)'), hv('0x2103', 'Forced standby', '1'), bsc('40010', 'Command Request – Emergency', '0x0001')] },
];

export const TRIGGER_TXT = { operator: 'Operator', upper: 'Upper level (PMS / PPC)', auto: 'Automatic (EMS monitoring)' };
