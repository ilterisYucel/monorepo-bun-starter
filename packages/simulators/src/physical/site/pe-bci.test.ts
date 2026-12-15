// Power Electronics PCSK 4390 + BCI (pe-bci) — saha üretimi, BCI başlatma sırası, güç
// dağıtımı ve PMS-02 / PMS-06 manevra register dizileri (SPEC SIMULATOR-PE-BCI UC-1..UC-5).
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { expandSite, normalizeSiteSpec, type SiteSpec } from "./site-config";
import { Plant } from "./plant";
import { BSC_STATE } from "../models/bsc";
import { INV_STATE, INV_FAULT } from "../models/pcs-pe";
import { BCI } from "../models/bci";

const findRepoRoot = (start: string): string => {
  let dir = start;
  while (!existsSync(join(dir, "configs")) && dir !== dirname(dir)) dir = dirname(dir);
  return dir;
};
const repoRoot = findRepoRoot(__dirname);
const templatesDir = join(repoRoot, "configs");

const siteOf = (over: Partial<SiteSpec> = {}): SiteSpec =>
  normalizeSiteSpec({
    name: "pe-test",
    templatesDir,
    containers: { count: 1, bscPerContainer: 2, racksPerBsc: 8, hvacPerContainer: 8, hvacZoneMap: "per-bus", aux: { cb: true, dcMeter: true, dcOutput: 2, pm5340: true, imd: true, fss: true, controlPanelIo: true } },
    pcs: { type: "pe-bci", perContainer: 1 },
    mv: { stations: [{ id: "DEMO-MV-1", incomer: ["H01"], feeders: { H04: [1] } }] },
    ...over,
  } as SiteSpec);

const mk = (over: Partial<SiteSpec> = {}): Plant => {
  const p = new Plant(expandSite(siteOf(over), repoRoot));
  p.assist.hvacServerTemps = true;
  for (const h of p.hvacs.values()) h.write(0x202, 1);
  return p;
};
const run = (p: Plant, seconds: number): void => {
  for (let t = 0; t < seconds; t += 5) {
    p.advance(5);
    (p as unknown as { runAssist(): void }).runAssist();
    p.bcis.get("PCS-1")?.touch(); // SCADA (PMS) her döngüde okur
  }
};
const w = (p: Plant, addr: number, v: number): void => {
  void p.device("PCS-1").face.writeWords(addr, [v & 0xffff], 16);
};
const r = async (p: Plant, addr: number, n = 1): Promise<number[]> => (await p.device("PCS-1").face.readWords("holding", addr, n)) as number[];
const s16 = (x: number): number => (x >= 0x8000 ? x - 0x10000 : x);
const pctRaw = (pct: number): number => Math.round(pct * 100);

/** FL-PMS-03 C hazırlık: 84 = 1, 77 = 0, 82 = 0, (DC kesici zaten kapalı), 76 = 1. */
const prepare = (p: Plant): void => {
  w(p, BCI.ENABLE_SCADA, 1);
  w(p, BCI.P_REF, 0);
  w(p, BCI.Q_REF, 0);
  w(p, BCI.START_SYSTEM, 1);
  run(p, 120);
};

describe("UC-4 saha üretimi (pcs.type = pe-bci)", () => {
  it("konteyner başına tek PCS; BSC'ler DC girişlerine (bara 1, 2) bağlı; konnektör yok", () => {
    const m = expandSite(siteOf({ containers: { ...siteOf().containers, count: 3 }, mv: { stations: [{ id: "DEMO-MV-1", incomer: ["H01"], feeders: { H04: [1, 2], H05: [3] } }] } }), repoRoot);
    const pcs = m.devices.filter((d) => d.type === "pe-bci-pcs");
    expect(pcs.map((d) => d.key)).toEqual(["PCS-1", "PCS-3", "PCS-5"]);
    expect(m.devices.filter((d) => d.type === "wattox-pcs")).toHaveLength(0);
    expect(pcs[2]!.buses).toEqual(["C3.BSC-1", "C3.BSC-2"]);
    expect(pcs[2]!.feeder).toEqual({ station: "DEMO-MV-1", cell: "H05" });
    const b2 = m.devices.find((d) => d.key === "C2.BSC-2")!;
    expect(b2.pair).toBe("PCS-3");
    expect(b2.busbar).toBe(2);
    expect(b2.connector).toBeUndefined();
    expect((b2.config as unknown as Record<string, unknown>)["connector"]).toBeUndefined();
    expect(pcs[0]!.config.telemetry.find((t) => t.name === "Start System")!.registerAddress).toBe(76);
  });

  it("pe-bci'de perContainer 2 reddedilir; bilinmeyen tür reddedilir; varsayılan wattox korunur", () => {
    expect(() => siteOf({ pcs: { type: "pe-bci", perContainer: 2 } })).toThrow(/pe-bci/);
    expect(() => siteOf({ pcs: { type: "abb" as never, perContainer: 1 } })).toThrow(/bilinmiyor/);
    expect(normalizeSiteSpec({ name: "x", templatesDir } as SiteSpec).pcs).toEqual({ type: "wattox", perContainer: 2 });
  });
});

describe("UC-2 BCI başlatma / durdurma (FL-PMS-03 hazırlık, FL-PMS-02 Stop)", () => {
  it("76 = 1 → BSC Start + Close (BCI yazar), Inverter Start Delay sonra 3003 = 12 ON", async () => {
    const p = mk();
    const bci = p.bcis.get("PCS-1")!;
    expect((await r(p, BCI.INV_STATUS))[0]).not.toBe(INV_STATE.ON);
    prepare(p);
    for (const k of ["C1.BSC-1", "C1.BSC-2"]) {
      const b = p.bscs.get(k)!;
      expect(b.state).toBe(BSC_STATE.NORMAL);
      expect(b.online.length).toBe(8);
      expect(b.holding.get(40000)).toBeGreaterThan(0); // heartbeat'i BCI yazıyor
    }
    expect(bci.seq).toBe("running");
    expect((await r(p, BCI.INV_STATUS))[0]).toBe(INV_STATE.ON);
    expect((await r(p, 423))[0]).toBe(1);
    expect((await r(p, 523))[0]).toBe(1);
    expect((await r(p, BCI.SCADA_COMMS))[0]).toBe(0);
  });

  it("şarj +%10 → 3159 ≈ −439 kW; iki bara da şarj olur (akım < 0); deşarj −%10 → +", async () => {
    const p = mk();
    prepare(p);
    w(p, BCI.P_REF, pctRaw(10));
    run(p, 20);
    const pAc = s16((await r(p, 3159))[0]!);
    expect(pAc).toBeLessThan(-400);
    expect(pAc).toBeGreaterThan(-460);
    expect(s16((await r(p, 3124))[0]!)).toBeLessThan(0);
    expect(s16((await r(p, 3129))[0]!)).toBeLessThan(0);
    expect(p.bscs.get("C1.BSC-1")!.sectionCurrent).toBeGreaterThan(0); // BSC: + = şarj
    w(p, BCI.P_REF, pctRaw(-10));
    run(p, 20);
    expect(s16((await r(p, 3159))[0]!)).toBeGreaterThan(400);
  });

  it("Multi P (101 = 1): bara 1 şarj, bara 2 boşta", async () => {
    const p = mk();
    prepare(p);
    w(p, BCI.MULTI_P, 1);
    w(p, BCI.P_REF_BUS, pctRaw(10));
    w(p, BCI.P_REF_BUS + 1, 0);
    run(p, 20);
    expect(s16((await r(p, 3124))[0]!)).toBeLessThan(-50);
    expect(Math.abs(s16((await r(p, 3129))[0]!))).toBeLessThanOrEqual(1);
  });

  it("FL-PMS-02 Stop: 77 = 0 → akım 30 s içinde ±0.5 A × online raf altına iner", async () => {
    const p = mk();
    prepare(p);
    w(p, BCI.P_REF, pctRaw(20));
    run(p, 20);
    w(p, BCI.P_REF, 0);
    run(p, 30);
    for (const k of ["C1.BSC-1", "C1.BSC-2"]) {
      const b = p.bscs.get(k)!;
      expect(Math.abs(b.sectionCurrent)).toBeLessThanOrEqual(0.5 * b.online.length);
    }
  });

  it("76 = 0: invertör Off, Battery Stop Delay sonra BSC kontaktörleri açılır", async () => {
    const p = mk();
    prepare(p);
    w(p, BCI.START_SYSTEM, 0);
    run(p, 60);
    expect((await r(p, BCI.INV_STATUS))[0]).toBe(INV_STATE.OFF);
    expect(p.bscs.get("C1.BSC-1")!.online.length).toBe(0);
    expect(p.bcis.get("PCS-1")!.seq).toBe("off");
  });

  it("SCADA zaman aşımı (137): istek gelmezse 73 = 1 ve güç 0", async () => {
    const p = mk();
    prepare(p);
    w(p, BCI.P_REF, pctRaw(10));
    w(p, BCI.SCADA_TIMEOUT, 1);
    const bci = p.bcis.get("PCS-1")!;
    bci.scadaLastRequestWall = Date.now() - 5000;
    p.advance(10);
    expect(bci.scadaCommsFailed()).toBe(true);
    expect(Math.abs(bci.inv.pAc)).toBeLessThan(1);
  });
});

describe("UC-2 acil durdurma ve Recovery (FL-PMS-07)", () => {
  it("2501 = 1 → F56, BSC Emergency; 2501 = 0 + 170 + 421/521 → yeniden başlatılabilir", async () => {
    const p = mk();
    prepare(p);
    w(p, BCI.EMERGENCY_STOP, 1);
    run(p, 5);
    expect((await r(p, BCI.INV_STATUS))[0]).toBe(INV_STATE.FAULT);
    expect((await r(p, BCI.INV_FAULT))[0]).toBe(INV_FAULT.ESTOP);
    expect(p.bscs.get("C1.BSC-1")!.state).toBe(BSC_STATE.EMERGENCY);
    w(p, BCI.EMERGENCY_STOP, 0);
    w(p, BCI.INV_RESET, 1);
    w(p, 421, 1);
    w(p, 521, 1);
    run(p, 180);
    expect((await r(p, BCI.INV_FAULT))[0]).toBe(0);
    expect((await r(p, BCI.INV_STATUS))[0]).toBe(INV_STATE.ON);
  });

  it("şebeke yok (H04 açık) iken ON → F31 anti-islanding", async () => {
    const p = mk();
    prepare(p);
    const bci = p.bcis.get("PCS-1")!;
    bci.inv.grid = { present: false, vLL: 0, hz: 0 };
    bci.inv.step(0.1, [{ vDc: 1300, chargeLimitKw: 1000, dischargeLimitKw: 1000 }, { vDc: 1300, chargeLimitKw: 1000, dischargeLimitKw: 1000 }], { pBusKw: [0, 0], qKvar: 0, rampUpKwS: 4390, rampDownKwS: 4390, pLimitKw: 4390, sLimitKva: 4390 });
    expect(bci.inv.state).toBe(INV_STATE.FAULT);
    expect(bci.inv.fault).toBe(INV_FAULT.GRID_LOST);
  });
});

describe("UC-5 FL-PMS-06 kalibrasyon — 0.05 CP şarj", () => {
  it("77 = +4.1 % ≈ 178 kW konteyner şarjı (iki bara toplamı)", async () => {
    const p = mk();
    prepare(p);
    w(p, BCI.P_REF, pctRaw(4.06));
    run(p, 20);
    const pAc = -s16((await r(p, 3159))[0]!);
    expect(pAc).toBeGreaterThan(170);
    expect(pAc).toBeLessThan(186);
  });
});

describe("UC-3 BCI Modbus yüzü", () => {
  it("BESS kopyaları (8037 / 9037 blokları) BSC'yi yansıtır; 86 istasyon SoC", async () => {
    const p = mk();
    prepare(p);
    const [strings, status] = await r(p, 8037, 2);
    expect(strings).toBe(8);
    expect(status).toBe(BSC_STATE.NORMAL);
    const soc = (await r(p, 8043))[0]! / 100;
    expect(soc).toBeGreaterThan(40);
    expect(soc).toBeLessThan(70);
    expect((await r(p, 9037))[0]).toBe(8);
    const vMax = (await r(p, 8046))[0]! / 1000;
    expect(vMax).toBeGreaterThan(3.0);
    expect(vMax).toBeLessThan(3.6);
    expect((await r(p, BCI.STATION_SOC))[0]! / 100).toBeCloseTo(soc, 0);
  });

  it("salt-okunur 3003'e yazım gercek profilde 0x02", async () => {
    const p = mk({ sim: { ...siteOf().sim, profile: "gercek" } });
    await expect(Promise.resolve().then(() => p.device("PCS-1").face.writeWords(3003, [1], 16))).rejects.toBeTruthy();
  });
});
