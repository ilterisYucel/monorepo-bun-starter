// Management runtime kontratları — JENERİK, domain-free (SPEC K1).
// Ürün/saha mantığı (η, bantlar, canonical eşlemeler) EXTENSION'larda yaşar;
// bu paket yalnızca çevrim + kanal + durum sözleşmesini taşır.

/** Çalışma katmanı — extension manifest'inde declare edilir (K6). */
export type ManagementTier = "container" | "site" | "boss";

/** Extension manifest'i — statik yükleme + sdkVersion kapısı (K7). */
export interface ExtensionManifest {
  /** Benzersiz kimlik (kebab-case). */
  id: string;
  /** Uyumlu runtime aralığı — ">=0.1.0 <1.0.0". */
  sdkVersion: string;
  /** Bu extension'ın yüklendiği tier'lar (K6). */
  tiers: ManagementTier[];
}

/** Sorgu — telemetri snapshot'u (MANAGEMENT job'ından türetilir). */
export interface SnapshotReader {
  /** Snapshot'taki cihaz kimlikleri (extension enumerasyonu için). */
  devices(): string[];
  /** Tek değer; yoksa undefined. */
  get(deviceId: string, name: string): unknown;
  /** Cihazın son satırları. */
  latest(deviceId: string): ReadonlyArray<{
    name: string;
    value: unknown;
    unit?: string;
    timestamp: string;
  }>;
}

/** Aksiyon portları — mevcut kanallar (K9). */
export interface ActionPorts {
  command(input: {
    deviceId: string;
    command?: string;
    telemetries?: Array<{ name: string; value: unknown; unit?: string }>;
    params?: Record<string, unknown>;
  }): Promise<{ success: boolean; reason?: string }>;
  maneuver(name: string, params?: Record<string, unknown>): Promise<unknown>;
  operation(name: string, params?: Record<string, unknown>): Promise<unknown>;
  log(level: "info" | "warn" | "error", message: string, context?: Record<string, unknown>): Promise<void>;
  notify(message: string, context?: Record<string, unknown>): Promise<void>;
}

/** Kalıcı extension state'i (K8) — anahtar bazlı, küçük JSON değerler. */
export interface ExtensionStateStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

import type { DerivedPayload, DerivedValueStore } from "./derived.js";

/** Host'a bağlanmış türetilmiş değer yüzeyi (fieldId runtime'da çözülür). */
export interface HostDerivedStore {
  put(stationKey: string, payload: DerivedPayload): Promise<void>;
  get(stationKey: string): Promise<DerivedPayload | undefined>;
}

/** Piyasa serisi noktası (EPİAŞ PTF/SMF — `external_series`). */
export interface MarketSeriesPoint {
  timestamp: string;
  value: number;
}

/** Sorgu — piyasa serisi okuyucu (site tier; EPİAŞ gün öncesi PTF vb.). */
export interface MarketSeriesReader {
  series(name: "ptf" | "gip_wap" | "smf", from: Date, to: Date): Promise<MarketSeriesPoint[]>;
}

/** Runtime'ın extension'lara açtığı yüzey. */
export interface ManagementHost {
  readonly tier: ManagementTier;
  readonly snapshot: SnapshotReader;
  readonly actions: ActionPorts;
  readonly state: ExtensionStateStore;
  /** Türetilmiş değerler (POI/availability/readiness) — UI buradan okur. */
  readonly derived: HostDerivedStore;
  /** Saha parametreleri (site_params deposu — değişmez görünüm). */
  readonly params: Readonly<Record<string, unknown>>;
  /** Piyasa serileri (EPİAŞ — arbitraj motoru); yoksa boş dizi döner. */
  readonly market: MarketSeriesReader;
  readonly logger: {
    info(message: string, context?: Record<string, unknown>): void;
    warn(message: string, context?: Record<string, unknown>): void;
    error(message: string, context?: Record<string, unknown>): void;
  };
}

/**
 * Management extension sözleşmesi (K3).
 * Üç hook ailesi ayrıdır: rules (kenar-tetik), control (periyodik),
 * lifecycle (durum geçişleri). Extension'lar birbiriyle DOĞRUDAN konuşmaz (K4).
 */
export interface IManagementExtension {
  readonly manifest: ExtensionManifest;
  /** Komut — runtime yüklendikten sonra bir kez çağrılır. */
  activate(host: ManagementHost): Promise<void>;
  /** Komut — kapanışta çağrılır (best-effort). */
  deactivate?(): Promise<void>;
  /** Komut — restart sonrası durumu telemetriden/store'dan yeniden inşa eder (K8). */
  rebuild?(host: ManagementHost): Promise<void>;
  /** Komut — kenar-tetikli kurallar (mevcut rule engine semantiği). */
  onRule?(host: ManagementHost): Promise<void>;
  /** Komut — periyodik kontrol çevrimi (ör. POI integrator); `elapsedMs` son çevrimden beri. */
  onControl?(host: ManagementHost, elapsedMs: number): Promise<void>;
  /** Komut — durum geçişleri (rest timer, kalibrasyon fazı…). */
  onLifecycle?(host: ManagementHost): Promise<void>;
}
