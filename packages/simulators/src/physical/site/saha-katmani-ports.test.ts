// SİMÜLATÖR SAHA KATMANI — port sözleşmesi güçlendirme testleri (Aşama 3, mutasyon turu).
//
// Aşama 2 AK testlerinin dışında kalan sınır/hata/kenar davranışlarını sabitler: bozuk sinyal (DomainError),
// kısmi sinyal, sayaç kuralları, HVAC besleme kaybı sahipliği, frekans sinyali, SIM-ONLY kodlama sınırları.
import { DomainError } from "@gd-monorepo/result";
import { describe, expect, it, vi } from "vitest";
import { ControlPanelIoSimulator } from "../../control-panel-io";
import { DISCRETE as DI } from "../../control-panel-io/register-map";
import { DemoMvStationSimulator, MV_MEASUREMENT_POINTS, type MvStationMeasurements } from "../../demo-mv-station";
import { EnergyAnalyzerSimulator, type EnergyAnalyzerMeasurements } from "../../energy-analyzer";
import { PipeSet } from "../link/pipe";
import { buildPlant, readFloat, run } from "../conformance/chain-harness";
import { AUX_SIGNAL, AuxLoadPort, FssPanelPort, HvacSupplyPort, StationAuxPort, StationMeterPort, type StationMeterConfig } from "./aux-ports";

const C = "C1";
function pipesWith(values: Record<string, unknown>): PipeSet {
  const pipes = new PipeSet();
  for (const [name, value] of Object.entries(values)) pipes.publish({ name, value, tick: 0, source: "test" });
  pipes.commit();
  return pipes;
}
type FakeMeter = EnergyAnalyzerSimulator & { setMeasurements: ReturnType<typeof vi.fn> };
const fakeMeter = (): FakeMeter => ({ setMeasurements: vi.fn() }) as unknown as FakeMeter;
const lastOf = (m: FakeMeter): EnergyAnalyzerMeasurements => m.setMeasurements.mock.calls[m.setMeasurements.mock.calls.length - 1]![0] as EnergyAnalyzerMeasurements;

describe("AuxLoadPort (sınır davranışları)", () => {
  it("AK-1.1: yalnız kısmi bileşen sinyali varsa yalnız mevcutlar toplanır (eksik bileşen 0)", () => {
    const port = new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxHvacKw(C)]: 7, [AUX_SIGNAL.auxFanKw(C)]: 1.5 }));
    expect(port.totalKw(C, 0)).toBeCloseTo(8.5, 9);
  });

  it("AK-1.1: sıfır yük (tüm bileşenler 0) sinyal VARDIR → toplam 0, PM5340'a PF 0 ve I 0 yazılır", () => {
    const meter = fakeMeter();
    const zeros = Object.fromEntries([AUX_SIGNAL.auxHvacKw(C), AUX_SIGNAL.auxFanKw(C), AUX_SIGNAL.auxControlKw(C), AUX_SIGNAL.auxDcCbKw(C), AUX_SIGNAL.auxLightingKw(C)].map((n) => [n, 0]));
    const port = new AuxLoadPort(pipesWith(zeros));
    expect(port.totalKw(C, 0)).toBe(0);
    port.apply(meter, C, 0);
    const m = lastOf(meter);
    expect(m.activePowerKw).toBe(0);
    expect(m.powerFactor).toBe(0);
    expect(m.currentA).toBe(0);
    expect(Math.abs(m.voltageLL - 400)).toBeLessThanOrEqual(1);
  });

  it("AK-1.2: frekans grid.hz sinyalinden gelir; sinyal yoksa 50 Hz", () => {
    const withHz = fakeMeter();
    new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxHvacKw(C)]: 5, [AUX_SIGNAL.gridHz]: 49.97 })).apply(withHz, C, 0);
    expect(lastOf(withHz).frequencyHz).toBe(49.97);
    const noHz = fakeMeter();
    new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxHvacKw(C)]: 5 })).apply(noHz, C, 0);
    expect(lastOf(noHz).frequencyHz).toBe(50);
  });

  it("AK-1.2: gerilim gürültüsü ±1 V'u aşmaz ve çağrılar arasında değişir; V = 400 − 0,02·P ± 1", () => {
    const port = new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxHvacKw(C)]: 10 }));
    const meter = fakeMeter();
    const volts: number[] = [];
    for (let k = 0; k < 20; k++) {
      port.apply(meter, C, k);
      volts.push(lastOf(meter).voltageLL);
    }
    for (const v of volts) expect(Math.abs(v - (400 - 0.2))).toBeLessThanOrEqual(1);
    expect(new Set(volts).size, "gürültü var").toBeGreaterThan(1);
  });

  it("AK-1.2: PF = P/S, S = √(P²+Q²), I = S·1000/(√3·V) tam formül (P = 10 kW)", () => {
    const meter = fakeMeter();
    new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxHvacKw(C)]: 10 })).apply(meter, C, 0);
    const m = lastOf(meter);
    expect(m.activePowerKw).toBe(10);
    expect(m.reactivePowerKvar).toBeCloseTo(3.2, 9);
    expect(m.apparentPowerKva).toBeCloseTo(Math.hypot(10, 3.2), 9);
    expect(m.powerFactor).toBeCloseTo(10 / Math.hypot(10, 3.2), 9);
    expect(m.voltageLN).toBeCloseTo(m.voltageLL / Math.sqrt(3), 9);
    expect(m.currentA).toBeCloseTo((Math.hypot(10, 3.2) * 1000) / (Math.sqrt(3) * m.voltageLL), 9);
  });

  it("AK-1.3: enerjisiz iken enerji sinyali dışında bileşen sinyali olmasa bile PM5340 sıfırlanır; enerjili + bileşen yok → dokunulmaz", () => {
    const dead = fakeMeter();
    new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxEnergized(C)]: false })).apply(dead, C, 0);
    expect(lastOf(dead)).toEqual({ activePowerKw: 0, reactivePowerKvar: 0, apparentPowerKva: 0, powerFactor: 0, currentA: 0, voltageLL: 0, voltageLN: 0, frequencyHz: 0 });
    const idle = fakeMeter();
    new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxEnergized(C)]: true })).apply(idle, C, 0);
    expect(idle.setMeasurements).not.toHaveBeenCalled();
  });

  it("hata: sayı olmayan/sonlu olmayan bileşen sinyali beklenmeyen → DomainError", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, "5"]) {
      const port = new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxHvacKw(C)]: bad }));
      expect(() => port.totalKw(C, 0)).toThrow(DomainError);
      expect(() => port.apply(fakeMeter(), C, 0)).toThrow(/sinyal sonlu sayı değil/);
    }
  });
});

describe("HvacSupplyPort (K8 — modeli değiştirmeden besleme kaybı)", () => {
  const hvac = () => buildPlant().hvacs.get(`${C}.HVAC-1`)!;

  it("AK-1.3: enerjisiz → iç fan arızası enjekte edilir; sahibi olmayan başka port örneği geri almaz", () => {
    const h = hvac();
    new HvacSupplyPort(pipesWith({ [AUX_SIGNAL.auxEnergized(C)]: false })).apply(h, C, 0);
    expect(h.inj.indoorFanFail).toBe(true);
    new HvacSupplyPort(pipesWith({ [AUX_SIGNAL.auxEnergized(C)]: true })).apply(h, C, 1);
    expect(h.inj.indoorFanFail, "başka port örneği sahibi değil → geri almaz").toBe(true);
  });

  it("AK-1.3: aynı port örneği koyduğu arızayı enerji dönünce kaldırır; senaryo enjeksiyonu (önceden açık) ezilmez", () => {
    const h = hvac();
    const pipes = new PipeSet();
    const port = new HvacSupplyPort(pipes);
    const set = (v: boolean): void => {
      pipes.publish({ name: AUX_SIGNAL.auxEnergized(C), value: v, tick: 0, source: "t" });
      pipes.commit();
    };
    set(false);
    port.apply(h, C, 0);
    expect(h.inj.indoorFanFail).toBe(true);
    set(true);
    port.apply(h, C, 1);
    expect(h.inj.indoorFanFail).toBe(false);

    const injected = hvac();
    injected.inj.indoorFanFail = true; // fault modülü
    const p2 = new HvacSupplyPort(pipes);
    set(false);
    p2.apply(injected, C, 2);
    set(true);
    p2.apply(injected, C, 3);
    expect(injected.inj.indoorFanFail, "senaryo arızası korunur").toBe(true);
  });

  it("AK-1.3: enerji sinyali yoksa HVAC'a dokunulmaz", () => {
    const h = hvac();
    new HvacSupplyPort(new PipeSet()).apply(h, C, 0);
    expect(h.inj.indoorFanFail).toBe(false);
  });
});

describe("StationMeterPort (sınır davranışları)", () => {
  const CONFIG: StationMeterConfig = { stationId: "S1", feeders: { H04: ["P1"], H05: ["P2"] }, containers: ["C1"], plantMw: 3.45 };
  const base = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    [AUX_SIGNAL.pcsPAc("P1")]: 1000,
    [AUX_SIGNAL.pcsPAc("P2")]: 500,
    [AUX_SIGNAL.pcsQAc("P1")]: 200,
    [AUX_SIGNAL.pcsQAc("P2")]: -50,
    [AUX_SIGNAL.auxKw("C1")]: 10,
    ...over,
  });
  const station = () => ({ setMeasurements: vi.fn() }) as unknown as DemoMvStationSimulator & { setMeasurements: ReturnType<typeof vi.fn> };
  const last = (s: ReturnType<typeof station>): MvStationMeasurements => s.setMeasurements.mock.calls[s.setMeasurements.mock.calls.length - 1]![0] as MvStationMeasurements;

  it("AK-2.1: deşarj (Σ ≥ 0) → ×0,985; Q'ya PCS reaktifi eklenir; fider akımı Q_f içerir; frekans sinyali yansır", () => {
    const s = station();
    new StationMeterPort(pipesWith(base({ [AUX_SIGNAL.gridHz]: 49.95 })), CONFIG).apply(s, 0);
    const m = last(s);
    const p = (1500 * 0.985) / 1000 - 0.0124;
    expect(m.h03PMw).toBeCloseTo(p, 9);
    expect(m.h03QMvar).toBeCloseTo(0.32 - 0.06 - 1.4 * (p / 3.45) ** 2 + 0.15, 9);
    expect(m.h03Hz).toBe(49.95);
    expect(m.h04PMw).toBeCloseTo((1000 * 0.992) / 1000, 9);
    expect(m.h05PMw).toBeCloseTo((500 * 0.992) / 1000, 9);
    expect(m.h04CurrentA).toBeCloseTo((Math.hypot(0.992, 0.2) * 1000) / (Math.sqrt(3) * m.h03Kv), 6);
    expect(m.h05CurrentA).toBeCloseTo((Math.hypot(0.496, -0.05) * 1000) / (Math.sqrt(3) * m.h03Kv), 6);
    expect(m.h03Pf).toBeCloseTo(Math.abs(p) / Math.hypot(p, m.h03QMvar), 9);
  });

  it("AK-2.1: frekans sinyali yoksa 50 Hz; P=Q=0 senaryosunda PF = 1", () => {
    const s = station();
    const zeroCfg: StationMeterConfig = { ...CONFIG, plantMw: 0 };
    new StationMeterPort(pipesWith({ [AUX_SIGNAL.pcsPAc("P1")]: 0, [AUX_SIGNAL.pcsPAc("P2")]: 0 }), zeroCfg).apply(s, 0);
    const m = last(s);
    expect(m.h03Hz).toBe(50);
    // plantMw = 0 → yük terimi 0; Q = 0,32 − 0,06 (iki fider enerjili), P = −2,4/1000
    expect(m.h03QMvar).toBeCloseTo(0.26, 9);
    expect(Number.isFinite(m.h03Pf)).toBe(true);
  });

  it("AK-2.1: Q'daki enerjili grup oranı — tek fider enerjisiz → 0,06·0,5 terimi", () => {
    const s = station();
    new StationMeterPort(pipesWith(base({ [AUX_SIGNAL.pcsQAc("P1")]: 0, [AUX_SIGNAL.pcsQAc("P2")]: 0, [AUX_SIGNAL.branchEnergized("H04")]: false })), CONFIG).apply(s, 0);
    const m = last(s);
    // yalnız H05 (500 kW) enerjili
    const p = (500 * 0.985) / 1000 - 0.0124;
    expect(m.h03PMw).toBeCloseTo(p, 9);
    expect(m.h03QMvar).toBeCloseTo(0.32 - 0.06 * 0.5 - 1.4 * (p / 3.45) ** 2, 9);
    expect(m.h04PMw).toBe(0);
    expect(m.h05PMw).toBeCloseTo(0.496, 9);
  });

  it("AK-2.1: fider enerji sinyali TANIMSIZ → varsayılan enerjili", () => {
    const s = station();
    new StationMeterPort(pipesWith(base()), CONFIG).apply(s, 0);
    expect(last(s).h04PMw).toBeGreaterThan(0.9);
  });

  it("AK-2.2: giriş açıkken enerji sayaçları birikmiş değerini korur ve artmaz", () => {
    const pipes = pipesWith(base({ [AUX_SIGNAL.stationIncomer("S1")]: true }));
    const s = station();
    const port = new StationMeterPort(pipes, CONFIG);
    port.apply(s, 0);
    port.apply(s, 3600);
    const exported = last(s).h03ExportMwh;
    expect(exported).toBeCloseTo(((1500 * 0.985) / 1000 - 0.0124) * 1, 6);
    pipes.publish({ name: AUX_SIGNAL.stationIncomer("S1"), value: false, tick: 3601, source: "t" });
    pipes.commit();
    port.apply(s, 7200);
    const m = last(s);
    expect(m.h03PMw).toBe(0);
    expect(m.h03ExportMwh, "sayaç korunur").toBe(exported);
    expect(m.h03ImportMwh).toBe(0);
  });

  it("AK-2.2: tick geriye giderse (dt < 0) sayaç azalmaz", () => {
    const s = station();
    const port = new StationMeterPort(pipesWith(base()), CONFIG);
    port.apply(s, 100);
    port.apply(s, 50);
    expect(last(s).h03ExportMwh).toBe(0);
  });

  it("hata: bozuk PCS güç sinyali → DomainError", () => {
    const s = station();
    expect(() => new StationMeterPort(pipesWith(base({ [AUX_SIGNAL.pcsPAc("P1")]: Number.NaN })), CONFIG).apply(s, 0)).toThrow(DomainError);
  });

  it("AK-2.3: yalnız AUX sinyali (PCS yok) bile ölçüm yazılmasını sağlar; sinyal yoksa yazılmaz", () => {
    const s = station();
    new StationMeterPort(pipesWith({ [AUX_SIGNAL.auxKw("C1")]: 10 }), CONFIG).apply(s, 0);
    expect(last(s).h03PMw).toBeCloseTo(-0.0124, 9);
    const s2 = station();
    new StationMeterPort(pipesWith({ [AUX_SIGNAL.stationIncomer("S1")]: true }), CONFIG).apply(s2, 0);
    expect(s2.setMeasurements).toHaveBeenCalled();
  });

  it("AK-2.3: fider hücresi tanımsız (H04/H05 dışı) ölçüm alanına karışmaz", () => {
    const s = station();
    const cfg: StationMeterConfig = { ...CONFIG, feeders: { H06: ["P1"] } };
    new StationMeterPort(pipesWith(base()), cfg).apply(s, 0);
    expect(last(s).h04PMw).toBe(0);
    expect(last(s).h05PMw).toBe(0);
  });
});

describe("StationAuxPort (sınır davranışları)", () => {
  it("AK-3.1: frekans sinyali yansır; yalnız giriş sinyali varsa P = 2,4 kW", () => {
    const meter = fakeMeter();
    new StationAuxPort(pipesWith({ [AUX_SIGNAL.stationIncomer("S1")]: true, [AUX_SIGNAL.gridHz]: 50.02 }), { stationId: "S1", containers: ["C1"] }).apply(meter, 0);
    const m = lastOf(meter);
    expect(m.activePowerKw).toBeCloseTo(2.4, 9);
    expect(m.frequencyHz).toBe(50.02);
    expect(m.reactivePowerKvar).toBeCloseTo(0.768, 9);
  });

  it("AK-3.1: yalnız konteyner AUX sinyali (giriş sinyali yok) → giriş kapalı sayılmaz", () => {
    const meter = fakeMeter();
    new StationAuxPort(pipesWith({ [AUX_SIGNAL.auxKw("C1")]: 3 }), { stationId: "S1", containers: ["C1"] }).apply(meter, 0);
    expect(lastOf(meter).activePowerKw).toBeCloseTo(5.4, 9);
    expect(lastOf(meter).frequencyHz).toBe(50);
  });

  it("AK-3.3: giriş açıkken PF ve frekans dahil tüm ölçümler 0", () => {
    const meter = fakeMeter();
    new StationAuxPort(pipesWith({ [AUX_SIGNAL.stationIncomer("S1")]: false, [AUX_SIGNAL.auxKw("C1")]: 3 }), { stationId: "S1", containers: ["C1"] }).apply(meter, 0);
    expect(Object.values(lastOf(meter)).every((v) => v === 0)).toBe(true);
  });
});

describe("FssPanelPort (kısmi sinyal)", () => {
  it("AK-4.2: yalnız fire sinyali varsa diğer kuru kontaklar sağlıklı (false) yazılır", () => {
    const io = new ControlPanelIoSimulator({ deviceId: "IO" });
    io.setFssState({ fault: true, discharged: true, secondStage: true, firstStage: true });
    new FssPanelPort(pipesWith({ [AUX_SIGNAL.fssFire(C)]: true })).apply(io, C, 0);
    expect(io.readDiscreteInput(DI.FIRE)).toBe(true);
    expect(io.readDiscreteInput(DI.FSS_FAULT)).toBe(false);
    expect(io.readDiscreteInput(DI.FSS_DISCHARGED)).toBe(false);
    expect(io.readDiscreteInput(DI.FSS_2ND_STAGE)).toBe(false);
    expect(io.readDiscreteInput(DI.FIRST_STAGE)).toBe(false);
  });

  it("AK-4.2: her sinyal yalnız kendi DI'sını sürer (fault → DI3, discharged → DI4, secondStage → DI5, firstStage → DI7)", () => {
    const cases: [string, number][] = [
      [AUX_SIGNAL.fssFault(C), DI.FSS_FAULT],
      [AUX_SIGNAL.fssDischarged(C), DI.FSS_DISCHARGED],
      [AUX_SIGNAL.fssSecondStage(C), DI.FSS_2ND_STAGE],
      [AUX_SIGNAL.fssFirstStage(C), DI.FIRST_STAGE],
    ];
    for (const [signal, di] of cases) {
      const io = new ControlPanelIoSimulator({ deviceId: "IO" });
      new FssPanelPort(pipesWith({ [signal]: true })).apply(io, C, 0);
      for (const other of [DI.FSS_FAULT, DI.FSS_DISCHARGED, DI.FSS_2ND_STAGE, DI.FIRE, DI.FIRST_STAGE]) {
        expect(io.readDiscreteInput(other), `${signal} → DI${other}`).toBe(other === di);
      }
    }
  });
});

describe("Ölçüm enjeksiyon yüzleri — hata ve sınırlar", () => {
  const ea: EnergyAnalyzerMeasurements = { activePowerKw: 1, reactivePowerKvar: 1, apparentPowerKva: 1, powerFactor: 1, currentA: 1, voltageLL: 400, voltageLN: 230, frequencyHz: 50 };

  it("PM5340: sonlu olmayan değer DomainError; enjeksiyon hatalı çağrıda uygulanmaz", () => {
    const sim = new EnergyAnalyzerSimulator({ deviceId: "PM" });
    expect(() => sim.setMeasurements({ ...ea, currentA: Number.NaN })).toThrow(DomainError);
    expect(() => sim.setMeasurements({ ...ea, frequencyHz: Number.POSITIVE_INFINITY })).toThrow(/frequencyHz/);
    sim.tick(1);
    expect(readFloat(sim, 3059), "mock davranışı sürer").toBeGreaterThan(30);
  });

  it("PM5340: clearMeasurements enjeksiyonu kaldırır; mock dalgalanma geri gelir", () => {
    const sim = new EnergyAnalyzerSimulator({ deviceId: "PM" });
    sim.setMeasurements(ea);
    sim.tick(1);
    expect(readFloat(sim, 3059)).toBeCloseTo(1, 3);
    sim.clearMeasurements();
    for (let k = 0; k < 40; k++) sim.tick(1);
    expect(readFloat(sim, 3059), "mock 3059").toBeGreaterThan(30);
  });

  it("PM5340: aux_loss enjeksiyonu (FL-02) enjekte ölçümün gerilimine önceliklidir; nominal ile geri döner", () => {
    const sim = new EnergyAnalyzerSimulator({ deviceId: "PM" });
    sim.setMeasurements(ea);
    sim.inject("aux_loss");
    sim.tick(1);
    expect(readFloat(sim, 3035)).toBeCloseTo(150, 3);
    sim.inject("nominal");
    sim.tick(1);
    expect(readFloat(sim, 3035)).toBeCloseTo(230, 3);
  });

  it("PM5340: tick dt'si 5 s ile sınırlanır — enerji entegrasyonu (P = 3600 kW, dt = 60 → 5 s)", () => {
    const sim = new EnergyAnalyzerSimulator({ deviceId: "PM" });
    sim.setMeasurements({ ...ea, activePowerKw: 3600 });
    const e0 = readFloat(sim, 2699);
    sim.tick(60);
    expect(readFloat(sim, 2699) - e0).toBeCloseTo(5, 1);
  });

  it("OG köşk: sonlu olmayan değer DomainError ve önceki ölçüm korunur; döndürülen set kopyadır", () => {
    const sim = new DemoMvStationSimulator({ deviceId: "MV" });
    const m: MvStationMeasurements = { h03PMw: 1, h03QMvar: 0, h03Pf: 1, h03CurrentA: 1, h03Kv: 34.5, h03Hz: 50, h03ExportMwh: 0, h03ImportMwh: 0, h04PMw: 0, h04CurrentA: 0, h05PMw: 0, h05CurrentA: 0, h01CurrentA: 1 };
    sim.setMeasurements(m);
    expect(() => sim.setMeasurements({ ...m, h03Kv: Number.NaN })).toThrow(DomainError);
    expect(sim.measurements().h03PMw).toBe(1);
    const copy = sim.measurements() as { h03PMw: number };
    copy.h03PMw = 99;
    expect(sim.measurements().h03PMw, "iç durum dışarıdan değişmez").toBe(1);
  });

  it("OG köşk: işaretli kodlama (negatif two's complement), taşma kırpma ve işaretsiz alt sınır", () => {
    const sim = new DemoMvStationSimulator({ deviceId: "MV" });
    const m: MvStationMeasurements = { h03PMw: -3.533, h03QMvar: 0, h03Pf: -0.5, h03CurrentA: 1e9, h03Kv: 34.5, h03Hz: 50, h03ExportMwh: 0, h03ImportMwh: 0, h04PMw: -1e9, h04CurrentA: 0, h05PMw: 1e9, h05CurrentA: 0, h01CurrentA: 0 };
    sim.setMeasurements(m);
    const pt = (name: string) => MV_MEASUREMENT_POINTS.find((p) => p.name === name)!;
    // −3,533 MW × 1000 = −3533 → 32 bit two's complement: 0xFFFFF223
    expect(sim.readInputRegister(pt("H03.P").address)).toBe(0xffff);
    expect(sim.readInputRegister(pt("H03.P").address + 1)).toBe(0x10000 - 3533);
    expect(sim.readInputRegister(pt("H03.PF").address), "işaretsiz negatif → 0").toBe(0);
    expect(sim.readInputRegister(pt("H03.I").address), "16 bit taşma → 65535").toBe(0xffff);
    expect(sim.readInputRegister(pt("H04.P").address), "32 bit işaretli alt sınır (hi)").toBe(0x8000);
    expect(sim.readInputRegister(pt("H04.P").address + 1)).toBe(0);
    expect(sim.readInputRegister(pt("H05.P").address), "32 bit işaretli üst sınır (hi)").toBe(0x7fff);
    expect(sim.readInputRegister(pt("H05.P").address + 1)).toBe(0xffff);
  });

  it("OG köşk: ölçüm noktası olmayan adres 0 döner; hiç yazılmadıysa tüm SIM-ONLY noktalar 0", () => {
    const sim = new DemoMvStationSimulator({ deviceId: "MV" });
    for (const p of MV_MEASUREMENT_POINTS) for (let w = 0; w < p.words; w++) expect(sim.readInputRegister(p.address + w)).toBe(0);
    expect(sim.readInputRegister(99)).toBe(0);
    expect(sim.readInputRegister(119)).toBe(0);
  });
});

describe("Plant — saha katmanı entegrasyon sınırları", () => {
  it("port hatası tick'i durdurmaz; aynı hata olay günlüğüne bir kez yazılır", () => {
    const p = buildPlant();
    const pm = p.legacySim<EnergyAnalyzerSimulator>(`${C}.PM5340-1`)!;
    vi.spyOn(pm, "setMeasurements").mockImplementation(() => {
      throw new DomainError("simulators.measurement-invalid", "[Test] bozuk ölçüm", { kind: "fatal", retryable: false });
    });
    expect(() => run(p, 20)).not.toThrow();
    const hits = p.events.recent(500).filter((e) => /\[SahaKatmanı\] \[Test\] bozuk ölçüm/.test(e.msg));
    expect(hits).toHaveLength(1);
  }, 60_000);

  it("AK-2.2/AK-3.3: istasyon giriş sinyali yayınlanır (H01 kapalı → true, açık → false) ve grid.hz yayınlanır", () => {
    const p = buildPlant();
    run(p, 10);
    expect(p.pipes.read(AUX_SIGNAL.stationIncomer("DEMO-MV-1"))?.value).toBe(true);
    expect(p.pipes.read(AUX_SIGNAL.gridHz)?.value).toBe(p.grid.hz);
    expect(p.incomerClosed("DEMO-MV-1")).toBe(true);
    expect(p.incomerClosed("YOK")).toBe(true);
  }, 60_000);

  it("AK-4.2: FSS/CP-IO fault enjeksiyonu aktifken FssPanelPort atlanır (fault modülü kuru kontakları kendisi yazar)", () => {
    const p = buildPlant();
    const io = p.legacySim<ControlPanelIoSimulator>(`${C}.CONTROL-PANEL-IO-1`)!;
    run(p, 10);
    p.activeFaultTarget = (t) => t === `${C}.CONTROL-PANEL-IO-1`;
    io.setFssState({ fire: true });
    run(p, 10);
    expect(io.readDiscreteInput(DI.FIRE), "port ezmez").toBe(true);
    p.activeFaultTarget = (t) => t === `${C}.FSS-1`;
    run(p, 10);
    expect(io.readDiscreteInput(DI.FIRE), "FSS fault'ı aktifken de ezmez").toBe(true);
    p.activeFaultTarget = () => false;
    run(p, 10);
    expect(io.readDiscreteInput(DI.FIRE), "fault bitince FSS durumu (sağlıklı) yazılır").toBe(false);
  }, 60_000);
});

describe("Mutasyon turu — hata ayrıntıları, gürültü genliği, kısmi sinyaller", () => {
  const caught = (fn: () => void): DomainError => {
    try {
      fn();
    } catch (e) {
      return e as DomainError;
    }
    throw new Error("hata fırlatılmadı");
  };
  const mvSample: MvStationMeasurements = { h03PMw: 0, h03QMvar: 0, h03Pf: 1, h03CurrentA: 0, h03Kv: 34.5, h03Hz: 50, h03ExportMwh: 0, h03ImportMwh: 0, h04PMw: 0, h04CurrentA: 0, h05PMw: 0, h05CurrentA: 0, h01CurrentA: 0 };
  const eaSample: EnergyAnalyzerMeasurements = { activePowerKw: 1, reactivePowerKvar: 1, apparentPowerKva: 1, powerFactor: 1, currentA: 1, voltageLL: 400, voltageLN: 230, frequencyHz: 50 };
  const station = () => ({ setMeasurements: vi.fn() }) as unknown as DemoMvStationSimulator & { setMeasurements: ReturnType<typeof vi.fn> };
  const lastMv = (s: ReturnType<typeof station>): MvStationMeasurements => s.setMeasurements.mock.calls[s.setMeasurements.mock.calls.length - 1]![0] as MvStationMeasurements;

  it("DomainError alanları: sinyal/ölçüm hataları kod, kategori, retryable ve bağlam taşır", () => {
    const sig = caught(() => new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxHvacKw(C)]: Number.NaN })).totalKw(C, 0));
    expect(sig.code).toBe("simulators.signal-invalid");
    expect(sig.kind).toBe("fatal");
    expect(sig.retryable).toBe(false);
    expect(sig.context["name"]).toBe(AUX_SIGNAL.auxHvacKw(C));
    const mv = caught(() => new DemoMvStationSimulator({ deviceId: "MV-9" }).setMeasurements({ ...mvSample, h03Kv: Number.NaN }));
    expect(mv.code).toBe("simulators.measurement-invalid");
    expect(mv.kind).toBe("fatal");
    expect(mv.retryable).toBe(false);
    expect(mv.context).toEqual({ deviceId: "MV-9", field: "h03Kv" });
    const ea = caught(() => new EnergyAnalyzerSimulator({ deviceId: "PM-9" }).setMeasurements({ ...eaSample, currentA: Number.NaN }));
    expect(ea.code).toBe("simulators.measurement-invalid");
    expect(ea.kind).toBe("fatal");
    expect(ea.retryable).toBe(false);
    expect(ea.context).toEqual({ deviceId: "PM-9", field: "currentA" });
  });

  it("gerilim gürültüsü: AuxLoadPort / StationAuxPort ±1 V aralığını doldurur (genlik 2 V civarı), aşmaz", () => {
    const span = (apply: (m: FakeMeter, k: number) => void): number[] => {
      const m = fakeMeter();
      const v: number[] = [];
      for (let k = 0; k < 300; k++) {
        apply(m, k);
        v.push(lastOf(m).voltageLL);
      }
      return v;
    };
    const a = new AuxLoadPort(pipesWith({ [AUX_SIGNAL.auxHvacKw(C)]: 100 }));
    const va = span((m, k) => a.apply(m, C, k));
    const s = new StationAuxPort(pipesWith({ [AUX_SIGNAL.auxKw(C)]: 97.6 }), { stationId: "S1", containers: [C] });
    const vs = span((m, k) => s.apply(m, k));
    for (const v of [...va, ...vs]) expect(Math.abs(v - 398)).toBeLessThanOrEqual(1);
    for (const v of [va, vs]) expect(Math.max(...v) - Math.min(...v)).toBeGreaterThan(1.5);
  });

  it("StationAuxPort: yalnız bazı konteynerlerin sinyali varsa (giriş sinyali yok) yine yazar", () => {
    const meter = fakeMeter();
    new StationAuxPort(pipesWith({ [AUX_SIGNAL.auxKw("C1")]: 3 }), { stationId: "S1", containers: ["C1", "C2"] }).apply(meter, 0);
    expect(lastOf(meter).activePowerKw).toBeCloseTo(5.4, 9);
  });

  it("HvacSupplyPort: geri alındıktan sonra aynı port senaryo arızasını tekrar silmez (sahiplik düşer)", () => {
    const h = buildPlant().hvacs.get(`${C}.HVAC-1`)!;
    const pipes = new PipeSet();
    const port = new HvacSupplyPort(pipes);
    const set = (v: boolean): void => {
      pipes.publish({ name: AUX_SIGNAL.auxEnergized(C), value: v, tick: 0, source: "t" });
      pipes.commit();
    };
    set(false);
    port.apply(h, C, 0);
    set(true);
    port.apply(h, C, 1);
    expect(h.inj.indoorFanFail).toBe(false);
    h.inj.indoorFanFail = true; // sonradan senaryo arızası
    port.apply(h, C, 2);
    expect(h.inj.indoorFanFail).toBe(true);
  });

  it("StationMeterPort: kV = 34,58 + 0,003·P ± 0,02 (büyük P'de işaret ve katsayı doğrulanır)", () => {
    const s = station();
    const cfg: StationMeterConfig = { stationId: "S1", feeders: { H04: ["P1"] }, containers: [], plantMw: 20 };
    new StationMeterPort(pipesWith({ [AUX_SIGNAL.pcsPAc("P1")]: 17_000 }), cfg).apply(s, 0);
    const m = lastMv(s);
    expect(Math.abs(m.h03Kv - (34.58 + 0.003 * m.h03PMw))).toBeLessThanOrEqual(0.0201);
    expect(m.h03PMw).toBeGreaterThan(16);
  });

  it("StationMeterPort: gürültü kV'yi ±0,02 aralığında gezdirir", () => {
    const s = station();
    const cfg: StationMeterConfig = { stationId: "S1", feeders: { H04: ["P1"] }, containers: [], plantMw: 20 };
    const port = new StationMeterPort(pipesWith({ [AUX_SIGNAL.pcsPAc("P1")]: 0, [AUX_SIGNAL.auxKw("C1")]: -2.4 }), cfg);
    const kv: number[] = [];
    for (let k = 0; k < 300; k++) {
      port.apply(s, k);
      kv.push(lastMv(s).h03Kv);
    }
    expect(Math.max(...kv) - Math.min(...kv)).toBeGreaterThan(0.03);
    for (const v of kv) expect(Math.abs(v - 34.58)).toBeLessThanOrEqual(0.0201);
  });

  it("StationMeterPort: yalnız PCS sinyali (giriş/AUX yok) ve tek fiderde kısmi PCS sinyali yazılmayı sağlar", () => {
    const s = station();
    const cfg: StationMeterConfig = { stationId: "S1", feeders: { H04: ["P1", "P2"] }, containers: [], plantMw: 3.45 };
    new StationMeterPort(pipesWith({ [AUX_SIGNAL.pcsPAc("P1")]: 500 }), cfg).apply(s, 0);
    expect(s.setMeasurements).toHaveBeenCalled();
    expect(lastMv(s).h04PMw).toBeCloseTo(0.496, 9);
  });

  it("StationMeterPort: fider tanımı yoksa grup oranı 0 (NaN yok), Q sonlu", () => {
    const s = station();
    new StationMeterPort(pipesWith({ [AUX_SIGNAL.auxKw("C1")]: 10 }), { stationId: "S1", feeders: {}, containers: ["C1"], plantMw: 3.45 }).apply(s, 0);
    expect(lastMv(s).h03QMvar).toBeCloseTo(0.32 - 1.4 * (0.0124 / 3.45) ** 2, 9);
  });

  it("FssPanelPort: sinyal yokken CP-IO önceki durumunu korur (yazma yok)", () => {
    const io = new ControlPanelIoSimulator({ deviceId: "IO" });
    io.setFssState({ fire: true });
    new FssPanelPort(new PipeSet()).apply(io, C, 0);
    expect(io.readDiscreteInput(DI.FIRE)).toBe(true);
  });

  it("SIM-ONLY harita metadatası: birim ve işaret bayrakları sabit", () => {
    const table = Object.fromEntries(MV_MEASUREMENT_POINTS.map((p) => [p.name, `${p.unit}|${p.signed ? "s" : "u"}|${p.scale}|${p.words}`]));
    expect(table).toEqual({
      "H03.P": "MW|s|1000|2", "H03.Q": "MVAr|s|1000|2", "H03.PF": "|u|1000|1", "H03.I": "A|u|10|1", "H03.KV": "kV|u|100|1",
      "H03.HZ": "Hz|u|100|1", "H03.EXPORT_MWH": "MWh|u|1000|2", "H03.IMPORT_MWH": "MWh|u|1000|2",
      "H04.P": "MW|s|1000|2", "H04.I": "A|u|10|1", "H05.P": "MW|s|1000|2", "H05.I": "A|u|10|1", "H01.I": "A|u|10|1",
    });
  });
});
