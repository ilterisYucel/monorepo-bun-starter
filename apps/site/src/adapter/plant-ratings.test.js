import { describe, expect, it } from "vitest";
import { SITE_TOPOLOGY, pcsLabel, trText, unitPcsText } from "../topology.js";
import { PROJECTS, activateTopology, liveLayout } from "../projects.js";
import { buildStationTopologies, stationPcsType } from "./topology.js";
import { capPoi, earthedCells, placeholderUnit, storedEnergy } from "./live-plant.js";

const template = JSON.parse(JSON.stringify(SITE_TOPOLOGY));
const field = (pcs) => ({
  stations: [{ key: "bess1", name: "DEMO-MV-1", units: [1, 2, 3, 4], pcs, feeders: { A: { cell: "H04", units: [1, 2] }, B: { cell: "H05", units: [3, 4] } } }],
});
const PE = ["PCS-1", "PCS-3", "PCS-5", "PCS-7"];
const WATTOX = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `PCS-${n}`);

describe("Kurulu saha değerleri — 4 konteyner, PE PCSK 4390, 14 MWe", () => {
  it("ünite başına tek PCS → pe-bci; iki PCS → wattox", () => {
    expect(stationPcsType([1, 2, 3, 4], PE)).toBe("pe-bci");
    expect(stationPcsType([1, 2, 3, 4], WATTOX)).toBe("wattox");
    expect(stationPcsType([], [])).toBe("wattox");
  });

  it("PE sahası: 4 × 4390 kW = 17,56 MW ve 4 × 3,568 = 14,272 MWh", () => {
    const topos = buildStationTopologies(template, field(PE));
    const lay = liveLayout(PROJECTS[0], topos);
    expect(lay.bessMW).toBeCloseTo(17.56);
    expect(lay.energyMWh).toBeCloseTo(14.272);
    expect(PROJECTS[0].live.connMW).toBe(14);
    expect(unitPcsText(topos[0].unit)).toBe("1 × PE PCSK 4390 kVA + BCI (2 DC inputs)");
    expect(pcsLabel(topos[0].unit, 2, "A")).toBe("PCS-3");
    expect(trText(topos[0].unit)).toContain("tbc");
  });

  it("Wattox sahası eski değerlerde kalır: 8 × 1725 kVA = 13,8 MW", () => {
    const topos = buildStationTopologies(template, field(WATTOX));
    expect(liveLayout(PROJECTS[0], topos).bessMW).toBeCloseTo(13.8);
    expect(pcsLabel(topos[0].unit, 2, "A")).toBe("PCS-2A");
    expect(trText(topos[0].unit)).toBe("3750 kVA");
  });

  it("activateTopology: görünümlerin tuttuğu `unit` referansı yeni değerleri görür, istasyon nesnesi bozulmaz", () => {
    const held = SITE_TOPOLOGY.unit;
    const [pe] = buildStationTopologies(template, field(PE));
    const [wx] = buildStationTopologies(template, field(WATTOX));
    activateTopology(pe);
    expect(held.pcsKVA).toBe(4390);
    activateTopology(wx);
    expect(held.pcsKVA).toBe(1725);
    expect(held.trTbc).toBeUndefined();
    expect(pe.unit.pcsKVA).toBe(4390);
    expect(SITE_TOPOLOGY.unit).toBe(held);
    activateTopology(template);
  });

  it("POI gücü lisans gücünü aşamaz", () => {
    expect(capPoi(17.56, 14)).toBe(14);
    expect(capPoi(13.8, 14)).toBe(13.8);
    expect(capPoi(undefined, 14)).toBe(0);
    expect(capPoi(20, 0)).toBe(20);
  });

  it("açık toprak ayırıcı (open metni) topraklı sayılmaz", () => {
    expect(earthedCells({ H01: "open", H04: "closed", H05: undefined })).toEqual({ H01: false, H04: true, H05: false });
    expect(earthedCells(undefined)).toEqual({});
  });

  it("duran enerji: SOC limitlerine göre; bilinmeyen banka sayılmaz, eksiye düşmez", () => {
    const e = storedEnergy([{ soc: 50, cap: 2 }, { soc: 2, cap: 1 }, { soc: undefined, cap: 1 }], { socMin: 3.5, socMax: 97 });
    expect(e.eNow).toBeCloseTo(1.02);
    expect(e.eDis).toBeCloseTo(0.93);
    expect(e.eChg).toBeCloseTo(1.89);
  });
});

describe("Telemetrisi gelmemiş ünite", () => {
  const [topo] = buildStationTopologies(template, field(PE));

  it("fider ve sıra topolojiden gelir, telemetri beklemez", () => {
    expect(placeholderUnit(2, topo)).toMatchObject({ feeder: "A", row: 1, noData: true });
    expect(placeholderUnit(3, topo)).toMatchObject({ feeder: "B", row: 0, noData: true });
  });

  it("topolojide olmayan üniteye fider uydurulmaz", () => {
    expect(placeholderUnit(9, topo).feeder).toBeUndefined();
    expect(placeholderUnit(9, undefined).row).toBeUndefined();
  });
});
