import { DomainError } from "@gd-monorepo/result";
import type { ControlPanelIoSimulator } from "../../control-panel-io";
import type { DcMeterSimulator } from "../../dc-meter";
import type { DemoMvStationSimulator, MvStationMeasurements } from "../../demo-mv-station";
import type { EnergyAnalyzerMeasurements, EnergyAnalyzerSimulator } from "../../energy-analyzer";
import { makeRng } from "../core/util";
import type { Mc90Hvac } from "../models/hvac-mc90";
import type { WattoxPcs } from "../models/pcs-wattox";
import type { PipeSet } from "../link/pipe";

/**
 * Aux sinyal kanalları (birleştirme SPEC §6.5 / T-10, K4).
 *
 * Plant'teki imperatif "yama"lar (DC metre ölçümü, IMD→PCS izolasyonu) artık
 * **pipe sinyali** üzerinden akar: yayıncı Plant, tüketici port. Böylece:
 * - kanal gözlemlenebilir/ezilebilir (test, enjeksiyon, harici besleme),
 * - aux cihaz için ikinci model doğmaz (K4) — yalnız sinyal bağlanır.
 */
export const AUX_SIGNAL = {
  /** Konteyner IMD alarmı (boolean) — PCS izolasyon empedanısını düşürür. */
  imdAlarm: (container: string): string => `imd.${container}.alarm`,
  /** Dizinin DC tarafı (DC metre ölçümü) — V / A / kW. */
  dcVoltage: (stringKey: string): string => `dc.string.${stringKey}.voltage`,
  dcCurrent: (stringKey: string): string => `dc.string.${stringKey}.current`,
  dcPower: (stringKey: string): string => `dc.string.${stringKey}.power`,

  // — SİMÜLATÖR SAHA KATMANI (SPEC SIMULATOR-SAHA-KATMANI) — yayıncı Plant, tüketici portlar —

  /** UC-1: konteyner AUX bileşen yükleri (kW). Kanal adı kontratı Aşama 2'de sabitlenir. */
  auxHvacKw: (container: string): string => `aux.${container}.hvac.kw`,
  auxFanKw: (container: string): string => `aux.${container}.fan.kw`,
  auxControlKw: (container: string): string => `aux.${container}.control.kw`,
  auxDcCbKw: (container: string): string => `aux.${container}.dccb.kw`,
  /** Aydınlatma yalnız CP-IO DI0 (batarya kapısı) açıkken 0,15 kW (FR-1.4). */
  auxLightingKw: (container: string): string => `aux.${container}.lighting.kw`,
  /** Konteyner AUX toplam aktif gücü (kW) — UC-3 `StationAuxPort` bunu toplar. */
  auxKw: (container: string): string => `aux.${container}.kw`,
  /** AUX beslemesi var mı (boolean) — false iken PM5340 sıfırlanır, HVAC besleme kaybına düşer (K8). */
  auxEnergized: (container: string): string => `aux.${container}.energized`,
  /** Şebeke frekansı (Hz) — OG sayacı ve AUX analizörleri frekans okumasının kaynağı; yoksa 50 Hz. */
  gridHz: "grid.hz",

  /** UC-2: PCS AC aktif (kW, + deşarj — K5) ve reaktif (kVAr) gücü. */
  pcsPAc: (pcsKey: string): string => `pcs.${pcsKey}.p.ac`,
  pcsQAc: (pcsKey: string): string => `pcs.${pcsKey}.q.ac`,
  /** Fider/dal enerjizasyonu — `GridChainSolver` ile aynı kanal adı. */
  branchEnergized: (cell: string): string => `branch.${cell}.energized`,
  /** İstasyon giriş hücresi (H01/H02) kapalı mı (boolean) — false iken OG/istasyon AUX ölçümleri 0. */
  stationIncomer: (stationId: string): string => `station.${stationId}.incomer.closed`,
  /** H02 (AUX trafosu hücresi) kapalı mı (boolean) — false iken istasyon AUX panosu gerilimsizdir (FR-3.3). */
  stationAuxCell: (stationId: string): string => `station.${stationId}.aux.closed`,

  /** UC-4: FSS kuru kontak durumları (boolean) — `FssPanelPort` CP-IO DI2–DI7'ye yazar. */
  fssFault: (container: string): string => `fss.${container}.fault`,
  fssDischarged: (container: string): string => `fss.${container}.discharged`,
  fssSecondStage: (container: string): string => `fss.${container}.secondStage`,
  fssFire: (container: string): string => `fss.${container}.fire`,
  fssFirstStage: (container: string): string => `fss.${container}.firstStage`,
} as const;

/**
 * Konteyner/istasyon AUX yük modeli sabitleri (K7 — kodda sihirli sayı yok).
 * Kaynak: GDESS AUX hesap tablosu (kontrol/UPS 1,52 kW, DC CB kontrolörleri 0,132 kW, aydınlatma 0,15 kW,
 * istasyon yükü 2,4 kW — SPEC UC-1/UC-3). Raf fanı birim gücü VARSAYIMDIR (konteyner toplamı ≈ 1,0 kW).
 */
export const AUX_LOAD_KW = {
  control: 1.52,
  dcCb: 0.132,
  lighting: 0.15,
  /** Raf başına fan gücü (16 raf ≈ 1,0 kW) — VARSAYIM. */
  rackFanPerRack: 0.0625,
  /** Online raf yokken fan yükü oranı (tam yüke göre). */
  rackFanIdleRatio: 0.05,
  stationLoad: 2.4,
} as const;

/** AUX AC besleme türetimi (SPEC UC-1 Akış): Q = 0,32·P, V(LL) = 400 − 0,02·P(kW) ± gürültü. */
const AUX_Q_PER_P = 0.32;
const AUX_V_NOMINAL_LL = 400;
const AUX_V_DROOP_PER_KW = 0.02;
const AUX_V_NOISE_V = 1;
const NOMINAL_HZ = 50;
const AUX_NOISE_SEED = 17;

/** OG sayacı sabitleri (SPEC UC-2 Akış). */
const POI_EFFICIENCY = 0.985;
const FEEDER_EFFICIENCY = 0.992;
const MV_Q_CABLE_MVAR = 0.32;
const MV_Q_PER_GROUP_MVAR = 0.06;
const MV_Q_LOAD_COEFF = 1.4;
const MV_KV_BASE = 34.5 + 0.08;
const MV_KV_PER_MW = 0.003;
const MV_KV_NOISE = 0.04;
const MV_NOISE_SEED = 23;

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

/** Beklenmeyen bozuk sinyal — sonlu olmayan/sayısal olmayan değer (tick durmaz; Plant olay günlüğüne yazar). */
const invalidSignal = (name: string, value: unknown): DomainError =>
  new DomainError("simulators.signal-invalid", `[SahaKatmani] sinyal sonlu sayı değil: ${name}`, {
    kind: "fatal",
    retryable: false,
    context: { name, value },
  });

/** Sayısal sinyal: yoksa `undefined`; varsa sonlu sayı olmalı, aksi `DomainError`. */
function numericSignal(pipes: PipeSet, name: string, tick: number): number | undefined {
  const signal = pipes.read(name, tick);
  if (signal === undefined) return undefined;
  const value = num(signal.value);
  if (value === undefined) throw invalidSignal(name, signal.value);
  return value;
}

/** Boolean sinyal: yoksa `undefined`. */
function flagSignal(pipes: PipeSet, name: string, tick: number): boolean | undefined {
  const signal = pipes.read(name, tick);
  return signal === undefined ? undefined : signal.value === true;
}

/** Şebeke frekansı sinyali; yoksa 50 Hz. */
function gridHz(pipes: PipeSet, tick: number): number {
  return num(pipes.read(AUX_SIGNAL.gridHz, tick)?.value) ?? NOMINAL_HZ;
}

const sum = (values: readonly (number | undefined)[]): number => values.reduce<number>((acc, v) => acc + (v ?? 0), 0);

/**
 * IMD → PCS izolasyon portu.
 *
 * Alarm varsa PCS izolasyon empedanısı 60 kΩ'a düşer (fault), alarm yoksa
 * 3200 kΩ'a döner — **fault enjeksiyonu** aktifken (override) yükseltme yapılmaz.
 */
export class InsulationPort {
  constructor(private readonly pipes: PipeSet) {}

  /** Komut — sinyali okur ve PCS'e uygular (idempotent). */
  apply(pcs: { insulationKohm: number }, container: string, tick: number, faultOverride: boolean): void {
    const alarm = this.pipes.read(AUX_SIGNAL.imdAlarm(container), tick)?.value === true;
    if (alarm && pcs.insulationKohm > 100) pcs.insulationKohm = 60;
    if (!alarm && !faultOverride && pcs.insulationKohm < 3200) pcs.insulationKohm = 3200;
  }
}

/**
 * DC metre portu (DJSF1352) — dizinin DC tarafını ölçer.
 *
 * Sinyal yoksa (bağımsız ünite) metreye dokunulmaz; cihaz kendi mock
 * varsayılanlarıyla (750 V / 100 A / 75 kW) çalışır (pipe SPEC K2).
 */
export class DcMeterPort {
  constructor(private readonly pipes: PipeSet) {}

  /** Komut — sinyalleri okur ve ölçüm olarak yazar (idempotent). */
  apply(meter: DcMeterSimulator, stringKey: string, tick: number): void {
    const v = num(this.pipes.read(AUX_SIGNAL.dcVoltage(stringKey), tick)?.value);
    const i = num(this.pipes.read(AUX_SIGNAL.dcCurrent(stringKey), tick)?.value);
    const p = num(this.pipes.read(AUX_SIGNAL.dcPower(stringKey), tick)?.value);
    if (v === undefined || i === undefined || p === undefined) return;
    meter.setMeasurements({ voltage: v, current: i, power: p });
  }
}

// ───────────────────────── SİMÜLATÖR SAHA KATMANI portları ─────────────────────────
// Port KARAR VERMEZ (Pipe K1): yalnız sinyali okur, hesabı tüketici tarafında yapar ve cihazın
// ölçüm enjeksiyon yüzüne yazar. Sinyal yoksa cihaza dokunulmaz (bağımsız ünite — Pipe K2).

/** OG köşk: giriş hücresi açık — tüm ölçümler 0 (enerji sayaçları port'ta korunur ve üstüne yazılır). */
const MV_DEAD: MvStationMeasurements = {
  h03PMw: 0,
  h03QMvar: 0,
  h03Pf: 0,
  h03CurrentA: 0,
  h03Kv: 0,
  h03Hz: 0,
  h03ExportMwh: 0,
  h03ImportMwh: 0,
  h04PMw: 0,
  h04CurrentA: 0,
  h05PMw: 0,
  h05CurrentA: 0,
  h01CurrentA: 0,
};

/** Besleme yok (AUX/giriş hücresi açık) — tüm analizör ölçümleri 0. */
const DEAD_SUPPLY: EnergyAnalyzerMeasurements = {
  activePowerKw: 0,
  reactivePowerKvar: 0,
  apparentPowerKva: 0,
  powerFactor: 0,
  currentA: 0,
  voltageLL: 0,
  voltageLN: 0,
  frequencyHz: 0,
};

/**
 * Aktif güçten dengeli üç faz AC ölçüm seti türetir (UC-1/UC-3 ortak formülü):
 * Q = 0,32·P, S = √(P²+Q²), PF = P/S, V(LL) = 400 − 0,02·P(kW) + gürültü, V(LN) = V(LL)/√3, I = S/(√3·V).
 */
class AuxSupplyReading {
  constructor(
    private readonly activeKw: number,
    private readonly noiseV: number,
    private readonly frequencyHz: number,
  ) {}

  measurements(): EnergyAnalyzerMeasurements {
    const p = this.activeKw;
    const q = AUX_Q_PER_P * p;
    const s = Math.hypot(p, q);
    const vll = AUX_V_NOMINAL_LL - AUX_V_DROOP_PER_KW * p + this.noiseV;
    return {
      activePowerKw: p,
      reactivePowerKvar: q,
      apparentPowerKva: s,
      powerFactor: s > 0 ? p / s : 0,
      currentA: (s * 1000) / (Math.sqrt(3) * vll),
      voltageLL: vll,
      voltageLN: vll / Math.sqrt(3),
      frequencyHz: this.frequencyHz,
    };
  }
}

/**
 * Konteyner AUX yük portu → PM5340 (UC-1, FR-1.1..1.4, K8).
 *
 * Hesap: P = HVAC `powerW` toplamı + raf fanı + kontrol (UPS) + DC CB kontrolörleri + aydınlatma
 * (`AUX_SIGNAL.aux*Kw` bileşenlerinin toplamı); Q = 0,32·P; V(LL) = 400 − 0,02·P(kW) + gürültü;
 * I = S/(√3·V); PF = P/S; frekans `grid.hz` sinyali (yoksa 50 Hz).
 *
 * Durumlar:
 * - Bileşen sinyali YOK → PM5340'a dokunulmaz (mock davranışı korunur — FR-1.2, Pipe K2).
 * - `aux.<c>.energized = false` → PM5340 ölçümleri 0'a çekilir (FR-1.3, K8).
 * - PM5340 cihazı yok → Plant portu hiç çağırmaz (hata yok).
 *
 * Hata kategorisi: sinyal yokluğu/beklenen durumlar `undefined`/no-op; sonlu olmayan bileşen
 * değeri beklenmeyen → `DomainError` (tick durmaz, olay günlüğüne yazılır).
 */
export class AuxLoadPort {
  private readonly rng = makeRng(AUX_NOISE_SEED);

  constructor(private readonly pipes: PipeSet) {}

  /** Sorgu — konteynerin AUX toplam aktif gücü (kW); bileşen sinyali yoksa `undefined`. */
  totalKw(container: string, tick: number): number | undefined {
    const parts = [
      AUX_SIGNAL.auxHvacKw(container),
      AUX_SIGNAL.auxFanKw(container),
      AUX_SIGNAL.auxControlKw(container),
      AUX_SIGNAL.auxDcCbKw(container),
      AUX_SIGNAL.auxLightingKw(container),
    ].map((name) => numericSignal(this.pipes, name, tick));
    return parts.every((p) => p === undefined) ? undefined : sum(parts);
  }

  /** Komut — sinyalleri okur ve PM5340'a ölçüm olarak yazar (idempotent). */
  apply(meter: EnergyAnalyzerSimulator, container: string, tick: number): void {
    if (flagSignal(this.pipes, AUX_SIGNAL.auxEnergized(container), tick) === false) {
      meter.setMeasurements(DEAD_SUPPLY);
      return;
    }
    const total = this.totalKw(container, tick);
    if (total === undefined) return;
    const noise = (this.rng() - 0.5) * 2 * AUX_V_NOISE_V;
    meter.setMeasurements(new AuxSupplyReading(total, noise, gridHz(this.pipes, tick)).measurements());
  }
}

/**
 * AUX besleme kaybı → HVAC portu (UC-1, FR-1.3, K8). HVAC MODELİ değişmez (K2): kayıpta modelin
 * mevcut `inj.indoorFanFail` enjeksiyon yüzeyi kullanılır — iç fan durur, kompresör çalışamaz,
 * `0x1000` durumu 3 (Fault) olur. Port yalnız KENDİ koyduğu arızayı geri alır (senaryo enjeksiyonu ezilmez).
 * Sinyal yoksa HVAC'a dokunulmaz.
 */
export class HvacSupplyPort {
  private readonly tripped = new WeakSet<Mc90Hvac>();

  constructor(private readonly pipes: PipeSet) {}

  /** Komut — `aux.<c>.energized` sinyaline göre HVAC besleme kaybını uygular/geri alır (idempotent). */
  apply(hvac: Mc90Hvac, container: string, tick: number): void {
    const energized = flagSignal(this.pipes, AUX_SIGNAL.auxEnergized(container), tick);
    if (energized === false && !hvac.inj.indoorFanFail) {
      hvac.inj.indoorFanFail = true;
      this.tripped.add(hvac);
    }
    if (energized === true && this.tripped.has(hvac)) {
      hvac.inj.indoorFanFail = false;
      this.tripped.delete(hvac);
    }
  }
}

/** `StationMeterPort` kurulum bilgisi — fider üyeliği site JSON'dan (`mv.stations[].feeders`). */
export interface StationMeterConfig {
  readonly stationId: string;
  /** Fider hücresi → o fidere bağlı PCS anahtarları (ör. `{ H04: ["PCS-1","PCS-2"] }`). */
  readonly feeders: Readonly<Record<string, readonly string[]>>;
  /** H03'ten AUX düşülen konteynerler (`aux.<c>.kw` toplanır; sinyali olmayan 0 sayılır). */
  readonly containers: readonly string[];
  /** Tesis anma gücü (MW) — Q'daki (P/P_tesis)² terimi. */
  readonly plantMw: number;
}

/** Bir fiderin anlık durumu (port içi). */
interface FeederReading {
  readonly cell: string;
  readonly energized: boolean;
  /** Σ PCS aktif (kW, + deşarj) ve reaktif (kVAr) — enerjisiz dalda 0. */
  readonly pKw: number;
  readonly qKvar: number;
}

/**
 * OG istasyonu H03 sayacı + fider + H01 portu → DEMO-MV-1 (UC-2, FR-2.1..2.3, K5/K6).
 *
 * Hesap (SPEC UC-2 Akış): Σ = enerjili dallardaki PCS `p.ac` toplamı (+ deşarj);
 * P = Σ ≥ 0 ? Σ·0,985 : Σ/0,985, sonra P −= (ΣAUX + 2,4 kW)/1000 [MW];
 * Q = 0,32 − 0,06·(enerjili grup oranı) − 1,4·(P/P_tesis)² + ΣQ(PCS) [MVAr];
 * kV = 34,5 + 0,08 + 0,003·P + gürültü(±0,02); I = √(P²+Q²)·10³/(√3·kV); PF = |P|/√(P²+Q²)
 * (P=Q=0 → 1); fider gücü = Σ fider PCS · 0,992, fider akımı = √(P_f²+Q_f²)·10³/(√3·kV)
 * (Q_f = fider PCS'lerinin Σ Q'su; enerjisiz dal → fider P/I = 0 — Pipe K6); H01 akımı = H03 akımı.
 * İhracat/ithalat sayaçları P işaretine göre entegre edilir (FR-2.2) — entegrasyon durumu port'ta
 * yaşar (mutable by design: sayaç birikimi), cihaz yalnız gösterir.
 *
 * Durumlar: giriş `station.<id>.incomer.closed = false` → anlık ölçümler 0 (kV dahil), enerji sayaçları
 * birikmiş değerini korur; hiç PCS/AUX/giriş sinyali yoksa cihaza dokunulmaz; fider tanımsız → varsayılan enerjili.
 */
export class StationMeterPort {
  private readonly rng = makeRng(MV_NOISE_SEED);
  private lastTick: number | undefined;
  private exportMwh = 0;
  private importMwh = 0;

  constructor(
    private readonly pipes: PipeSet,
    private readonly config: StationMeterConfig,
  ) {}

  /** Komut — sinyalleri okur, sayaçları `tick` farkı kadar entegre eder ve OG köşke ölçüm yazar. */
  apply(station: DemoMvStationSimulator, tick: number): void {
    const incomer = flagSignal(this.pipes, AUX_SIGNAL.stationIncomer(this.config.stationId), tick);
    const aux = this.config.containers.map((c) => numericSignal(this.pipes, AUX_SIGNAL.auxKw(c), tick));
    const feeders = Object.entries(this.config.feeders).map(([cell, pcsKeys]) => this.feeder(cell, pcsKeys, tick));
    const seen = incomer !== undefined || aux.some((v) => v !== undefined) || feeders.some((f) => f.seen);
    if (!seen) return;

    const dtS = this.lastTick === undefined ? 0 : Math.max(0, tick - this.lastTick);
    this.lastTick = tick;
    if (incomer === false) {
      // Giriş açık: anlık ölçümler 0; enerji sayaçları birikmiş değerini korur.
      station.setMeasurements({ ...MV_DEAD, h03ExportMwh: this.exportMwh, h03ImportMwh: this.importMwh });
      return;
    }

    const readings = feeders.map((f) => f.reading);
    const sigmaKw = readings.reduce((acc, f) => acc + f.pKw, 0);
    const sigmaQKvar = readings.reduce((acc, f) => acc + f.qKvar, 0);
    const poiMw = (sigmaKw >= 0 ? sigmaKw * POI_EFFICIENCY : sigmaKw / POI_EFFICIENCY) / 1000;
    const pMw = poiMw - (sum(aux) + AUX_LOAD_KW.stationLoad) / 1000;
    const groupRatio = readings.length === 0 ? 0 : readings.filter((f) => f.energized).length / readings.length;
    const loadTerm = this.config.plantMw > 0 ? MV_Q_LOAD_COEFF * (pMw / this.config.plantMw) ** 2 : 0;
    const qMvar = MV_Q_CABLE_MVAR - MV_Q_PER_GROUP_MVAR * groupRatio - loadTerm + sigmaQKvar / 1000;
    const kv = MV_KV_BASE + MV_KV_PER_MW * pMw + (this.rng() - 0.5) * MV_KV_NOISE;
    const iA = this.currentA(pMw, qMvar, kv);

    if (pMw >= 0) this.exportMwh += (pMw * dtS) / 3600;
    else this.importMwh += (-pMw * dtS) / 3600;

    const feederOf = (cell: string): { p: number; i: number } => {
      const f = readings.find((x) => x.cell === cell);
      if (f === undefined || !f.energized) return { p: 0, i: 0 };
      const p = (f.pKw * FEEDER_EFFICIENCY) / 1000;
      return { p, i: this.currentA(p, f.qKvar / 1000, kv) };
    };
    const h04 = feederOf("H04");
    const h05 = feederOf("H05");
    const s = Math.hypot(pMw, qMvar);
    station.setMeasurements({
      h03PMw: pMw,
      h03QMvar: qMvar,
      h03Pf: s === 0 ? 1 : Math.abs(pMw) / s,
      h03CurrentA: iA,
      h03Kv: kv,
      h03Hz: gridHz(this.pipes, tick),
      h03ExportMwh: this.exportMwh,
      h03ImportMwh: this.importMwh,
      h04PMw: h04.p,
      h04CurrentA: h04.i,
      h05PMw: h05.p,
      h05CurrentA: h05.i,
      h01CurrentA: iA,
    });
  }

  /** Faz akımı (A): √(P²+Q²)·10³/(√3·kV); kV = 0 → 0. */
  private currentA(pMw: number, qMvar: number, kv: number): number {
    return kv > 0 ? (Math.hypot(pMw, qMvar) * 1000) / (Math.sqrt(3) * kv) : 0;
  }

  /** Bir fiderin sinyallerini okur; `seen` = en az bir PCS sinyali var. */
  private feeder(cell: string, pcsKeys: readonly string[], tick: number): { reading: FeederReading; seen: boolean } {
    const energized = flagSignal(this.pipes, AUX_SIGNAL.branchEnergized(cell), tick) !== false;
    const p = pcsKeys.map((k) => numericSignal(this.pipes, AUX_SIGNAL.pcsPAc(k), tick));
    const q = pcsKeys.map((k) => numericSignal(this.pipes, AUX_SIGNAL.pcsQAc(k), tick));
    return {
      reading: { cell, energized, pKw: energized ? sum(p) : 0, qKvar: energized ? sum(q) : 0 },
      seen: p.some((v) => v !== undefined),
    };
  }
}

/** `StationAuxPort` kurulum bilgisi. */
export interface StationAuxConfig {
  readonly stationId: string;
  /** Toplanan konteynerler (`aux.<c>.kw`); sinyali olmayan 0 sayılır + uyarı olayı. */
  readonly containers: readonly string[];
}

/**
 * İstasyon AUX analizörü portu (UC-3, FR-3.1/3.3, K6).
 *
 * Hesap: P = Σ konteyner `aux.<c>.kw` + 2,4 kW (istasyon yükü); Q = 0,32·P; V = 400 − 0,02·P(kW)
 * + gürültü; I = S/(√3·V); PF; Hz; enerji. AUX trafosu kapasite sınırı YOK (400 kVA varsayım).
 * Giriş `station.<id>.incomer.closed = false` VEYA H02 `station.<id>.aux.closed = false` → tüm ölçümler 0 (FR-3.3). Sinyali olmayan konteyner 0 sayılır
 * (tanımsız pipe kanalı uyarısı `PipeSet` tarafından olay günlüğüne basılır). Hiç sinyal yoksa analizöre dokunulmaz.
 */
export class StationAuxPort {
  private readonly rng = makeRng(AUX_NOISE_SEED);

  constructor(
    private readonly pipes: PipeSet,
    private readonly config: StationAuxConfig,
  ) {}

  /** Komut — istasyon AUX analizörüne ölçüm yazar (idempotent). */
  apply(meter: EnergyAnalyzerSimulator, tick: number): void {
    const incomer = flagSignal(this.pipes, AUX_SIGNAL.stationIncomer(this.config.stationId), tick);
    const aux = this.config.containers.map((c) => numericSignal(this.pipes, AUX_SIGNAL.auxKw(c), tick));
    if (incomer === undefined && aux.every((v) => v === undefined)) return;
    const auxCell = flagSignal(this.pipes, AUX_SIGNAL.stationAuxCell(this.config.stationId), tick);
    if (incomer === false || auxCell === false) {
      meter.setMeasurements(DEAD_SUPPLY);
      return;
    }
    const noise = (this.rng() - 0.5) * 2 * AUX_V_NOISE_V;
    meter.setMeasurements(new AuxSupplyReading(sum(aux) + AUX_LOAD_KW.stationLoad, noise, gridHz(this.pipes, tick)).measurements());
  }
}

/**
 * FSS → kontrol paneli IO bağı portu (UC-4, FR-4.2/4.4).
 *
 * `fss.<c>.{fault,discharged,secondStage,fire,firstStage}` sinyallerini CP-IO DI2–DI7'ye yazar:
 * `cpio.setFssState({ fault, discharged, secondStage, fire, firstStage })` — System OK (DI2)
 * CP-IO'da `!fault && !discharged` olarak türetilir. Sinyal yoksa CP-IO'ya dokunulmaz.
 * Panel reset → sinyaller sağlıklıya döner → DI2 = 1, diğerleri 0 (FR-4.4). Sinyalleri olmayan
 * (tanımsız) bir kanal sağlıklı (false) sayılır.
 */
export class FssPanelPort {
  constructor(private readonly pipes: PipeSet) {}

  /** Komut — FSS sinyallerini CP-IO'ya uygular (idempotent). */
  apply(cpio: ControlPanelIoSimulator, container: string, tick: number): void {
    const fault = flagSignal(this.pipes, AUX_SIGNAL.fssFault(container), tick);
    const discharged = flagSignal(this.pipes, AUX_SIGNAL.fssDischarged(container), tick);
    const secondStage = flagSignal(this.pipes, AUX_SIGNAL.fssSecondStage(container), tick);
    const fire = flagSignal(this.pipes, AUX_SIGNAL.fssFire(container), tick);
    const firstStage = flagSignal(this.pipes, AUX_SIGNAL.fssFirstStage(container), tick);
    if ([fault, discharged, secondStage, fire, firstStage].every((v) => v === undefined)) return;
    cpio.setFssState({
      fault: fault === true,
      discharged: discharged === true,
      secondStage: secondStage === true,
      fire: fire === true,
      firstStage: firstStage === true,
    });
  }
}
