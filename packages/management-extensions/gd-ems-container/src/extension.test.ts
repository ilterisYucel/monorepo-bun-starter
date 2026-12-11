import { describe, expect, it } from "vitest";
import type { ManagementHost } from "@gd-monorepo/management-runtime";
import {
  GdEmsContainerExtension,
  computeContainer,
  readContainerParams,
} from "./extension";

type Row = { name: string; value: unknown; unit?: string; timestamp: string };
const ts = "2026-12-03T10:00:00Z";

function rows(pairs: Array<[string, unknown, string?]>): Row[] {
  return pairs.map(([name, value, unit]) => ({ name, value, ...(unit ? { unit } : {}), timestamp: ts }));
}

const healthy = {
  bsc: rows([
    ["BSC SOC", 60],
    ["BSC SOH", 96],
    ["BSC DC Voltage", 1300],
    ["BSC DC Current", 100],
    ["Online Rack No", 8],
    ["Max Pack Temp", 23],
    ["Min Pack Temp", 20],
  ]),
  hvac: rows([["Equipment Status", 1], ["Supply Temp", 16]]),
  fss: rows([["Released", 0], ["Panel Status", 1]]),
  imd: rows([["Insulation Resistance", 3000, "kΩ"], ["Insulation Alarm", 0]]),
  panel: rows([["Fire", 0], ["Battery Door Open", 0], ["Panel Door Open", 0]]),
};

const params = { tempMinC: 19, tempMaxC: 25, imdMinKOhm: 100 };

function rowsOfFor(overrides: Partial<Record<"bsc" | "hvac" | "fss" | "imd" | "panel", Row[]>>) {
  return (deviceId: string): Row[] => {
    if (deviceId.startsWith("BSC")) return overrides.bsc ?? healthy.bsc;
    if (deviceId.startsWith("HVAC")) return overrides.hvac ?? healthy.hvac;
    if (deviceId.startsWith("FSS")) return overrides.fss ?? healthy.fss;
    if (deviceId.startsWith("IMD")) return overrides.imd ?? healthy.imd;
    if (deviceId.startsWith("CONTROL")) return overrides.panel ?? healthy.panel;
    return [];
  };
}

const container = {
  key: "container-1",
  bsc: ["BSC-1", "BSC-2"],
  hvac: ["HVAC-1"],
  fss: ["FSS-1"],
  imd: ["IMD-1"],
  panel: ["CONTROL-PANEL-IO-1"],
};

describe("readContainerParams — strict doğrulama", () => {
  it("geçerli parametreler", () => {
    const parsed = readContainerParams({
      containers: [{ key: "container-1", bsc: ["BSC-1"], hvac: ["HVAC-1"] }],
    });
    expect(parsed.containers[0]!.key).toBe("container-1");
    expect(parsed.imdMinKOhm).toBe(100);
  });

  it("konteyner yok / key yok / ters sıcaklık reddedilir", () => {
    expect(() => readContainerParams({})).toThrow();
    expect(() => readContainerParams({ containers: [] })).toThrow();
    expect(() => readContainerParams({ containers: [{ bsc: [], hvac: [] }] })).toThrow();
    expect(() =>
      readContainerParams({
        containers: [{ key: "c", bsc: [], hvac: [] }],
        tempMinC: 30,
        tempMaxC: 20,
      }),
    ).toThrow();
  });
});

describe("computeContainer — türetilmiş durum + hazırlık eksenleri", () => {
  it("sağlıklı konteyner hazır", () => {
    const payload = computeContainer(container, rowsOfFor({}), params, ts);
    expect(payload).toMatchObject({
      socAvg: 60,
      sohAvg: 96,
      vdcAvg: 1300,
      idcSum: 200,
      tMaxC: 23,
      tMinC: 20,
      hvacOn: 1,
      hvacTotal: 1,
      ready: true,
      axes: {
        bscOnline: true,
        hvacReported: true,
        tempOk: true,
        safetyOk: true,
        imdOk: true,
      },
      updatedAt: ts,
    });
  });

  it("yangın sinyali güvenliği düşürür", () => {
    const payload = computeContainer(
      container,
      rowsOfFor({ panel: rows([["Fire", 1], ["Battery Door Open", 0], ["Panel Door Open", 0]]) }),
      params,
    );
    expect(payload.ready).toBe(false);
    expect(payload.axes).toMatchObject({ safetyOk: false });
  });

  it("açık kapı güvenliği düşürür", () => {
    const payload = computeContainer(
      container,
      rowsOfFor({ panel: rows([["Fire", 0], ["Battery Door Open", 1], ["Panel Door Open", 0]]) }),
      params,
    );
    expect(payload.axes).toMatchObject({ safetyOk: false });
  });

  it("IMD alarmı veya düşük direnç imdOk'u düşürür", () => {
    const alarm = computeContainer(
      container,
      rowsOfFor({ imd: rows([["Insulation Resistance", 3000], ["Insulation Alarm", 1]]) }),
      params,
    );
    expect(alarm.axes).toMatchObject({ imdOk: false });

    const low = computeContainer(
      container,
      rowsOfFor({ imd: rows([["Insulation Resistance", 50], ["Insulation Alarm", 0]]) }),
      params,
    );
    expect(low.axes).toMatchObject({ imdOk: false });
  });

  it("aşırı sıcaklık hazırlığı düşürür", () => {
    const hot = rows([
      ["BSC SOC", 55],
      ["Online Rack No", 8],
      ["Max Pack Temp", 30],
      ["Min Pack Temp", 21],
    ]);
    const payload = computeContainer(container, rowsOfFor({ bsc: hot }), params);
    expect(payload.ready).toBe(false);
    expect(payload.axes).toMatchObject({ tempOk: false });
  });

  it("veri yoksa güvenli varsayılan: ready=false", () => {
    const payload = computeContainer(container, () => [], params);
    expect(payload.ready).toBe(false);
    expect(payload.socAvg).toBeUndefined();
  });
});

describe("GdEmsContainerExtension — onControl yayını", () => {
  it("her konteyner için derived.put çağırır", async () => {
    const puts: Array<{ key: string; payload: Record<string, unknown> }> = [];
    const host = {
      tier: "container",
      snapshot: { devices: () => [], get: () => undefined, latest: rowsOfFor({}) },
      actions: {},
      state: {},
      derived: {
        put: async (key: string, payload: Record<string, unknown>) => puts.push({ key, payload }),
        get: async () => undefined,
      },
      params: {
        gdEmsContainer: {
          containers: [container, { ...container, key: "container-2" }],
        },
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    } as unknown as ManagementHost;

    const extension = new GdEmsContainerExtension();
    await extension.activate(host);
    await extension.onControl(host, 1000);
    expect(puts.map((p) => p.key)).toEqual(["container-1", "container-2"]);
    expect(puts[0]!.payload).toMatchObject({ socAvg: 60, ready: true });
  });

  it("activate geçersiz parametrede fail-fast", async () => {
    const host = { params: {} } as unknown as ManagementHost;
    await expect(new GdEmsContainerExtension().activate(host)).rejects.toThrow();
  });
});
