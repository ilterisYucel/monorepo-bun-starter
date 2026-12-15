// PM5340 Energy Analyzer Simulator — 3-phase power meter simulation
// Register adresleri resmi PM53xx Register List'e dayalı

import { INPUT } from "./register-map";
import { SimulatorServer } from "../server";
import type { SimulatorNetworkConfig } from "../server";
import { EnergyAnalyzerSimulatorAdapter } from "./modbus-adapter";
import { requireDeviceId } from "../contracts";
import type { ISimulator } from "../contracts";
import { DomainError } from "@gd-monorepo/result";

const randomFloat = (): number => {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]! / 0xFFFFFFFF;
};

const floatToRegisters = (value: number): [number, number] => {
  const buffer = Buffer.alloc(4);
  buffer.writeFloatBE(value, 0);
  return [buffer.readUInt16BE(0), buffer.readUInt16BE(2)];
};

interface PhaseValues {
  voltageLN: number;
  voltageLL: number;
  current: number;
  activePower: number;
  reactivePower: number;
  apparentPower: number;
  powerFactor: number;
  thdCurrent: number;
  thdVoltage: number;
}

interface EnergyAnalyzerState {
  phaseA: PhaseValues;
  phaseB: PhaseValues;
  phaseC: PhaseValues;
  neutralCurrent: number;
  frequency: number;
  activeEnergyDeliveredKwh: number;
  activeEnergyReceivedKwh: number;
  reactiveEnergyDeliveredKvarh: number;
  reactiveEnergyReceivedKvarh: number;
  apparentEnergyDeliveredKvah: number;
  demandPowerPresent: number;
  demandPowerPeak: number;
  demandCurrentPresent: number;
}

function createPhase(baseCurrent: number): PhaseValues {
  return {
    voltageLN: 230.0,
    voltageLL: 400.0,
    current: baseCurrent,
    activePower: 0,
    reactivePower: 0,
    apparentPower: 0,
    powerFactor: 0.90,
    thdCurrent: 3.0,
    thdVoltage: 2.0,
  };
}

function defaultState(): EnergyAnalyzerState {
  return {
    phaseA: createPhase(120),
    phaseB: createPhase(115),
    phaseC: createPhase(125),
    neutralCurrent: 8,
    frequency: 50.0,
    activeEnergyDeliveredKwh: 15750,
    activeEnergyReceivedKwh: 120,
    reactiveEnergyDeliveredKvarh: 4800,
    reactiveEnergyReceivedKvarh: 60,
    apparentEnergyDeliveredKvah: 17200,
    demandPowerPresent: 75,
    demandPowerPeak: 85,
    demandCurrentPresent: 120,
  };
}

function fluctuate(base: number, amplitude: number): number {
  return base + (randomFloat() - 0.5) * amplitude * 2;
}

function updatePhase(p: PhaseValues, baseCurrent: number, secs: number): void {
  p.voltageLN += (fluctuate(230, 3) - p.voltageLN) * 0.3 * secs;
  p.voltageLL = p.voltageLN * Math.sqrt(3) * (1 + (randomFloat() - 0.5) * 0.006);
  p.current += (fluctuate(baseCurrent, 8) - p.current) * 0.25 * secs;
  const pf = 0.85 + randomFloat() * 0.1;
  p.powerFactor = pf;
  p.activePower = p.voltageLN * p.current * pf / 1000;
  p.reactivePower = p.voltageLN * p.current * Math.sin(Math.acos(pf)) / 1000;
  p.apparentPower = Math.sqrt(p.activePower ** 2 + p.reactivePower ** 2);
  p.thdCurrent += (2.0 + randomFloat() * 5.0 - p.thdCurrent) * 0.15 * secs;
  p.thdVoltage += (1.0 + randomFloat() * 2.0 - p.thdVoltage) * 0.1 * secs;
}

/**
 * Dışarıdan enjekte edilen ölçüm seti (SİMÜLATÖR SAHA KATMANI UC-1/UC-3, K4).
 *
 * Mühendislik birimleri: kW / kVAr / kVA / A / V / Hz. Üç faz dengeli kabul edilir
 * (faz değerleri toplamdan türetilir). Hesap cihaza GİRMEZ — port hesaplar, cihaz yalnız gösterir.
 */
export interface EnergyAnalyzerMeasurements {
  /** 3059 — toplam aktif güç (kW). */
  readonly activePowerKw: number;
  /** 3067 — toplam reaktif güç (kVAr). */
  readonly reactivePowerKvar: number;
  /** 3075 — toplam görünür güç (kVA). */
  readonly apparentPowerKva: number;
  /** 3083 — toplam güç faktörü (0..1; S = 0 ise 0). */
  readonly powerFactor: number;
  /** 3009 — faz akımı ortalaması (A). */
  readonly currentA: number;
  /** 3025 — hat-hat gerilim ortalaması (V). */
  readonly voltageLL: number;
  /** 3035 — hat-nötr gerilim ortalaması (V). */
  readonly voltageLN: number;
  /** 3109 — frekans (Hz). */
  readonly frequencyHz: number;
}

export interface EnergyAnalyzerSimulatorConfig {
  readonly deviceId: string;
  /** Verilirse self-host Modbus TCP sunucusu açılır (`start()`). */
  readonly network?: SimulatorNetworkConfig;
}

export class EnergyAnalyzerSimulator implements ISimulator {
  readonly deviceId: string;
  private state: EnergyAnalyzerState;
  private readonly network: SimulatorNetworkConfig | undefined;
  private server: SimulatorServer | undefined;
  private injectedLineVoltage: number | undefined;
  /** Port'tan enjekte edilen ölçüm seti — doluyken `tick` rastgele dalgalanma üretmez. */
  private injected: EnergyAnalyzerMeasurements | undefined;

  constructor(config: EnergyAnalyzerSimulatorConfig) {
    this.deviceId = requireDeviceId(config.deviceId);
    this.state = defaultState();
    this.network = config.network;
  }

  /** Komut — self-host sunucu + tick açar (network yoksa no-op). Idempotent. */
  async start(): Promise<void> {
    if (this.server || this.network === undefined) return;
    this.server = new SimulatorServer({
      adapter: new EnergyAnalyzerSimulatorAdapter(this),
      network: this.network,
      tick: (seconds) => this.tick(seconds),
    });
    await this.server.start();
  }

  /** Komut — sunucu + tick'i durdurur (idempotent). */
  async stop(): Promise<void> {
    await this.server?.stop();
    this.server = undefined;
  }

  /** Sorgu — self-host server dinlenen port (start öncesi config portu). */
  port(): number {
    return this.server?.port() ?? this.network?.port ?? 0;
  }

  /**
   * Komut — ölçüm enjeksiyon yüzü (SPEC SIMULATOR-SAHA-KATMANI UC-1/UC-3, FR-1.2).
   *
   * Sözleşme:
   * - Verilen ölçümler kayıtlara AYNEN yansır (3059/3067/3075/3083/3009/3025/3035/3109) ve
   *   `tick` tarafından ezilmez (rastgele dalgalanma durur; enjeksiyon `clearMeasurements` ile kalkar).
   * - Üç faz dengeli kabul edilir: güçler üçe bölünür, akım/gerilim her faza aynen yazılır.
   * - `tick(dt)` enjekte aktif güçten ihracat enerjisini (2699) entegre eder:
   *   ΔkWh = max(0, P)·dt/3600 (`dt` en çok 5 s sayılır — mevcut tick sınırı).
   * - Hata kategorisi: sonlu olmayan değer → beklenmeyen → `DomainError`; sinyal yokluğu
   *   hata değildir (port bu metodu hiç çağırmaz, cihaz mock davranışında kalır).
   * - Yan etki: yalnız bu simülatörün iç durumu; `aux_loss` enjeksiyonu (FL-02) önceliklidir.
   */
  setMeasurements(measurements: EnergyAnalyzerMeasurements): void {
    for (const [field, value] of Object.entries(measurements)) {
      if (!Number.isFinite(value)) {
        throw new DomainError("simulators.measurement-invalid", `[EnergyAnalyzer] ölçüm sonlu değil: ${field}`, {
          kind: "fatal",
          retryable: false,
          context: { deviceId: this.deviceId, field },
        });
      }
    }
    if (this.injected === undefined) this.seedDemand(measurements);
    this.injected = measurements;
    this.applyInjected(measurements);
  }

  /** Komut — ölçüm enjeksiyonunu kaldırır; cihaz kendi mock dalgalanmasına döner (idempotent). */
  clearMeasurements(): void {
    this.injected = undefined;
  }

  /** Talep (demand) kayıtları ilk gerçek ölçümden başlar — mock başlangıç piki (85 kW) ölçüm gibi görünmez. */
  private seedDemand(m: EnergyAnalyzerMeasurements): void {
    this.state.demandPowerPresent = m.activePowerKw;
    this.state.demandPowerPeak = m.activePowerKw;
    this.state.demandCurrentPresent = m.currentA;
  }

  /** Akım dengesizliği (%) — enjekte ölçümde fazlardan hesaplanır, yoksa mock dalgalanma. */
  private unbalance(phase: PhaseValues | undefined, base: number, amplitude: number): number {
    if (this.injected === undefined) return fluctuate(base, amplitude);
    const phases = [this.state.phaseA, this.state.phaseB, this.state.phaseC];
    const avg = phases.reduce((x, p) => x + p.current, 0) / phases.length;
    if (avg <= 0) return 0;
    return Math.max(...(phase === undefined ? phases : [phase]).map((p) => (Math.abs(p.current - avg) / avg) * 100));
  }

  /** Enjekte seti faz değerlerine yazar (dengeli üç faz). */
  private applyInjected(m: EnergyAnalyzerMeasurements): void {
    const s = this.state;
    for (const phase of [s.phaseA, s.phaseB, s.phaseC]) {
      phase.voltageLN = m.voltageLN;
      phase.voltageLL = m.voltageLL;
      phase.current = m.currentA;
      phase.activePower = m.activePowerKw / 3;
      phase.reactivePower = m.reactivePowerKvar / 3;
      phase.apparentPower = m.apparentPowerKva / 3;
      phase.powerFactor = m.powerFactor;
    }
    s.frequency = m.frequencyHz;
  }

  /** Toplam güç faktörü — enjekte set varsa onun PF'si, yoksa fazlardan türetilir. */
  private totalPowerFactor(): number {
    if (this.injected !== undefined) return this.injected.powerFactor;
    const s = this.state;
    const totalActive = s.phaseA.activePower + s.phaseB.activePower + s.phaseC.activePower;
    const totalApparent = s.phaseA.apparentPower + s.phaseB.apparentPower + s.phaseC.apparentPower;
    return totalApparent > 0.01 ? totalActive / totalApparent : 0;
  }

  /**
   * Senaryo enjeksiyonu (dev/debug komut).
   * - `aux_loss`: hat-nötr gerilimi 150.0 V'a sabitler (FL-02 tetikleyicisi)
   * - `nominal`: enjeksiyon kaldırılır (doğal dalgalanma)
   * Bilinmeyen senaryo → `false`.
   */
  inject(scenario: string): boolean {
    switch (scenario) {
      case "aux_loss":
        this.injectedLineVoltage = 150;
        return true;
      case "nominal":
        this.injectedLineVoltage = undefined;
        return true;
      default:
        return false;
    }
  }

  tick(elapsedSeconds: number): void {
    const s = this.state;
    const secs = Math.min(elapsedSeconds, 5);

    if (this.injected === undefined) {
      updatePhase(s.phaseA, 120, secs);
      updatePhase(s.phaseB, 115, secs);
      updatePhase(s.phaseC, 125, secs);
    } else {
      this.applyInjected(this.injected);
    }

    if (this.injectedLineVoltage !== undefined) {
      for (const phase of [s.phaseA, s.phaseB, s.phaseC]) {
        phase.voltageLN = this.injectedLineVoltage;
        phase.voltageLL = this.injectedLineVoltage * Math.sqrt(3);
      }
    }

    const totalI = s.phaseA.current + s.phaseB.current + s.phaseC.current;
    s.neutralCurrent += (Math.abs(s.phaseA.current - s.phaseB.current + s.phaseC.current) * 0.15 - s.neutralCurrent) * 0.2 * secs;

    if (this.injected === undefined) {
      s.frequency += (50.0 + (randomFloat() - 0.5) * 0.1 - s.frequency) * 0.3 * secs;
    }

    const totalP = s.phaseA.activePower + s.phaseB.activePower + s.phaseC.activePower;
    const totalQ = s.phaseA.reactivePower + s.phaseB.reactivePower + s.phaseC.reactivePower;
    const totalS = s.phaseA.apparentPower + s.phaseB.apparentPower + s.phaseC.apparentPower;

    const hoursElapsed = secs / 3600;
    s.activeEnergyDeliveredKwh += Math.max(0, totalP) * hoursElapsed;
    s.activeEnergyReceivedKwh += Math.max(0, -totalP) * hoursElapsed * 0.05;
    s.reactiveEnergyDeliveredKvarh += Math.max(0, totalQ) * hoursElapsed;
    s.reactiveEnergyReceivedKvarh += Math.max(0, -totalQ) * hoursElapsed * 0.02;
    s.apparentEnergyDeliveredKvah += totalS * hoursElapsed;

    s.demandPowerPresent += (totalP * (0.9 + randomFloat() * 0.2) - s.demandPowerPresent) * 0.1 * secs;
    s.demandPowerPeak = Math.max(s.demandPowerPeak, s.demandPowerPresent);
    s.demandCurrentPresent += (totalI * 0.33 - s.demandCurrentPresent) * 0.1 * secs;
  }

  readInputRegister(address: number): number {
    const s = this.state;
    const f = floatToRegisters;

    switch (address) {
      case INPUT.CURRENT_A:     return f(s.phaseA.current)[0];
      case INPUT.CURRENT_A + 1: return f(s.phaseA.current)[1];
      case INPUT.CURRENT_B:     return f(s.phaseB.current)[0];
      case INPUT.CURRENT_B + 1: return f(s.phaseB.current)[1];
      case INPUT.CURRENT_C:     return f(s.phaseC.current)[0];
      case INPUT.CURRENT_C + 1: return f(s.phaseC.current)[1];
      case INPUT.CURRENT_N:     return f(s.neutralCurrent)[0];
      case INPUT.CURRENT_N + 1: return f(s.neutralCurrent)[1];
      case INPUT.CURRENT_G:     return f(0)[0];
      case INPUT.CURRENT_G + 1: return f(0)[1];
      case INPUT.CURRENT_AVG:     return f((s.phaseA.current + s.phaseB.current + s.phaseC.current) / 3)[0];
      case INPUT.CURRENT_AVG + 1: return f((s.phaseA.current + s.phaseB.current + s.phaseC.current) / 3)[1];

      case INPUT.CURRENT_UNBAL_A:     return f(this.unbalance(s.phaseA, 5, 3))[0];
      case INPUT.CURRENT_UNBAL_A + 1: return f(this.unbalance(s.phaseA, 5, 3))[1];
      case INPUT.CURRENT_UNBAL_B:     return f(this.unbalance(s.phaseB, 5, 3))[0];
      case INPUT.CURRENT_UNBAL_B + 1: return f(this.unbalance(s.phaseB, 5, 3))[1];
      case INPUT.CURRENT_UNBAL_C:     return f(this.unbalance(s.phaseC, 5, 3))[0];
      case INPUT.CURRENT_UNBAL_C + 1: return f(this.unbalance(s.phaseC, 5, 3))[1];
      case INPUT.CURRENT_UNBAL_WORST:     return f(this.unbalance(undefined, 8, 4))[0];
      case INPUT.CURRENT_UNBAL_WORST + 1: return f(this.unbalance(undefined, 8, 4))[1];

      case INPUT.VOLTAGE_LL_AB:   return f(s.phaseA.voltageLL)[0];
      case INPUT.VOLTAGE_LL_AB + 1: return f(s.phaseA.voltageLL)[1];
      case INPUT.VOLTAGE_LL_BC:   return f(s.phaseB.voltageLL)[0];
      case INPUT.VOLTAGE_LL_BC + 1: return f(s.phaseB.voltageLL)[1];
      case INPUT.VOLTAGE_LL_CA:   return f(s.phaseC.voltageLL)[0];
      case INPUT.VOLTAGE_LL_CA + 1: return f(s.phaseC.voltageLL)[1];
      case INPUT.VOLTAGE_LL_AVG:     return f((s.phaseA.voltageLL + s.phaseB.voltageLL + s.phaseC.voltageLL) / 3)[0];
      case INPUT.VOLTAGE_LL_AVG + 1: return f((s.phaseA.voltageLL + s.phaseB.voltageLL + s.phaseC.voltageLL) / 3)[1];

      case INPUT.VOLTAGE_LN_A:   return f(s.phaseA.voltageLN)[0];
      case INPUT.VOLTAGE_LN_A + 1: return f(s.phaseA.voltageLN)[1];
      case INPUT.VOLTAGE_LN_B:   return f(s.phaseB.voltageLN)[0];
      case INPUT.VOLTAGE_LN_B + 1: return f(s.phaseB.voltageLN)[1];
      case INPUT.VOLTAGE_LN_C:   return f(s.phaseC.voltageLN)[0];
      case INPUT.VOLTAGE_LN_C + 1: return f(s.phaseC.voltageLN)[1];
      case INPUT.VOLTAGE_LN_AVG:     return f((s.phaseA.voltageLN + s.phaseB.voltageLN + s.phaseC.voltageLN) / 3)[0];
      case INPUT.VOLTAGE_LN_AVG + 1: return f((s.phaseA.voltageLN + s.phaseB.voltageLN + s.phaseC.voltageLN) / 3)[1];

      case INPUT.ACTIVE_POWER_A:   return f(s.phaseA.activePower)[0];
      case INPUT.ACTIVE_POWER_A + 1: return f(s.phaseA.activePower)[1];
      case INPUT.ACTIVE_POWER_B:   return f(s.phaseB.activePower)[0];
      case INPUT.ACTIVE_POWER_B + 1: return f(s.phaseB.activePower)[1];
      case INPUT.ACTIVE_POWER_C:   return f(s.phaseC.activePower)[0];
      case INPUT.ACTIVE_POWER_C + 1: return f(s.phaseC.activePower)[1];
      case INPUT.ACTIVE_POWER_TOTAL:     return f(s.phaseA.activePower + s.phaseB.activePower + s.phaseC.activePower)[0];
      case INPUT.ACTIVE_POWER_TOTAL + 1: return f(s.phaseA.activePower + s.phaseB.activePower + s.phaseC.activePower)[1];

      case INPUT.REACTIVE_POWER_A:   return f(s.phaseA.reactivePower)[0];
      case INPUT.REACTIVE_POWER_A + 1: return f(s.phaseA.reactivePower)[1];
      case INPUT.REACTIVE_POWER_B:   return f(s.phaseB.reactivePower)[0];
      case INPUT.REACTIVE_POWER_B + 1: return f(s.phaseB.reactivePower)[1];
      case INPUT.REACTIVE_POWER_C:   return f(s.phaseC.reactivePower)[0];
      case INPUT.REACTIVE_POWER_C + 1: return f(s.phaseC.reactivePower)[1];
      case INPUT.REACTIVE_POWER_TOTAL:     return f(s.phaseA.reactivePower + s.phaseB.reactivePower + s.phaseC.reactivePower)[0];
      case INPUT.REACTIVE_POWER_TOTAL + 1: return f(s.phaseA.reactivePower + s.phaseB.reactivePower + s.phaseC.reactivePower)[1];

      case INPUT.APPARENT_POWER_A:   return f(s.phaseA.apparentPower)[0];
      case INPUT.APPARENT_POWER_A + 1: return f(s.phaseA.apparentPower)[1];
      case INPUT.APPARENT_POWER_B:   return f(s.phaseB.apparentPower)[0];
      case INPUT.APPARENT_POWER_B + 1: return f(s.phaseB.apparentPower)[1];
      case INPUT.APPARENT_POWER_C:   return f(s.phaseC.apparentPower)[0];
      case INPUT.APPARENT_POWER_C + 1: return f(s.phaseC.apparentPower)[1];
      case INPUT.APPARENT_POWER_TOTAL:     return f(s.phaseA.apparentPower + s.phaseB.apparentPower + s.phaseC.apparentPower)[0];
      case INPUT.APPARENT_POWER_TOTAL + 1: return f(s.phaseA.apparentPower + s.phaseB.apparentPower + s.phaseC.apparentPower)[1];

      case INPUT.PF_A:   return f(s.phaseA.powerFactor)[0];
      case INPUT.PF_A + 1: return f(s.phaseA.powerFactor)[1];
      case INPUT.PF_B:   return f(s.phaseB.powerFactor)[0];
      case INPUT.PF_B + 1: return f(s.phaseB.powerFactor)[1];
      case INPUT.PF_C:   return f(s.phaseC.powerFactor)[0];
      case INPUT.PF_C + 1: return f(s.phaseC.powerFactor)[1];
      case INPUT.PF_TOTAL:     return f(this.totalPowerFactor())[0];
      case INPUT.PF_TOTAL + 1: return f(this.totalPowerFactor())[1];

      case INPUT.FREQUENCY:     return f(s.frequency)[0];
      case INPUT.FREQUENCY + 1: return f(s.frequency)[1];

      case INPUT.ACTIVE_ENERGY_DELIVERED:     return f(s.activeEnergyDeliveredKwh)[0];
      case INPUT.ACTIVE_ENERGY_DELIVERED + 1: return f(s.activeEnergyDeliveredKwh)[1];
      case INPUT.ACTIVE_ENERGY_RECEIVED:     return f(s.activeEnergyReceivedKwh)[0];
      case INPUT.ACTIVE_ENERGY_RECEIVED + 1: return f(s.activeEnergyReceivedKwh)[1];
      case INPUT.REACTIVE_ENERGY_DELIVERED:     return f(s.reactiveEnergyDeliveredKvarh)[0];
      case INPUT.REACTIVE_ENERGY_DELIVERED + 1: return f(s.reactiveEnergyDeliveredKvarh)[1];
      case INPUT.REACTIVE_ENERGY_RECEIVED:     return f(s.reactiveEnergyReceivedKvarh)[0];
      case INPUT.REACTIVE_ENERGY_RECEIVED + 1: return f(s.reactiveEnergyReceivedKvarh)[1];
      case INPUT.APPARENT_ENERGY_DELIVERED:     return f(s.apparentEnergyDeliveredKvah)[0];
      case INPUT.APPARENT_ENERGY_DELIVERED + 1: return f(s.apparentEnergyDeliveredKvah)[1];

      case INPUT.THD_I_A:   return f(s.phaseA.thdCurrent)[0];
      case INPUT.THD_I_A + 1: return f(s.phaseA.thdCurrent)[1];
      case INPUT.THD_I_B:   return f(s.phaseB.thdCurrent)[0];
      case INPUT.THD_I_B + 1: return f(s.phaseB.thdCurrent)[1];
      case INPUT.THD_I_C:   return f(s.phaseC.thdCurrent)[0];
      case INPUT.THD_I_C + 1: return f(s.phaseC.thdCurrent)[1];
      case INPUT.THD_I_N:     return f(s.neutralCurrent * 0.02)[0];
      case INPUT.THD_I_N + 1: return f(s.neutralCurrent * 0.02)[1];

      case INPUT.THD_V_AB:   return f(s.phaseA.thdVoltage)[0];
      case INPUT.THD_V_AB + 1: return f(s.phaseA.thdVoltage)[1];
      case INPUT.THD_V_BC:   return f(s.phaseB.thdVoltage)[0];
      case INPUT.THD_V_BC + 1: return f(s.phaseB.thdVoltage)[1];
      case INPUT.THD_V_CA:   return f(s.phaseC.thdVoltage)[0];
      case INPUT.THD_V_CA + 1: return f(s.phaseC.thdVoltage)[1];
      case INPUT.THD_V_AN:   return f(s.phaseA.thdVoltage)[0];
      case INPUT.THD_V_AN + 1: return f(s.phaseA.thdVoltage)[1];
      case INPUT.THD_V_BN:   return f(s.phaseB.thdVoltage)[0];
      case INPUT.THD_V_BN + 1: return f(s.phaseB.thdVoltage)[1];
      case INPUT.THD_V_CN:   return f(s.phaseC.thdVoltage)[0];
      case INPUT.THD_V_CN + 1: return f(s.phaseC.thdVoltage)[1];

      case INPUT.DEMAND_POWER_PRESENT:     return f(s.demandPowerPresent)[0];
      case INPUT.DEMAND_POWER_PRESENT + 1: return f(s.demandPowerPresent)[1];
      case INPUT.DEMAND_POWER_PEAK:     return f(s.demandPowerPeak)[0];
      case INPUT.DEMAND_POWER_PEAK + 1: return f(s.demandPowerPeak)[1];
      case INPUT.DEMAND_CURRENT_PRESENT:     return f(s.demandCurrentPresent)[0];
      case INPUT.DEMAND_CURRENT_PRESENT + 1: return f(s.demandCurrentPresent)[1];

      default: return 0;
    }
  }

  readHoldingRegister(address: number): number {
    return this.readInputRegister(address);
  }

  writeHoldingRegister(_address: number, _value: number): void {}

  readCoil(_address: number): boolean {
    return false;
  }

  writeCoil(_address: number, _value: boolean): void {}

  readDiscreteInput(_address: number): boolean {
    return false;
  }
}
