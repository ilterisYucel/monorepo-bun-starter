// Power Electronics BCI AC (Battery Controller Interface) — PCS + bataryaları tek "power block"
// olarak yöneten PLC. Kaynak: PCSMAP01FI Rev F (Ağustos 2025) web sunucusu tabloları; proje
// eki (Modbus adres listesi) olmadığından adresler web sunucusu tablolarından (SPEC A-1).
//
// Sorumluluklar (K-BCI, PMS-02 §0.5):
//  • SCADA (PMS) yalnız Start System (76), P Ref (77 / 78+n), Q Ref (82) ve ayarları yazar.
//  • Start System = 1 → önce bataryalar (BSC 40010 Start → Close), Inverter Start Delay (210)
//    sonra invertör. Start System = 0 → güç 0, invertör stop, Battery Stop Delay (211) sonra
//    BSC kontaktörleri açılır (Open All → Stop).
//  • BSC'nin kontrolörü BCI'dır: 40000 heartbeat ve 40010 komutlarını BCI yazar; EMS yalnız okur.
//  • Güç dağıtımı: P Ref → DC girişleri arasında SoC dengelemeli paylaşım (Multi P = 0) ya da
//    bara bazında (Multi P = 1, 78+n). Bara limitleri BSC limitlerinden (current safety 116/117).
//  • SCADA zaman aşımı (137, varsayılan 10 s): 84 = 1 iken istek gelmezse 73 = 1 ve P/Q = 0.
//  • Emergency Stop (2501): bütün BESS Emergency + invertör F56.
//
// Yüzde register'ları ×0.01 (INT16) varsayımıdır (250/251 kılavuz aralığı 0–655.35 % ile uyumlu);
// ölçekler SPEC §A-2 tablosunda. İşaret: P Ref + = şarj; ölçümler (akım, güç) + = deşarj.
//
// ELEGANT-EXCEPTION: simülasyon durum makinesi (mutable by design) — face ve Plant okur.

import { clamp } from "../core/util";
import type { EventLog } from "../core/events";
import type { Realism, Timings } from "../core/profile";
import { BSC_STATE, COMMAND, type Bsc } from "./bsc";
import { INV_STATE, type BusInput, type PePcsk } from "./pcs-pe";
import { RACK_ENERGY_KWH } from "./battery/cell";

/** BCI register adresleri (PCSMAP01FI Rev F web sunucusu tabloları). */
export const BCI = {
  SCADA_COMMS: 73,
  MANUAL_MODE: 75,
  START_SYSTEM: 76,
  P_REF: 77,
  P_REF_BUS: 78, // + (m−1)
  Q_REF: 82,
  IDLE_TIME_LIMIT: 83,
  ENABLE_SCADA: 84,
  IDLE_MODE: 85,
  STATION_SOC: 86,
  LOCAL_CONTROL: 92, // bit 9
  MULTI_P: 101,
  BESS_CHG_LIMIT: 108, // + 2(m−1)
  BESS_DIS_LIMIT: 109, // + 2(m−1)
  CHG_SAFETY: 116,
  DIS_SAFETY: 117,
  STOP_ON_EMCU_WARN: 120,
  STOP_ON_CURRENT_LIMIT: 121,
  SCADA_TIMEOUT: 137,
  INV_TIMEOUT: 138,
  BESS_TIMEOUT: 139,
  INV_START_STOP_MANUAL: 163,
  INV_COMMS: 168,
  INV_RESET: 170,
  P_LIMIT: 171,
  Q_LIMIT: 172,
  S_LIMIT: 173,
  PF_LIMIT: 174,
  OPEN_MV: 176,
  CLOSE_MV: 177,
  P_REF_BUS_OUT: 180, // + (m−1), R
  BUS_MAX_CHG_I: 184, // + (m−1), R
  BUS_MAX_DIS_I: 188, // + (m−1), R
  SLOPE_ENABLE: 206,
  RAMP_UP: 207,
  RAMP_DOWN: 208,
  INV_START_DELAY: 210,
  BATTERY_STOP_DELAY: 211,
  BESS_CRITICAL_STOP_DELAY: 212,
  P_AV_CHG: 250,
  P_AV_DIS: 251,
  E_AV_CHG: 252, // UINT32
  E_AV_DIS: 254, // UINT32
  INV_IDLE: 386,
  BESS_BASE: 419, // + 100·k : enable / +1 start-stop (manual) / +2 reset / +4 comms (k = 0 → BESS 1)
  PQ_PRIORITY: 2499,
  EMERGENCY_STOP: 2501,
  INV_FAULT: 3000,
  INV_WARN: 3002,
  INV_STATUS: 3003,
} as const;

/** SCADA'nın yazdığında BCI'ın davranış değiştirdiği kontrol register'ları (84 = 0 kapısı). */
const CONTROL_REGS = new Set<number>([BCI.START_SYSTEM, BCI.P_REF, BCI.Q_REF, BCI.IDLE_MODE, BCI.MULTI_P, BCI.P_REF_BUS, BCI.P_REF_BUS + 1, BCI.P_REF_BUS + 2, BCI.P_REF_BUS + 3, BCI.EMERGENCY_STOP]);
/** Salt-okunur (R) adresler — yazım 0x02 değil 0x03 döner (gercek profil). */
const READ_ONLY = new Set<number>([BCI.SCADA_COMMS, BCI.STATION_SOC, BCI.INV_COMMS, BCI.P_AV_CHG, BCI.P_AV_DIS, BCI.INV_FAULT, BCI.INV_WARN, BCI.INV_STATUS]);

export type BciSequence = "off" | "bess-start" | "inv-delay" | "running" | "stopping" | "bess-stop" | "estop";

export interface BciConfig {
  id: string;
  busbars: number;
  /** Bara başına raf sayısı (enerji / kapasite hesabı). */
  racksPerBus: number;
}

/** Plant'ın her tick verdiği fiziksel bağlam. */
export interface BciTickContext {
  /** Bara başına DC şalter (CB) kapalı mı. */
  cbClosed: boolean[];
}

const pct = (raw: number): number => (raw >= 0x8000 ? raw - 0x10000 : raw) / 100;

export class BciController {
  readonly regs = new Map<number, number>();
  seq: BciSequence = "off";
  private seqT = 0;
  /** BCI'ın kendi (simülasyon) saati — komut tekrar aralığı için. */
  private clockS = 0;
  private hb = 0;
  private hbAcc = 0;
  /** SCADA'dan son istek (duvar saati). 0 = hiç gelmedi. */
  scadaLastRequestWall = 0;
  private scadaLost = false;
  private gateWarned = false;
  /** BSC'ye son komut zamanı (bara başına) — tekrar denemeyi sınırlar. */
  private readonly lastCmdT: number[];
  /** Bara başına dağıtılan güç referansı (% ×0.01) — 180+m okuması. */
  readonly busRefPct: number[];
  /** Bara başına güç sınırları (kW) — son tick. */
  readonly busChgKw: number[];
  readonly busDisKw: number[];

  constructor(
    readonly cfg: BciConfig,
    readonly inv: PePcsk,
    readonly bscs: readonly Bsc[],
    private readonly events: EventLog,
    private readonly realism: () => Realism,
    private readonly tm: () => Timings,
  ) {
    if (bscs.length !== cfg.busbars) throw new Error(`[BCI ${cfg.id}] bara sayısı (${cfg.busbars}) ≠ BSC sayısı (${bscs.length})`);
    this.lastCmdT = new Array<number>(cfg.busbars).fill(-1e9);
    this.busRefPct = new Array<number>(cfg.busbars).fill(0);
    this.busChgKw = new Array<number>(cfg.busbars).fill(0);
    this.busDisKw = new Array<number>(cfg.busbars).fill(0);
    const d: [number, number][] = [
      [BCI.MANUAL_MODE, 0], [BCI.START_SYSTEM, 0], [BCI.P_REF, 0], [BCI.Q_REF, 0], [BCI.IDLE_TIME_LIMIT, 72],
      [BCI.ENABLE_SCADA, 0], [BCI.IDLE_MODE, 0], [BCI.LOCAL_CONTROL, 0], [BCI.MULTI_P, 0],
      [BCI.CHG_SAFETY, 2], [BCI.DIS_SAFETY, 2], [BCI.STOP_ON_EMCU_WARN, 0], [BCI.STOP_ON_CURRENT_LIMIT, 1],
      [BCI.SCADA_TIMEOUT, 10], [BCI.INV_TIMEOUT, 10], [BCI.BESS_TIMEOUT, 10], [BCI.INV_START_STOP_MANUAL, 0],
      [BCI.INV_RESET, 0], [BCI.P_LIMIT, 10000], [BCI.Q_LIMIT, 10000], [BCI.S_LIMIT, 10000], [BCI.PF_LIMIT, 0],
      [BCI.OPEN_MV, 0], [BCI.CLOSE_MV, 0], [BCI.SLOPE_ENABLE, 0], [BCI.RAMP_UP, 3000], [BCI.RAMP_DOWN, 3000],
      [BCI.INV_START_DELAY, 60], [BCI.BATTERY_STOP_DELAY, 1], [BCI.BESS_CRITICAL_STOP_DELAY, 60],
      [BCI.INV_IDLE, 0], [BCI.PQ_PRIORITY, 0], [BCI.EMERGENCY_STOP, 0],
    ];
    for (const [a, v] of d) this.regs.set(a, v);
    for (let m = 0; m < 4; m++) this.regs.set(BCI.P_REF_BUS + m, 0);
    for (let m = 0; m < cfg.busbars; m++) {
      // BESS akım limitleri — PE varsayılanı 600 A; proje değeri 1700 A (bara başına, SIM — SPEC A-4)
      this.regs.set(BCI.BESS_CHG_LIMIT + 2 * m, 1700);
      this.regs.set(BCI.BESS_DIS_LIMIT + 2 * m, 1700);
      const b = BCI.BESS_BASE + 100 * m;
      this.regs.set(b, 1); // enable
      this.regs.set(b + 1, 0); // start/stop (manual)
      this.regs.set(b + 2, 0); // reset
    }
  }

  // ───────────────────────── sorgular ─────────────────────────

  reg(addr: number): number {
    return this.regs.get(addr) ?? 0;
  }
  hasReg(addr: number): boolean {
    return this.regs.has(addr);
  }
  scadaEnabled(): boolean {
    return this.reg(BCI.ENABLE_SCADA) === 1;
  }
  /** 73: 0 haberleşiyor, 1 yok. */
  scadaCommsFailed(): boolean {
    return this.scadaLost;
  }
  busEnabled(m: number): boolean {
    return this.reg(BCI.BESS_BASE + 100 * m) === 1;
  }
  /** BESS haberleşmesi (423 + 100·k): 1 = haberleşiyor. */
  bessComms(m: number): boolean {
    const b = this.bscs[m];
    return !!b && this.busEnabled(m) && b.state !== BSC_STATE.NONE && !b.frozen;
  }
  stationSoc(): number {
    const on = this.bscs.filter((b) => b.online.length > 0);
    const src = on.length > 0 ? on : this.bscs;
    return src.reduce((s, b) => s + this.bscSoc(b), 0) / Math.max(1, src.length);
  }
  /** BSC SoC — online raf yoksa tüm rafların raporlanan SoC ortalaması. */
  bscSoc(b: Bsc): number {
    if (b.online.length > 0) return b.soc();
    return b.racks.reduce((s, r) => s + r.reportedSoc(), 0) / Math.max(1, b.racks.length);
  }
  capacityKwh(m: number): number {
    return (this.bscs[m]?.racks.length ?? this.cfg.racksPerBus) * RACK_ENERGY_KWH;
  }
  /** Kullanılabilir şarj / deşarj gücü (% Pn) — 250 / 251. */
  availablePct(dir: "charge" | "discharge"): number {
    const kw = (dir === "charge" ? this.busChgKw : this.busDisKw).reduce((s, x) => s + x, 0);
    const cap = this.inv.energized() || this.seq === "running" ? kw : 0;
    return (100 * Math.min(cap, this.inv.maxKva())) / this.inv.cfg.ratedKva;
  }
  availableEnergyKwh(dir: "charge" | "discharge"): number {
    let e = 0;
    this.bscs.forEach((b, m) => {
      if (b.online.length === 0) return;
      const soc = this.bscSoc(b) / 100;
      e += (dir === "charge" ? 1 - soc : soc) * this.capacityKwh(m);
    });
    return e;
  }
  /** Bara akım sınırı (A) — 184 / 188 + (m−1). */
  busMaxCurrentA(m: number, dir: "charge" | "discharge"): number {
    const b = this.bscs[m];
    const v = b && b.busVoltage > 100 ? b.busVoltage : 0;
    if (v === 0) return 0;
    return Math.round(((dir === "charge" ? this.busChgKw[m]! : this.busDisKw[m]!) * 1000) / v);
  }

  // ───────────────────────── SCADA yazımı ─────────────────────────

  /** SCADA isteği geldi (okuma ya da yazma). */
  touch(): void {
    this.scadaLastRequestWall = Date.now();
  }

  /** SCADA holding yazımı. Dönen ≠ 0 → Modbus exception kodu. */
  write(addr: number, raw: number): number {
    const r = this.realism();
    if (READ_ONLY.has(addr) || (addr >= 3000 && addr < 10000)) {
      this.events.compatWarn(this.cfg.id, `ro:${addr}`, `SCADA salt-okunur ${addr}'e yazıyor`, "BCI R register'ı — yazım reddedilir (0x02)");
      return r.rejectInvalidValues ? 2 : 0;
    }
    if (CONTROL_REGS.has(addr) && !this.scadaEnabled() && addr !== BCI.EMERGENCY_STOP) {
      if (r.profile === "gercek") {
        this.events.push("warn", this.cfg.id, `${addr} yazımı yok sayıldı — Enable SCADA comms (84) = 0`);
        return 0;
      }
      if (!this.gateWarned) {
        this.gateWarned = true;
        this.events.compatWarn(this.cfg.id, "scada84", "SCADA 84 = 1 yazmadan kontrol register'ı yazıyor", "BCI SCADA komutlarını 84 = 1 olmadan uygulamaz");
      }
    }
    const v = raw & 0xffff;
    if (addr === BCI.P_REF && Math.abs(pct(v)) > 130) return r.rejectInvalidValues ? 3 : (this.regs.set(addr, v), 0);
    this.regs.set(addr, v);
    if (addr === BCI.START_SYSTEM) this.events.push("cmd", this.cfg.id, `Start System ← ${v}`);
    if (addr === BCI.P_REF) this.events.push("cmd", this.cfg.id, `P Ref ← ${pct(v).toFixed(2)} %`);
    if (addr === BCI.EMERGENCY_STOP && v === 1) this.events.push("alarm", this.cfg.id, "Emergency Stop (2501) ← 1");
    if (addr === BCI.OPEN_MV || addr === BCI.CLOSE_MV) {
      this.events.compatWarn(this.cfg.id, "mv176", `SCADA ${addr} (Open/Close MV) yazıyor`, "Projede OG sistemi BCI'ya bağlı değil (PMS-02 §0.5) — etkisiz");
      this.regs.set(addr, 0);
    }
    return 0;
  }

  // ───────────────────────── tick ─────────────────────────

  step(dt: number, ctx: BciTickContext): void {
    this.seqT += dt;
    this.clockS += dt;
    this.superviseScada();
    this.heartbeat(dt);
    this.sequence();
    this.pulseRegisters();
    this.computeLimits(ctx);
    const refs = this.powerRefs(ctx);
    const buses: BusInput[] = this.bscs.map((b, m) => ({
      vDc: ctx.cbClosed[m] && b.online.length > 0 ? b.busVoltage || b.dcVoltage() : 0,
      chargeLimitKw: this.busChgKw[m]!,
      dischargeLimitKw: this.busDisKw[m]!,
    }));
    this.inv.setIdle(this.reg(BCI.IDLE_MODE) === 1 || this.reg(BCI.INV_IDLE) === 1);
    this.inv.step(dt, buses, refs);
  }

  /** Bara m'nin BSC'den çektiği akım (A, + = bataryayı şarj — Plant/BSC işareti). */
  chargeCurrentA(m: number): number {
    return -(this.inv.busCurrentA[m] ?? 0);
  }

  // ───────────────────────── iç ─────────────────────────

  private superviseScada(): void {
    const timeout = this.reg(BCI.SCADA_TIMEOUT);
    const lost = this.scadaEnabled() && timeout > 0 && (this.scadaLastRequestWall === 0 || Date.now() - this.scadaLastRequestWall > timeout * 1000);
    if (lost !== this.scadaLost) {
      this.scadaLost = lost;
      this.events.push(lost ? "alarm" : "info", this.cfg.id, lost ? `SCADA haberleşmesi ${timeout} s yok — P/Q referansları 0` : "SCADA haberleşmesi geri geldi");
    }
  }

  private heartbeat(dt: number): void {
    this.hbAcc += dt;
    if (this.hbAcc < 1) return;
    this.hbAcc = 0;
    this.hb = (this.hb + 1) % 0x10000;
    this.bscs.forEach((b, m) => {
      if (this.busEnabled(m)) b.writeHolding(40000, this.hb);
    });
  }

  /** Darbe register'ları (170, 421+100k): eylemi uygula, BCI 0'a çeker. */
  private pulseRegisters(): void {
    if (this.reg(BCI.INV_RESET) === 1) {
      this.inv.reset();
      this.regs.set(BCI.INV_RESET, 0);
    }
    this.bscs.forEach((b, m) => {
      const a = BCI.BESS_BASE + 100 * m + 2;
      if (this.reg(a) !== 1) return;
      this.regs.set(a, 0);
      this.events.push("cmd", this.cfg.id, `BESS ${m + 1} reset`);
      if (b.state === BSC_STATE.EMERGENCY) b.writeHolding(40010, COMMAND.STOP);
      else b.writeHolding(40010, COMMAND.EVENT_CLEAR);
    });
  }

  private wantRun(): boolean {
    if (this.reg(BCI.EMERGENCY_STOP) === 1) return false;
    if (this.reg(BCI.MANUAL_MODE) === 1) return this.reg(BCI.INV_START_STOP_MANUAL) === 1;
    return this.reg(BCI.START_SYSTEM) === 1;
  }

  private wantBess(m: number): boolean {
    if (!this.busEnabled(m)) return false;
    if (this.reg(BCI.MANUAL_MODE) === 1) return this.reg(BCI.BESS_BASE + 100 * m + 1) === 1;
    return this.wantRun();
  }

  private go(s: BciSequence, why: string): void {
    if (this.seq === s) return;
    this.seq = s;
    this.seqT = 0;
    this.events.push("info", this.cfg.id, `BCI → ${s} (${why})`);
  }

  /** BSC'ye komut — aynı baraya 5 s içinde tekrar gönderilmez (Rev AF ack döngüsü). */
  private command(m: number, cmd: number): void {
    if (this.clockS - this.lastCmdT[m]! < 5) return;
    this.lastCmdT[m] = this.clockS;
    this.bscs[m]!.writeHolding(40010, cmd);
  }

  private delayS(addr: number, unitS: number): number {
    const v = this.reg(addr) * unitS;
    return this.realism().timing === "realistic" ? v : Math.min(v, 3);
  }

  private sequence(): void {
    const S = BSC_STATE;
    if (this.reg(BCI.EMERGENCY_STOP) === 1) {
      if (this.seq !== "estop") {
        this.go("estop", "Emergency Stop");
        this.inv.emergency(true);
        this.bscs.forEach((b) => {
          if (b.state !== S.EMERGENCY && b.state !== S.NOT_INITIALIZED && b.state !== S.NONE) b.writeHolding(40010, COMMAND.EMERGENCY);
        });
      }
      return;
    }
    if (this.seq === "estop") {
      this.inv.emergency(false);
      this.go("off", "Emergency Stop kaldırıldı — reset (170 / 421) gerekir");
    }
    const run = this.wantRun();
    switch (this.seq) {
      case "off":
        if (run || this.bscs.some((_, m) => this.wantBess(m))) this.go("bess-start", "Start System");
        break;
      case "bess-start": {
        if (!run && !this.bscs.some((_, m) => this.wantBess(m))) {
          this.go("bess-stop", "Start System = 0");
          break;
        }
        let ready = 0;
        let wanted = 0;
        this.bscs.forEach((b, m) => {
          if (!this.wantBess(m)) return;
          wanted++;
          if (b.online.length > 0) {
            ready++;
            return;
          }
          if (b.state === S.NOT_INITIALIZED) this.command(m, COMMAND.START);
          else if (b.state === S.NORMAL && b.ack !== 1) this.command(m, COMMAND.CLOSE);
        });
        if (wanted > 0 && ready === wanted && run) this.go("inv-delay", "bataryalar bağlı");
        break;
      }
      case "inv-delay":
        if (!run) this.go("stopping", "Start System = 0");
        else if (this.seqT >= this.delayS(BCI.INV_START_DELAY, 1)) {
          this.inv.start();
          this.go("running", "Inverter Start Delay doldu");
        }
        break;
      case "running":
        if (!run) {
          this.inv.stop();
          this.go("stopping", "Start System = 0");
        } else if (this.inv.state === INV_STATE.FAULT) {
          this.inv.stop();
          this.go("stopping", "invertör arızası");
        }
        break;
      case "stopping":
        if (run && this.inv.state !== INV_STATE.FAULT) {
          this.go("bess-start", "Start System = 1");
          break;
        }
        this.inv.stop();
        if (this.inv.state !== INV_STATE.OFF && this.inv.state !== INV_STATE.FAULT) break;
        if (this.seqT >= this.delayS(BCI.BATTERY_STOP_DELAY, 60)) this.go("bess-stop", "Battery Stop Delay doldu");
        break;
      case "bess-stop": {
        if (run) {
          this.go("bess-start", "Start System = 1");
          break;
        }
        let open = 0;
        this.bscs.forEach((b, m) => {
          if (b.online.length > 0) {
            if (!b.currentFlows()) this.command(m, COMMAND.OPEN_ALL);
            return;
          }
          if (b.state === S.NORMAL && b.ack !== 1) this.command(m, COMMAND.STOP);
          if (b.state === S.NOT_INITIALIZED || b.state === S.EMERGENCY || b.state === S.NONE) open++;
        });
        if (open === this.bscs.length) this.go("off", "bataryalar durdu");
        break;
      }
      default:
        break;
    }
  }

  private computeLimits(ctx: BciTickContext): void {
    const chS = clamp(this.reg(BCI.CHG_SAFETY), 0, 10) / 100;
    const disS = clamp(this.reg(BCI.DIS_SAFETY), 0, 10) / 100;
    this.bscs.forEach((b, m) => {
      const usable = this.busEnabled(m) && ctx.cbClosed[m] === true && b.online.length > 0;
      const v = b.busVoltage > 100 ? b.busVoltage : b.dcVoltage();
      const iCh = this.reg(BCI.BESS_CHG_LIMIT + 2 * m);
      const iDis = this.reg(BCI.BESS_DIS_LIMIT + 2 * m);
      this.busChgKw[m] = usable ? Math.min(b.limits.chargeKw, (iCh * v) / 1000) * (1 - chS) : 0;
      this.busDisKw[m] = usable ? Math.min(b.limits.dischargeKw, (iDis * v) / 1000) * (1 - disS) : 0;
    });
  }

  private powerRefs(ctx: BciTickContext): { pBusKw: number[]; qKvar: number; rampUpKwS: number; rampDownKwS: number; pLimitKw: number; sLimitKva: number } {
    void ctx;
    const n = this.cfg.busbars;
    const rated = this.inv.cfg.ratedKva;
    const lost = this.scadaLost;
    const multi = this.reg(BCI.MULTI_P) === 1;
    let pBus: number[];
    if (lost || this.seq !== "running") pBus = new Array<number>(n).fill(0);
    else if (multi) pBus = Array.from({ length: n }, (_, m) => (pct(this.reg(BCI.P_REF_BUS + m)) / 100) * (rated / n));
    else pBus = this.split((pct(this.reg(BCI.P_REF)) / 100) * rated);
    // Stop Inv on Current Limit (121): limiti 0 olan bara durur
    if (this.reg(BCI.STOP_ON_CURRENT_LIMIT) === 1) pBus = pBus.map((p, m) => ((p > 0 && this.busChgKw[m] === 0) || (p < 0 && this.busDisKw[m] === 0) ? 0 : p));
    pBus.forEach((p, m) => (this.busRefPct[m] = (100 * p) / (rated / n)));
    const slope = this.reg(BCI.SLOPE_ENABLE) === 1;
    const fastest = rated; // inverter G4.2 en hızlı rampa ≈ %100 / s (TEİAŞ madde 6)
    return {
      pBusKw: pBus,
      qKvar: lost || this.seq !== "running" ? 0 : (pct(this.reg(BCI.Q_REF)) / 100) * rated,
      rampUpKwS: slope ? (pct(this.reg(BCI.RAMP_UP)) / 100) * rated : fastest,
      rampDownKwS: slope ? (pct(this.reg(BCI.RAMP_DOWN)) / 100) * rated : fastest,
      pLimitKw: (pct(this.reg(BCI.P_LIMIT)) / 100) * rated,
      sLimitKva: (pct(this.reg(BCI.S_LIMIT)) / 100) * rated,
    };
  }

  /**
   * Toplam P'yi (+ şarj) DC girişlerine böler — SoC dengeleme: şarjda düşük SoC'li bara,
   * deşarjda yüksek SoC'li bara daha çok pay alır; bara limiti aşılırsa artan diğerine geçer.
   */
  private split(totalKw: number): number[] {
    const n = this.cfg.busbars;
    const charge = totalKw >= 0;
    const lim = charge ? this.busChgKw : this.busDisKw;
    const avail = lim.map((l) => l > 0);
    const socs = this.bscs.map((b) => this.bscSoc(b));
    const usable = socs.filter((_, m) => avail[m]);
    if (usable.length === 0) return new Array<number>(n).fill(0);
    const avg = usable.reduce((s, x) => s + x, 0) / usable.length;
    const w = socs.map((s, m) => (avail[m] ? clamp(1 + ((charge ? avg - s : s - avg) * 5) / 100, 0.5, 1.5) : 0));
    const wSum = w.reduce((s, x) => s + x, 0);
    const want = Math.abs(totalKw);
    const out = w.map((x) => (want * x) / wSum);
    // limit aşımını diğer baralara aktar (tek tur yeterli: en çok 4 bara)
    let spill = 0;
    out.forEach((p, m) => {
      if (p > lim[m]!) {
        spill += p - lim[m]!;
        out[m] = lim[m]!;
      }
    });
    if (spill > 0) {
      out.forEach((p, m) => {
        const room = lim[m]! - p;
        if (room > 0 && spill > 0) {
          const add = Math.min(room, spill);
          out[m] = p + add;
          spill -= add;
        }
      });
    }
    return out.map((p) => (charge ? p : -p));
  }
}
