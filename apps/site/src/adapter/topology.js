import { unitFor } from "../topology.js";

// Topoloji birleştirme — backend saha topolojisini (istasyon/fider/ünite) statik
// UI şablonuna uygular (tek kaynak kuralı K13). Statik şablon hücre, RMS,
// ünite modeli gibi GÖSTERİM detaylarını korur; backend yalnız saha
// kompozisyonunu (hangi ünite hangi fiderde, hangi konteyner/PCS) verir.

/** Sorgu — istasyonun PCS türü: ünite başına tek PCS → PE PCSK 4390 + BCI (iki DC girişi), aksi hâlde Wattox. */
export function stationPcsType(units, pcsIds) {
  return units.length > 0 && pcsIds.length === units.length ? "pe-bci" : "wattox";
}

/**
 * Sorgu — backend topolojisinden istasyon şablonları üretir.
 * `base` = statik şablon (ör. SITE_TOPOLOGY); `fieldTopology` = `/api/fields/:fid/topology`.
 * Topoloji yoksa null (UI statik şablonda kalır — kademeli bozulma).
 */
export function buildStationTopologies(base, fieldTopology) {
  const stations = fieldTopology?.stations ?? [];
  if (!Array.isArray(stations) || stations.length === 0) return null;

  return stations.map((station) => {
    const feederA = station.feeders?.A ?? { cell: base.feeders.A.cell, units: [] };
    const feederB = station.feeders?.B ?? { cell: base.feeders.B.cell, units: [] };
    const units = Array.isArray(station.units)
      ? [...station.units]
      : [...(feederA.units ?? []), ...(feederB.units ?? [])];
    const unit = unitFor(base.unit ?? {}, stationPcsType(units, station.pcs ?? []));
    return {
      ...base,
      unit,
      energyMWh: units.length * (unit.containerMWh ?? 0),
      id: station.key ?? base.id,
      name: station.name ?? base.name,
      station: { ...base.station, name: station.name ?? base.station.name },
      feeders: {
        A: { ...base.feeders.A, cell: feederA.cell ?? base.feeders.A.cell, units: [...(feederA.units ?? [])] },
        B: { ...base.feeders.B, cell: feederB.cell ?? base.feeders.B.cell, units: [...(feederB.units ?? [])] },
      },
      units,
      containers: [...(station.containers ?? [])],
      pcsIds: [...(station.pcs ?? [])],
      mvDeviceId: station.mvDeviceId,
      auxDeviceId: station.auxDeviceId,
    };
  });
}
