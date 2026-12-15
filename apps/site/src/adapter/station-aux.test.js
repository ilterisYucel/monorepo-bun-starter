// İstasyon AUX analizörü (H02 AUX trafosu panosundaki PM5340) → PMS durumu.
import { describe, expect, it } from "vitest";
import { buildLiveStationState, buildStationAux } from "./snapshot.js";
import { auxEnergyFromRows, auxSamplesFromRows, mergeSamples } from "./history.js";
import { EQUIPMENT } from "../registers/equipment.js";
import { stationAux } from "../regsrc.js";
import { lineage } from "../tsdb-lineage.js";

const rows = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
const DATA = {
  "DEMO-MV-1-AUX": rows({ "Voltage L-L Avg": 399, "Active Power Total": 14.4, "Reactive Power Total": 4.6, "Apparent Power Total": 15.1, "Current Avg": 21.9 }),
  "container-1:PM5340-1": rows({ "Active Power Total": 5 }),
  "container-2:PM5340-1": rows({ "Active Power Total": 7 }),
};
const station = { key: "bess1", units: [1, 2], feeders: {}, pcs: [], mvDeviceId: "DEMO-MV-1", auxDeviceId: "DEMO-MV-1-AUX" };
const stateOf = (st, data = DATA) => buildLiveStationState({ station: st, rowsOf: (id) => data[id] ?? [] });

describe("istasyon AUX", () => {
  it("pano değeri istasyon analizöründen, konteyner değerleri kendi PM5340'larından gelir", () => {
    const s = stateOf(station);
    expect(s.aux).toMatchObject({ live: true, kW: 14.4, v: 399, iA: 21.9 });
    expect(s.units.map((u) => u.auxKW.total)).toEqual([5, 7]);
    expect(s.aux.stationKW).toBeCloseTo(2.4, 6);
  });

  it("analizör yoksa konteyner değeri onun yerine gösterilmez", () => {
    const s = stateOf({ ...station, auxDeviceId: undefined });
    expect(s.aux.live).toBeUndefined();
    expect(s.aux.kW).toBeUndefined();
    expect(s.aux.stationKW).toBeUndefined();
  });

  it("pano gerilimsizken live = false", () => {
    expect(buildStationAux(rows({ "Voltage L-L Avg": 0, "Active Power Total": 0 }))).toMatchObject({ live: false, kW: 0 });
  });
});

describe("AUX geçmişi", () => {
  const at = (m) => `2026-12-15T10:0${m}:00Z`;
  it("iki istasyonun gücü aynı dakikada toplanır", () => {
    const out = auxSamplesFromRows([{ deviceId: "A", timestamp: at(1), value: 10 }, { deviceId: "B", timestamp: at(1), value: 4 }, { deviceId: "A", timestamp: at(2), value: 11 }]);
    expect(out.map((x) => x.aux)).toEqual([14, 11]);
  });
  it("enerji = sayaç artışı; sayaç sıfırlanması negatif sayılmaz", () => {
    expect(auxEnergyFromRows([{ deviceId: "A", timestamp: at(1), value: 100 }, { deviceId: "A", timestamp: at(2), value: 103 }, { deviceId: "A", timestamp: at(3), value: 1 }, { deviceId: "A", timestamp: at(4), value: 2 }])).toBeCloseTo(0.004, 9);
    expect(auxEnergyFromRows([])).toBeUndefined();
  });
  it("örnekler zaman kovasında birleşir", () => {
    expect(mergeSamples([{ t: 1, p: 2 }], [{ t: 1, aux: 3 }, { t: 2, aux: 4 }])).toEqual([{ t: 1, p: 2, aux: 3 }, { t: 2, aux: 4 }]);
  });
});

describe("AUX veri kaynağı", () => {
  it("istasyon analizörü site veritabanındaki kendi tablosuna bağlanır", () => {
    const l = lineage(stationAux("DEMO-MV-1-AUX", "active_power_total"));
    expect(l.dev).toMatchObject({ id: "DEMO-MV-1-AUX", tier: "site" });
    expect(l.name).toBe("Active Power Total");
  });
  it("History ekranında istasyon analizörü seçilebilir", () => {
    expect(EQUIPMENT.auxst.dev(0, "", "DEMO-MV-1")).toMatchObject({ id: "DEMO-MV-1-AUX", db: "site" });
  });
});
