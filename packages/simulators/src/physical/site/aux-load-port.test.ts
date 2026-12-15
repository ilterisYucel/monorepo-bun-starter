// UC-1 / T-2 — Konteyner AUX yükü → PM5340 (SPEC SIMULATOR-SAHA-KATMANI AK-1.1..1.4).
//
// İki katman: (1) `AuxLoadPort` birim testi — elle yayınlanan bileşen sinyalleri; (2) Plant entegrasyonu —
// yayıncı (Plant) + tüketici (port) zinciri. Aşama 2'de (iskelet) hedef AK testleri KIRMIZI, kontrol testleri YEŞİL.
import { describe, expect, it, vi } from "vitest";
import { DemoMvStationSimulator } from "../../demo-mv-station";
import { EnergyAnalyzerSimulator, type EnergyAnalyzerMeasurements } from "../../energy-analyzer";
import { ControlPanelIoSimulator } from "../../control-panel-io";
import { COILS as MV_COILS } from "../../demo-mv-station/register-map";
import { PipeSet } from "../link/pipe";
import { buildPlant, pipeNumber, readFloat, run, startString } from "../conformance/chain-harness";
import { AUX_SIGNAL, AuxLoadPort } from "./aux-ports";

const C = "C1";
/** PM5340 INPUT adresleri (energy-analyzer/register-map#INPUT). */
const REG = { p: 3059, q: 3067, s: 3075, pf: 3083, i: 3009, vll: 3025, vln: 3035, hz: 3109, energy: 2699 } as const;

function pipesWith(values: Record<string, unknown>): PipeSet {
  const pipes = new PipeSet();
  for (const [name, value] of Object.entries(values)) pipes.publish({ name, value, tick: 0, source: "test" });
  pipes.commit();
  return pipes;
}

/** Bileşen sinyalleri (kW): HVAC 24 + fan 1,0 + kontrol 1,52 + DC CB 0,132 + aydınlatma. */
const components = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  [AUX_SIGNAL.auxHvacKw(C)]: 24,
  [AUX_SIGNAL.auxFanKw(C)]: 1.0,
  [AUX_SIGNAL.auxControlKw(C)]: 1.52,
  [AUX_SIGNAL.auxDcCbKw(C)]: 0.132,
  [AUX_SIGNAL.auxLightingKw(C)]: 0,
  [AUX_SIGNAL.auxEnergized(C)]: true,
  ...over,
});
const SUM = 24 + 1.0 + 1.52 + 0.132;

type FakeMeter = EnergyAnalyzerSimulator & { setMeasurements: ReturnType<typeof vi.fn> };
const fakeMeter = (): FakeMeter => ({ setMeasurements: vi.fn() }) as unknown as FakeMeter;
const written = (m: FakeMeter): EnergyAnalyzerMeasurements => {
  expect(m.setMeasurements, "port PM5340'a ölçüm yazmalı").toHaveBeenCalled();
  return m.setMeasurements.mock.calls[0]![0] as EnergyAnalyzerMeasurements;
};

describe("AuxLoadPort (birim)", () => {
  it("AK-1.1: AUX toplamı bileşen toplamına ± %5 eşittir", () => {
    const total = new AuxLoadPort(pipesWith(components())).totalKw(C, 0);
    expect(total, "AUX toplamı hesaplanmalı").not.toBeUndefined();
    expect(Math.abs(total! - SUM) / SUM).toBeLessThan(0.05);
  });

  it("AK-1.2: PM5340'a yazılan ölçümler formülle tutarlı (P = toplam, Q = 0,32·P, V = 400 − 0,02·P, I = S/(√3·V))", () => {
    const meter = fakeMeter();
    new AuxLoadPort(pipesWith(components())).apply(meter, C, 0);
    const m = written(meter);
    expect(Math.abs(m.activePowerKw - SUM) / SUM, "3059 P").toBeLessThan(0.05);
    expect(m.reactivePowerKvar, "3067 Q").toBeCloseTo(0.32 * m.activePowerKw, 1);
    expect(m.apparentPowerKva, "3075 S").toBeCloseTo(Math.hypot(m.activePowerKw, m.reactivePowerKvar), 1);
    expect(m.powerFactor, "3083 PF").toBeCloseTo(m.activePowerKw / m.apparentPowerKva, 2);
    expect(Math.abs(m.voltageLL - (400 - 0.02 * m.activePowerKw)), "3025 V (gürültü ± 5 V)").toBeLessThanOrEqual(5);
    expect(m.voltageLN, "3035 V LN").toBeCloseTo(m.voltageLL / Math.sqrt(3), 0);
    expect(m.currentA, "3009 I").toBeCloseTo((m.apparentPowerKva * 1000) / (Math.sqrt(3) * m.voltageLL), 0);
    expect(Math.abs(m.frequencyHz - 50), "3109 Hz").toBeLessThan(0.5);
  });

  it("AK-1.2: sinyal yoksa PM5340'a dokunulmaz (mock davranışı korunur)", () => {
    const meter = fakeMeter();
    new AuxLoadPort(pipesWith({})).apply(meter, C, 0);
    expect(meter.setMeasurements).not.toHaveBeenCalled();
    expect(new AuxLoadPort(pipesWith({})).totalKw(C, 0)).toBeUndefined();
  });

  it("AK-1.3: AUX enerjisizken PM5340 ölçümleri 0'a çekilir", () => {
    const meter = fakeMeter();
    new AuxLoadPort(pipesWith(components({ [AUX_SIGNAL.auxEnergized(C)]: false }))).apply(meter, C, 0);
    const m = written(meter);
    expect(m.activePowerKw).toBe(0);
    expect(m.reactivePowerKvar).toBe(0);
    expect(m.apparentPowerKva).toBe(0);
    expect(m.currentA).toBe(0);
    expect(m.voltageLL).toBe(0);
    expect(m.voltageLN).toBe(0);
  });

  it("AK-1.4: aydınlatma (0,15 kW) toplamı tam 0,15 kW artırır", () => {
    const closed = new AuxLoadPort(pipesWith(components())).totalKw(C, 0);
    const open = new AuxLoadPort(pipesWith(components({ [AUX_SIGNAL.auxLightingKw(C)]: 0.15 }))).totalKw(C, 0);
    expect(closed, "toplam hesaplanmalı").not.toBeUndefined();
    expect(open! - closed!).toBeCloseTo(0.15, 3);
  });
});

describe("PM5340 ölçüm enjeksiyon yüzü (EnergyAnalyzerSimulator#setMeasurements)", () => {
  const injected: EnergyAnalyzerMeasurements = {
    activePowerKw: 30,
    reactivePowerKvar: 9.6,
    apparentPowerKva: 31.5,
    powerFactor: 0.95,
    currentA: 45.5,
    voltageLL: 399.4,
    voltageLN: 230.6,
    frequencyHz: 50.01,
  };

  it("AK-1.2: enjekte ölçümler kayıtlara aynen yansır (3059/3067/3075/3083/3009/3025/3035/3109)", () => {
    const sim = new EnergyAnalyzerSimulator({ deviceId: "PM5340-1" });
    sim.setMeasurements(injected);
    expect(readFloat(sim, REG.p)).toBeCloseTo(30, 2);
    expect(readFloat(sim, REG.q)).toBeCloseTo(9.6, 2);
    expect(readFloat(sim, REG.s)).toBeCloseTo(31.5, 2);
    expect(readFloat(sim, REG.pf)).toBeCloseTo(0.95, 3);
    expect(readFloat(sim, REG.i)).toBeCloseTo(45.5, 2);
    expect(readFloat(sim, REG.vll)).toBeCloseTo(399.4, 1);
    expect(readFloat(sim, REG.vln)).toBeCloseTo(230.6, 1);
    expect(readFloat(sim, REG.hz)).toBeCloseTo(50.01, 2);
  });

  it("AK-1.2: enjekte ölçümler tick ile ezilmez ve ihracat enerjisi (2699) entegre edilir", () => {
    const sim = new EnergyAnalyzerSimulator({ deviceId: "PM5340-1" });
    sim.setMeasurements(injected);
    const e0 = readFloat(sim, REG.energy);
    for (let k = 0; k < 360; k++) sim.tick(5); // 30 dk
    expect(readFloat(sim, REG.p), "tick sonrası 3059").toBeCloseTo(30, 2);
    expect(readFloat(sim, REG.energy) - e0, "30 dk × 30 kW = 15 kWh").toBeCloseTo(15, 0);
  });

  it("AK-1.2: enjeksiyon yapılmamış cihaz mock davranışında kalır (sinyal yok → mevcut değer)", () => {
    const sim = new EnergyAnalyzerSimulator({ deviceId: "PM5340-1" });
    sim.tick(1);
    expect(readFloat(sim, REG.p), "mock 3059 (kW)").toBeGreaterThan(30);
    expect(Number.isFinite(readFloat(sim, REG.vll))).toBe(true);
  });
});

describe("Plant → AuxLoadPort → PM5340 (entegrasyon)", () => {
  /** 8 HVAC soğutmada, PCS tam güçte (deşarj) — GWT AK-1.1 girdisi. */
  const loaded = () => {
    const p = buildPlant();
    startString(p, 1, 1, 1725);
    run(p, 60);
    return p;
  };
  const components_ = (p: ReturnType<typeof buildPlant>) => ({
    hvac: pipeNumber(p, AUX_SIGNAL.auxHvacKw(C)),
    fan: pipeNumber(p, AUX_SIGNAL.auxFanKw(C)),
    control: pipeNumber(p, AUX_SIGNAL.auxControlKw(C)),
    dccb: pipeNumber(p, AUX_SIGNAL.auxDcCbKw(C)),
    light: pipeNumber(p, AUX_SIGNAL.auxLightingKw(C)),
    total: pipeNumber(p, AUX_SIGNAL.auxKw(C)),
  });
  const pm = (p: ReturnType<typeof buildPlant>) => p.legacySim<EnergyAnalyzerSimulator>(`${C}.PM5340-1`)!;

  it("AK-1.1: 8 HVAC soğutmada + PCS tam güçte AUX toplamı bileşen toplamına ± %5 eşittir", () => {
    const c = components_(loaded());
    expect(c.hvac, "HVAC elektrik gücü yayınlanmalı").toBeGreaterThan(5);
    expect(c.fan, "raf fanı yayınlanmalı").toBeGreaterThan(0);
    expect(c.control, "kontrol (UPS) yükü ≈ 1,52 kW (GDESS AUX tablosu)").toBeCloseTo(1.52, 1);
    expect(c.dccb, "DC CB kontrolörleri ≈ 0,132 kW").toBeCloseTo(0.132, 2);
    const sum = c.hvac + c.fan + c.control + c.dccb + c.light;
    expect(Math.abs(c.total - sum) / sum).toBeLessThan(0.05);
  }, 120_000);

  it("AK-1.2: aux sinyalleri yayındayken PM5340 3059 AUX toplamına ± %5 eşittir", () => {
    const p = loaded();
    const total = pipeNumber(p, AUX_SIGNAL.auxKw(C));
    expect(total, "AUX toplamı yayınlanmalı").toBeGreaterThan(5);
    expect(Math.abs(readFloat(pm(p), REG.p) - total) / total).toBeLessThan(0.05);
  }, 120_000);

  it("AK-1.2 (kenar): PM5340 tanımsız konteynerde port atlanır — hata yok, AUX toplamı yine yayınlanır", () => {
    const p = buildPlant({ aux: { pm5340: false } });
    expect(() => run(p, 20)).not.toThrow();
    expect(p.legacySim(`${C}.PM5340-1`)).toBeUndefined();
    expect(pipeNumber(p, AUX_SIGNAL.auxKw(C)), "aux.C1.kw yayını (UC-3 girdisi)").toBeGreaterThan(0);
  }, 60_000);

  it("AK-1.3: AUX enerjisiz → aux.C1.energized = false, PM5340 3059/3067/3075/3009/3025/3035 = 0", () => {
    const p = loaded();
    expect(readFloat(pm(p), REG.p), "ön koşul: AUX yükü var").toBeGreaterThan(5);
    p.legacySim<DemoMvStationSimulator>("DEMO-MV-1")!.writeCoil(MV_COILS.H01_OPEN, true);
    run(p, 10);
    expect(p.pipes.read(AUX_SIGNAL.auxEnergized(C))?.value, "aux.C1.energized").toBe(false);
    for (const [name, addr] of Object.entries({ p: REG.p, q: REG.q, s: REG.s, i: REG.i, vll: REG.vll, vln: REG.vln })) {
      expect(readFloat(pm(p), addr), `PM5340 ${name}`).toBe(0);
    }
  }, 120_000);

  it("AK-1.3: AUX enerjisiz → tüm HVAC'lar 0x1000 = 3 (Fault); HVAC yükü 0, kontrol yükü sürer", () => {
    const p = loaded();
    expect(p.hvacs.get(`${C}.HVAC-1`)!.read(0x1000), "ön koşul: HVAC çalışıyor").toBe(2);
    p.legacySim<DemoMvStationSimulator>("DEMO-MV-1")!.writeCoil(MV_COILS.H01_OPEN, true);
    run(p, 10);
    for (let k = 1; k <= 8; k++) expect(p.hvacs.get(`${C}.HVAC-${k}`)!.read(0x1000), `HVAC-${k} 0x1000`).toBe(3);
    expect(pipeNumber(p, AUX_SIGNAL.auxHvacKw(C)), "HVAC yükü").toBe(0);
    expect(pipeNumber(p, AUX_SIGNAL.auxControlKw(C)), "kontrol yükü sürer").toBeGreaterThan(1);
  }, 120_000);

  it("AK-1.4: CP-IO DI0 (batarya kapısı) açıkken aydınlatma 0,15 kW eklenir, kapalıyken 0", () => {
    const p = buildPlant();
    run(p, 10);
    const cpio = p.legacySim<ControlPanelIoSimulator>(`${C}.CONTROL-PANEL-IO-1`)!;
    expect(pipeNumber(p, AUX_SIGNAL.auxLightingKw(C)), "kapı kapalı").toBe(0);
    const closedTotal = pipeNumber(p, AUX_SIGNAL.auxKw(C));
    cpio.setDoorState({ batteryOpen: true, panelOpen: false });
    run(p, 10);
    expect(pipeNumber(p, AUX_SIGNAL.auxLightingKw(C)), "kapı açık").toBeCloseTo(0.15, 3);
    expect(pipeNumber(p, AUX_SIGNAL.auxKw(C)) - closedTotal, "toplam artışı").toBeCloseTo(0.15, 1);
  }, 60_000);

  it("AK-1.1 (kenar): online raf yokken raf fanı yükü × 0,05 (boşta online raflara göre)", () => {
    const idleOnline = buildPlant();
    startString(idleOnline, 1, 1, 0);
    startString(idleOnline, 1, 2, 0);
    run(idleOnline, 20);
    const noRacks = buildPlant();
    run(noRacks, 20);
    const online = pipeNumber(idleOnline, AUX_SIGNAL.auxFanKw(C));
    const offline = pipeNumber(noRacks, AUX_SIGNAL.auxFanKw(C));
    expect(online, "online raflı fan yükü").toBeGreaterThan(0);
    expect(offline / online, "online raf yok → × 0,05").toBeCloseTo(0.05, 2);
  }, 180_000);
});
