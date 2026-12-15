// Ortam ve konteyner termal zonları.
// Konteyner, her biri bir MC90 klimanın beslediği hava zonlarına bölünür; her zonda
// raflar ısı verir, klima soğutur/ısıtır, duvarlardan dış ortamla ısı alışverişi olur.

import { clamp, lag } from "../core/util";

/** Şebeke frekans yürüyüşü sabitleri (UC-5, FR-5.2): nominal Hz, ortalamaya dönüş τ (s), gürültü (Hz/√s). */
const FREQ_NOMINAL_HZ = 50;
const FREQ_TAU_S = 90;
const FREQ_NOISE_HZ_PER_SQRT_S = 0.012;

export interface WeatherConfig {
  mode: "sabit" | "gunluk";
  fixedC: number;
  minC: number; // günlük en düşük (05:00)
  maxC: number; // günlük en yüksek (15:00)
  solarW: number; // zon başına öğle güneş kazancı (W)
}

export class Weather {
  cfg: WeatherConfig = { mode: "gunluk", fixedC: 25, minC: 14, maxC: 31, solarW: 600 };
  /** Konsoldan anlık ek (ör. sıcak hava dalgası senaryosu). */
  offsetC = 0;

  /** @param tod günün saati (0..24) */
  outdoorC(tod: number): number {
    if (this.cfg.mode === "sabit") return this.cfg.fixedC + this.offsetC;
    const { minC, maxC } = this.cfg;
    // 05:00 min, 15:00 max — asimetrik kosinüs
    const x = tod < 5 ? tod + 24 : tod;
    const rising = x >= 5 && x < 15;
    const ph = rising ? (x - 5) / 10 : (x - 15) / 14;
    const k = rising ? (1 - Math.cos(Math.PI * ph)) / 2 : (1 + Math.cos(Math.PI * ph)) / 2;
    return minC + (maxC - minC) * k + this.offsetC;
  }
  solar(tod: number): number {
    if (tod < 6.5 || tod > 19) return 0;
    return this.cfg.solarW * Math.sin((Math.PI * (tod - 6.5)) / 12.5);
  }
}

export class ThermalZone {
  airT: number;
  /** Isıl kapasite (J/K): ~30 m³ hava + raf/metal yapı. */
  readonly cap = 380_000;
  /**
   * Dış ortamla iletim (W/K) — yalıtımlı konteyner payı. Varsayılan 28; site JSON
   * `sim.thermal.envelopeKwPerK` verilirse Plant konteyner UA'sını zonlara paylaştırıp buraya yazar
   * (UC-5, FR-5.3, T-12). Alan yoksa 28 aynen geçerlidir.
   */
  ua = 28;
  lastHeatW = 0;
  constructor(
    readonly id: string,
    initialT: number,
  ) {
    this.airT = initialT;
  }
  step(dt: number, heatW: number, outdoorC: number, solarW: number): void {
    const q = heatW + solarW + this.ua * (outdoorC - this.airT);
    this.lastHeatW = heatW;
    this.airT = clamp(this.airT + (q * dt) / this.cap, -40, 90);
  }
}

/**
 * Şebeke (OG bağlantı noktası) — PCS'nin gördüğü AC gerilim/frekans.
 *
 * Frekans (SPEC SİMÜLATÖR SAHA KATMANI UC-5, FR-5.2) ortalamaya dönen rastgele yürüyüştür:
 * `f += (f0 − f)·min(1, dt/90) + N·0,012·√dt`, N ~ U(−0,5; 0,5) (düzgün); f0 = 50 Hz.
 * 1 sim-saatte ortalama 50 ± 0,02 Hz, standart sapma ≈ 23 mHz (20–40 mHz bandı).
 * `override.hz` ÖNCELİKLİDİR: yürüyüşün merkezi f0 override değeri olur (konsol sapma senaryosu).
 * Gerilim modeli (690 V ± %0,4) DEĞİŞMEZ.
 */
export class Grid {
  nominalV = 690;
  vPu = 1.0;
  hz = 50.0;
  /** Konsol: şebeke sapma senaryosu. */
  override: { vPu?: number; hz?: number } = {};
  private noise = 0;
  step(dt: number, rng: () => number): void {
    this.noise = lag(this.noise, (rng() - 0.5) * 0.004, dt, 5);
    const v = this.override.vPu ?? 1.0;
    const f0 = this.override.hz ?? FREQ_NOMINAL_HZ;
    this.vPu = v + this.noise;
    this.hz += (f0 - this.hz) * Math.min(1, dt / FREQ_TAU_S) + (rng() - 0.5) * FREQ_NOISE_HZ_PER_SQRT_S * Math.sqrt(dt);
  }
  get vLL(): number {
    return this.nominalV * this.vPu;
  }
}
