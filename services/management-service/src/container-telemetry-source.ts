// Container telemetri kaynağı — site management-service'in hub cache'inden
// (web-service iç ucu) container satırlarını çeken poller.
// Satırlar KOMPOZİT kimlikle saklanır: `<containerId>:<deviceId>` — BSC-1 dört
// container'da da bulunduğu için çakışma imkânsızlaşır.
import type { SnapshotRow } from "./management-runtime";

export interface ContainerTelemetrySourceConfig {
  baseUrl: string;
  internalToken?: string;
  intervalMs?: number;
  path?: string;
  fetchImpl?: typeof fetch;
}

interface ContainerTelemetryResponse {
  containers?: Record<string, Array<{ deviceId?: string; name?: string; value?: unknown; unit?: string; timestamp?: string }>>;
}

export class ContainerTelemetrySource {
  private readonly url: string;
  private readonly token: string | undefined;
  private readonly intervalMs: number;
  private readonly fetchImpl: typeof fetch;
  private rows: ReadonlyMap<string, SnapshotRow[]> = new Map();
  private timer?: ReturnType<typeof setInterval>;

  constructor(config: ContainerTelemetrySourceConfig) {
    this.url = config.baseUrl.replace(/\/$/, "") + (config.path ?? "/api/internal/containers/telemetry");
    this.token = config.internalToken;
    this.intervalMs = config.intervalMs ?? 3_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  /** Komut — bir kez çeker; hata/yanıt yoksa ESKİ satırlar korunur. */
  async refresh(): Promise<void> {
    if (this.token === undefined || this.token.length === 0) return; // fail-closed
    try {
      // Zaman aşımı: yavaş bir hub erişimi çevrimi kilitlemesin (derived tazelenir).
      const res = await this.fetchImpl(this.url, {
        headers: { "x-internal-token": this.token },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return;
      const body = (await res.json()) as ContainerTelemetryResponse;
      const next = new Map<string, SnapshotRow[]>();
      for (const [containerId, list] of Object.entries(body.containers ?? {})) {
        for (const row of list ?? []) {
          if (typeof row.deviceId !== "string" || typeof row.name !== "string") continue;
          const key = `${containerId}:${row.deviceId}`;
          const rows = next.get(key) ?? [];
          rows.push({
            name: row.name,
            value: row.value,
            ...(row.unit !== undefined ? { unit: row.unit } : {}),
            timestamp: row.timestamp ?? new Date().toISOString(),
          });
          next.set(key, rows);
        }
      }
      this.rows = next;
    } catch {
      // hub/web-service erişilemez — son bilinen satırlar kullanılmaya devam eder
    }
  }

  /** Komut — ilk çekimi başlatır ve periyodik tazeleme kurar. */
  start(): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.intervalMs);
  }

  /** Komut — tazelemeyi durdurur. */
  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Sorgu — son bilinen kompozit satır haritası. */
  snapshot(): ReadonlyMap<string, SnapshotRow[]> {
    return this.rows;
  }
}
