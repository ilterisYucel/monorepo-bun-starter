import { describe, expect, it } from "vitest";
import { buildStationTopologies } from "./topology.js";

const base = {
  id: "GDE-202030",
  name: "GD-1",
  station: { name: "MV STATION #1", cells: [{ id: "H01" }] },
  feeders: {
    A: { cell: "H04", units: [1, 2, 3, 4, 5] },
    B: { cell: "H05", units: [6, 7, 8, 9] },
  },
  unit: { containerMWh: 3.568, banks: ["A", "B"] },
};

const field = {
  stations: [
    {
      key: "bess1",
      name: "DEMO-MV-1",
      feeders: { A: { cell: "H04", units: [1] }, B: { cell: "H05", units: [2] } },
      units: [1, 2],
      containers: ["container-1", "container-2"],
      pcs: ["PCS-1", "PCS-2", "PCS-3", "PCS-4"],
      mvDeviceId: "DEMO-MV-1",
    },
    {
      key: "bess2",
      name: "DEMO-MV-2",
      feeders: { A: { cell: "H06", units: [3] }, B: { cell: "H07", units: [4] } },
      units: [3, 4],
      containers: ["container-3", "container-4"],
      pcs: ["PCS-5", "PCS-6", "PCS-7", "PCS-8"],
      mvDeviceId: "DEMO-MV-2",
    },
  ],
};

describe("buildStationTopologies — backend topolojisini şablona uygular (K13)", () => {
  it("iki istasyon üretir; fider hücre/üniteleri backend'den gelir", () => {
    const stations = buildStationTopologies(base, field);
    expect(stations).toHaveLength(2);
    expect(stations[0].feeders.A).toMatchObject({ cell: "H04", units: [1] });
    expect(stations[0].feeders.B).toMatchObject({ cell: "H05", units: [2] });
    expect(stations[1].feeders.A).toMatchObject({ cell: "H06", units: [3] });
    expect(stations[0].containers).toEqual(["container-1", "container-2"]);
    expect(stations[1].pcsIds).toEqual(["PCS-5", "PCS-6", "PCS-7", "PCS-8"]);
    expect(stations[0].mvDeviceId).toBe("DEMO-MV-1");
  });

  it("statik şablon detayları korunur (ünite modeli, hücreler)", () => {
    const [first] = buildStationTopologies(base, field);
    expect(first.unit).toEqual(base.unit);
    expect(first.station.cells).toEqual(base.station.cells);
  });

  it("units verilmezse fiderlerden türetir", () => {
    const stations = buildStationTopologies(base, {
      stations: [
        { key: "b", feeders: { A: { cell: "H04", units: [1, 2] }, B: { cell: "H05", units: [3] } } },
      ],
    });
    expect(stations[0].units).toEqual([1, 2, 3]);
  });

  it("boş/yok topoloji → null (statik şablon korunur)", () => {
    expect(buildStationTopologies(base, null)).toBeNull();
    expect(buildStationTopologies(base, { stations: [] })).toBeNull();
  });
});
