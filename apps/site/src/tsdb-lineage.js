/**
 * TimescaleDB lineage of a screen value – used by the hover card (regsrc.tipHtml).
 *
 * Backend chain (monorepo-bun-starter, read only):
 *   device (Modbus) ─poll→ device-service ─BullMQ→ data-service ─write policy→ TimescaleDB
 *   ─→ web-service API ─→ PMS screen
 *
 *   • one hypertable per device: device_<deviceId, non-alphanumerics → _>  (lower case)
 *     columns: name · value · unit · description · quality · tags (JSONB) · timestamp
 *   • row "name" = telemetry name in the device config (not the register address)
 *   • tags: service tags (field_id) → config tags (canonical, rack_id, aggregation) → device_id
 *   • write policy: deadband + maxStaleMs when the telemetry entry has them, otherwise every poll is written
 *   • storage: chunk 6 h · compressed after 1 day (segment by name) · retention 90 days
 *   • continuous aggregates <table>_5s / _1m / _15m / _1h – trend reads pick by range:
 *       ≤ 5 min raw · ≤ 1 h _5s · ≤ 1 day _1m · ≤ 7 days _15m · longer _1h
 *   • container-tier devices (BSC, HVAC, IMD, DC switch, FSS, I/O) are stored in the container's own
 *     database; the site reads their latest values through the hub snapshot (HubTtlCache) – the rows are
 *     not copied to the site (SITE K1). PCS and MV switchgear are site-tier devices in the site database.
 */
import { CONTAINER_CONFIGS } from './ems-device-configs.js';
import { PCS_TEL, PCS_BITS, PCS_CFG, MV_CFG } from './site-device-configs.js';

export const STORAGE = { chunk: '6 h', compress: '1 day (segment by name)', retention: '7 days', aggs: ['_1m', '_15m', '_1h', '_1d', '_1w', '_1mo', '_1y'] };
export const VIEW_RULE = '≤ 1 d _1m · ≤ 7 d _15m · ≤ 30 d _1h · ≤ 90 d _1d · ≤ 1 y _1w · > 1 y _1mo (kısa aralık raw)';
const FIELD_TAG = 'field_id';
const table = id => 'device_' + id.toLowerCase().replace(/[^a-z0-9]/g, '_');
const AUX_CFG = { IMD: 'imd-1', DCSW: 'cb-1', CPIO: 'control-panel-io-1', DCM: 'dc-output-1', FSS: 'fss-1' };
const T = { IR: 'input', HR: 'holding', DI: 'discrete input', CO: 'coil' };

function cfgRow(cfgKey, addr) {
  const c = CONTAINER_CONFIGS[cfgKey]; const tel = c?.tel ?? CONTAINER_CONFIGS['bsc-1'].tel;
  return tel.find(r => r[1] === addr);
}

/** Backend device id + tier for a PMS device label (PCS-1A, BSC-2B, HVAC-1.3, IMD-1 …). */
export function backendDevice(s) {
  const dev = String(s.dev ?? '');
  let m;
  if ((m = dev.match(/^PCS-(\d+)([AB])/))) {
    const id = `PCS-${2 * (+m[1] - 1) + (m[2] === 'A' ? 1 : 2)}`;
    return { id, tier: 'site', db: 'site', cfg: PCS_CFG.file.replace('pcs-1', id.toLowerCase()), poll: PCS_CFG.poll };
  }
  if ((m = dev.match(/^BSC-(\d+)([AB])/))) {
    const k = m[2] === 'A' ? 'bsc-1' : 'bsc-2';
    return { id: CONTAINER_CONFIGS[k].id, tier: 'container', db: `container-${m[1]}`, cfg: `${k}.json`, cfgKey: k, poll: CONTAINER_CONFIGS[k].poll };
  }
  if ((m = dev.match(/^HVAC-(\d+)\.(\d+)/))) return { id: `HVAC-${m[2]}`, tier: 'container', db: `container-${m[1]}`, cfg: 'hvac-1.json (template, one entry per unit)', cfgKey: 'hvac-1', poll: CONTAINER_CONFIGS['hvac-1'].poll };
  if (/^.+-AUX$/.test(dev)) return { id: dev, tier: 'site', db: 'site', cfg: `${dev.toLowerCase()}.json`, poll: 1000 };   // station AUX panel PM5340 (H02)
  if ((m = dev.match(/^PM5340-(\d+)/))) return { id: 'PM5340-1', tier: 'container', db: `container-${m[1]}`, cfg: 'pm5340-1.json', poll: 1000 };
  if (s.fam && AUX_CFG[s.fam]) { const k = AUX_CFG[s.fam]; return { id: CONTAINER_CONFIGS[k].id, tier: 'container', db: 'container-1', cfg: `${k}.json`, cfgKey: k, poll: CONTAINER_CONFIGS[k].poll }; }
  if (/^MV|^H0\d|RMU|DEMO-MV/.test(dev)) return { id: 'DEMO-MV-1', tier: 'site', db: 'site', cfg: MV_CFG.file, poll: MV_CFG.poll };
  return null;
}

/** Telemetry row(s) the backend writes for this register. */
function telemetry(s, d) {
  if (s.kind !== 'reg' || s.adec == null || !d) return null;
  if (s.fam === 'AUXM') return { names: [s.name], table: 'holding', scale: s.scale, unit: s.unit };
  if (s.fam === 'PCS') {
    const t = PCS_TEL[s.adec];
    if (t) return { names: [t[0]], canonical: t[1] || null, deadband: t[2] || null, stale: t[3] || null, table: { H: 'holding', I: 'input', C: 'coil', D: 'discrete input' }[t[4]] };
    const b = PCS_BITS[s.adec];
    if (b) return { names: b.map(x => `b${x[0]} ${x[1]}`), bits: true, canonical: b.filter(x => x[2]).map(x => x[2]).join(', ') || null };
    return null;
  }
  if (d.cfgKey === 'bsc-1' || d.cfgKey === 'bsc-2') {
    let r = cfgRow('bsc-1', s.adec);
    if (!r && s.rack) { const r1 = cfgRow('bsc-1', 30170 + s.rack.offset); if (r1) r = [r1[0].replace(/R1$/, 'R' + s.rack.pos), s.adec, r1[2], r1[3], r1[4], r1[5], r1[6].replace(/Rack 1/, 'Rack ' + s.rack.pos), r1[7], s.rack.pos]; }
    return r ? { names: [r[0]], rackId: r[8] || null, table: T[r[2]], scale: r[4], unit: r[5] } : null;
  }
  if (d.cfgKey) { const r = cfgRow(d.cfgKey, s.adec); return r ? { names: [r[0]], table: T[r[2]], scale: r[4], unit: r[5] } : null; }
  return null;
}

/** Lineage of one stored row of a known backend device ({ id, tier, db, poll }) – the row name is the telemetry name. */
export const rowLineage = (dev, name) => ({ dev, table: table(dev.id), name });

/** Full lineage object for a source (null for simulation-only values). */
export function lineage(s) {
  if (!s || s.kind === 'model' || s.kind === 'nomap') return null;
  if (s.kind === 'calc') {
    const ins = (s.parts ?? []).filter(p => p.kind === 'reg').map(p => { const d = backendDevice(p); const t = telemetry(p, d); return d ? { dev: d.id, table: table(d.id), name: t?.names[0] ?? p.name, db: d.db } : null; }).filter(Boolean);
    return { calc: true, inputs: ins };
  }
  const d = backendDevice(s); if (!d) return null;
  const t = telemetry(s, d), tb = table(d.id), name = t?.names?.[0]?.replace(/^b\d+ /, '') ?? null;
  const tags = [`${FIELD_TAG}`, t?.canonical ? `canonical: ${t.canonical}` : null, t?.rackId ? `rack_id: ${t.rackId}` : null, `device_id: ${d.id}`].filter(Boolean);
  const write = t?.deadband || t?.stale ? `deadband ${t.deadband ?? '—'}${t.stale ? ` · forced write every ${t.stale / 1000} s (maxStaleMs)` : ''}` : `every poll (${d.poll / 1000} s)`;
  const latest = d.tier === 'site' ? `GET /api/devices/${d.id}/latest` : `hub snapshot of ${d.db} · GET /api/fields/:fieldId/containers`;
  const trend = d.tier === 'site' ? `GET /api/unified/telemetry/history?deviceIds=${d.id}&from&to` : `GET /api/fields/:fieldId/telemetry/history (via hub → ${d.db})`;
  const sql = name ? `SELECT timestamp, value, quality\n  FROM ${tb}\n WHERE name = '${name.replace(/'/g, "''")}'\n ORDER BY timestamp DESC LIMIT 1;` : null;
  return { dev: d, tel: t, table: tb, name, tags, write, latest, trend, sql };
}
