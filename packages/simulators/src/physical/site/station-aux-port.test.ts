// UC-3 / T-7 — İstasyon AUX analizörü (SPEC SIMULATOR-SAHA-KATMANI AK-3.1..3.3).
//
// Katmanlar: (1) `StationAuxPort` birim testi; (2) site JSON → cihaz üretimi (`expandSite`);
// (3) Plant entegrasyonu (9 konteyner). Aşama 2'de (iskelet) hedef AK testleri KIRMIZI, kontrol testleri YEŞİL.
import { describe, expect, it, vi } from "vitest";
import { DemoMvStationSimulator } from "../../demo-mv-station";
import { EnergyAnalyzerSimulator, type EnergyAnalyzerMeasurements } from "../../energy-analyzer";
import { COILS as MV_COILS } from "../../demo-mv-station/register-map";
import { PipeSet } from "../link/pipe";
import { buildPlant, buildSpec, pipeNumber, readFloat, repoRoot, run } from "../conformance/chain-harness";
import { expandSite } from "./site-config";
import { AUX_SIGNAL, StationAuxPort, type StationAuxConfig } from "./aux-ports";

const ALL = Array.from({ length: 9 }, (_, i) => `C${i + 1}`);
const CONFIG: StationAuxConfig = { stationId: "DEMO-MV-1", containers: ALL };
const NINE_FEEDERS = { H04: [1, 2, 3, 4, 5], H05: [6, 7, 8, 9] };

function publish(pipes: PipeSet, values: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(values)) pipes.publish({ name, value, tick: 0, source: "test" });
  pipes.commit();
}
const auxSignals = (kw: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...Object.fromEntries(ALL.map((c) => [AUX_SIGNAL.auxKw(c), kw])),
  [AUX_SIGNAL.stationIncomer("DEMO-MV-1")]: true,
  ...over,
});

type FakeMeter = EnergyAnalyzerSimulator & { setMeasurements: ReturnType<typeof vi.fn> };
const fakeMeter = (): FakeMeter => ({ setMeasurements: vi.fn() }) as unknown as FakeMeter;
const written = (m: FakeMeter): EnergyAnalyzerMeasurements => {
  expect(m.setMeasurements, "port istasyon AUX analizörüne ölçüm yazmalı").toHaveBeenCalled();
  return m.setMeasurements.mock.calls[0]![0] as EnergyAnalyzerMeasurements;
};

describe("StationAuxPort (birim)", () => {
  it("AK-3.1: 9 konteyner AUX yükü → P = Σ AUX + 2,4 kW ± %2; Q = 0,32·P", () => {
    const pipes = new PipeSet();
    publish(pipes, auxSignals(3.0));
    const meter = fakeMeter();
    new StationAuxPort(pipes, CONFIG).apply(meter, 0);
    const m = written(meter);
    const expected = 9 * 3.0 + 2.4;
    expect(Math.abs(m.activePowerKw - expected) / expected).toBeLessThan(0.02);
    expect(m.reactivePowerKvar, "Q").toBeCloseTo(0.32 * m.activePowerKw, 1);
    expect(Math.abs(m.voltageLL - (400 - 0.02 * m.activePowerKw)), "V (gürültü ± 5 V)").toBeLessThanOrEqual(5);
    expect(m.currentA, "I").toBeCloseTo((m.apparentPowerKva * 1000) / (Math.sqrt(3) * m.voltageLL), 0);
  });

  it("AK-3.1 (kenar): konteyner AUX sinyali yoksa o konteyner 0 sayılır", () => {
    const pipes = new PipeSet();
    publish(pipes, { [AUX_SIGNAL.auxKw("C1")]: 3.0, [AUX_SIGNAL.stationIncomer("DEMO-MV-1")]: true });
    const meter = fakeMeter();
    new StationAuxPort(pipes, CONFIG).apply(meter, 0);
    expect(written(meter).activePowerKw, "3,0 + 2,4").toBeCloseTo(5.4, 1);
  });

  it("AK-3.3: giriş hücresi açıkken P, Q, V, I = 0", () => {
    const pipes = new PipeSet();
    publish(pipes, auxSignals(3.0, { [AUX_SIGNAL.stationIncomer("DEMO-MV-1")]: false }));
    const meter = fakeMeter();
    new StationAuxPort(pipes, CONFIG).apply(meter, 0);
    const m = written(meter);
    expect(m.activePowerKw).toBe(0);
    expect(m.reactivePowerKvar).toBe(0);
    expect(m.voltageLL).toBe(0);
    expect(m.currentA).toBe(0);
  });

  it("AK-3.3: H02 (AUX trafosu hücresi) açıkken P, Q, V, I = 0", () => {
    const pipes = new PipeSet();
    publish(pipes, auxSignals(3.0, { [AUX_SIGNAL.stationAuxCell("DEMO-MV-1")]: false }));
    const meter = fakeMeter();
    new StationAuxPort(pipes, CONFIG).apply(meter, 0);
    expect(written(meter)).toMatchObject({ activePowerKw: 0, reactivePowerKvar: 0, voltageLL: 0, currentA: 0 });
  });

  it("AK-3.1 (kontrol): hiç sinyal yoksa analizöre dokunulmaz", () => {
    const meter = fakeMeter();
    new StationAuxPort(new PipeSet(), CONFIG).apply(meter, 0);
    expect(meter.setMeasurements).not.toHaveBeenCalled();
  });
});

describe("Site JSON → istasyon AUX cihazı (expandSite)", () => {
  const keysOf = (stationAux: boolean | undefined): string[] => {
    const spec = buildSpec({ stationAux: stationAux === true });
    if (stationAux === false) spec.mv.stations[0]!.auxAnalyzer = false;
    return expandSite(spec, repoRoot).devices.map((d) => d.key);
  };

  it("AK-3.2: istasyon AUX açıkken cihaz listede PM5340 haritasıyla yer alır", () => {
    const model = expandSite(buildSpec({ stationAux: true }), repoRoot);
    const dev = model.devices.find((d) => d.key === "DEMO-MV-1-AUX");
    expect(dev, "DEMO-MV-1-AUX cihazı").toBeDefined();
    expect(dev!.type).toBe("energy-analyzer");
    const container = model.devices.find((d) => d.key === "C1.PM5340-1");
    expect(dev!.config.telemetry, "konteyner PM5340 ile aynı register listesi").toEqual(container!.config.telemetry);
  });

  it("AK-3.2: istasyon AUX kapalı/verilmemişken cihaz yoktur ve mevcut site aynen kalır", () => {
    const none = keysOf(undefined);
    expect(none).not.toContain("DEMO-MV-1-AUX");
    expect(keysOf(false)).toEqual(none);
  });
});

describe("Plant → StationAuxPort → istasyon AUX analizörü (entegrasyon)", () => {
  const nine = () => buildPlant({ containers: 9, feeders: NINE_FEEDERS, stationAux: true });
  const auxMeter = (p: ReturnType<typeof buildPlant>) => p.legacySim<EnergyAnalyzerSimulator>("DEMO-MV-1-AUX")!;

  it("AK-3.1: 9 konteyner AUX yükünde istasyon analizörü P = Σ AUX + 2,4 kW ± %2", () => {
    const p = nine();
    run(p, 20);
    expect(auxMeter(p), "istasyon AUX analizörü üretilmeli (DEMO-MV-1-AUX)").toBeDefined();
    const sum = ALL.reduce((s, c) => s + pipeNumber(p, AUX_SIGNAL.auxKw(c)), 0);
    expect(sum, "9 konteynerin AUX yayını").toBeGreaterThan(9);
    const expected = sum + 2.4;
    expect(Math.abs(readFloat(auxMeter(p), 3059) - expected) / expected).toBeLessThan(0.02);
  }, 180_000);

  it("AK-3.3: giriş H01 açıkken istasyon analizöründe P, Q, V, I = 0", () => {
    const p = nine();
    run(p, 20);
    expect(auxMeter(p), "istasyon AUX analizörü üretilmeli (DEMO-MV-1-AUX)").toBeDefined();
    expect(readFloat(auxMeter(p), 3059), "ön koşul: istasyon AUX yükü var").toBeGreaterThan(5);
    p.legacySim<DemoMvStationSimulator>("DEMO-MV-1")!.writeCoil(MV_COILS.H01_OPEN, true);
    run(p, 10);
    for (const [name, addr] of Object.entries({ p: 3059, q: 3067, vll: 3025, i: 3009 })) {
      expect(readFloat(auxMeter(p), addr), `istasyon AUX ${name}`).toBe(0);
    }
  }, 180_000);

  it("AK-3.3: H02 açılınca istasyon analizörü sıfırlanır, kapanınca yük geri gelir", () => {
    const p = nine();
    run(p, 20);
    const mv = p.legacySim<DemoMvStationSimulator>("DEMO-MV-1")!;
    mv.writeCoil(MV_COILS.H02_OPEN, true);
    run(p, 5);
    for (const addr of [3059, 3067, 3025, 3009]) expect(readFloat(auxMeter(p), addr), `register ${addr}`).toBe(0);
    mv.writeCoil(MV_COILS.H02_CLOSE, true);
    run(p, 5);
    expect(readFloat(auxMeter(p), 3059)).toBeGreaterThan(5);
  }, 180_000);

  it("talep piki mock 85 kW'tan değil gerçek yükten başlar; dengeli yükte dengesizlik %0", () => {
    const p = nine();
    run(p, 20);
    const kw = readFloat(auxMeter(p), 3059);
    expect(readFloat(auxMeter(p), 3769), "Peak Demand Power").toBeLessThan(kw * 1.3);
    expect(readFloat(auxMeter(p), 3017), "Current Unbalance Worst").toBeCloseTo(0, 3);
  }, 180_000);

  it("AK-1.3 / K10: H02 açılınca konteyner PM5340'ları sıfırlanır ve HVAC'lar Fault olur; kapanınca besleme döner", () => {
    const p = nine();
    for (const h of p.hvacs.values()) h.remoteOn = true; // kapalı klima Fault vermez
    run(p, 20);
    const meter = (c: string) => p.legacySim<EnergyAnalyzerSimulator>(`${c}.PM5340-1`)!;
    const hvacs = [...p.hvacs.values()];
    const mv = p.legacySim<DemoMvStationSimulator>("DEMO-MV-1")!;
    expect(hvacs.every((h) => h.status !== 3), "ön koşul: HVAC arızasız").toBe(true);
    mv.writeCoil(MV_COILS.H02_OPEN, true);
    run(p, 10);
    for (const c of ["C1", "C9"]) for (const addr of [3059, 3025]) expect(readFloat(meter(c), addr), `${c} register ${addr}`).toBe(0);
    expect(hvacs.every((h) => h.status === 3), "tüm HVAC'lar Fault").toBe(true);
    mv.writeCoil(MV_COILS.H02_CLOSE, true);
    run(p, 10);
    expect(readFloat(meter("C1"), 3059)).toBeGreaterThan(1);
    expect(hvacs.every((h) => h.status !== 3), "HVAC'lar geri geldi").toBe(true);
  }, 180_000);
});
