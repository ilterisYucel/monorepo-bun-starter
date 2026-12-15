// UC-2 / T-5 — OG istasyonu H03 sayacı ve istasyon ölçümleri (SPEC SIMULATOR-SAHA-KATMANI AK-2.1..2.4).
//
// Katmanlar: (1) `StationMeterPort` birim testi (elle yayınlanan sinyaller, formül doğrulaması);
// (2) OG köşk ölçüm yüzü + SIM-ONLY register haritası; (3) Plant entegrasyonu.
// Aşama 2'de (iskelet) hedef AK testleri KIRMIZI, kontrol testleri YEŞİL.
import { describe, expect, it, vi } from "vitest";
import {
  DemoMvStationSimulator,
  INPUT_REGS,
  MV_MEASUREMENT_POINTS,
  type MvRegisterPoint,
  type MvStationMeasurements,
} from "../../demo-mv-station";
import { COILS as MV_COILS } from "../../demo-mv-station/register-map";
import { PipeSet } from "../link/pipe";
import { buildPlant, pcsKey, pipeNumber, run, startString } from "../conformance/chain-harness";
import { AUX_SIGNAL, StationMeterPort, type StationMeterConfig } from "./aux-ports";

const CONFIG: StationMeterConfig = {
  stationId: "DEMO-MV-1",
  feeders: { H04: ["PCS-1", "PCS-2"], H05: ["PCS-3", "PCS-4"] },
  containers: ["C1", "C2"],
  plantMw: 6.9,
};

function publish(pipes: PipeSet, values: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(values)) pipes.publish({ name, value, tick: 0, source: "test" });
  pipes.commit();
}

/** Varsayılan sinyal kümesi: PCS-1/2 (H04) = `pH04` kW, PCS-3/4 (H05) = `pH05` kW; AUX C1 + C2 = 27,6 kW. */
const signals = (pH04: number, pH05: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  [AUX_SIGNAL.pcsPAc("PCS-1")]: pH04,
  [AUX_SIGNAL.pcsPAc("PCS-2")]: pH04,
  [AUX_SIGNAL.pcsPAc("PCS-3")]: pH05,
  [AUX_SIGNAL.pcsPAc("PCS-4")]: pH05,
  [AUX_SIGNAL.pcsQAc("PCS-1")]: 0,
  [AUX_SIGNAL.pcsQAc("PCS-2")]: 0,
  [AUX_SIGNAL.pcsQAc("PCS-3")]: 0,
  [AUX_SIGNAL.pcsQAc("PCS-4")]: 0,
  [AUX_SIGNAL.auxKw("C1")]: 13.8,
  [AUX_SIGNAL.auxKw("C2")]: 13.8,
  [AUX_SIGNAL.branchEnergized("H04")]: true,
  [AUX_SIGNAL.branchEnergized("H05")]: true,
  [AUX_SIGNAL.stationIncomer("DEMO-MV-1")]: true,
  ...over,
});

type FakeStation = DemoMvStationSimulator & { setMeasurements: ReturnType<typeof vi.fn> };
const fakeStation = (): FakeStation => ({ setMeasurements: vi.fn() }) as unknown as FakeStation;
const lastWrite = (s: FakeStation): MvStationMeasurements => {
  expect(s.setMeasurements, "port OG köşke ölçüm yazmalı").toHaveBeenCalled();
  return s.setMeasurements.mock.calls[s.setMeasurements.mock.calls.length - 1]![0] as MvStationMeasurements;
};

/** GWT AK-2.1 beklentisi: P = −3450/0,985/1000 − 0,030 MW (ΣAUX + 2,4 kW = 30 kW). */
const P_EXPECTED = -3450 / 0.985 / 1000 - 0.03;

describe("StationMeterPort (birim)", () => {
  it("AK-2.1: 2 PCS × −1725 kW, AUX ≈ 30 kW → P_H03 = −3450/0,985/1000 − 0,030 MW ± %1", () => {
    const pipes = new PipeSet();
    publish(pipes, signals(-1725, 0));
    const station = fakeStation();
    new StationMeterPort(pipes, CONFIG).apply(station, 0);
    const m = lastWrite(station);
    expect(Math.abs(m.h03PMw - P_EXPECTED) / Math.abs(P_EXPECTED)).toBeLessThan(0.01);
  });

  it("AK-2.1: Q, kV, I, PF ve H01 akımı SPEC formülleriyle tutarlı; fider = Σ fider PCS × 0,992", () => {
    const pipes = new PipeSet();
    publish(pipes, signals(-1725, 0));
    const station = fakeStation();
    new StationMeterPort(pipes, CONFIG).apply(station, 0);
    const m = lastWrite(station);
    const p = m.h03PMw;
    const qExpected = 0.32 - 0.06 * 1 - 1.4 * (p / CONFIG.plantMw) ** 2; // iki fider de enerjili → oran 1
    expect(m.h03QMvar, "Q (MVAr)").toBeCloseTo(qExpected, 2);
    expect(Math.abs(m.h03Kv - (34.5 + 0.08 + 0.003 * p)), "kV (gürültü ± 0,02)").toBeLessThanOrEqual(0.025);
    expect(m.h03CurrentA, "I (A)").toBeCloseTo((Math.hypot(p, m.h03QMvar) * 1000) / (Math.sqrt(3) * m.h03Kv), 0);
    expect(m.h03Pf, "PF").toBeCloseTo(Math.abs(p) / Math.hypot(p, m.h03QMvar), 2);
    expect(m.h01CurrentA, "H01 akımı = H03 akımı").toBeCloseTo(m.h03CurrentA, 3);
    expect(m.h04PMw, "H04 = Σ fider PCS × 0,992").toBeCloseTo((-3450 * 0.992) / 1000, 2);
    expect(m.h04CurrentA, "H04 akımı (Q/2)").toBeCloseTo((Math.hypot(m.h04PMw, m.h03QMvar / 2) * 1000) / (Math.sqrt(3) * m.h03Kv), 0);
  });

  it("AK-2.1 (kenar): tüm PCS sıfır güç → P = −(ΣAUX + 2,4 kW), Q kablo şarjıyla hesaplanır, PF 0'a bölünmez", () => {
    const pipes = new PipeSet();
    publish(pipes, signals(0, 0));
    const station = fakeStation();
    new StationMeterPort(pipes, CONFIG).apply(station, 0);
    const m = lastWrite(station);
    expect(m.h03PMw, "P = −AUX").toBeCloseTo(-0.03, 3);
    expect(m.h03QMvar, "Q = 0,32 − 0,06 − (küçük P²)").toBeCloseTo(0.26, 2);
    expect(Number.isFinite(m.h03Pf)).toBe(true);
    expect(m.h03Pf).toBeCloseTo(0.03 / Math.hypot(0.03, 0.26), 2);
  });

  it("AK-2.2: P < 0 iken 1 sim-saatte ithalat sayacı artar, ihracat sayacı sabit kalır", () => {
    const pipes = new PipeSet();
    publish(pipes, signals(-1725, 0));
    const station = fakeStation();
    const port = new StationMeterPort(pipes, CONFIG);
    for (let t = 0; t <= 3600; t += 10) port.apply(station, t);
    const m = lastWrite(station);
    expect(m.h03ImportMwh, "1 saat ithalat (MWh)").toBeGreaterThan(0);
    expect(Math.abs(m.h03ImportMwh - Math.abs(P_EXPECTED)) / Math.abs(P_EXPECTED), "≈ |P| × 1 h").toBeLessThan(0.02);
    expect(m.h03ExportMwh, "ihracat sabit").toBeCloseTo(0, 6);
  });

  it("AK-2.2: P > 0 (deşarj) iken ihracat sayacı artar, ithalat sayacı sabit kalır", () => {
    const pipes = new PipeSet();
    publish(pipes, signals(1725, 0));
    const station = fakeStation();
    const port = new StationMeterPort(pipes, CONFIG);
    for (let t = 0; t <= 3600; t += 10) port.apply(station, t);
    const m = lastWrite(station);
    const pExpected = (3450 * 0.985) / 1000 - 0.03;
    expect(Math.abs(m.h03ExportMwh - pExpected) / pExpected, "≈ P × 1 h").toBeLessThan(0.02);
    expect(m.h03ImportMwh, "ithalat sabit").toBeCloseTo(0, 6);
  });

  it("AK-2.3: H04 açık (dal A enerjisiz) → H04 gücü/akımı 0, H05 etkilenmez", () => {
    const both = new PipeSet();
    publish(both, signals(-1725, -1725));
    const ref = fakeStation();
    new StationMeterPort(both, CONFIG).apply(ref, 0);

    const open = new PipeSet();
    publish(open, signals(-1725, -1725, { [AUX_SIGNAL.branchEnergized("H04")]: false }));
    const station = fakeStation();
    new StationMeterPort(open, CONFIG).apply(station, 0);

    const r = lastWrite(ref);
    const m = lastWrite(station);
    expect(r.h04PMw, "ön koşul: H04 enerjiliyken güç var").toBeLessThan(-1);
    expect(m.h04PMw, "H04 gücü").toBe(0);
    expect(m.h04CurrentA, "H04 akımı").toBe(0);
    expect(m.h05PMw, "H05 aynı kalır").toBeCloseTo(r.h05PMw, 3);
    expect(m.h05CurrentA, "H05 akımı aynı kalır").toBeCloseTo(r.h05CurrentA, 0);
  });

  it("AK-2.3 (kenar): giriş H01 açık → tüm ölçümler 0 (kV dahil)", () => {
    const pipes = new PipeSet();
    publish(pipes, signals(-1725, -1725, { [AUX_SIGNAL.stationIncomer("DEMO-MV-1")]: false }));
    const station = fakeStation();
    new StationMeterPort(pipes, CONFIG).apply(station, 0);
    const m = lastWrite(station);
    for (const [k, v] of Object.entries(m)) expect(v, k).toBe(0);
  });

  it("AK-2.1 (kontrol): hiç sinyal yoksa OG köşke dokunulmaz (bağımsız ünite)", () => {
    const station = fakeStation();
    new StationMeterPort(new PipeSet(), CONFIG).apply(station, 0);
    expect(station.setMeasurements).not.toHaveBeenCalled();
  });
});

describe("OG köşk ölçüm yüzü ve SIM-ONLY register haritası (DemoMvStationSimulator)", () => {
  const REQUIRED = [
    "H03.P", "H03.Q", "H03.PF", "H03.I", "H03.KV", "H03.HZ", "H03.EXPORT_MWH", "H03.IMPORT_MWH",
    "H04.P", "H04.I", "H05.P", "H05.I", "H01.I",
  ] as const;

  it("AK-2.4: yeni OG ölçüm noktalarının zorunlu kümesi tanımlı ve HEPSİ SIM-ONLY etiketli", () => {
    const names = MV_MEASUREMENT_POINTS.map((p) => p.name);
    for (const n of REQUIRED) expect(names, `nokta ${n}`).toContain(n);
    expect(MV_MEASUREMENT_POINTS.every((p) => p.origin === "SIM-ONLY"), "origin = SIM-ONLY").toBe(true);
  });

  it("AK-2.4: SIM-ONLY adresler benzersizdir ve mevcut kesici/topraklama/kV/Hz register'larıyla çakışmaz", () => {
    expect(MV_MEASUREMENT_POINTS.length, "noktalar tanımlı").toBeGreaterThanOrEqual(REQUIRED.length);
    const addrs = MV_MEASUREMENT_POINTS.flatMap((p) => (p.words === 2 ? [p.address, p.address + 1] : [p.address]));
    expect(new Set(addrs).size, "adres çakışması yok").toBe(addrs.length);
    const existing = new Set<number>(Object.values(INPUT_REGS));
    for (const a of addrs) expect(existing.has(a), `adres ${a} mevcut harita ile çakışıyor`).toBe(false);
  });

  it("AK-2.4 (kontrol): mevcut OG köşk register haritası değişmez (IR0–IR6 konum, IR7 kV×10, IR8 Hz×100)", () => {
    expect(INPUT_REGS).toEqual({
      H01_BREAKER: 0, H02_BREAKER: 1, H04_BREAKER: 2, H05_BREAKER: 3,
      H01_EARTH: 4, H04_EARTH: 5, H05_EARTH: 6, KV_X10: 7, HZ_X100: 8,
    });
  });

  const decode = (sim: DemoMvStationSimulator, pt: MvRegisterPoint): number => {
    let raw = sim.readInputRegister(pt.address);
    if (pt.words === 2) raw = raw * 0x10000 + sim.readInputRegister(pt.address + 1);
    if (pt.signed) {
      const half = pt.words === 2 ? 0x80000000 : 0x8000;
      if (raw >= half) raw -= half * 2;
    }
    return raw / pt.scale;
  };
  const sample: MvStationMeasurements = {
    h03PMw: -3.533, h03QMvar: 0.21, h03Pf: 0.998, h03CurrentA: 59.1, h03Kv: 34.57, h03Hz: 50.01,
    h03ExportMwh: 12.5, h03ImportMwh: 3.5, h04PMw: -3.42, h04CurrentA: 57.2, h05PMw: -1.1, h05CurrentA: 18.4, h01CurrentA: 59.1,
  };
  const byName: Record<string, keyof MvStationMeasurements> = {
    "H03.P": "h03PMw", "H03.Q": "h03QMvar", "H03.PF": "h03Pf", "H03.I": "h03CurrentA", "H03.KV": "h03Kv",
    "H03.HZ": "h03Hz", "H03.EXPORT_MWH": "h03ExportMwh", "H03.IMPORT_MWH": "h03ImportMwh",
    "H04.P": "h04PMw", "H04.I": "h04CurrentA", "H05.P": "h05PMw", "H05.I": "h05CurrentA", "H01.I": "h01CurrentA",
  };

  it("AK-2.4: setMeasurements → measurements() aynen döner ve SIM-ONLY register'lara kodlanır (ölçek hassasiyetinde)", () => {
    const sim = new DemoMvStationSimulator({ deviceId: "DEMO-MV-1" });
    sim.setMeasurements(sample);
    expect(sim.measurements()).toEqual(sample);
    for (const [name, field] of Object.entries(byName)) {
      const pt = MV_MEASUREMENT_POINTS.find((p) => p.name === name);
      expect(pt, `nokta ${name}`).toBeDefined();
      expect(Math.abs(decode(sim, pt!) - sample[field]), `${name} kod/çöz`).toBeLessThanOrEqual(1 / pt!.scale + 1e-9);
    }
  });

  it("AK-2.4 (kontrol): ölçüm enjeksiyonu kesici/topraklama/kV/Hz register'larını değiştirmez", () => {
    const sim = new DemoMvStationSimulator({ deviceId: "DEMO-MV-1" });
    const before = Object.values(INPUT_REGS).map((a) => sim.readInputRegister(a));
    sim.setMeasurements(sample);
    expect(Object.values(INPUT_REGS).map((a) => sim.readInputRegister(a))).toEqual(before);
  });
});

describe("Plant → StationMeterPort → DEMO-MV-1 (entegrasyon)", () => {
  it("AK-2.1: 1 konteyner, 2 PCS × tam şarj → H03 P PCS toplamı, 0,985 kaybı ve AUX'tan hesaplanır (± %1)", () => {
    const p = buildPlant({ soc: 40 });
    startString(p, 1, 1, -1725);
    startString(p, 1, 2, -1725);
    run(p, 30);
    const sigma = p.pcss.get(pcsKey(1, 1))!.pAc + p.pcss.get(pcsKey(1, 2))!.pAc;
    expect(sigma, "ön koşul: iki PCS de şarjda").toBeLessThan(-2500);
    const auxKw = pipeNumber(p, AUX_SIGNAL.auxKw("C1"));
    expect(auxKw, "AUX yayını").toBeGreaterThan(0);
    const expected = (sigma >= 0 ? sigma * 0.985 : sigma / 0.985) / 1000 - (auxKw + 2.4) / 1000;
    const mv = p.legacySim<DemoMvStationSimulator>("DEMO-MV-1")!;
    expect(Math.abs(mv.measurements().h03PMw - expected) / Math.abs(expected)).toBeLessThan(0.01);
  }, 180_000);

  it("AK-2.3: iki dallı sitede H04 açılınca H04 gücü/akımı 0, H05 etkilenmez", () => {
    const p = buildPlant({ containers: 2, feeders: { H04: [1], H05: [2] }, soc: 40 });
    startString(p, 1, 1, -600);
    startString(p, 2, 1, -600);
    run(p, 30);
    const mv = p.legacySim<DemoMvStationSimulator>("DEMO-MV-1")!;
    const before = mv.measurements();
    expect(before.h04PMw, "ön koşul: H04 gücü").toBeLessThan(-0.3);
    expect(before.h05PMw, "ön koşul: H05 gücü").toBeLessThan(-0.3);
    mv.writeCoil(MV_COILS.H04_OPEN, true);
    run(p, 10);
    const after = mv.measurements();
    expect(after.h04PMw, "H04 gücü").toBe(0);
    expect(after.h04CurrentA, "H04 akımı").toBe(0);
    expect(Math.abs(after.h05PMw - before.h05PMw) / Math.abs(before.h05PMw), "H05 etkilenmez").toBeLessThan(0.1);
  }, 240_000);
});
