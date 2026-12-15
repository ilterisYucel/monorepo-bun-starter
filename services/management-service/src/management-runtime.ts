// ManagementRuntime — extension'ları çalıştıran stateful çevrim (SPEC UC-2).
// Kural motoru (RuleEvaluator) ile YAN YANA çalışır; bu sınıf yalnızca
// extension hook'larını (rules/control/lifecycle) izole biçimde yürütür.
import type {
  ActionPorts,
  DerivedValueStore,
  ExtensionStateStore,
  IManagementExtension,
  ManagementHost,
  ManagementTier,
  MarketSeriesReader,
  SnapshotReader,
} from "@gd-monorepo/management-runtime";
import { MemoryDerivedValueStore } from "@gd-monorepo/management-runtime";
import type { CycleSnapshot, CycleSnapshotStore } from "./cycle-snapshot-store";

/** Snapshot satırı (container kaynağıyla paylaşılan şekil). */
export interface SnapshotRow {
  name: string;
  value: unknown;
  unit?: string;
  timestamp: string;
}

/** Ek snapshot kaynağı — kompozit cihaz kimlikleriyle satırlar. */
export type ExtraSnapshot = () => ReadonlyMap<string, SnapshotRow[]>;

/** Bellek-içi extension state store — restart'ta temizlenir (K8, A1 açık). */
export class MemoryExtensionStateStore implements ExtensionStateStore {
  private readonly map = new Map<string, unknown>();

  async get<T = unknown>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }

  async put(key: string, value: unknown): Promise<void> {
    this.map.set(key, value);
  }

  async delete(key: string): Promise<void> {
    this.map.delete(key);
  }
}

export interface ManagementRuntimeConfig {
  tier: ManagementTier;
  snapshotStore: CycleSnapshotStore;
  actions: ActionPorts;
  extensions?: IManagementExtension[];
  state?: ExtensionStateStore;
  /** Türetilmiş değer deposu (yoksa bellek-içi — Redis servis tarafında). */
  derived?: DerivedValueStore;
  /** Derived anahtar şeması için saha kimliği. */
  fieldId?: string;
  /** Parametreler her çevrimde buradan tazelenir (site_params → Redis). */
  paramsProvider?: () => Promise<Record<string, unknown> | undefined>;
  /** Ek snapshot (ör. hub cache'inden container satırları) — birleştirilir. */
  extraSnapshot?: ExtraSnapshot;
  /** Piyasa serisi okuyucu (EPİAŞ PTF/SMF) — yoksa boş dizi döner. */
  market?: MarketSeriesReader;
  params?: Readonly<Record<string, unknown>>;
  logger?: ManagementHost["logger"];
  now?: () => number;
}

export interface RuntimeCycleReport {
  rules: number;
  controls: number;
  lifecycles: number;
  errors: number;
}

const noopLogger: ManagementHost["logger"] = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/**
 * Runtime çevrimi:
 * - `start()`: extension'ları sırayla aktive eder + `rebuild()` (restart inşası).
 *   Bir extension'ın hatası diğerlerini ETKİLEMEZ (K10).
 * - `runCycle()`: snapshot → rules + control + lifecycle hook'ları; hatalar
 *   izole edilir (allSettled), rapor sayılarla döner.
 * - Extension'lar birbiriyle doğrudan konuşmaz (K4) — yalnız host portları.
 */
export class ManagementRuntime {
  private readonly extensions: IManagementExtension[];
  private readonly snapshotStore: CycleSnapshotStore;
  private readonly actions: ActionPorts;
  private readonly state: ExtensionStateStore;
  private readonly derived: DerivedValueStore;
  private readonly fieldId: string;
  private readonly paramsProvider: (() => Promise<Record<string, unknown> | undefined>) | undefined;
  private readonly market: MarketSeriesReader | undefined;
  private readonly extraSnapshot: ExtraSnapshot | undefined;
  private currentParams: Readonly<Record<string, unknown>>;
  private readonly logger: ManagementHost["logger"];
  private readonly now: () => number;
  private lastCycleAt: number;
  private active = false;

  constructor(config: ManagementRuntimeConfig) {
    this.extensions = config.extensions ?? [];
    this.snapshotStore = config.snapshotStore;
    this.actions = config.actions;
    this.state = config.state ?? new MemoryExtensionStateStore();
    this.derived = config.derived ?? new MemoryDerivedValueStore();
    this.fieldId = config.fieldId ?? "default";
    this.paramsProvider = config.paramsProvider;
    this.market = config.market;
    this.extraSnapshot = config.extraSnapshot;
    this.currentParams = config.params ?? {};
    this.logger = config.logger ?? noopLogger;
    this.now = config.now ?? (() => Date.now());
    this.lastCycleAt = this.now();
    this.tier = config.tier;
  }

  private readonly tier: ManagementTier;
  private readonly pendingActivation = new Set<IManagementExtension>();

  /** Komut — parametreleri tazeler (activate ve her çevrim aynı yolu kullanır). */
  private async refreshParams(): Promise<void> {
    if (!this.paramsProvider) return;
    try {
      const fresh = await this.paramsProvider();
      if (fresh !== undefined) this.currentParams = fresh;
    } catch (err) {
      this.logger.warn("parametre tazeleme hatasi", { error: String(err) });
    }
  }

  /** Komut — extension'ı aktive etmeyi dener; hata izole, sonraki çevrimde tekrar. */
  private async tryActivate(extension: IManagementExtension): Promise<void> {
    try {
      const host = this.buildHost(this.snapshotStore.snapshot());
      await extension.activate(host);
      await extension.rebuild?.(host);
      this.pendingActivation.delete(extension);
    } catch (err) {
      this.logger.error(`extension activate hatasi: ${extension.manifest.id}`, {
        error: String(err),
      });
    }
  }

  /** Komut — extension'ları aktive eder ve durumlarını yeniden inşa eder. */
  async start(): Promise<void> {
    this.active = true;
    this.lastCycleAt = this.now();
    // Parametre kaynağı (site_params → Redis) activate'ten ÖNCE tazelenir.
    await this.refreshParams();
    for (const extension of this.extensions) {
      this.pendingActivation.add(extension);
    }
    await Promise.allSettled(
      this.extensions.map((extension) => this.tryActivate(extension)),
    );
  }

  /** Komut — bir çevrim çalıştırır; hook sayılarını + hata sayısını döner. */
  async runCycle(): Promise<RuntimeCycleReport> {
    if (!this.active) {
      return { rules: 0, controls: 0, lifecycles: 0, errors: 0 };
    }
    await this.refreshParams();
    // Önceki çevrimde aktive edilemeyen extension'lar (ör. params geç geldi)
    // tekrar denenir — başarılı olan çevrimde normal hook akışına girer.
    await Promise.allSettled(
      [...this.pendingActivation].map((extension) => this.tryActivate(extension)),
    );
    const snapshot = this.snapshotStore.snapshot();
    const host = this.buildHost(snapshot);
    const now = this.now();
    const elapsedMs = Math.max(0, now - this.lastCycleAt);
    this.lastCycleAt = now;

    const report: RuntimeCycleReport = { rules: 0, controls: 0, lifecycles: 0, errors: 0 };
    await Promise.allSettled(
      this.extensions.map(async (extension) => {
        if (this.pendingActivation.has(extension)) return;
        if (extension.onRule) {
          report.rules += 1;
          try {
            await extension.onRule(host);
          } catch (err) {
            report.errors += 1;
            this.logger.error(`extension rule hatasi: ${extension.manifest.id}`, {
              error: String(err),
            });
          }
        }
        if (extension.onControl) {
          report.controls += 1;
          try {
            await extension.onControl(host, elapsedMs);
          } catch (err) {
            report.errors += 1;
            this.logger.error(`extension control hatasi: ${extension.manifest.id}`, {
              error: String(err),
            });
          }
        }
        if (extension.onLifecycle) {
          report.lifecycles += 1;
          try {
            await extension.onLifecycle(host);
          } catch (err) {
            report.errors += 1;
            this.logger.error(`extension lifecycle hatasi: ${extension.manifest.id}`, {
              error: String(err),
            });
          }
        }
      }),
    );
    return report;
  }

  /** Komut — extension'ları kapatır (best-effort). */
  async stop(): Promise<void> {
    if (!this.active) return;
    this.active = false;
    await Promise.allSettled(
      this.extensions.map((extension) => extension.deactivate?.() ?? Promise.resolve()),
    );
  }

  private buildHost(snapshot: CycleSnapshot): ManagementHost {
    const extra = this.extraSnapshot?.() ?? new Map<string, SnapshotRow[]>();
    const reader: SnapshotReader = {
      devices: () => [...new Set([...snapshot.deviceIds(), ...extra.keys()])],
      get: (deviceId, name) => {
        const site = snapshot.value(deviceId, name);
        if (site !== undefined) return site.value;
        return extra.get(deviceId)?.find((row) => row.name === name)?.value;
      },
      latest: (deviceId) => {
        const site = snapshot.latest(deviceId);
        if (site.length > 0) return site;
        return extra.get(deviceId) ?? [];
      },
    };
    return {
      tier: this.tier,
      snapshot: reader,
      actions: this.actions,
      state: this.state,
      derived: {
        put: (stationKey, payload) =>
          this.derived.put(this.fieldId, stationKey, payload),
        get: (stationKey) => this.derived.get(this.fieldId, stationKey),
      },
      params: this.currentParams,
      market: {
        series: (name, from, to) =>
          this.market !== undefined ? this.market.series(name, from, to) : Promise.resolve([]),
      },
      logger: this.logger,
    };
  }
}
