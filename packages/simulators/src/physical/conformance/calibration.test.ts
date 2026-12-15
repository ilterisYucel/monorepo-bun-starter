// UC-5 / T-13 — Kalibrasyon (SPEC SIMULATOR-SAHA-KATMANI AK-5.1..5.3).
//
// IMD normal bandı (fiziksel yol), şebeke frekansı istatistiği, site JSON `sim` kalibrasyon alanları.
// Aşama 2'de hedef AK testleri KIRMIZI; mevcut davranışı koruyan kontrol testleri YEŞİL.
//
// SPEC notu (Aşama 3 için): frekans formülündeki N'nin dağılımı belirsiz — N standart normal alınırsa
// durağan sapma ≈ 0,012/√(2/90) ≈ 80 mHz (AK-5.2'nin 20–40 mHz aralığının DIŞINDA); N ∈ U(−0,5; 0,5)
// alınırsa ≈ 23 mHz (aralık içinde). Test AK-5.2 aralığını sabitler, N'nin biçimini değil.
import { describe, expect, it } from "vitest";
import { ImdSimulator } from "../../imd";
import { INPUT as IMD } from "../../imd/register-map";
import { makeRng } from "../core/util";
import { Grid } from "../models/environment";
import { buildPlant, run } from "./chain-harness";

const ohm = (imd: ImdSimulator): number => imd.readInputRegister(IMD.INSULATION_RESISTANCE) * 0x10000 + imd.readInputRegister(IMD.INSULATION_RESISTANCE + 1);

describe("AK-5.1 · IMD normal bandı (fiziksel yol)", () => {
  it("AK-5.1: sağlıklı DC barada IMD 8192 direnci 2,6–3,5 MΩ içindedir (10 dk, 10 sn örnekleme)", () => {
    const p = buildPlant();
    const imd = p.legacySim<ImdSimulator>("C1.IMD-1")!;
    const samples: number[] = [];
    for (let k = 0; k < 60; k++) {
      run(p, 10);
      samples.push(ohm(imd));
    }
    for (const r of samples) {
      expect(r, "direnç (Ω)").toBeGreaterThanOrEqual(2_600_000);
      expect(r).toBeLessThanOrEqual(3_500_000);
    }
  }, 60_000);

  it("AK-5.1 (kontrol): normal bantta gürültü vardır (sabit değer değil)", () => {
    const p = buildPlant();
    const imd = p.legacySim<ImdSimulator>("C1.IMD-1")!;
    const samples: number[] = [];
    for (let k = 0; k < 60; k++) {
      run(p, 10);
      samples.push(ohm(imd));
    }
    expect(Math.max(...samples) - Math.min(...samples), "gürültü (Ω)").toBeGreaterThan(5_000);
  }, 60_000);

  it("AK-5.1 (kontrol): arıza enjeksiyonunda direnç 150 kΩ altına düşer ve alarm basılır", () => {
    const p = buildPlant();
    const imd = p.legacySim<ImdSimulator>("C1.IMD-1")!;
    run(p, 10);
    imd.setFault(true);
    run(p, 10);
    expect(ohm(imd)).toBeLessThan(150_000);
    expect(imd.readInputRegister(IMD.ALARM)).toBe(4);
    expect(imd.readInputRegister(IMD.PREWARNING)).toBe(4);
  }, 60_000);

  it("AK-5.1 (kontrol): uyarı/alarm eşikleri değişmez — 200 kΩ yalnız ön uyarı (225 kΩ / 150 kΩ)", () => {
    const imd = new ImdSimulator({ deviceId: "IMD-1" });
    imd.inject("warning");
    imd.tick(1);
    expect(imd.readInputRegister(IMD.PREWARNING)).toBe(4);
    expect(imd.readInputRegister(IMD.ALARM)).toBe(0);
  });

  it("AK-5.1 (kontrol, K3): kolaylık yolu (bağımsız ImdSimulator) ~1 MΩ ± 50 kΩ davranışını korur", () => {
    const imd = new ImdSimulator({ deviceId: "IMD-1" });
    for (let k = 0; k < 20; k++) {
      imd.tick(1);
      expect(ohm(imd)).toBeGreaterThanOrEqual(950_000);
      expect(ohm(imd)).toBeLessThanOrEqual(1_050_000);
    }
  });
});

describe("AK-5.2 · şebeke frekansı (Grid)", () => {
  /** 1 sim-saat, dt = 1 s; deterministik tohum. */
  const hourOf = (seed: number, setup: (g: Grid) => void = () => undefined): number[] => {
    const grid = new Grid();
    setup(grid);
    const rng = makeRng(seed);
    const out: number[] = [];
    for (let t = 0; t < 3600; t++) {
      grid.step(1, rng);
      out.push(grid.hz);
    }
    return out;
  };
  const mean = (a: number[]): number => a.reduce((s, x) => s + x, 0) / a.length;
  const std = (a: number[]): number => {
    const m = mean(a);
    return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length);
  };
  const SEEDS = [1, 2, 3, 4, 5];

  it("AK-5.2: 1 sim-saatte ortalama 50 ± 0,02 Hz (her tohum için)", () => {
    for (const seed of SEEDS) expect(Math.abs(mean(hourOf(seed)) - 50), `tohum ${seed}`).toBeLessThanOrEqual(0.02);
  });

  it("AK-5.2: standart sapma 20–40 mHz (5 tohumun ortalaması — tek saatlik tahmin gürültüsünü bastırır)", () => {
    const pooled = mean(SEEDS.map((s) => std(hourOf(s))));
    expect(pooled, "std (Hz)").toBeGreaterThanOrEqual(0.02);
    expect(pooled).toBeLessThanOrEqual(0.04);
  });

  it("AK-5.2 (kontrol): override.hz önceliklidir — yürüyüş override değeri etrafında koşar", () => {
    const m = mean(hourOf(7, (g) => (g.override.hz = 49.5)));
    expect(Math.abs(m - 49.5)).toBeLessThanOrEqual(0.02);
  });
});

describe("AK-5.3 · site JSON `sim` kalibrasyon alanları", () => {
  it("AK-5.3 (kontrol, mevcut davranış): sim.hvac.coolingKw = 10,2 verilince her HVAC bu kapasiteyle kurulur", () => {
    const p = buildPlant({ sim: { hvac: { coolingKw: 10.2, heaterKw: 2 } } });
    for (const h of p.hvacs.values()) expect(h.cfg.coolingKw).toBe(10.2);
  });

  it("AK-5.3 (kontrol): hvac alanı yoksa mevcut varsayılan 9 kW / 2 kW geçerli", () => {
    const p = buildPlant();
    for (const h of p.hvacs.values()) {
      expect(h.cfg.coolingKw).toBe(9);
      expect(h.cfg.heaterKw).toBe(2);
    }
  });

  it("AK-5.3: sim.thermal.envelopeKwPerK = 0,46 → konteyner zarf UA'sı 460 W/K, 8 zona paylaştırılır", () => {
    const p = buildPlant({ sim: { thermal: { envelopeKwPerK: 0.46, source: "GDESS Calculation_BESS › Thermal Management" } } });
    const zones = [...p.zones.values()];
    expect(zones).toHaveLength(8);
    expect(zones.reduce((s, z) => s + z.ua, 0), "Σ UA (W/K)").toBeCloseTo(460, 3);
    for (const z of zones) expect(z.ua, "zon UA").toBeCloseTo(57.5, 3);
  });

  it("AK-5.3: sim.thermal.solarKw = 1,84 → konteyner öğle güneş kazancı 1840 W (zonlara paylaştırılır)", () => {
    const p = buildPlant({ sim: { thermal: { solarKw: 1.84 } } });
    const zones = p.zones.size;
    expect(p.weather.solar(12.75) * zones, "Σ öğle güneş kazancı (W)").toBeCloseTo(1840, 0);
  });

  it("AK-5.3 (kontrol): thermal alanı yoksa zon UA = 28 W/K ve weather.solarW site varsayılanı (1500) kalır", () => {
    const p = buildPlant();
    for (const z of p.zones.values()) expect(z.ua).toBe(28);
    expect(p.weather.cfg.solarW).toBe(1500);
  });
});
