/**
 * Project registry (portfolio) + plant structure.
 *
 *   Project = 1…n BESS MV stations (each a copy of the 9-container block in topology.js, groups renumbered 1–9, 10–18 …)
 *           + optional main source (solar / wind / hydro) in its own MV station(s)
 *           + a collector where they meet: Metal Clad switchgear if the installed power is above 50 MW, otherwise an MV station.
 *   A standalone BESS with one station has no collector: the BESS MV station is the connection point (as GD-1).
 *
 * In the console SITE_TOPOLOGY is the *active station view*: activateTopology(stationTopo) copies the selected station into it,
 * so every screen written for one station keeps working on the station the operator selected.
 */
import { SITE_TOPOLOGY } from './topology.js';

const BASE = JSON.parse(JSON.stringify(SITE_TOPOLOGY));        // pristine template (SITE_TOPOLOGY is mutated by activateTopology)
const GROUPS_PER_STATION = BASE.feeders.A.units.length + BASE.feeders.B.units.length;
export const STATION_PCS_MW = GROUPS_PER_STATION * BASE.unit.banks.length * BASE.unit.pcsMaxMW;   // 9 × 2 × 1.725 = 31.05 MW
export const COLLECTOR_LIMIT_MW = 50;                                                          // > 50 MW → Metal Clad, else MV station

export const SOURCE_TYPES = {
  none: { label: 'Standalone battery', short: 'Standalone', unit: '', capUnit: 'MW' },
  solar: { label: 'Solar PV', short: 'Solar', unit: 'PV inverter', capUnit: 'MWp', unitMWp: 4.3, dcac: 1.19, perStation: 7, prefix: 'INV' },
  wind: { label: 'Wind', short: 'Wind', unit: 'Wind turbine', capUnit: 'MW', unitMW: 4.2, perStation: 6, prefix: 'WTG' },
  hydro: { label: 'Hydro (run-of-river)', short: 'Hydro', unit: 'Turbine-generator', capUnit: 'MW', unitMW: 12, perStation: 4, prefix: 'HG' },
};

/** Units, unit rating and MV stations for a source of `type` and capacity `cap` (MWp for solar, MW otherwise). */
export function sourceLayout(type, cap) {
  const T = SOURCE_TYPES[type];
  if (!T || type === 'none' || !(cap > 0)) return { type: 'none', cap: 0, units: 0, unitMVA: 0, acMW: 0, stations: [] };
  let units, unitMVA, unitCap;
  if (type === 'solar') { units = Math.max(1, Math.round(cap / T.unitMWp)); unitCap = cap / units; unitMVA = Math.round(unitCap / T.dcac * 10) / 10; }
  else { units = Math.max(1, Math.ceil(cap / T.unitMW - 0.01)); unitCap = cap / units; unitMVA = Math.round(unitCap * 1.05 * 10) / 10; }
  const nSt = Math.ceil(units / T.perStation), per = Math.ceil(units / nSt);
  const stations = Array.from({ length: nSt }, (_, k) => {
    const ids = []; for (let i = k * per; i < Math.min(units, (k + 1) * per); i++) ids.push(i);
    return { key: `src${k + 1}`, name: `${type === 'solar' ? 'PV' : type === 'wind' ? 'WIND' : 'HYDRO'} MV STATION #${k + 1}`, units: ids };
  });
  const acMW = type === 'solar' ? units * unitMVA : cap;
  return { type, cap, units, unitCap, unitMVA, acMW, stations, label: T.label, unitName: T.unit, prefix: T.prefix, capUnit: T.capUnit };
}

export const PROJECTS = [
  {
    id: 'GDE-202030', name: 'GD-1', location: 'Polatlı, Ankara', city: 'Polatlı, Ankara', lat: 39.58, lon: 32.15, connMW: 30, kV: 34.5,
    live: { connMW: 14, groups: 4 },                     // installed site: licence 14 MWe · 4 containers (the 30 MWe / 9-container values are the demo station)
    source: { type: 'none', cap: 0 },
    bess: [{ scenario: 'ndges', seed: 20302 }],
    control: { mode: 'manual', peakMW: 20, disMaxMW: 20, reserveSoc: 10 },
  },
  {
    id: 'GDE-202050', name: 'GD-2', location: 'Antalya', city: 'Antalya', lat: 37.03, lon: 30.60, connMW: 50, kV: 34.5,
    source: { type: 'solar', cap: 60 },                 // 60 MWp · 14 central inverter blocks · 2 PV MV stations (7 + 7)
    bess: [{ scenario: 'unsal1', seed: 50511 }, { scenario: 'unsal2', seed: 50512 }],
    control: { mode: 'peak', peakMW: 30, disMaxMW: 25, reserveSoc: 10 },
    preroll: { t0: 10 * 3600, soc0: 14 },
  },
];

/** Installed power and collector type of a project (re-evaluated when the source assignment changes). */
export function plantLayout(P) {
  const src = sourceLayout(P.source.type, P.source.cap);
  const bessMW = P.bess.length * STATION_PCS_MW, installedMW = bessMW + src.acMW;
  const needs = src.type !== 'none' || P.bess.length > 1;
  const collector = needs ? (installedMW > COLLECTOR_LIMIT_MW ? 'Metal Clad' : 'MV station') : null;
  // collector cells: incomer (to grid), metering, aux, one feeder per station
  const feeders = needs ? [...P.bess.map((b, k) => ({ key: `bess${k + 1}`, kind: 'bess', name: `BESS MV STATION #${k + 1}` })), ...src.stations.map(s => ({ key: s.key, kind: 'src', name: s.name }))] : [];
  const cells = needs ? [{ id: 'Q01', label: 'Incomer · POI', kind: 'cb', role: 'incomer' }, { id: 'Q02', label: 'Metering', kind: 'vt', role: 'measurement' }, { id: 'Q03', label: 'Aux TR', kind: 'lbs', role: 'aux' },
    ...feeders.map((f, i) => ({ id: `Q${String(i + 4).padStart(2, '0')}`, label: f.name, kind: 'cb', role: 'feeder', target: f.key, fkind: f.kind }))] : [];
  return { src, bessMW, installedMW, collector, cells, groupsPerStation: GROUPS_PER_STATION, energyMWh: P.bess.length * BASE.energyMWh };
}

/** Topology of BESS MV station k of project P (groups renumbered: station 1 → 1–9, station 2 → 10–18 …). */
export function stationTopo(P, k) {
  const t = JSON.parse(JSON.stringify(BASE)), off = k * GROUPS_PER_STATION, lay = plantLayout(P);
  Object.assign(t, { id: P.id, name: P.name, location: P.location, projectId: P.id, stationIndex: k, stationKey: `bess${k + 1}`, scenario: P.bess[k].scenario, seed: P.bess[k].seed });
  for (const fd of Object.values(t.feeders)) fd.units = fd.units.map(n => n + off);
  if (lay.collector) {
    const cell = lay.cells.find(c => c.target === `bess${k + 1}`);
    t.station.name = `BESS MV STATION #${k + 1}`;
    t.station.poiLabel = `TO ${lay.collector.toUpperCase()} ${cell?.id ?? ''}`.trim();
    t.collector = lay.collector;
  }
  return t;
}

/** Layout of the live plant: installed BESS power and energy from the real station topologies (units × PCS rating, units × container energy). */
export function liveLayout(P, topos) {
  const lay = plantLayout(P), n = topos.map(t => (t.units ?? Object.values(t.feeders).flatMap(fd => fd.units)).length);
  const bessMW = topos.reduce((a, t, k) => a + n[k] * t.unit.pcsPerUnit * t.unit.pcsMaxMW, 0);
  return { ...lay, bessMW, installedMW: bessMW + lay.src.acMW, groupsPerStation: n[0] ?? 0, energyMWh: topos.reduce((a, t, k) => a + n[k] * t.unit.containerMWh, 0) };
}

/** Copy a station topology into the shared active view (SITE_TOPOLOGY). */
export function activateTopology(t) {
  const unit = SITE_TOPOLOGY.unit, next = { ...t.unit };         // the views hold a reference to `unit`: keep the object, replace its content
  for (const k of Object.keys(SITE_TOPOLOGY)) delete SITE_TOPOLOGY[k];
  Object.assign(SITE_TOPOLOGY, t);
  if (unit) {
    for (const k of Object.keys(unit)) delete unit[k];
    SITE_TOPOLOGY.unit = Object.assign(unit, next);
  }
  return SITE_TOPOLOGY;
}
