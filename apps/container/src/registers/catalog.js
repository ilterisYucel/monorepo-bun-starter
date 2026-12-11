/**
 * One place where the PMS poll maps and the full vendor catalogue meet.
 *
 *   withCatalog(fam, codeRegs) → the code registers (each gains `vdoc`: section, sheet / page, value text from the vendor document)
 *                                followed by every vendor register the code does not define (`doc: true`, prio 'vendor map').
 *
 * Families: bsc (B2C 30000… + C2B 40000…) · rack (offset from 30170) · pcs · hvac · dcm (DC energy meter).
 * Doc-only registers are not in the poll plan: they are listed so search, source cards and the inventory cover the whole map.
 */
import { VENDOR_REGISTERS, VENDOR_DOCS } from './vendor-catalog.js';

const hex4 = a => '0x' + a.toString(16).toUpperCase().padStart(4, '0');
const keyOf = (fam, r) => fam === 'rack' ? r.offset : r.addr;
const PRIO_DOC = r => (r.f === 'bsc' && r.a >= 40000) || /^7\.3|Control/.test(r.g ?? '') ? 'command' : r.ac ? 'vendor setting' : 'vendor map';

/** Vendor rows of one family, keyed by address (rack: offset). */
export const vendorRows = fam => VENDOR_REGISTERS.filter(r => r.f === fam);
export const vendorDoc = fam => VENDOR_DOCS[fam];

function docReg(fam, v) {
  const id = `${fam}.doc${fam === 'pcs' ? v.p : fam === 'hvac' ? hex4(v.a) : v.a}`;
  const r = { id, name: v.n, type: v.t, fc: v.fc, scale: v.s, unit: v.u, prio: PRIO_DOC(v), doc: true, note: v.d, values: v.v, bits: v.b, vdoc: { where: v.src, group: v.g, range: v.rg, def: v.df, words: v.w } };
  if (v.ac) r.access = v.ac;
  if (fam === 'rack') r.offset = v.a; else r.addr = v.a;
  if (fam === 'pcs') r.param = v.p;
  return r;
}

export function withCatalog(fam, codeRegs) {
  const rows = vendorRows(fam), byKey = new Map();
  for (const v of rows) byKey.set(v.a, [...(byKey.get(v.a) ?? []), v]);
  const used = new Set(), words = t => new Set(String(t).toLowerCase().match(/[a-z]{3,}/g) ?? []);
  const code = codeRegs.map(r => {
    const cand = (byKey.get(keyOf(fam, r)) ?? []).filter(v => !used.has(v)); if (!cand.length) return r;
    // the document prints some addresses twice (MC90 0x13) – match by name, one vendor row per code register
    const w = words(r.name), v = cand.find(c => [...words(c.n)].some(x => w.has(x))) ?? cand[0];
    used.add(v);
    return { ...r, vdoc: { where: v.src, group: v.g, range: v.rg, def: v.df, words: v.w, values: v.v, desc: v.d } };
  });
  const ids = new Set(code.map(r => r.id));
  return code.concat(rows.filter(v => !used.has(v)).map(v => { const r = docReg(fam, v); let id = r.id, k = 2; while (ids.has(id)) id = `${r.id}_${k++}`; ids.add(id); r.id = id; return r; }));
}

/** Coverage numbers for a family: vendor registers, how many the PMS polls, how many the code defines that the document does not have. */
export function coverage(fam, codeRegs) {
  const rows = vendorRows(fam), keys = new Set(rows.map(v => v.a)), merged = withCatalog(fam, codeRegs);
  return { vendor: rows.length, inCode: merged.filter(r => !r.doc && r.vdoc).length, codeOnly: codeRegs.filter(r => !keys.has(keyOf(fam, r))).map(r => r.id) };
}
