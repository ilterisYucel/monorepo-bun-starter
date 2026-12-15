/**
 * Registers per equipment for the devices that have no hand-written map – taken 1:1 from the device configs the
 * Device Service polls, so the list on the screen is always the list that is really read and stored.
 *
 * Entry: { id, code, name (= TimescaleDB row name), addr, type, unit, scale, prio (= group in the selector), note }
 * `code` is unique inside one equipment: plain address, "DI 3" / "CO 3" for bit tables ("HR 0" / "IR 0" when both register tables use the address), "250 kW" when one address is stored twice.
 */
import PE_BCI from '../../../../configs/pe-bci-pcs.json';
import { MV_CFG } from '../site-device-configs.js';
import { CONTAINER_CONFIGS } from '../ems-device-configs.js';
import { AUX_REGISTERS } from './aux-devices.js';

const slug = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
const unitOf = u => (u && u !== '-' ? u : undefined);

/** Functional group of a PE BCI telemetry (order = order in the selector). */
const PE_GROUPS = [
  ['BESS 1 (DC input 1)', /^BESS 1 /], ['BESS 2 (DC input 2)', /^BESS 2 /],
  ['Busbar 1 (DC input 1)', /Busbar 1\b/], ['Busbar 2 (DC input 2)', /Busbar 2\b/],
  ['AC side (grid)', /^Grid /], ['Power modules', /^Modules? /],
  ['Inverter status', /^(Inverter (Status|Fault|Warning|Idle|Comms Failed)|Start Condition|Emergency Stop|Admission Temperature)/],
  ['Availability and limits', /^(P Available|E Available|Max (Dis)?[Cc]harging|[PS] Power Limit|(Charge|Discharge) Current Safety|Station SoC)/],
  ['BCI control', /./],
];
const PE_ORDER = ['AC side (grid)', 'Inverter status', 'BCI control', 'Availability and limits', 'Busbar 1 (DC input 1)', 'Busbar 2 (DC input 2)', 'BESS 1 (DC input 1)', 'BESS 2 (DC input 2)', 'Power modules'];

/** Query – BCI telemetry rows → registers; a row that repeats an address with the same unit is an alias and is left out. */
export function peRegisters(telemetry) {
  const seen = new Map();
  const regs = [];
  for (const t of telemetry) {
    const units = seen.get(t.registerAddress) ?? [];
    if (units.includes(t.unit)) continue;
    seen.set(t.registerAddress, [...units, t.unit]);
    regs.push({
      id: `pe.${slug(t.name)}`, code: units.length ? `${t.registerAddress} ${t.unit}` : String(t.registerAddress), name: t.name, addr: t.registerAddress,
      type: t.registerDataType.toLowerCase(), unit: unitOf(t.unit), scale: t.scale === 1 ? undefined : t.scale, prio: PE_GROUPS.find(([, re]) => re.test(t.name))[0], note: t.description,
    });
  }
  return regs.sort((a, b) => PE_ORDER.indexOf(a.prio) - PE_ORDER.indexOf(b.prio) || a.addr - b.addr);
}
export const PE_BCI_REGISTERS = peRegisters(PE_BCI.telemetry);

/** Container config row: [name, address, table, data type, scale, unit, description …] – coils that only trigger a command are left out. */
const fromConfig = (fam, key) => CONTAINER_CONFIGS[key].tel.filter(r => r[2] !== 'CO').map(([name, addr, table, type, scale, unit, note], i, all) => ({
  id: `${fam}.${slug(name)}`, code: table === 'DI' || all.some(r => r[1] === addr && r[2] !== table && r[2] !== 'DI') ? `${table} ${addr}` : String(addr), name, addr, type: type.toLowerCase(), unit: unitOf(unit), scale: scale === 1 ? undefined : scale, prio: { DI: 'Discrete inputs', IR: 'Input registers', HR: 'Holding registers' }[table], note,
}));
const fromAux = fam => AUX_REGISTERS.filter(r => r.fam === fam && !(fam === 'DCSW' && r.fc === 1)).map(r => ({ ...r, code: r.fc === 2 ? `DI ${r.addr}` : r.fc === 1 ? `CO ${r.addr}` : String(r.addr), prio: r.fc === 2 ? 'Discrete inputs' : r.fc === 1 ? 'Coils' : 'Registers' }));

const site = id => ({ id, tier: 'site', db: 'site', poll: 1000 });
const cont = (id, n) => ({ id, tier: 'container', db: `container-${n}`, poll: 1000 });

/**
 * label    text in the equipment selector      cols   devices of one row ('' = one device per row)
 * name     (n, x) → label of the device        dev    (n, x) → backend device the rows are read from
 * single   one device for the whole station (no row per container)
 */
export const EQUIPMENT = {
  pe: { label: 'PCS · PE PCSK 4390 + BCI', cols: [''], first: 'pe.grid_active_power', name: n => `PCS-${2 * n - 1}`, dev: n => site(`PCS-${2 * n - 1}`), regs: PE_BCI_REGISTERS },
  mv: { label: 'MV switchgear', cols: [''], single: true, first: 'mv.bus_voltage', name: (n, x, mvId) => mvId, dev: (n, x, mvId) => site(mvId),
    regs: MV_CFG.tel.filter(r => r[2] !== 'COIL').map(([name, addr]) => ({ id: `mv.${slug(name)}`, code: String(addr), name, addr, unit: { 'Bus Voltage': 'kV', Frequency: 'Hz' }[name], prio: /Breaker/.test(name) ? 'Breakers' : /Earth/.test(name) ? 'Earthing switches' : 'Measurements' })) },
  auxst: { label: 'Station AUX analyzer · PM5340 (H02)', cols: [''], single: true, first: 'auxm.active_power_total', name: (n, x, mvId) => `${mvId}-AUX`, dev: (n, x, mvId) => site(`${mvId}-AUX`), regs: fromAux('AUXM') },
  auxm: { label: 'Container AUX analyzer · PM5340', cols: [''], first: 'auxm.active_power_total', name: n => `PM5340-${n}`, dev: n => cont('PM5340-1', n), regs: fromAux('AUXM') },
  dcm: { label: 'DC energy meter', cols: [''], first: 'dcm.dc_power', name: n => `DCM-${n}`, dev: n => cont('DC-METER-1', n), regs: fromAux('DCM') },
  imd: { label: 'Insulation monitor · Bender', cols: [''], first: 'imd.insulation_resistance', name: n => `IMD-${n}`, dev: n => cont('IMD-1', n), regs: fromConfig('imd', 'imd-1') },
  dcsw: { label: 'DC switch', cols: ['A', 'B'], first: 'dcsw.is_closed', name: (n, x) => `CB-${n}${x}`, dev: (n, x) => cont(x === 'A' ? 'CB-1' : 'CB-2', n), regs: fromAux('DCSW') },
  fss: { label: 'Fire suppression panel', cols: [''], first: 'fss.panel_status', name: n => `FSS-${n}`, dev: n => cont('FSS-1', n), regs: fromConfig('fss', 'fss-1') },
  dco: { label: 'DC output (48 V)', cols: ['1', '2'], first: 'dco.actual_voltage', name: (n, x) => `DC-${n}.${x}`, dev: (n, x) => cont(`DC-${x}`, n), regs: fromConfig('dco', 'dc-output-1') },
  cpio: { label: 'Control panel I/O', cols: [''], first: 'cpio.system_ok', name: n => `CP-IO-${n}`, dev: n => cont('CONTROL-PANEL-IO-1', n), regs: fromAux('CPIO') },
};
