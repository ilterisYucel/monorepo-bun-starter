import { describe, expect, it } from "vitest";
import { aggregatePlantSamples, bucketTs, energyTodayFromContainers, mergeTail, ownRows, pcsHistoryFromRows } from "./history.js";
import { fieldIdFromPath } from "./field.js";

describe("mergeTail — kuyruk tazeleme", () => {
  it("aynı kovayı ezer, yeni kovayı ekler, sıralı döner", () => {
    const base = [
      { t: 100, soc: 50, aux: 10 },
      { t: 160, soc: 51 },
    ];
    const tail = [
      { t: 160, soc: 52, aux: 11 },
      { t: 220, soc: 53 },
    ];
    expect(mergeTail(base, tail)).toEqual([
      { t: 100, soc: 50, aux: 10 },
      { t: 160, soc: 52, aux: 11 },
      { t: 220, soc: 53 },
    ]);
  });
});

describe("bucketTs — bucket hizalama (SPEC K8)", () => {
  it("ISO zamanı adım sınırına indirger", () => {
    // 2026-01-01T10:00:07.532Z → 15 dk (900 sn) adımında 10:00:00
    expect(bucketTs("2026-01-01T10:00:07.532Z", 900)).toBe(
      Date.parse("2026-01-01T10:00:00Z") / 1000,
    );
  });

  it("tam sınır değerini değiştirmez", () => {
    expect(bucketTs("2026-01-01T10:15:00Z", 900)).toBe(
      Date.parse("2026-01-01T10:15:00Z") / 1000,
    );
  });

  it("geçersiz tarihte null döner", () => {
    expect(bucketTs("not-a-date", 900)).toBeNull();
  });
});

describe("fieldIdFromPath — tünel yolu öneki", () => {
  it("/fields/<uuid>/ui/ yolundan saha kimliğini çıkarır", () => {
    const id = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(fieldIdFromPath(`/fields/${id}/ui/`)).toBe(id);
    expect(fieldIdFromPath(`/fields/${id}/ui/projects`)).toBe(id);
  });

  it("önek yoksa null döner", () => {
    expect(fieldIdFromPath("/")).toBeNull();
    expect(fieldIdFromPath("/devices")).toBeNull();
  });
});

describe("aggregatePlantSamples — saha trend kovaları", () => {
  it("konteyner satırlarını + PCS gücünü 1 dk kovada toplar", () => {
    const containers = {
      "container-1": [
        { name: "BSC SOC", value: 50, timestamp: "2026-01-01T10:00:05Z" },
        { name: "BSC SOC", value: 60, timestamp: "2026-01-01T10:00:35Z" },
        { name: "Max Pack Temp", value: 25, timestamp: "2026-01-01T10:00:10Z" },
        { name: "Min Pack Temp", value: 20, timestamp: "2026-01-01T10:00:20Z" },
        { name: "Charge Power Limit", value: 1000, timestamp: "2026-01-01T10:00:00Z" },
        { name: "Discharge Power Limit", value: 2000, timestamp: "2026-01-01T10:00:00Z" },
        { name: "Active Power Total", value: 500, timestamp: "2026-01-01T10:00:40Z" },
        { name: "Active Power Total", value: -250, timestamp: "2026-01-01T10:00:50Z" },
      ],
    };
    const out = aggregatePlantSamples(containers);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      t: Date.parse("2026-01-01T10:00:00Z") / 1000,
      socMin: 50,
      socMax: 60,
      socAvg: 55,
      tmax: 25,
      tmin: 20,
      p: 0.25,
      limDis: 2,
      limChg: -1,
    });
  });

  it("boş girdi → boş dizi", () => {
    expect(aggregatePlantSamples({})).toEqual([]);
  });
});

describe("energyTodayFromContainers — günlük sayaç deltası", () => {
  it("delivered/received farkını MWh olarak toplar", () => {
    const containers = {
      "container-1": [
        { name: "Active Energy Delivered", value: 10000, timestamp: "2026-01-01T00:00:00Z" },
        { name: "Active Energy Delivered", value: 12500, timestamp: "2026-01-01T12:00:00Z" },
        { name: "Active Energy Received", value: 3000, timestamp: "2026-01-01T00:00:00Z" },
        { name: "Active Energy Received", value: 3800, timestamp: "2026-01-01T12:00:00Z" },
      ],
    };
    expect(energyTodayFromContainers(containers)).toEqual({ exp: 2.5, imp: 0.8 });
  });

  it("veri yoksa undefined döner", () => {
    expect(energyTodayFromContainers({})).toEqual({ exp: undefined, imp: undefined });
  });
});

describe("pcsHistoryFromRows — PCS örnekleri", () => {
  it("cihaz başına kovalar; MW/Mvar ve IGBT max", () => {
    const rows = [
      { deviceId: "PCS-1", name: "Grid Active Power", value: 500, timestamp: "2026-01-01T10:00:05Z" },
      { deviceId: "PCS-1", name: "Active Power Setpoint", value: 400, timestamp: "2026-01-01T10:00:06Z" },
      { deviceId: "PCS-1", name: "Grid Reactive Power", value: -100, timestamp: "2026-01-01T10:00:07Z" },
      { deviceId: "PCS-1", name: "IGBT Temp A1", value: 28, timestamp: "2026-01-01T10:00:08Z" },
      { deviceId: "PCS-1", name: "IGBT Temp B1", value: 31, timestamp: "2026-01-01T10:00:09Z" },
      { deviceId: "PCS-1", name: "Reactor Temperature 1", value: 36.8, timestamp: "2026-01-01T10:00:10Z" },
      { deviceId: "PCS-2", name: "Grid Active Power", value: -250, timestamp: "2026-01-01T10:00:05Z" },
    ];
    const out = pcsHistoryFromRows(rows);
    expect(out["PCS-1"]).toHaveLength(1);
    expect(out["PCS-1"][0]).toMatchObject({ p: 0.5, sp: 0.4, q: -0.1, igbt: 31, reactor: 36.8 });
    expect(out["PCS-2"][0].p).toBe(-0.25);
  });
});

describe("ownRows — cihaz ayrımı", () => {
  it("aynı isimli başka cihazın satırını eler", () => {
    const rows = [{ deviceId: "BSC-1", value: 1 }, { deviceId: "BSC-2", value: 2 }, { value: 3 }];
    expect(ownRows(rows, "BSC-2").map((r) => r.value)).toEqual([2, 3]);
    expect(ownRows(undefined, "BSC-2")).toEqual([]);
  });
});
