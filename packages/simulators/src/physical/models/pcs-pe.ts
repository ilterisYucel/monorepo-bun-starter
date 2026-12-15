// Power Electronics Freemaq Multi PCSK FP4390K2 — çift DC girişli batarya invertörü.
// Kaynaklar: INVG3MHW01 Installation Manual (4390 kVA @40 °C, 4075 kVA @50 °C, 690 V AC,
// DC 976–1500 V, 2 DC girişi), INVG3MO01 Operation Manual (durum kodları, F56 acil durdurma),
// PCSMAP01FI Rev F BCI AC Application Manual (3003 durum tablosu, modül/bara ölçümleri).
//
// Bu sınıf yalnız invertörü modeller; batarya başlatma sırası, güç dağıtımı ve SCADA
// haberleşmesi BCI'dadır (`models/bci.ts#BciController`). İşaret: `pAc` + = şebekeye veriş
// (deşarj); bara akımı `busCurrentA` + = deşarj (BCI kılavuzu: "negatif akım = şarj").
//
// ELEGANT-EXCEPTION: simülasyon durum makinesi (mutable by design) — Plant ve arayüz
// durumunu doğrudan okur; diğer fiziksel modellerle (WattoxPcs, Bsc) aynı desen.

import { clamp, interp, lag, ramp } from "../core/util";
import type { EventLog } from "../core/events";
import type { Timings } from "../core/profile";
import type { GridState } from "./pcs-wattox";

/** Invertör durum kodları — BCI 3003 (PCSMAP01FI Rev F, Operation Manual). */
export const INV_STATE = {
  POWER_UP: 0, INIT: 1, OFF: 2, STANDBY_DC: 3, PRECHARGE_DC: 4, SOFTCHARGE_DC: 5, DC_READY: 6,
  STANDBY_AC: 7, BLACK_START: 8, READY: 9, WAIT: 10, PRE_ON: 11, ON: 12, STOP: 13, READY_AC: 14,
  AC_DIAG: 15, DISCHARGE: 16, FAULT: 17,
} as const;

export const INV_STATE_NAME: Record<number, string> = {
  0: "Power Up", 1: "Init", 2: "Off", 3: "Standby DC", 4: "Precharge DC", 5: "Softcharge DC", 6: "DC Ready",
  7: "Standby AC", 8: "Black Start", 9: "Ready", 10: "Wait", 11: "Pre ON", 12: "ON", 13: "Stop", 14: "Ready AC",
  15: "AC Diag", 16: "Discharge", 17: "Fault",
};

/**
 * Invertör arıza kodları (BCI 3000). Yalnız F56 (acil durdurma) Operation Manual'dan;
 * diğerleri SIM-ONLY — gerçek kod tablosu PE'den gelince değişir (SPEC A-3).
 */
export const INV_FAULT = { NONE: 0, OVERLOAD: 11, DC_RANGE: 21, GRID_LOST: 31, INSULATION: 40, ESTOP: 56 } as const;
/** Uyarı kodları (BCI 3002) — SIM-ONLY. */
export const INV_WARN = { NONE: 0, DERATING: 1, INSULATION_LOW: 2 } as const;

export interface PePcsConfig {
  id: string;
  /** Anma görünür güç @40 °C (kVA). */
  ratedKva: number;
  /** Anma görünür güç @50 °C (kVA). */
  ratedKvaHot: number;
  /** AC anma gerilimi (V, faz-faz). */
  ratedV: number;
  dcMinV: number;
  dcMaxV: number;
  /** DC giriş (bara) sayısı. */
  busbars: number;
}

/** PCSK FP4390K2 varsayılanları (Installation Manual tablosu). */
export const PCSK_4390: Omit<PePcsConfig, "id"> = { ratedKva: 4390, ratedKvaHot: 4075, ratedV: 690, dcMinV: 976, dcMaxV: 1500, busbars: 2 };

/** Bir DC girişinin (bara) tick girdisi. */
export interface BusInput {
  /** Bara gerilimi (V) — DC şalter kapalı ve raflar online iken BSC bara gerilimi, aksi halde 0. */
  vDc: number;
  /** Bara güç sınırları (kW, AC tarafı eşdeğeri; BCI dağıtımının sonucu). */
  chargeLimitKw: number;
  dischargeLimitKw: number;
}

/** BCI'ın invertöre verdiği tick referansları. */
export interface InverterRefs {
  /** Bara başına aktif güç referansı (kW, AC tarafı, + = şarj — BCI P Ref işareti). */
  pBusKw: number[];
  /** Reaktif güç referansı (kVAr, + = lagging). */
  qKvar: number;
  /** Rampa (kW/s) — yükselen / düşen. */
  rampUpKwS: number;
  rampDownKwS: number;
  /** P / S sınırı (kW / kVA). */
  pLimitKw: number;
  sLimitKva: number;
}

const MODULES = 4;
const ETA_LOAD = [0, 0.1, 0.2, 0.3, 0.5, 0.75, 1] as const;
const ETA = [0.9, 0.968, 0.979, 0.983, 0.986, 0.9855, 0.984] as const;

export class PePcsk {
  state: number = INV_STATE.POWER_UP;
  fault: number = INV_FAULT.NONE;
  warning: number = INV_WARN.NONE;
  private stateT = 0;
  private runCmd = false;
  private idleCmd = false;
  private estop = false;
  /** Konsol enjeksiyonu: invertör haberleşmesi koptu (BCI 168 = 1). */
  commLost = false;
  // — elektriksel —
  pAc = 0; // kW, + deşarj (şebekeye veriş)
  qAc = 0; // kVAr
  readonly pBusAc: number[];
  readonly pBusDc: number[];
  readonly busVoltage: number[];
  /** Bara akımı (A, + deşarj / − şarj). */
  readonly busCurrentA: number[];
  grid: GridState = { present: true, vLL: 690, hz: 50 };
  ambientC = 25;
  insulationKohm = 3200;
  readonly moduleT: number[] = Array.from({ length: MODULES }, () => 30);
  startCond = { v: false, f: false, vdc: false, p: true };

  constructor(
    readonly cfg: PePcsConfig,
    private readonly events: EventLog,
    private readonly tm: () => Timings,
  ) {
    this.pBusAc = new Array<number>(cfg.busbars).fill(0);
    this.pBusDc = new Array<number>(cfg.busbars).fill(0);
    this.busVoltage = new Array<number>(cfg.busbars).fill(0);
    this.busCurrentA = new Array<number>(cfg.busbars).fill(0);
  }

  // ───────────────────────── sorgular ─────────────────────────

  /** Sıcaklığa göre görünür güç sınırı: 40 °C → 4390 kVA, 50 °C → 4075 kVA, üstü %3/°C düşüm. */
  maxKva(): number {
    const t = this.ambientC;
    const c = this.cfg;
    if (t <= 40) return c.ratedKva;
    if (t <= 50) return interp(t, [40, 50], [c.ratedKva, c.ratedKvaHot]);
    return c.ratedKvaHot * clamp(1 - (t - 50) * 0.03, 0, 1);
  }
  apparentKva(): number {
    return Math.hypot(this.pAc, this.qAc);
  }
  isOn(): boolean {
    return this.state === INV_STATE.ON;
  }
  /** Güç üretebilir durumda mı (ON) ya da gerilim altında boşta mı (READY). */
  energized(): boolean {
    return this.state === INV_STATE.ON || this.state === INV_STATE.READY;
  }
  modulesOn(): number {
    return this.energized() ? MODULES : 0;
  }
  moduleCount(): number {
    return MODULES;
  }
  startConditionsMet(): boolean {
    return this.startCond.v && this.startCond.f && this.startCond.vdc && this.startCond.p;
  }

  // ───────────────────────── komutlar (BCI'dan) ─────────────────────────

  start(): void {
    if (!this.runCmd) this.events.push("cmd", this.cfg.id, "İnvertör start");
    this.runCmd = true;
  }
  stop(): void {
    if (this.runCmd) this.events.push("cmd", this.cfg.id, "İnvertör stop");
    this.runCmd = false;
  }
  setIdle(on: boolean): void {
    this.idleCmd = on;
  }
  emergency(on: boolean): void {
    if (on && !this.estop) this.raise(INV_FAULT.ESTOP, "Acil durdurma (BCI 2501)");
    this.estop = on;
    if (on) this.runCmd = false;
  }
  /** Arıza resetleme (BCI 170) — koşul sürüyorsa arıza kalır. */
  reset(): void {
    if (this.state !== INV_STATE.FAULT) return;
    if (this.estop) {
      this.events.push("warn", this.cfg.id, "Reset reddedildi — acil durdurma aktif");
      return;
    }
    this.fault = INV_FAULT.NONE;
    this.setState(INV_STATE.OFF, "Arıza resetlendi");
  }

  // ───────────────────────── tick ─────────────────────────

  step(dt: number, buses: BusInput[], refs: InverterRefs): void {
    const tm = this.tm();
    this.stateT += dt;
    buses.forEach((b, m) => (this.busVoltage[m] = b.vDc));
    const gridOk = this.grid.present && this.grid.vLL >= 0.9 * this.cfg.ratedV && this.grid.vLL <= 1.1 * this.cfg.ratedV && this.grid.hz >= 47.5 && this.grid.hz <= 51.5;
    const busOk = buses.map((b) => b.vDc >= this.cfg.dcMinV && b.vDc <= this.cfg.dcMaxV);
    this.startCond = { v: this.grid.present && this.grid.vLL >= 0.9 * this.cfg.ratedV && this.grid.vLL <= 1.1 * this.cfg.ratedV, f: this.grid.present && this.grid.hz >= 47.5 && this.grid.hz <= 51.5, vdc: busOk.some(Boolean), p: this.insulationKohm >= 100 };
    this.protections(gridOk);

    const soft = tm.pcsSoftStart;
    switch (this.state) {
      case INV_STATE.POWER_UP:
        if (this.stateT >= 0.5) this.setState(INV_STATE.INIT);
        break;
      case INV_STATE.INIT:
        if (this.stateT >= tm.pcsSelfCheck) this.setState(INV_STATE.OFF, "Öz-denetim tamam");
        break;
      case INV_STATE.OFF:
        if (this.runCmd) this.setState(this.startConditionsMet() ? INV_STATE.PRECHARGE_DC : INV_STATE.WAIT, this.startConditionsMet() ? "Başlatma" : "Başlatma koşulları sağlanmadı — bekleniyor");
        break;
      case INV_STATE.WAIT:
        if (!this.runCmd) this.setState(INV_STATE.OFF);
        else if (this.startConditionsMet()) this.setState(INV_STATE.PRECHARGE_DC);
        break;
      case INV_STATE.PRECHARGE_DC:
        if (!this.runCmd) this.setState(INV_STATE.STOP);
        else if (this.stateT >= soft * 0.35) this.setState(INV_STATE.DC_READY);
        break;
      case INV_STATE.DC_READY:
        if (!this.runCmd) this.setState(INV_STATE.STOP);
        else if (this.stateT >= soft * 0.15) this.setState(INV_STATE.PRE_ON);
        break;
      case INV_STATE.PRE_ON:
        if (!this.runCmd) this.setState(INV_STATE.STOP);
        else if (this.stateT >= soft * 0.5) this.setState(this.idleCmd ? INV_STATE.READY : INV_STATE.ON, this.idleCmd ? "Idle (Ready)" : "Çalışıyor (ON)");
        break;
      case INV_STATE.READY:
        if (!this.runCmd) this.setState(INV_STATE.STOP);
        else if (!this.idleCmd) this.setState(INV_STATE.ON, "Idle → ON");
        break;
      case INV_STATE.ON:
        if (!this.runCmd) this.setState(INV_STATE.STOP);
        else if (this.idleCmd) this.setState(INV_STATE.READY, "ON → Idle");
        else if (!busOk.some(Boolean)) this.setState(INV_STATE.WAIT, "Hiçbir DC girişi kullanılabilir değil");
        break;
      case INV_STATE.STOP:
        if (this.stateT >= 1) this.setState(INV_STATE.OFF);
        break;
      default:
        break;
    }
    this.dispatch(dt, buses, busOk, refs);
    this.thermal(dt);
  }

  // ───────────────────────── iç ─────────────────────────

  private setState(s: number, why?: string): void {
    if (this.state === s) return;
    this.state = s;
    this.stateT = 0;
    this.events.push(s === INV_STATE.FAULT ? "fault" : "info", this.cfg.id, `İnvertör → ${INV_STATE_NAME[s] ?? s}${why ? ` (${why})` : ""}`);
  }

  private raise(code: number, why: string): void {
    if (this.state === INV_STATE.FAULT && this.fault === code) return;
    this.fault = code;
    this.runCmd = false;
    this.setState(INV_STATE.FAULT, `F${code}: ${why}`);
  }

  private protections(gridOk: boolean): void {
    const live = this.state === INV_STATE.ON || this.state === INV_STATE.READY || this.state === INV_STATE.PRE_ON;
    if (live && !this.grid.present) this.raise(INV_FAULT.GRID_LOST, "Şebeke yok — anti-islanding (G5.3)");
    else if (live && !gridOk) this.raise(INV_FAULT.GRID_LOST, `Şebeke dışı (${this.grid.vLL.toFixed(0)} V, ${this.grid.hz.toFixed(2)} Hz)`);
    if (live && this.insulationKohm < 100) this.raise(INV_FAULT.INSULATION, `İzolasyon ${this.insulationKohm.toFixed(0)} kΩ (IMI/GFDI)`);
    if (this.apparentKva() > this.maxKva() * 1.1) this.raise(INV_FAULT.OVERLOAD, "Aşırı yük");
    const hot = this.ambientC > 40;
    this.warning = this.insulationKohm < 500 ? INV_WARN.INSULATION_LOW : hot ? INV_WARN.DERATING : INV_WARN.NONE;
  }

  private dispatch(dt: number, buses: BusInput[], busOk: boolean[], refs: InverterRefs): void {
    const n = this.cfg.busbars;
    const on = this.state === INV_STATE.ON;
    const sMax = Math.min(this.maxKva(), refs.sLimitKva);
    const qT = on ? clamp(refs.qKvar, -sMax, sMax) : 0;
    const pRoom = Math.sqrt(Math.max(0, sMax * sMax - qT * qT));
    const pCap = Math.min(pRoom, refs.pLimitKw);
    // bara hedefleri (+ şarj)
    const targets = Array.from({ length: n }, (_, m) => {
      if (!on || !busOk[m]) return 0;
      const b = buses[m]!;
      return clamp(refs.pBusKw[m] ?? 0, -b.dischargeLimitKw, b.chargeLimitKw);
    });
    const tot = targets.reduce((s, x) => s + Math.abs(x), 0);
    const k = tot > pCap && tot > 0 ? pCap / tot : 1;
    for (let m = 0; m < n; m++) {
      const target = targets[m]! * k;
      const cur = this.pBusAc[m]!;
      const rising = Math.abs(target) > Math.abs(cur);
      const rate = Math.max(1, rising ? refs.rampUpKwS : refs.rampDownKwS) / n;
      this.pBusAc[m] = on ? ramp(cur, target, dt, rate) : 0;
      const v = this.busVoltage[m]!;
      const pAcBus = this.pBusAc[m]!; // + şarj
      const load = Math.abs(this.pAc) / this.cfg.ratedKva;
      const eta = interp(load, ETA_LOAD, ETA);
      // DC: şarjda DC'ye giden = AC × η; deşarjda DC'den çekilen = AC / η
      this.pBusDc[m] = pAcBus >= 0 ? pAcBus * eta : pAcBus / eta;
      this.busCurrentA[m] = v > 100 ? -(this.pBusDc[m]! * 1000) / v : 0;
    }
    this.pAc = -this.pBusAc.reduce((s, x) => s + x, 0);
    this.qAc = on ? ramp(this.qAc, qT, dt, Math.max(1, refs.rampUpKwS)) : 0;
  }

  private thermal(dt: number): void {
    const loss = Math.abs(this.pBusDc.reduce((s, x) => s + x, 0) + this.pAc) / MODULES;
    for (let i = 0; i < MODULES; i++) this.moduleT[i] = lag(this.moduleT[i]!, this.ambientC + 5 + loss * 0.25 + i * 0.4, dt, 60);
  }
}
