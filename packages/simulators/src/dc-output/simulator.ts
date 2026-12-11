// DC Output Simulator — DC Power Supply simulation
import { COILS, DISCRETE, INPUT, HOLDING } from "./register-map";
import { SimulatorServer } from "../server";
import type { SimulatorNetworkConfig } from "../server";
import { DcOutputSimulatorAdapter } from "./modbus-adapter";
import { requireDeviceId } from "../contracts";
import type { ISimulator } from "../contracts";

const randomFloat = (): number => {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]! / 0xFFFFFFFF;
};

interface DcOutputState {
  outputOn: boolean;
  fault: boolean;
  voltageSetpoint: number;
  actualVoltage: number;
  currentLimit: number;
  actualCurrent: number;
  temperature: number;
  energyCounterKwh: number;
  ovThreshold: number;
  ocThreshold: number;

  pendingOn: boolean;
  pendingOff: boolean;
  /** SANAL — kalibrasyon isteği (gerçek DC block map'i gelince düzeltilecek). */
  calibrationRequest: number;
}

function defaultState(): DcOutputState {
  return {
    outputOn: true,
    fault: false,
    voltageSetpoint: 480,   // 48.0V
    actualVoltage: 480,     // 48.0V
    currentLimit: 1000,     // 100.0A
    actualCurrent: 500,     // 50.0A
    temperature: 400,       // 40.0°C
    energyCounterKwh: 0,
    ovThreshold: 550,       // 55.0V
    ocThreshold: 1100,      // 110.0A

    pendingOn: false,
    pendingOff: false,
    calibrationRequest: 0,
  };
}

export interface DcOutputSimulatorConfig {
  readonly deviceId: string;
  /** Verilirse self-host Modbus TCP sunucusu açılır (`start()`). */
  readonly network?: SimulatorNetworkConfig;
}

export class DcOutputSimulator implements ISimulator {
  readonly deviceId: string;
  private state: DcOutputState;
  private readonly network: SimulatorNetworkConfig | undefined;
  private server: SimulatorServer | undefined;

  constructor(config: DcOutputSimulatorConfig) {
    this.deviceId = requireDeviceId(config.deviceId);
    this.state = defaultState();
    this.network = config.network;
  }

  /** Komut — self-host sunucu + tick açar (network yoksa no-op). Idempotent. */
  async start(): Promise<void> {
    if (this.server || this.network === undefined) return;
    this.server = new SimulatorServer({
      adapter: new DcOutputSimulatorAdapter(this),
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

  tick(elapsedSeconds: number): void {
    const s = this.state;

    if (s.pendingOn) {
      s.pendingOn = false;
      if (!s.fault) s.outputOn = true;
    }

    if (s.pendingOff) {
      s.pendingOff = false;
      s.outputOn = false;
    }

    if (s.outputOn && !s.fault) {
      s.actualVoltage += (s.voltageSetpoint - s.actualVoltage) * 0.3 * elapsedSeconds;

      const baseCurrent = 500 + (randomFloat() - 0.5) * 40;
      s.actualCurrent += (baseCurrent - s.actualCurrent) * 0.2 * elapsedSeconds;

      if (s.actualVoltage > s.ovThreshold * 10) {
        s.fault = true;
        s.outputOn = false;
      }

      if (s.actualCurrent > s.ocThreshold) {
        s.fault = true;
        s.outputOn = false;
      }
    } else {
      s.actualVoltage += (0 - s.actualVoltage) * 0.15 * elapsedSeconds;
      s.actualCurrent += (0 - s.actualCurrent) * 0.3 * elapsedSeconds;
    }

    s.temperature += ((s.outputOn ? 45.0 : 25.0) * 10 - s.temperature) * 0.02 * elapsedSeconds;

    if (s.outputOn && !s.fault) {
      const powerKw = (s.actualVoltage * s.actualCurrent) / 100000; // scaled values → kW
      s.energyCounterKwh += powerKw * (elapsedSeconds / 3600);
    }
  }

  readInputRegister(address: number): number {
    const s = this.state;

    switch (address) {
      case INPUT.ACTUAL_VOLTAGE: return Math.round(s.actualVoltage);
      case INPUT.ACTUAL_CURRENT: return Math.round(s.actualCurrent);
      case INPUT.ACTUAL_POWER:   return Math.round((s.actualVoltage * s.actualCurrent) / 100);
      case INPUT.TEMP:           return Math.round(s.temperature);
      case INPUT.ENERGY_COUNTER_H: return (Math.floor(s.energyCounterKwh * 100) >>> 16) & 0xFFFF;
      case INPUT.ENERGY_COUNTER_L: return Math.floor(s.energyCounterKwh * 100) & 0xFFFF;
      default: return 0;
    }
  }

  readHoldingRegister(address: number): number {
    const s = this.state;

    switch (address) {
      case HOLDING.VOLTAGE_SETPOINT: return s.voltageSetpoint;
      case HOLDING.CURRENT_LIMIT:    return s.currentLimit;
      case HOLDING.OV_THRESHOLD:     return s.ovThreshold;
      case HOLDING.OC_THRESHOLD:     return s.ocThreshold;
      case HOLDING.CALIBRATION_REQUEST: return s.calibrationRequest;
      default: return 0;
    }
  }

  writeHoldingRegister(address: number, value: number): void {
    const s = this.state;

    switch (address) {
      case HOLDING.VOLTAGE_SETPOINT: s.voltageSetpoint = value; break;
      case HOLDING.CURRENT_LIMIT:    s.currentLimit = value; break;
      case HOLDING.OV_THRESHOLD:     s.ovThreshold = value; break;
      case HOLDING.OC_THRESHOLD:     s.ocThreshold = value; break;
      case HOLDING.CALIBRATION_REQUEST: s.calibrationRequest = value; break;
      default: break;
    }
  }

  readCoil(address: number): boolean {
    const s = this.state;

    switch (address) {
      case COILS.ON:  return s.pendingOn;
      case COILS.OFF: return s.pendingOff;
      default: return false;
    }
  }

  writeCoil(address: number, value: boolean): void {
    if (!value) return;

    switch (address) {
      case COILS.ON:  this.state.pendingOn = true; break;
      case COILS.OFF: this.state.pendingOff = true; break;
      default: break;
    }
  }

  readDiscreteInput(address: number): boolean {
    const s = this.state;

    switch (address) {
      case DISCRETE.IS_ON: return s.outputOn;
      case DISCRETE.FAULT: return s.fault;
      default: return false;
    }
  }
}
