import { describe, expect, it } from "vitest";
import type { ManagementHost } from "@gd-monorepo/management-runtime";
import {
  GdPmsSiteExtension,
  applyPoiControl,
  computeStation,
  evaluateProgram,
  poiStep,
  applyPlantControl,
  evaluatePlantControl,
  readPlantControlParams,
  readProgramParams,
  readSiteParams,
  unitScope,
} from "./extension";

type Row = { name: string; value: unknown; unit?: string; timestamp: string };
const ts = "2026-12-03T10:00:00Z";

function rows(pairs: Array<[string, unknown, string?]>): Row[] {
  return pairs.map(([name, value, unit]) => ({ name, value, ...(unit ? { unit } : {}), timestamp: ts }));
}

const healthyBsc = rows([
  ["BSC SOC", 55],
  ["BSC SOH", 97],
  ["Charge Power Limit", 900, "kW"],
  ["Discharge Power Limit", 850, "kW"],
  ["Online Rack No", 8],
  ["Max Pack Temp", 23],
  ["Min Pack Temp", 19.5],
]);

const healthyPcs = rows([
  ["Grid Active Power", 500, "kW"],
  ["Max Allowable Charging Power", 1725, "kW"],
  ["Max Allowable Discharging Power", 1725, "kW"],
  ["PCS Operation Status", 1],
]);

describe("readSiteParams — strict parametre doğrulama", () => {
  it("geçerli parametreler", () => {
    const parsed = readSiteParams({
      stations: [{ key: "bess1", bsc: ["BSC-1"], pcs: ["PCS-1"] }],
      tempMinC: 18,
      tempMaxC: 26,
    });
    expect(parsed.stations[0]!.key).toBe("bess1");
    expect(parsed.tempMinC).toBe(18);
    // POI varsayılanı: KAPALI + güvenli eşikler.
    expect(parsed.poi).toEqual({ enabled: false, setpointMW: 0, deadbandMW: 0.1, maxStepMW: 0.5 });
  });

  it("poi geçersiz eşikleri reddedilir", () => {
    expect(() =>
      readSiteParams({
        stations: [{ key: "b", bsc: [], pcs: [] }],
        poi: { deadbandMW: -1 },
      }),
    ).toThrow();
    expect(() =>
      readSiteParams({
        stations: [{ key: "b", bsc: [], pcs: [] }],
        poi: { maxStepMW: 0 },
      }),
    ).toThrow();
  });

  it("istasyon yok / key yok / ters sıcaklık reddedilir", () => {
    expect(() => readSiteParams({})).toThrow();
    expect(() => readSiteParams({ stations: [] })).toThrow();
    expect(() => readSiteParams({ stations: [{ bsc: [], pcs: [] }] })).toThrow();
    expect(() =>
      readSiteParams({
        stations: [{ key: "b", bsc: [], pcs: [] }],
        tempMinC: 26,
        tempMaxC: 20,
      }),
    ).toThrow();
  });
});

describe("computeStation — türetilmiş değerler", () => {
  const params = { tempMinC: 19, tempMaxC: 25 };

  it("sağlıklı istasyon: POI, SOC, kullanılabilir güç, hazır", () => {
    const payload = computeStation(
      { key: "bess1", bsc: ["BSC-1"], pcs: ["PCS-1"] },
      (id) => (id.startsWith("BSC") ? healthyBsc : healthyPcs),
      params,
      ts,
    );
    expect(payload).toMatchObject({
      poiMW: 0.5,
      socAvg: 55,
      sohAvg: 97,
      availableChargeMW: 0.9,
      availableDischargeMW: 0.85,
      ready: true,
      axes: { bscOnline: true, pcsReady: true, tempOk: true },
      updatedAt: ts,
    });
  });

  it("aşırı sıcaklık hazırlığı düşürür", () => {
    const hot = rows([
      ["BSC SOC", 55],
      ["Online Rack No", 8],
      ["Max Pack Temp", 28],
      ["Min Pack Temp", 21],
    ]);
    const payload = computeStation(
      { key: "bess1", bsc: ["BSC-1"], pcs: ["PCS-1"] },
      (id) => (id.startsWith("BSC") ? hot : healthyPcs),
      params,
    );
    expect(payload.ready).toBe(false);
    expect(payload.axes).toMatchObject({ tempOk: false });
  });

  it("PCS fault durumu hazırlığı düşürür", () => {
    const fault = rows([["PCS Operation Status", 6]]);
    const payload = computeStation(
      { key: "bess1", bsc: ["BSC-1"], pcs: ["PCS-1"] },
      (id) => (id.startsWith("BSC") ? healthyBsc : fault),
      params,
    );
    expect(payload.ready).toBe(false);
    expect(payload.axes).toMatchObject({ pcsReady: false });
  });

  it("veri yoksa güvenli varsayılan: ready=false, eksenler 'bilinmiyor' (undefined)", () => {
    const payload = computeStation(
      { key: "bess1", bsc: ["BSC-1"], pcs: ["PCS-1"] },
      () => [],
      params,
    );
    expect(payload.ready).toBe(false);
    expect(payload.poiMW).toBeUndefined();
    expect(payload.axes).toEqual({ bscOnline: undefined, pcsReady: undefined, tempOk: undefined });
  });

  it("eksik BSC satırı bscOnline'ı false değil undefined yapar (veri yok ≠ arıza)", () => {
    const payload = computeStation(
      { key: "bess1", bsc: ["BSC-1", "BSC-2"], pcs: ["PCS-1"] },
      (id) => (id === "BSC-1" ? healthyBsc : id === "BSC-2" ? [] : healthyPcs),
      params,
    );
    expect(payload.ready).toBe(false);
    expect(payload.axes).toEqual({ bscOnline: undefined, pcsReady: true, tempOk: true });
  });

  it("eksik PCS satırı pcsReady'yi undefined yapar", () => {
    const payload = computeStation(
      { key: "bess1", bsc: ["BSC-1"], pcs: ["PCS-1"] },
      (id) => (id.startsWith("BSC") ? healthyBsc : []),
      params,
    );
    expect(payload.ready).toBe(false);
    expect(payload.axes).toEqual({ bscOnline: true, pcsReady: undefined, tempOk: true });
  });

  it("BSC bu tier'da yoksa bscOnline 'bilinmiyor' (undefined) ve ready=false", () => {
    const payload = computeStation(
      { key: "bess1", bsc: [], pcs: ["PCS-1"] },
      (id) => (id.startsWith("BSC") ? healthyBsc : healthyPcs),
      params,
    );
    expect(payload.axes).toMatchObject({ bscOnline: undefined, pcsReady: true });
    expect(payload.ready).toBe(false);
    expect(payload.poiMW).toBe(0.5);
  });
});

describe("poiStep / applyPoiControl — kapalı çevrim kapıları", () => {
  const poi = { enabled: true, setpointMW: 10, deadbandMW: 0.2, maxStepMW: 0.5 };

  it("deadband içinde 0; kademe maxStep ile kırpılır", () => {
    expect(poiStep(0.1, poi)).toBe(0);
    expect(poiStep(2, poi)).toBe(0.5);
    expect(poiStep(-2, poi)).toBe(-0.5);
  });

  function host(rowsByDevice: Record<string, Row[]>) {
    const commands: Array<{ deviceId: string; command?: string; params?: Record<string, unknown> }> = [];
    const logs: Array<{ level: string; message: string }> = [];
    return {
      commands,
      logs,
      host: {
        tier: "site",
        snapshot: {
          devices: () => Object.keys(rowsByDevice),
          get: () => undefined,
          latest: (id: string) => rowsByDevice[id] ?? [],
        },
        actions: {
          command: async (input: { deviceId: string; command?: string; params?: Record<string, unknown> }) => {
            commands.push(input);
            return { success: true };
          },
          maneuver: async () => ({ ok: true }),
          operation: async () => ({ ok: true }),
          log: async (level: string, message: string) => {
            logs.push({ level, message });
          },
          notify: async () => undefined,
        },
        state: {},
        derived: { put: async () => undefined, get: async () => undefined },
        params: {},
        logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      } as unknown as ManagementHost,
    };
  }

  const pcsRows = (setpointKw: number, disKw = 1725, chgKw = 1725): Row[] =>
    rows([
      ["Active Power Setpoint", setpointKw],
      ["Max Allowable Discharging Power", disKw],
      ["Max Allowable Charging Power", chgKw],
    ]);

  it("kapalıysa hiç yazmaz", async () => {
    const h = host({});
    await applyPoiControl(h.host, { key: "b", bsc: [], pcs: ["PCS-1"] }, true, 9, { ...poi, enabled: false });
    expect(h.commands).toHaveLength(0);
  });

  it("ready değilse yazmaz", async () => {
    const h = host({ "PCS-1": pcsRows(0) });
    await applyPoiControl(h.host, { key: "b", bsc: [], pcs: ["PCS-1"] }, false, 9, poi);
    expect(h.commands).toHaveLength(0);
  });

  it("deadband içindeki hata yazmaz", async () => {
    const h = host({ "PCS-1": pcsRows(0) });
    await applyPoiControl(h.host, { key: "b", bsc: [], pcs: ["PCS-1"] }, true, 9.9, poi);
    expect(h.commands).toHaveLength(0);
  });

  it("kademe PCS'lere bölünür (discharge)", async () => {
    const h = host({ "PCS-1": pcsRows(0), "PCS-2": pcsRows(0) });
    const result = await applyPoiControl(h.host, { key: "b", bsc: [], pcs: ["PCS-1", "PCS-2"] }, true, 9, {
      ...poi,
      setpointMW: 10,
      maxStepMW: 0.4,
    });
    expect(result.applied).toBe(2);
    expect(h.commands).toEqual([
      { deviceId: "PCS-1", command: "discharge", params: { powerKw: 200 } },
      { deviceId: "PCS-2", command: "discharge", params: { powerKw: 200 } },
    ]);
  });

  it("negatif hedef charge komutuna, sıfır set_power_zero'ya gider", async () => {
    const h = host({ "PCS-1": pcsRows(-1000), "PCS-2": pcsRows(-1025) });
    await applyPoiControl(h.host, { key: "b", bsc: [], pcs: ["PCS-1", "PCS-2"] }, true, 10, {
      ...poi,
      setpointMW: 9.6,
      maxStepMW: 0.4,
    });
    expect(h.commands[0]).toMatchObject({ command: "charge", params: { powerKw: 1200 } });

    const zero = host({ "PCS-1": pcsRows(-100) });
    await applyPoiControl(zero.host, { key: "b", bsc: [], pcs: ["PCS-1"] }, true, 10, {
      ...poi,
      setpointMW: 10.1,
      deadbandMW: 0,
      maxStepMW: 0.1,
    });
    expect(zero.commands[0]).toMatchObject({ command: "set_power_zero" });
  });

  it("PCS limitleri hedefi kırpar", async () => {
    const h = host({ "PCS-1": pcsRows(1700, 1725) });
    await applyPoiControl(h.host, { key: "b", bsc: [], pcs: ["PCS-1"] }, true, 10, {
      ...poi,
      setpointMW: 11,
      maxStepMW: 0.5,
    });
    expect(h.commands[0]).toMatchObject({ command: "discharge", params: { powerKw: 1725 } });
  });
});

describe("GdPmsSiteExtension — onControl yayını", () => {  it("her istasyon için derived.put çağırır", async () => {
    const puts: Array<{ key: string; payload: Record<string, unknown> }> = [];
    const host = {
      tier: "site",
      snapshot: {
        devices: () => [],
        get: () => undefined,
        latest: (id: string) => (id.startsWith("BSC") ? healthyBsc : healthyPcs),
      },
      actions: {
        command: async () => ({ success: true }),
        maneuver: async () => ({ ok: true }),
        operation: async () => ({ ok: true }),
        log: async () => undefined,
        notify: async () => undefined,
      },
      state: {
        get: async () => undefined,
        put: async () => undefined,
        delete: async () => undefined,
      },
      market: { series: async () => [] },
      derived: {
        put: async (key: string, payload: Record<string, unknown>) => {
          puts.push({ key, payload });
        },
        get: async () => undefined,
      },
      params: {
        gdPmsSite: {
          stations: [
            { key: "bess1", bsc: ["BSC-1"], pcs: ["PCS-1"] },
            { key: "bess2", bsc: ["BSC-2"], pcs: ["PCS-2"] },
          ],
        },
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    } as unknown as ManagementHost;

    const extension = new GdPmsSiteExtension();
    await extension.activate(host);
    await extension.onControl(host, 1000);
    expect(puts.map((p) => p.key)).toEqual(["bess1", "bess2"]);
    expect(puts[0]!.payload).toMatchObject({ socAvg: 55, ready: true });
  });

  it("activate geçersiz parametrede fail-fast", async () => {
    const host = { params: {} } as unknown as ManagementHost;
    await expect(new GdPmsSiteExtension().activate(host)).rejects.toThrow();
  });
});

describe("readProgramParams — düz anahtarlardan program", () => {
  it("geçerli program çözülür", () => {
    const program = readProgramParams({
      programActive: true,
      programDir: "chg",
      programTargetSoc: 97,
      programStartedAt: 1700,
      programStation: "bess1",
      programUnits: "1,2",
    });
    expect(program).toEqual({
      active: true,
      dir: "chg",
      targetSoc: 97,
      startedAt: 1700,
      stationKey: "bess1",
      units: [1, 2],
    });
  });

  it("eksik/geçersiz alanlar → undefined", () => {
    expect(readProgramParams({})).toBeUndefined();
    expect(readProgramParams({ programActive: true, programDir: "x", programTargetSoc: 97, programUnits: "1" })).toBeUndefined();
    expect(readProgramParams({ programActive: true, programDir: "chg", programUnits: "1" })).toBeUndefined();
    expect(readProgramParams({ programActive: false, programDir: "dis", programTargetSoc: 3.5, programUnits: "" })).toBeUndefined();
  });
});

describe("evaluateProgram — SOC'a kadar şarj/deşarj denetimi", () => {
  const scopes = [unitScope(1, { key: "bess1", bsc: ["container-1:BSC-1", "container-1:BSC-2"], pcs: ["PCS-1", "PCS-2"] })];
  const rowsOf = (socs: Record<string, number>) => (deviceId: string) =>
    rows([
      ["BSC SOC", socs[deviceId] ?? 50],
      ["BSC SOH", 99],
    ]);
  const runtime = { startedAt: 1, stopped: [], completed: false };

  it("her bank hedefe ulaşınca o birim biter (chg ≥ target−0.005)", () => {
    const program = { active: true, dir: "chg" as const, targetSoc: 97, startedAt: 1, units: [1] };
    const hit = evaluateProgram(program, runtime, scopes, rowsOf({ "container-1:BSC-1": 97.2, "container-1:BSC-2": 97.1 }));
    expect(hit.progress[0]).toMatchObject({ unit: 1, done: true });
    expect(hit.newlyDone.map((s) => s.unit)).toEqual([1]);
    expect(hit.allDone).toBe(true);
    const miss = evaluateProgram(program, runtime, scopes, rowsOf({ "container-1:BSC-1": 55, "container-1:BSC-2": 55 }));
    expect(miss.progress[0]!.done).toBe(false);
    expect(miss.newlyDone).toEqual([]);
    expect(miss.allDone).toBe(false);
  });

  it("deşarjda hedef ≤ target+0.005", () => {
    const program = { active: true, dir: "dis" as const, targetSoc: 3.5, startedAt: 1, units: [1] };
    const hit = evaluateProgram(program, runtime, scopes, rowsOf({ "container-1:BSC-1": 3.2, "container-1:BSC-2": 3.4 }));
    expect(hit.allDone).toBe(true);
  });

  it("daha önce durdurulan birim tekrar durdurulmaz", () => {
    const program = { active: true, dir: "chg" as const, targetSoc: 97, startedAt: 1, units: [1] };
    const again = evaluateProgram(
      program,
      { startedAt: 1, stopped: [1], completed: false },
      scopes,
      rowsOf({ "container-1:BSC-1": 97.2, "container-1:BSC-2": 97.1 }),
    );
    expect(again.newlyDone).toEqual([]);
    expect(again.allDone).toBe(true);
  });

  /* AK-1.x — limit-kapalı tamamlama (FL02-PROGRAM-TAMAMLAMA SPEC). */
  const rowsWithLimits = (socs: Record<string, number>, limits: { chg?: number; dis?: number }) => (deviceId: string) =>
    rows([
      ["BSC SOC", socs[deviceId] ?? 50],
      ...(limits.chg !== undefined ? ([["Charge Power Limit", limits.chg, "kW"]] as Array<[string, unknown, string]>) : []),
      ...(limits.dis !== undefined ? ([["Discharge Power Limit", limits.dis, "kW"]] as Array<[string, unknown, string]>) : []),
    ] as Array<[string, unknown, string?]>);

  it("AK-1.1 — tabanda (3.5) deşarj limiti sıfırken birim tamamlanır", () => {
    const program = { active: true, dir: "dis" as const, targetSoc: 3.5, startedAt: 1, units: [1] };
    const out = evaluateProgram(
      program,
      runtime,
      scopes,
      rowsWithLimits({ "container-1:BSC-1": 3.62, "container-1:BSC-2": 3.71 }, { dis: 0 }),
    );
    expect(out.progress[0]).toMatchObject({ unit: 1, done: true });
    expect(out.allDone).toBe(true);
  });

  it("AK-1.2 — tavanda (97) şarj limiti sıfırken birim tamamlanır", () => {
    const program = { active: true, dir: "chg" as const, targetSoc: 97, startedAt: 1, units: [1] };
    const out = evaluateProgram(
      program,
      runtime,
      scopes,
      rowsWithLimits({ "container-1:BSC-1": 96.6, "container-1:BSC-2": 96.7 }, { chg: 0 }),
    );
    expect(out.progress[0]).toMatchObject({ unit: 1, done: true });
    expect(out.allDone).toBe(true);
  });

  it("AK-1.3 — limit açıkken Δ bandı tamamlamaz", () => {
    const program = { active: true, dir: "dis" as const, targetSoc: 50, startedAt: 1, units: [1] };
    const out = evaluateProgram(
      program,
      runtime,
      scopes,
      rowsWithLimits({ "container-1:BSC-1": 50.2, "container-1:BSC-2": 50.2 }, { dis: 1200 }),
    );
    expect(out.progress[0]!.done).toBe(false);
    expect(out.allDone).toBe(false);
  });

  it("AK-1.4 — limit satırı yoksa limit terimi kapalıdır", () => {
    const program = { active: true, dir: "dis" as const, targetSoc: 3.5, startedAt: 1, units: [1] };
    const out = evaluateProgram(program, runtime, scopes, rowsOf({ "container-1:BSC-1": 3.6, "container-1:BSC-2": 3.6 }));
    expect(out.progress[0]!.done).toBe(false);
  });

  it("AK-1.5 — canlı senaryo: SOC 3.68, 30065 ≈ 0.491 kW/BSC → etkin-sıfır, birim tamamlanır", () => {
    const program = { active: true, dir: "dis" as const, targetSoc: 3.5, startedAt: 1, units: [1] };
    const out = evaluateProgram(
      program,
      runtime,
      scopes,
      rowsWithLimits({ "container-1:BSC-1": 3.68, "container-1:BSC-2": 3.71 }, { dis: 0.491 }),
    );
    expect(out.progress[0]).toMatchObject({ unit: 1, done: true });
    expect(out.allDone).toBe(true);
  });

  it("AK-1.6 — BSC başına 1 kW eşiği aşılırsa tamamlanmaz", () => {
    const program = { active: true, dir: "dis" as const, targetSoc: 3.5, startedAt: 1, units: [1] };
    const out = evaluateProgram(
      program,
      runtime,
      scopes,
      rowsWithLimits({ "container-1:BSC-1": 3.68, "container-1:BSC-2": 3.71 }, { dis: 1.5 }),
    );
    expect(out.progress[0]!.done).toBe(false);
  });
});

describe("GdPmsSiteExtension — programStopAt (zaman/enerji sınırı)", () => {
  it("readProgramParams: programStopAt epoch sn olarak okunur", () => {
    const program = readProgramParams({
      programActive: true,
      programDir: "dis",
      programTargetSoc: 3.5,
      programUnits: "1",
      programStopAt: 1765800000,
    });
    expect(program?.stopAt).toBe(1765800000);
    const noStop = readProgramParams({
      programActive: true,
      programDir: "dis",
      programTargetSoc: 3.5,
      programUnits: "1",
      programStopAt: 0,
    });
    expect(noStop?.stopAt).toBeUndefined();
  });

  it("süre dolunca SOC hedefe ulaşmasa da PCS'ler durdurulur ve program completed olur", async () => {
    const commands: Array<{ deviceId: string; command?: string }> = [];
    const puts: Array<{ key: string; payload: Record<string, unknown> }> = [];
    const rowsByDevice: Record<string, Row[]> = {
      "container-1:BSC-1": rows([["BSC SOC", 62]]),
      "container-1:BSC-2": rows([["BSC SOC", 61]]),
      "PCS-1": healthyPcs,
      "PCS-2": healthyPcs,
    };
    const host = {
      tier: "site",
      snapshot: {
        devices: () => Object.keys(rowsByDevice),
        get: () => undefined,
        latest: (id: string) => rowsByDevice[id] ?? [],
      },
      actions: {
        command: async (input: { deviceId: string; command?: string }) => {
          commands.push(input);
          return { success: true };
        },
        maneuver: async () => ({ ok: true }),
        operation: async () => ({ ok: true }),
        log: async () => undefined,
        notify: async () => undefined,
      },
      state: {
        get: async () => undefined,
        put: async () => undefined,
        delete: async () => undefined,
      },
      derived: {
        put: async (key: string, payload: Record<string, unknown>) => puts.push({ key, payload }),
        get: async () => undefined,
      },
      params: {
        gdPmsSite: {
          stations: [
            {
              key: "bess1",
              bsc: ["container-1:BSC-1", "container-1:BSC-2"],
              pcs: ["PCS-1", "PCS-2"],
            },
          ],
        },
        programActive: true,
        programDir: "chg",
        programTargetSoc: 97,
        programStartedAt: 500,
        programStation: "bess1",
        programUnits: "1",
        // Geçmişte kalmış bitiş → süre kapısı açık.
        programStopAt: 1,
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    } as unknown as ManagementHost;

    const extension = new GdPmsSiteExtension();
    await extension.activate(host);
    await extension.onControl(host, 1000);

    const stopped = commands.filter((c) => c.command === "standby").map((c) => c.deviceId);
    expect(stopped.sort()).toEqual(["PCS-1", "PCS-2"]);
    expect(puts[0]!.payload.program).toMatchObject({
      state: "completed",
      dir: "chg",
      targetSoc: 97,
      units: [{ unit: 1, done: true }],
    });
  });
});

describe("GdPmsSiteExtension — program kapanışı (FL-03 Idle)", () => {
  it("hedefe ulaşan birimin PCS'lerine S06=0 + S19 yazar ve derived yayınlar", async () => {
    const commands: Array<{ deviceId: string; command?: string }> = [];
    const puts: Array<{ key: string; payload: Record<string, unknown> }> = [];
    const rowsByDevice: Record<string, Row[]> = {
      "container-1:BSC-1": rows([["BSC SOC", 97.4]]),
      "container-1:BSC-2": rows([["BSC SOC", 97.1]]),
      "PCS-1": healthyPcs,
      "PCS-2": healthyPcs,
    };
    const host = {
      tier: "site",
      snapshot: {
        devices: () => Object.keys(rowsByDevice),
        get: () => undefined,
        latest: (id: string) => rowsByDevice[id] ?? [],
      },
      actions: {
        command: async (input: { deviceId: string; command?: string }) => {
          commands.push(input);
          return { success: true };
        },
        maneuver: async () => ({ ok: true }),
        operation: async () => ({ ok: true }),
        log: async () => undefined,
        notify: async () => undefined,
      },
      state: {
        get: async () => undefined,
        put: async () => undefined,
        delete: async () => undefined,
      },
      derived: {
        put: async (key: string, payload: Record<string, unknown>) => puts.push({ key, payload }),
        get: async () => undefined,
      },
      params: {
        gdPmsSite: {
          stations: [
            {
              key: "bess1",
              bsc: ["container-1:BSC-1", "container-1:BSC-2"],
              pcs: ["PCS-1", "PCS-2"],
            },
          ],
        },
        programActive: true,
        programDir: "chg",
        programTargetSoc: 97,
        programStartedAt: 500,
        programStation: "bess1",
        programUnits: "1",
      },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    } as unknown as ManagementHost;

    const extension = new GdPmsSiteExtension();
    await extension.activate(host);
    await extension.onControl(host, 1000);

    const stopped = commands.filter((c) => c.command === "standby").map((c) => c.deviceId);
    expect(stopped.sort()).toEqual(["PCS-1", "PCS-2"]);
    expect(commands.some((c) => c.command === "set_power_zero")).toBe(true);
    expect(puts[0]!.payload.program).toMatchObject({
      state: "completed",
      dir: "chg",
      targetSoc: 97,
      units: [{ unit: 1, done: true }],
    });
  });
});

describe("rest gating — rest bitmeden birim yeni programa alınmaz", () => {
  it("full+rest sonrası yeni program aynı birimi içerirse 'blocked' olur ve komut yazmaz", async () => {
    const store = new Map<string, unknown>();
    const commands: Array<{ deviceId: string; command?: string }> = [];
    const puts: Array<{ key: string; payload: Record<string, unknown> }> = [];
    const rowsByDevice: Record<string, Row[]> = {
      "container-1:BSC-1": rows([["BSC SOC", 97.4]]),
      "container-1:BSC-2": rows([["BSC SOC", 97.3]]),
      "PCS-1": healthyPcs,
      "PCS-2": healthyPcs,
    };
    const baseParams = {
      gdPmsSite: {
        stations: [
          { key: "bess1", bsc: ["container-1:BSC-1", "container-1:BSC-2"], pcs: ["PCS-1", "PCS-2"] },
        ],
      },
      programActive: true,
      programDir: "chg",
      programTargetSoc: 97,
      programStartedAt: 1000,
      programStation: "bess1",
      programUnits: "1",
      programFull: "max",
      programRestOn: true,
      programRestH: 2,
    };
    const host = {
      tier: "site",
      snapshot: {
        devices: () => Object.keys(rowsByDevice),
        get: () => undefined,
        latest: (id: string) => rowsByDevice[id] ?? [],
      },
      actions: {
        command: async (input: { deviceId: string; command?: string }) => {
          commands.push(input);
          return { success: true };
        },
        maneuver: async () => ({ ok: true }),
        operation: async () => ({ ok: true }),
        log: async () => undefined,
        notify: async () => undefined,
      },
      state: {
        get: async (key: string) => store.get(key) as never,
        put: async (key: string, value: unknown) => void store.set(key, value),
        delete: async (key: string) => void store.delete(key),
      },
      derived: {
        put: async (key: string, payload: Record<string, unknown>) => puts.push({ key, payload }),
        get: async () => undefined,
      },
      params: baseParams,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    } as unknown as ManagementHost;

    const extension = new GdPmsSiteExtension();
    await extension.activate(host);
    await extension.onControl(host, 1000);
    // Full + rest → program 'rest', rest state yazıldı.
    expect(puts[0]!.payload.program).toMatchObject({ state: "rest" });
    expect(puts[0]!.payload.rest).toBeDefined();
    expect(store.get("rest")).toBeDefined();
    const commandsAfterRest = commands.length;

    // Aynı program rest fazını sürdürür (blocked DEĞİL).
    await extension.onControl(host, 1000);
    expect(puts.at(-1)!.payload.program).toMatchObject({ state: "rest" });
    expect(commands.length).toBe(commandsAfterRest);

    // Yeni program aynı birimi içeriyor → rest bitmeden blocked, komut YOK.
    host.params = { ...baseParams, programStartedAt: 2000 } as never;
    await extension.onControl(host, 1000);
    const last = puts.at(-1)!.payload.program as Record<string, unknown>;
    expect(last).toMatchObject({ state: "blocked", reason: "rest" });
    expect(commands.length).toBe(commandsAfterRest);
  });
});

describe("Plant controller — arbitraj / tepe kesme (v1)", () => {
  const arbParams = (overrides: Record<string, unknown> = {}) =>
    readPlantControlParams({
      plantMode: "arb",
      plantArbMW: 2,
      plantArbSocMax: 90,
      plantReserveSoc: 10,
      plantRulePtfOn: true,
      plantRulePtfOp: ">",
      plantRulePtfVal: 2000,
      plantRulePtfAct: "dis",
      plantRulePtfMw: 1.5,
      ...overrides,
    });

  it("readPlantControlParams: düz anahtarlar + geçersiz mod → manual", () => {
    const p = arbParams();
    expect(p.mode).toBe("arb");
    expect(p.rules.ptf).toMatchObject({ on: true, op: ">", value: 2000, act: "dis", mw: 1.5 });
    expect(readPlantControlParams({ plantMode: "x" }).mode).toBe("manual");
    expect(readPlantControlParams({}).rules).toEqual({});
  });

  it("PTF koşulu doğruysa deşarj kararı; güç maxMW ile sınırlı", () => {
    const p = arbParams({ plantArbMW: 1 });
    const d = evaluatePlantControl(p, { ptf: 2500 }, 55);
    expect(d).toMatchObject({ active: true, dir: "dis", mw: 1, rule: "ptf" });
    const off = evaluatePlantControl(p, { ptf: 1500 }, 55);
    expect(off.active).toBe(false);
    expect(off.reason).toBe("no_condition");
  });

  it("öncelik: SMF kuralı PTF'den önce değerlendirilir; PTF yoksa SMF kullanılır", () => {
    const p = readPlantControlParams({
      plantMode: "arb",
      plantArbMW: 3,
      plantRuleSmfOn: true,
      plantRuleSmfOp: "<",
      plantRuleSmfVal: 1800,
      plantRuleSmfAct: "chg",
      plantRuleSmfMw: 1,
      plantRulePtfOn: true,
      plantRulePtfOp: ">",
      plantRulePtfVal: 0,
      plantRulePtfAct: "dis",
      plantRulePtfMw: 2,
    });
    const d = evaluatePlantControl(p, { ptf: 3000, smf: 1500 }, 55);
    expect(d).toMatchObject({ active: true, dir: "chg", mw: 1, rule: "smf" });
    const noSmf = evaluatePlantControl(p, { ptf: 3000 }, 55);
    expect(noSmf).toMatchObject({ active: true, dir: "dis", mw: 2, rule: "ptf" });
  });

  it("SOC penceresi: şarjda arbSocMax, deşarjda reserveSoc bloğu", () => {
    const p = arbParams();
    expect(evaluatePlantControl(p, { ptf: 2500 }, 9.5).reason).toBe("soc_reserve");
    expect(evaluatePlantControl(p, { ptf: 2500 }, 9.5).active).toBe(false);
    const chg = arbParams({ plantRulePtfAct: "chg", plantRulePtfOp: "<", plantRulePtfVal: 900 });
    expect(evaluatePlantControl(chg, { ptf: 800 }, 92)).toMatchObject({
      active: false,
      reason: "soc_max",
    });
  });

  it("tepe kesme: PoC eşik üstü → şarj, altı → deşarj, bant içi → 0", () => {
    const p = readPlantControlParams({ plantMode: "peak", plantPeakMW: 10, plantArbMW: 5 });
    expect(evaluatePlantControl(p, { poi0: 13 }, 50)).toMatchObject({ active: true, dir: "chg", mw: 3 });
    expect(evaluatePlantControl(p, { poi0: 7 }, 50)).toMatchObject({ active: true, dir: "dis", mw: 3 });
    expect(evaluatePlantControl(p, { poi0: 10.05 }, 50).active).toBe(false);
    expect(evaluatePlantControl(p, {}, 50).reason).toBe("no_poc");
  });

  it("manuel modda hiçbir koşul yazmaz", () => {
    expect(evaluatePlantControl(readPlantControlParams({}), { ptf: 9999 }, 50)).toMatchObject({
      active: false,
      mode: "manual",
    });
  });

  it("applyPlantControl: kararı PCS komutlarına yazar, aynı hedefi tekrar yazmaz", async () => {
    const commands: Array<{ deviceId: string; command?: string; params?: Record<string, unknown> }> = [];
    const store = new Map<string, unknown>();
    const host = {
      tier: "site",
      snapshot: { devices: () => [], get: () => undefined, latest: () => [] },
      actions: {
        command: async (input: { deviceId: string; command?: string; params?: Record<string, unknown> }) => {
          commands.push(input);
          return { success: true };
        },
        maneuver: async () => ({ ok: true }),
        operation: async () => ({ ok: true }),
        log: async () => undefined,
        notify: async () => undefined,
      },
      state: {
        get: async (key: string) => store.get(key),
        put: async (key: string, value: unknown) => store.set(key, value),
        delete: async (key: string) => store.delete(key),
      },
      derived: { put: async () => undefined, get: async () => undefined },
      params: {},
      market: { series: async () => [] },
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    } as unknown as ManagementHost;
    const station = { key: "bess1", bsc: [], pcs: ["PCS-1", "PCS-3"] };
    const decision = { active: true, mode: "arb" as const, dir: "dis" as const, mw: 2, rule: "ptf" as const };
    await applyPlantControl(host, station, decision);
    expect(commands.map((c) => `${c.deviceId}:${c.command}:${c.params?.powerKw}`)).toEqual([
      "PCS-1:discharge:1000",
      "PCS-3:discharge:1000",
    ]);
    const second = await applyPlantControl(host, station, decision);
    expect(second.applied).toBe(0);
    expect(commands).toHaveLength(2);
    await applyPlantControl(host, station, { ...decision, active: false, mw: 0 });
    expect(commands.filter((c) => c.command === "set_power_zero")).toHaveLength(2);
  });
});
