/**
 * Register-source view (top bar "Values | Tooltip | Inline").
 *
 *   rv(valueHtml, src)  → value span; in Tooltip / Inline mode hovering it shows the full source card (tipHtml)
 *   key(src)            → registry key for SVG texts (data-rsk) – same hover card
 *
 * Source builders:
 *   bsc(unit, bank, idOrMappingKey)   Flex BSC input register (mapping keys follow Admin › Data mapping)
 *   rack(unit, bank, rackNo, id)      Flex BSC rack block 30170 + 150·(rack−1) + offset
 *   pcs(unit, bank, idOrMappingKey)   Wattox MPCS holding register
 *   hvac(unit, idx, id) / raw(...)    Envicool MC90 via the container RS485 → Modbus TCP gateway
 *   calc(text, parts)                 PMS calculation from registers
 *   nomap(device, what)               device known, register map not supplied
 *   model(text)                       simulation / configuration only
 */
import { BSC_REGISTERS, BSC_RACK_REGISTERS, rackAddr, BSC_DEVICE } from './registers/lges-flex-bsc-jf1.js';
import { PCS_REGISTERS, hex, PCS_DEVICE } from './registers/wattox-mpcs.js';
import { HVAC_REGISTERS, HVAC_ALARMS, HVAC_DEVICE } from './registers/hvac-mc90.js';
import { DEFAULT_MAPPING } from './registers/default-mapping.js';
import { AUX_DEVICES, AUX_REGISTERS } from './registers/aux-devices.js';
import { lineage, STORAGE, VIEW_RULE } from './tsdb-lineage.js';
import { withCatalog, vendorDoc } from './registers/catalog.js';

// code (poll) registers + every other register of the vendor document (registers/catalog.js)
const ix = list => Object.fromEntries(list.map(r => [r.id, r]));
const B = ix(withCatalog('bsc', BSC_REGISTERS));
const R = ix(withCatalog('rack', BSC_RACK_REGISTERS));
const P = ix(withCatalog('pcs', PCS_REGISTERS));
const HL = withCatalog('hvac', HVAC_REGISTERS.concat(HVAC_ALARMS)), H = ix(HL);
const X = ix(AUX_REGISTERS.filter(r => r.fam !== 'DCM').concat(withCatalog('dcm', AUX_REGISTERS.filter(r => r.fam === 'DCM')).map(r => ({ fam: 'DCM', ...r }))));
const H_BY_ADDR = Object.fromEntries(HL.filter(r => r.addr != null).map(r => [hex(r.addr).toLowerCase(), r]));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** ctx.devices: Admin › Devices list (IP per device) · ctx.mapping: Admin › Data mapping (screen key → register id). */
export const ctx = { devices: [], mapping: {}, sys: 'PMS' };   // sys: console the card is shown in (PMS · EMS)
const devOf = id => ctx.devices.find(d => d.id === id);
const mapKeyOf = (idOrKey, regId) => DEFAULT_MAPPING.find(m => m.key === idOrKey || (ctx.mapping[m.key] ?? m.register) === regId);
const pick = (table, idOrKey) => table[ctx.mapping[idOrKey]] ?? table[idOrKey];

const POLL = { 'vendor map': 'not polled – vendor map only (add to the poll plan to store it)', 'vendor setting': 'not polled – vendor setting, read / written on demand', essential: '1 s', summary: '1 s', rack: '1 s (rack block +50…+103)', nameplate: 'once on connect', counter: '60 s', setting: '60 s', alarm: '2 s', command: 'write on demand' };
const words = t => (/32/.test(t ?? '') ? 2 : /128/.test(t ?? '') ? 8 : 1);
const META = {
  BSC: { model: `${BSC_DEVICE.vendor} ${BSC_DEVICE.model}`, proto: BSC_DEVICE.protocol, defPort: BSC_DEVICE.port, defUnit: BSC_DEVICE.unitId, doc: BSC_DEVICE.doc, order: '32-bit: high word first · absolute PDU address (Configurator "Std.")' },
  PCS: { model: `PCS 1725 kVA · reference map ${PCS_DEVICE.vendor} ${PCS_DEVICE.model} · Power Electronics map pending`, proto: PCS_DEVICE.protocol, defPort: PCS_DEVICE.port, defUnit: PCS_DEVICE.unitId, doc: PCS_DEVICE.doc, order: '' },
  HVAC: { model: `Envicool ${HVAC_DEVICE.model}`, proto: `${HVAC_DEVICE.protocol} ${HVAC_DEVICE.baud} ${HVAC_DEVICE.frame} → Modbus TCP gateway`, defPort: 502, doc: HVAC_DEVICE.doc, order: '' },
  ...Object.fromEntries(Object.entries(AUX_DEVICES).map(([k, d]) => [k, { model: `${d.vendor} ${d.model}`, proto: d.protocol, defPort: d.port, defUnit: d.unitId, doc: d.doc, order: '32-bit: high word first', role: d.role }])),
};
function reg(kind, devId, r, extra = {}) {
  const d = devOf(devId.split(' ')[0]), fam = extra.fam ?? (devId.startsWith('BSC') ? 'BSC' : devId.startsWith('PCS') ? 'PCS' : 'HVAC'), M = META[fam];
  const a = extra.adec ?? r.addr;
  const out = { kind: 'reg', fam, dev: devId, ip: d?.ip, port: d?.port ?? M.defPort, unitId: d?.unitId ?? M.defUnit, model: M.model, proto: M.proto, doc: M.doc, order: M.order,
    adec: typeof a === 'number' ? a : null, ahex: typeof a === 'number' ? hex(a) : null, addr: extra.addr ?? (fam === 'PCS' || fam === 'HVAC' ? hex(a) : String(a)),
    fc: extra.fc ?? r.fc ?? (fam === 'BSC' ? 4 : r.access ? 6 : 3), name: r.name, param: r.param, type: r.type, scale: r.scale, unit: r.unit, enum: r.enum, bits: r.bits,
    diags: r.diags?.map(x => `${x.name}: b${x.bits[0]}–b${x.bits.at(-1)}`), note: r.note, prio: extra.prio ?? r.prio, words: words(r.type), id: r.id, offset: r.offset, rack: extra.rack,
    map: extra.map, vdoc: r.vdoc, vfam: extra.vfam ?? ({ BSC: r.offset != null ? 'rack' : 'bsc', PCS: 'pcs', HVAC: 'hvac', DCM: 'dcm' })[fam], values: r.values, isDoc: r.doc, ...extra.more };
  if (out.vdoc?.words > 1) out.words = out.vdoc.words;
  return out;
}
export function bsc(n, bank, id) {
  const r = pick(B, id) ?? pick(R, id); if (!r) return model(id);
  const map = mapKeyOf(id, r.id);
  if (r.offset != null) return reg('reg', `BSC-${n}${bank}`, r, { addr: `${rackAddr(1, r.offset)} + 150·(rack−1)`, adec: rackAddr(1, r.offset), fc: 4, prio: 'rack', map });
  return reg('reg', `BSC-${n}${bank}`, r, { map });
}
export function rack(n, bank, rackNo, id) {
  const r = pick(R, id); if (!r) return model(id);
  const N = ((rackNo - 1) % 8) + 1;   // rack position on its BSC (1–8)
  return reg('reg', `BSC-${n}${bank}`, r, { adec: rackAddr(N, r.offset), fc: 4, prio: 'rack', rack: { no: rackNo, pos: N, base: rackAddr(N, 0), offset: r.offset }, map: mapKeyOf(id, r.id) });
}
export function pcs(n, bank, id) {
  const r = pick(P, id); if (!r) return model(id);
  return reg('reg', `PCS-${n}${bank}`, r, { map: mapKeyOf(id, r.id) });
}
export function hvac(n, idx, id) {
  const r = pick(H, id); if (!r) return model(id);
  return reg('reg', `HVAC-${n}.${idx + 1}`, r, { map: mapKeyOf(id, r.id), more: { slave: idx + 1 } });
}
/** Auxiliary container device (IMD, AUX analyzer, DC meter, DC switch, control-panel I/O) – backend config telemetry. */
export function aux(fam, devId, id) {
  const r = X[id]; if (!r) return model(id);
  return reg('reg', devId, r, { fam, more: { role: /-AUX$/.test(devId) ? 'Station AUX panel incomer – 400 V side of the H02 AUX transformer' : META[fam]?.role } });
}
/** Station AUX analyzer (PM5340 on the LV panel behind H02); `devId` comes from the field topology. */
export const stationAux = (devId, id) => (devId ? aux('AUXM', devId, `auxm.${id}`) : nomap('AUX panel energy analyzer', 'no analyzer in the field topology'));
/** Register given by address (HVAC cards use the MC90 address). */
export const raw = (devId, addr, name, fc = 3) => {
  const r = devId.startsWith('HVAC') ? H_BY_ADDR[String(addr).toLowerCase()] : null;
  if (r) return reg('reg', devId, r, { map: mapKeyOf(r.id, r.id), more: { slave: +devId.split('.')[1] } });
  return { kind: 'reg', fam: '', dev: devId, addr, fc, name };
};
export const calc = (text, parts = []) => ({ kind: 'calc', dev: ctx.sys, name: text, parts });
export const nomap = (device, what) => ({ kind: 'nomap', dev: device, name: what });
export const model = text => ({ kind: 'model', dev: 'simulation', name: text });

/** One-line text of a source (title attribute, exports). */
export function srcText(s) {
  if (!s) return '';
  if (s.kind === 'reg') return `${s.dev}${s.ip ? ' (' + s.ip + ')' : ''} · ${s.addr} · FC${s.fc} · ${s.name}`;
  if (s.kind === 'calc') return `${ctx.sys} calc · ${s.name}${s.parts?.length ? ' ← ' + s.parts.map(p => p.kind === 'reg' ? `${p.dev} ${p.addr}` : p.name).join(', ') : ''}`;
  if (s.kind === 'nomap') return `${s.dev} · register map not supplied · ${s.name}`;
  return `simulation only · ${s.name}`;
}

/* ── registry: sources are referenced by key from the markup (data-rsk) ── */
const REG = new Map(), BYID = new Map();
export function key(s) {
  if (!s) return '';
  const k = `${s.kind}|${s.dev}|${s.addr ?? ''}|${s.name}|${(s.parts ?? []).map(p => p.dev + p.addr + p.name).join(',')}`;
  let id = REG.get(k)?.id; if (!id) { id = 's' + REG.size.toString(36); REG.set(k, { id, s }); BYID.set(id, s); }
  return id;
}
export const byKey = id => BYID.get(id);

/** HTML value with its source: inline chip (Inline mode) + hover card (Tooltip / Inline mode). */
export function rv(html, s) {
  if (!s) return html;
  const body = s.kind === 'reg' ? `<b>${esc(s.addr)}</b><i>${esc(s.dev)}${s.ip ? ` <small>${esc(s.ip)}</small>` : ''}</i><em>${esc(s.name)}</em>`
    : s.kind === 'calc' ? `<b>calc</b><em>${esc(s.name)}</em>${s.parts?.length ? `<i>${esc(s.parts.map(p => p.kind === 'reg' ? `${p.dev} ${p.addr}` : p.name).join(' · '))}</i>` : ''}`
    : s.kind === 'nomap' ? `<b>no map</b><i>${esc(s.dev)}</i><em>${esc(s.name)}</em>` : `<b>sim</b><em>${esc(s.name)}</em>`;
  return `<span class="rv k-${s.kind}" data-rsk="${key(s)}"><span class="rvv">${html}</span><span class="rvs">${body}</span></span>`;
}
export const svgSrc = s => (s ? ` data-rsk="${key(s)}"` : '');

/* ── hover card ── */
const KIND = { reg: 'Modbus register', get calc() { return `${ctx.sys} calculation`; }, nomap: 'Register map not supplied', model: 'Simulation / configuration' };
const row = (k, v) => (v == null || v === '' ? '' : `<tr><th>${k}</th><td>${v}</td></tr>`);
const num = t => { const m = String(t ?? '').replace(/−/g, '-').replace(/,/g, '').match(/-?\d+(\.\d+)?/); return m ? +m[0] : null; };
function enumList(o, cur) {
  const e = Object.entries(o); if (!e.length) return '';
  return `<ul class="rt-enum">${e.slice(0, 24).map(([k, v]) => `<li class="${cur && String(v).toLowerCase() === String(cur).trim().toLowerCase() ? 'on' : ''}"><code>${/^\d+$/.test(k) ? (+k > 15 ? '0x' + (+k).toString(16).toUpperCase() : k) : esc(k)}</code> ${esc(v)}</li>`).join('')}${e.length > 24 ? `<li>… ${e.length - 24} more</li>` : ''}</ul>`;
}
function regRows(s, shown) {
  const sh = String(shown ?? ''), u = String(s.unit ?? '');
  // display unit → register unit (MW shown, kW in the register …)
  const k = /\bMW\b/.test(sh) && u === 'kW' ? 1000 : /\bMWh\b/.test(sh) && u === 'kWh' ? 1000 : /\bkW\b/.test(sh) && u === 'W' ? 1000 : /\bMVA\b/.test(sh) && /kVA/.test(u) ? 1000 : 1;
  const n0 = num(sh), n = n0 == null ? null : n0 * k, rawv = n != null && s.scale ? Math.round(n / s.scale) : n != null && !s.enum && !s.bits ? Math.round(n) : null;
  return row('Device', `<b>${esc(s.dev)}</b>${s.slave ? ` · RS485 slave ${s.slave}` : ''}`) + row('Model', esc(s.model)) +
    row('Connection', `${esc(s.proto ?? '')}${s.ip ? ` · <code>${esc(s.ip)}:${s.port ?? 502}</code>` : ` · IP from site config · port ${s.port ?? 502}`}${s.unitId ? ` · ${s.fam === 'HVAC' ? 'RS485 slave' : 'unit ID'} ${s.unitId}` : ''}`) +
    row('Address', `<code>${esc(s.addr)}</code>${s.adec != null && s.fam !== 'PCS' && s.fam !== 'HVAC' ? ` · hex <code>${hex(s.adec)}</code>` : s.adec != null ? ` · dec <code>${s.adec}</code>` : ''}${s.words > 1 ? ` · ${s.words} registers` : ''}`) +
    (s.rack ? row('Rack block', `rack ${s.rack.pos} on this BSC (container Rack#${s.rack.no}) · base <code>${s.rack.base}</code> = 30170 + 150·(${s.rack.pos}−1) · offset +${s.rack.offset}`) : s.offset != null ? row('Rack block', `offset +${s.offset} · base 30170 + 150·(rack−1)`) : '') +
    row('Function code', s.fc === 4 ? 'FC 04 · read input registers' : s.fc === 3 ? 'FC 03 · read holding registers' : s.fc === 6 ? 'FC 06 · write single register' : s.fc === 2 ? 'FC 02 · read discrete inputs' : s.fc === 1 ? 'FC 01 / 05 · coil' : `FC ${s.fc}`) +
    row('Role', s.role ? esc(s.role) : '') +
    row('Data type', `${esc(s.type ?? '—')}${s.scale ? ` · scale × ${s.scale}` : ''}${s.unit ? ` · unit ${esc(s.unit)}` : ''}${s.order && s.words > 1 ? ` · ${esc(s.order)}` : ''}`) +
    row('Value', `${esc(sh.trim())}${k !== 1 && n != null ? ` = ${n} ${esc(u)}` : ''}${rawv != null ? ` · raw ≈ <code>${rawv}</code> (<code>0x${(rawv < 0 ? (rawv + 0x10000) : rawv).toString(16).toUpperCase().padStart(4, '0')}</code>${rawv < 0 ? ' two’s complement' : ''})` : ''}`) +
    row('Parameter', s.param ? `${esc(s.param)} (reference-map parameter code)` : '') + row('Poll', POLL[s.prio] ?? '') +
    row('Screen mapping', s.map ? `<code>${esc(s.map.key)}</code> · ${esc(s.map.label)} · shown on ${esc(s.map.shownOn)}` : '') +
    row('Values', s.enum ? enumList(s.enum, shown) : s.bits ? enumList(s.bits) : s.diags ? `<ul class="rt-enum">${s.diags.map(x => `<li>${esc(x)}</li>`).join('')}<li>bit order: Alarm · Warning · Fault1 · Fault2</li></ul>` : '') +
    (!s.enum && !s.bits && !s.diags && (s.values || s.vdoc?.values) ? row('Values', `<span class="rt-pre">${esc(s.values || s.vdoc.values)}</span>`) : '') +
    row('Note', s.note ? esc(s.note) : '') + row('Document', esc(s.doc ?? '')) +
    row('Vendor map', s.vdoc ? `${esc(vendorDoc(s.vfam) ?? '')} · ${esc(s.vdoc.where ?? '')}${s.vdoc.group ? ' · ' + esc(s.vdoc.group) : ''}${s.vdoc.range ? ' · range ' + esc(s.vdoc.range) : ''}${s.vdoc.def ? ' · default ' + esc(s.vdoc.def) : ''}${s.isDoc ? ' · <b>not in the PMS poll plan</b>' : ''}` : '');
}
/* ── TimescaleDB lineage block ── */
function pathHtml(s) {
  if (s.isDoc) return `<div class="rt-sec">Storage</div><table class="rt">${row('TimescaleDB', 'not stored – the register is in the vendor map but not in the ${ctx.sys} poll plan. Add it to the device config (poll plan) and the device-service writes it like any other row.')}</table>`;
  const L = lineage(s);
  if (!L) return `<div class="rt-sec">Storage</div><table class="rt">${row('TimescaleDB', s.kind === 'nomap' ? 'not stored yet – no register map, the value is simulated' : 'not stored – simulation / project configuration')}</table>`;
  if (L.calc) return `<div class="rt-sec">Data path</div><ol class="rt-path"><li>TimescaleDB rows<small>${L.inputs.length ? [...new Set(L.inputs.map(i => i.table))].join(' · ') : `${ctx.sys} state`}</small></li><li>${ctx.sys} backend<small>calculated on read</small></li><li>Screen<small>this value</small></li></ol><table class="rt">` +
    row('Stored as', 'not a row of its own – recomputed from the latest rows of its inputs') +
    row('Input rows', L.inputs.length ? `<ul class="rt-enum">${L.inputs.map(i => `<li><code>${esc(i.table)}</code> · name = <code>${esc(i.name)}</code>${i.db !== 'site' ? ` <i>(${esc(i.db)} via hub)</i>` : ''}</li>`).join('')}</ul>` : '') + '</table>';
  const d = L.dev, cont = d.tier === 'container';
  const chain = `<ol class="rt-path"><li>${esc(d.id)}<small>Modbus · ${esc(s.addr ?? '')}</small></li><li>device-service<small>poll ${d.poll / 1000} s</small></li><li>BullMQ → data-service<small>${L.tel?.deadband || L.tel?.stale ? 'deadband' : 'every poll'}</small></li><li>TimescaleDB<small>${cont ? esc(d.db) : 'site'} · ${esc(L.table)}</small></li><li>web-service<small>${ctx.sys === 'EMS' ? (cont ? 'container REST' : 'from the site (upper level)') : cont ? 'hub snapshot' : 'REST'}</small></li><li>Screen</li></ol>`;
  return `<div class="rt-sec">Data path</div>${chain}<table class="rt">` +
    row('Database', ctx.sys === 'EMS' ? (cont ? `this container's database (<b>${esc(d.db)}</b>)` : '<b>site</b> database – the container EMS gets the value from the upper level') : `${cont ? `container database on <b>${esc(d.db)}</b> – the site reads it through the hub (rows are not copied to the site)` : '<b>site</b> database'}`) +
    row('Table', `<code>${esc(L.table)}</code> · hypertable · config <code>${esc(d.cfg)}</code>`) +
    row('Row name', L.tel?.bits ? `one row per bit:<ul class="rt-enum">${L.tel.names.slice(0, 10).map(n => `<li><code>${esc(n)}</code></li>`).join('')}${L.tel.names.length > 10 ? `<li>… ${L.tel.names.length - 10} more</li>` : ''}</ul>` : L.name ? `<code>${esc(L.name)}</code>` : '<i>not in the backend config yet – needs a telemetry entry</i>') +
    row('Columns', '<code>value</code> (scaled) · <code>unit</code> · <code>quality</code> · <code>tags</code> · <code>timestamp</code>') +
    row('Tags', L.tags.map(t => `<code>${esc(t)}</code>`).join(' ')) +
    row('Written', esc(L.write)) +
    row('Storage', `chunk ${STORAGE.chunk} · compressed after ${STORAGE.compress} · kept ${STORAGE.retention}`) +
    row('Latest read', `<code>${esc(L.latest)}</code>`) +
    row('Trend read', `<code>${esc(L.trend)}</code><br><small>view by range: ${esc(VIEW_RULE)} (${STORAGE.aggs.map(a => esc(L.table + a)).join(', ')})</small>`) +
    (L.sql ? row('SQL', `<pre class="rt-sql">${esc(L.sql)}</pre>`) : '') + '</table>';
}
export function tipHtml(s, shown) {
  if (!s) return '';
  let h = `<div class="rt-h k-${s.kind}"><span>${KIND[s.kind]}</span><b>${esc(s.name)}</b></div><div class="rt-cols"><div><div class="rt-sec">${s.kind === 'reg' ? 'Field device' : 'Source'}</div><table class="rt">`;
  if (s.kind === 'reg') h += regRows(s, shown);
  else if (s.kind === 'calc') {
    h += row('Computed by', `${ctx.sys} backend (${ctx.sys === 'EMS' ? 'container' : 'Management'} service)`) + row('Value', esc(String(shown ?? '').trim()));
    h += row('Inputs', s.parts?.length ? `<ul class="rt-enum">${s.parts.map(p => `<li>${p.kind === 'reg' ? `<b>${esc(p.dev)}</b> <code>${esc(p.addr)}</code> FC${p.fc} · ${esc(p.name)}${p.type ? ` · ${esc(p.type)}${p.scale ? ' ×' + p.scale : ''}${p.unit ? ' ' + esc(p.unit) : ''}` : ''}${p.ip ? ` · ${esc(p.ip)}` : ''}` : p.kind === 'nomap' ? `${esc(p.dev)} · ${esc(p.name)} <i>(map not supplied)</i>` : esc(p.name)}</li>`).join('')}</ul>` : 'PMS internal state');
    h += row('Note', s.parts?.some(p => p.dev?.startsWith('BSC-')) && s.name.match(/over \d+ BSC|average|max of|Σ/) ? 'Inputs are read per device; the example address is the first device of the station – the same register is read from every device.' : '');
  } else if (s.kind === 'nomap') {
    h += row('Device', `<b>${esc(s.dev)}</b>`) + row('Value', esc(String(shown ?? '').trim())) + row('Data point', esc(s.name)) + row('Status', 'Register map not supplied yet – value is simulated');
  } else h += row('Value', esc(String(shown ?? '').trim())) + row('Source', esc(s.name)) + row('Field source', 'none – simulation or project configuration');
  return h + `</table></div><div>${pathHtml(s)}</div></div>`;
}
