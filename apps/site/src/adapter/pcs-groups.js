// PCS ↔ batarya bankası eşlemesi — saha kompozisyonuna göre (saf yardımcı).
// Wattox: 1 PCS / banka (pcs.length === banks.length) → her PCS tek bankayı sürer.
// PE BCI: 1 PCS / 2 banka (konteyner başına tek PCSK, iki DC girişi) → tek PCS
// iki bankayı birlikte besler. UI'daki limit/tahmin hesapları banka indeksiyle
// PCS dizisine erişemez; bu yardımcı gruplamayı tek yerde tanımlar.

/**
 * Sorgu — ünitenin PCS'lerini hizmet ettikleri banka grubuyla eşler.
 * Her grupta `pcs` (PCS kaydı), `index` ve `banks` (o PCS'e bağlı bankalar).
 */
export function pcsBankGroups(unit) {
  const pcs = Array.isArray(unit?.pcs) ? unit.pcs : [];
  const banks = Array.isArray(unit?.banks) ? unit.banks.filter(Boolean) : [];
  if (pcs.length === 0) return [];
  const perPcs = Math.max(1, Math.ceil(banks.length / pcs.length));
  return pcs.map((pcsItem, i) => ({
    pcs: pcsItem,
    index: i,
    banks: banks.slice(i * perPcs, i * perPcs + perPcs),
  }));
}

/** Sorgu — PCS çalışır durumda mı ve grubunda en az bir online banka var mı? */
export function pcsReady(_unit, group) {
  const p = group?.pcs;
  if (!p) return false;
  if (p.state === "fault" || p.state === "off") return false;
  return (group?.banks ?? []).some((b) => (b.online ?? 0) > 0);
}

/**
 * Sorgu — PCS grubunun yön bazlı güç sınırı (MW): min(PCS nominal/limited,
 * gruba bağlı online bankaların BSC limitleri toplamı). Limit yoksa 0.
 */
export function pcsGroupCap(group, pcsMaxMW, dir) {
  const p = group?.pcs;
  if (!p) return 0;
  const key = dir === "chg" ? "chgLimit" : "disLimit";
  const bankSum = (group?.banks ?? [])
    .filter((b) => (b.online ?? 0) > 0)
    .reduce((a, b) => a + (typeof b[key] === "number" && Number.isFinite(b[key]) ? b[key] : 0), 0);
  const pcsCap = pcsMaxMW * (p.limited ? 0.5 : 1);
  return Math.min(pcsCap, bankSum);
}

/** Sorgu — PCS grubunun ortalama SOC'u ve toplam kapasitesi (MWh). */
export function pcsGroupEnergy(group) {
  const socs = (group?.banks ?? []).map((b) => b?.soc).filter((v) => typeof v === "number" && Number.isFinite(v));
  const caps = (group?.banks ?? []).map((b) => b?.cap).filter((v) => typeof v === "number" && Number.isFinite(v));
  return {
    soc: socs.length ? socs.reduce((a, b) => a + b, 0) / socs.length : undefined,
    mwh: caps.length ? caps.reduce((a, b) => a + b, 0) : undefined,
  };
}
