// Demo MV istasyon simülatörü (SPEC UC-9 / T-37) — OG köşk H01–H05 + toprak
// ayırıcıları. İnterlock'lar burada uygulanır (FR-9.2): toprak kapalıyken
// kesici kapanmaz, kesici kapalıyken toprak kapanmaz, H01 toprağı POI'den
// enerjili olduğundan HER ZAMAN kilitli.

import { DomainError } from "@gd-monorepo/result";
import { COILS, INPUT_REGS, MV_MEASUREMENT_POINTS, type MvRegisterPoint } from "./register-map";
import { SimulatorServer } from "../server";
import type { SimulatorNetworkConfig } from "../server";
import { DemoMvStationAdapter } from "./demo-mv-modbus-adapter";
import { requireDeviceId } from "../contracts";
import type { ISimulator } from "../contracts";
import type { GridLinkBus } from "../grid-link";

type CellId = "H01" | "H02" | "H04" | "H05";
type EarthId = "H01" | "H04" | "H05";

interface MvState {
  breakers: Record<CellId, boolean>;
  earth: Record<EarthId, boolean>;
  kV: number;
  hz: number;
}

/**
 * OG köşk ölçüm seti (SPEC SİMÜLATÖR SAHA KATMANI UC-2) — mühendislik birimleri.
 *
 * İşaret (K5): H03 aktif gücü ihracatta (+), ithalatta (−). Hesap cihaza GİRMEZ;
 * `StationMeterPort` hesaplar, cihaz yalnız SIM-ONLY register'lara yansıtır (K6).
 */
export interface MvStationMeasurements {
  /** H03 aktif güç (MW). */
  readonly h03PMw: number;
  /** H03 reaktif güç (MVAr). */
  readonly h03QMvar: number;
  /** H03 güç faktörü (0..1). */
  readonly h03Pf: number;
  /** H03 faz akımı (A). */
  readonly h03CurrentA: number;
  /** H03 bara gerilimi (kV). */
  readonly h03Kv: number;
  /** H03 frekans (Hz). */
  readonly h03Hz: number;
  /** H03 ihracat enerjisi (MWh) — P > 0 entegrasyonu. */
  readonly h03ExportMwh: number;
  /** H03 ithalat enerjisi (MWh) — P < 0 entegrasyonu (pozitif sayaç). */
  readonly h03ImportMwh: number;
  /** H04 fider aktif gücü (MW) ve akımı (A). */
  readonly h04PMw: number;
  readonly h04CurrentA: number;
  /** H05 fider aktif gücü (MW) ve akımı (A). */
  readonly h05PMw: number;
  readonly h05CurrentA: number;
  /** H01 giriş akımı (A) — H03 ile aynı. */
  readonly h01CurrentA: number;
}

/** SIM-ONLY nokta adı → ölçüm alanı (K6: harita değişince yalnız `register-map` + bu eşleme değişir). */
const FIELD_BY_POINT: Readonly<Record<string, keyof MvStationMeasurements>> = {
  "H03.P": "h03PMw",
  "H03.Q": "h03QMvar",
  "H03.PF": "h03Pf",
  "H03.I": "h03CurrentA",
  "H03.KV": "h03Kv",
  "H03.HZ": "h03Hz",
  "H03.EXPORT_MWH": "h03ExportMwh",
  "H03.IMPORT_MWH": "h03ImportMwh",
  "H04.P": "h04PMw",
  "H04.I": "h04CurrentA",
  "H05.P": "h05PMw",
  "H05.I": "h05CurrentA",
  "H01.I": "h01CurrentA",
};

/** SIM-ONLY adres → (nokta, kelime sırası) — okuma yolu için ön hesaplı arama tablosu. */
const POINT_BY_ADDRESS: ReadonlyMap<number, { readonly point: MvRegisterPoint; readonly wordIndex: number }> = new Map(
  MV_MEASUREMENT_POINTS.flatMap((point) =>
    Array.from({ length: point.words }, (_, wordIndex) => [point.address + wordIndex, { point, wordIndex }] as const),
  ),
);

const ZERO_MEASUREMENTS: MvStationMeasurements = {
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

/** Değeri nokta ölçeğiyle ham tamsayıya (işaretliyse two's complement) kodlar; aralık dışı kırpılır. */
function encodePoint(point: MvRegisterPoint, value: number): number {
  const bits = point.words === 2 ? 32 : 16;
  const modulus = 2 ** bits;
  const raw = Math.round(value * point.scale);
  if (point.signed) {
    const half = modulus / 2;
    const clamped = Math.min(half - 1, Math.max(-half, raw));
    return clamped < 0 ? clamped + modulus : clamped;
  }
  return Math.min(modulus - 1, Math.max(0, raw));
}

export interface DemoMvStationConfig {
  readonly deviceId: string;
  readonly network?: SimulatorNetworkConfig;
  /** Şalter durumlarını yayınlayan in-process bus (opsiyonel). */
  readonly gridLink?: GridLinkBus;
}

/**
 * DemoMvStationSimulator — sözleşme:
 * - Başlangıç: tüm kesiciler kapalı, topraklar açık, kV=34,5, hz=50.
 * - writeCoil komutları ANINDA uygulanır; interlock ihlali no-op (reddedilir).
 * - H01 toprak ayırıcısı her zaman kilitli (POI enerjili — nova kuralı).
 * - readInputRegister pozisyon/kV/hz; bilinmeyen adres → 0.
 */
export class DemoMvStationSimulator implements ISimulator {
  readonly deviceId: string;
  private state: MvState = {
    breakers: { H01: true, H02: true, H04: true, H05: true },
    earth: { H01: false, H04: false, H05: false },
    kV: 34.5,
    hz: 50,
  };
  private readonly network: SimulatorNetworkConfig | undefined;
  private readonly gridLink: GridLinkBus | undefined;
  private server: SimulatorServer | undefined;
  /** Son enjekte ölçüm seti (SIM-ONLY register'ların kaynağı); hiç yazılmadıysa tümü 0. */
  private measured: MvStationMeasurements = ZERO_MEASUREMENTS;

  constructor(config: DemoMvStationConfig) {
    this.deviceId = requireDeviceId(config.deviceId);
    this.network = config.network;
    this.gridLink = config.gridLink;
  }

  async start(): Promise<void> {
    if (this.server || this.network === undefined) return;
    this.server = new SimulatorServer({
      adapter: new DemoMvStationAdapter(this),
      network: this.network,
      tick: () => {},
    });
    await this.server.start();
    this.publish();
  }

  async stop(): Promise<void> {
    await this.server?.stop();
    this.server = undefined;
  }

  port(): number {
    return this.server?.port() ?? this.network?.port ?? 0;
  }

  /** Komut — bilinmeyen adres/reddedilen interlock → değişiklik yok. */
  writeCoil(address: number, value: boolean): void {
    if (!value) return;
    const s = this.state;
    switch (address) {
      case COILS.H01_OPEN:
        s.breakers.H01 = false;
        break;
      case COILS.H01_CLOSE:
        if (!s.earth.H01) s.breakers.H01 = true;
        break;
      case COILS.H02_OPEN:
        s.breakers.H02 = false;
        break;
      case COILS.H02_CLOSE:
        s.breakers.H02 = true;
        break;
      case COILS.H04_OPEN:
        s.breakers.H04 = false;
        break;
      case COILS.H04_CLOSE:
        if (!s.earth.H04) s.breakers.H04 = true;
        break;
      case COILS.H05_OPEN:
        s.breakers.H05 = false;
        break;
      case COILS.H05_CLOSE:
        if (!s.earth.H05) s.breakers.H05 = true;
        break;
      case COILS.H01_ES_CLOSE:
        // H01 toprağı POI'den enerjili — her zaman kilitli.
        break;
      case COILS.H01_ES_OPEN:
        s.earth.H01 = false;
        break;
      case COILS.H04_ES_CLOSE:
        if (!s.breakers.H04) s.earth.H04 = true;
        break;
      case COILS.H04_ES_OPEN:
        s.earth.H04 = false;
        break;
      case COILS.H05_ES_CLOSE:
        if (!s.breakers.H05) s.earth.H05 = true;
        break;
      case COILS.H05_ES_OPEN:
        s.earth.H05 = false;
        break;
      default:
        break;
    }
    this.publish();
  }

  /** Şalter pozisyonlarını bus'a yayınlar (bus yoksa no-op). */
  private publish(): void {
    if (this.gridLink === undefined) return;
    for (const [cell, closed] of Object.entries(this.state.breakers)) {
      this.gridLink.setBreaker(cell, closed);
    }
  }

  readCoil(address: number): boolean {
    void address;
    return false;
  }

  readDiscreteInput(address: number): boolean {
    const r = this.readInputRegister(address);
    return r !== 0;
  }

  readInputRegister(address: number): number {
    const s = this.state;
    switch (address) {
      case INPUT_REGS.H01_BREAKER:
        return s.breakers.H01 ? 1 : 0;
      case INPUT_REGS.H02_BREAKER:
        return s.breakers.H02 ? 1 : 0;
      case INPUT_REGS.H04_BREAKER:
        return s.breakers.H04 ? 1 : 0;
      case INPUT_REGS.H05_BREAKER:
        return s.breakers.H05 ? 1 : 0;
      case INPUT_REGS.H01_EARTH:
        return s.earth.H01 ? 1 : 0;
      case INPUT_REGS.H04_EARTH:
        return s.earth.H04 ? 1 : 0;
      case INPUT_REGS.H05_EARTH:
        return s.earth.H05 ? 1 : 0;
      case INPUT_REGS.KV_X10:
        return Math.round(s.kV * 10);
      case INPUT_REGS.HZ_X100:
        return Math.round(s.hz * 100);
      default:
        return this.readMeasurementWord(address);
    }
  }

  /** SIM-ONLY ölçüm register'ı okur (bilinmeyen adres → 0). */
  private readMeasurementWord(address: number): number {
    const hit = POINT_BY_ADDRESS.get(address);
    if (hit === undefined) return 0;
    const field = FIELD_BY_POINT[hit.point.name]!;
    const raw = encodePoint(hit.point, this.measured[field]);
    if (hit.point.words === 1) return raw;
    return hit.wordIndex === 0 ? Math.floor(raw / 0x10000) : raw % 0x10000;
  }

  readHoldingRegister(_address: number): number {
    return 0;
  }

  writeHoldingRegister(_address: number, _value: number): void {
    // Holding register yoktur.
  }

  /**
   * Komut — ölçüm enjeksiyon yüzü (SPEC SİMÜLATÖR SAHA KATMANI UC-2, FR-2.4, T-3).
   *
   * Sözleşme:
   * - Verilen ölçümler `MV_MEASUREMENT_POINTS` (SIM-ONLY) register'larına kodlanır ve
   *   `measurements()` ile aynen okunur; mevcut kesici/topraklama/kV/Hz register'ları DEĞİŞMEZ.
   * - Hiç çağrılmamışsa tüm SIM-ONLY noktalar 0 okunur (bağımsız ünite — Pipe K2).
   * - Hata kategorisi: sonlu olmayan değer → beklenmeyen → `DomainError`.
   */
  setMeasurements(measurements: MvStationMeasurements): void {
    for (const [field, value] of Object.entries(measurements)) {
      if (!Number.isFinite(value)) {
        throw new DomainError("simulators.measurement-invalid", `[DemoMvStation] ölçüm sonlu değil: ${field}`, {
          kind: "fatal",
          retryable: false,
          context: { deviceId: this.deviceId, field },
        });
      }
    }
    this.measured = { ...measurements };
  }

  /** Sorgu — son enjekte edilen ölçüm seti (hiç yazılmadıysa tümü 0). Test/gözle erişim. */
  measurements(): MvStationMeasurements {
    return { ...this.measured };
  }

  /** Test/gözle erişim (sorgu). */
  cellPosition(id: CellId): boolean {
    return this.state.breakers[id];
  }

  earthClosed(id: EarthId): boolean {
    return this.state.earth[id];
  }
}
