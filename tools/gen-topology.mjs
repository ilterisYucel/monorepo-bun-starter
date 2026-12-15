// site.json → topology.json üretici (T-8).
// Saha kompozisyonundan (sim-lab SiteSpec) web-service `FIELD_TOPOLOGY_PATH`
// dosyasını üretir; iki gösterim arasında tek kaynak kuralı.
//
// Kurallar (onaylı):
//  - İstasyon anahtarı: bess1, bess2, …
//  - Fiderler: ilk hücre → A, ikinci → B (şema TAM A/B ister).
//  - Üniteler: fider ünitelerinin birleşimi (sıralı).
//  - Konteynerler: her ünite = bir konteyner (`container-<ünite>`).
//  - PCS: konteyner başına 2 → PCS-<2*(n-1)+b>.
//
// Kullanım: bun tools/gen-topology.mjs <site.json> <cikti.json>
import { readFileSync, writeFileSync } from "node:fs";

export function siteToTopology(site) {
  const stations = (site?.mv?.stations ?? []).map((station, index) => {
    const cells = Object.keys(station.feeders ?? {});
    if (cells.length !== 2) {
      throw new Error(
        `[gen-topology] ${station.id}: tam 2 fider gerekli (A/B), bulunan: ${cells.length}`,
      );
    }
    const units = [...new Set(cells.flatMap((cell) => station.feeders[cell]))].sort(
      (a, b) => a - b,
    );
    const containers = units.map((unit) => `container-${unit}`);
    const pcs = units.flatMap((unit) => [
      `PCS-${2 * (unit - 1) + 1}`,
      `PCS-${2 * (unit - 1) + 2}`,
    ]);
    return {
      key: `bess${index + 1}`,
      name: station.name ?? station.id,
      feeders: {
        A: { cell: cells[0], units: [...station.feeders[cells[0]]] },
        B: { cell: cells[1], units: [...station.feeders[cells[1]]] },
      },
      units,
      containers,
      pcs,
      mvDeviceId: station.id,
      ...(station.auxAnalyzer === true ? { auxDeviceId: `${station.id}-AUX` } : {}),
    };
  });
  if (stations.length === 0) {
    throw new Error("[gen-topology] sitede istasyon yok");
  }
  return { stations };
}

if (import.meta.main) {
  const [, , input, output] = process.argv;
  if (!input || !output) {
    console.error("Kullanim: bun tools/gen-topology.mjs <site.json> <topology.json>");
    process.exit(1);
  }
  const site = JSON.parse(readFileSync(input, "utf8"));
  const topology = siteToTopology(site);
  writeFileSync(output, JSON.stringify(topology, null, 2) + "\n");
  console.log(
    `[gen-topology] ${topology.stations.length} istasyon yazıldı → ${output}`,
  );
}
