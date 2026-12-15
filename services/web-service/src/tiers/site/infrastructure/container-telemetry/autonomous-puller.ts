// Otonom konteyner çekicisi — site tier'a özel.
//
// Bugün cache YALNIZ UI poll'üyle doluyordu (`/api/fields/:fid/containers` →
// latestQuery). Başsız sahada tarayıcı yok → derived/status bayatlıyordu.
// Bu sınıf, UI oturumundan bağımsız olarak connected peer'ları kadanslı çeker.
//
// Sözleşme (SAHA-OTONOM-CEKICI SPEC):
// - Sınırlı eşzamanlılık: uçuşta istek sayısı daima ≤ `parallel` (varsayılan 4).
// - Kadans: peer başına son çekimden `intervalMs` (varsayılan 2000) geçmeden
//   yeniden çekilmez; tick (varsayılan 500 ms) kuyruğu süzer.
// - Yalnız `connected` durumdaki konteynerler çekilir.
// - Hata/başarı `onResult` ile raporlanır (sağlık sayaçları).
//
// Mutable by design (zamanlayıcı + kuyruk durumu) — framework bilmez, zaman ve
// çekim fonksiyonu enjekte edilir (hexagonal).

export interface AutonomousPullerConfig {
  /** Peer başına asgari çekim aralığı (ms). */
  readonly intervalMs?: number;
  /** Uçuşta en fazla istek sayısı. */
  readonly parallel?: number;
  /** Kuyruk süzme tick'i (ms). */
  readonly tickMs?: number;
  readonly now?: () => number;
  readonly setIntervalFn?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
  readonly clearIntervalFn?: (handle: ReturnType<typeof setInterval>) => void;
}

export interface AutonomousPullerDeps {
  /** Konteyner kimliği → bağlantı durumu (hub presence). */
  readonly statuses: () => ReadonlyMap<string, string>;
  /** Tek konteyner çekimi (zaman aşımı/abort çağıranın sorumluluğunda). */
  readonly latestQuery: (containerId: string) => Promise<unknown>;
  /** Çekim sonucu (containerId, başarılı mı). */
  readonly onResult?: (containerId: string, ok: boolean) => void;
}

export class AutonomousPuller {
  private readonly intervalMs: number;
  private readonly parallel: number;
  private readonly tickMs: number;
  private readonly now: () => number;
  private readonly setIntervalFn: NonNullable<AutonomousPullerConfig["setIntervalFn"]>;
  private readonly clearIntervalFn: NonNullable<AutonomousPullerConfig["clearIntervalFn"]>;
  private readonly lastPulled = new Map<string, number>();
  private readonly inFlight = new Set<string>();
  private timer?: ReturnType<typeof setInterval>;
  private started = false;

  constructor(
    config: AutonomousPullerConfig,
    private readonly deps: AutonomousPullerDeps,
  ) {
    this.intervalMs = Math.max(100, config.intervalMs ?? 2_000);
    this.parallel = Math.max(1, config.parallel ?? 4);
    this.tickMs = Math.max(50, config.tickMs ?? 500);
    this.now = config.now ?? (() => Date.now());
    this.setIntervalFn = config.setIntervalFn ?? ((fn, ms) => setInterval(fn, ms));
    this.clearIntervalFn = config.clearIntervalFn ?? ((handle) => clearInterval(handle));
  }

  /** Komut — çekiciyi başlatır (idempotent). */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.tick();
    this.timer = this.setIntervalFn(() => this.tick(), this.tickMs);
  }

  /** Komut — çekiciyi durdurur (idempotent). */
  stop(): void {
    this.started = false;
    if (this.timer !== undefined) this.clearIntervalFn(this.timer);
    this.timer = undefined;
  }

  /** Sorgu — uçuşta istek sayısı (gözlem/test). */
  inFlightCount(): number {
    return this.inFlight.size;
  }

  /** Sorgu — bir peer'ın son çekim zamanı (gözlem/test). */
  lastPulledAt(containerId: string): number | undefined {
    return this.lastPulled.get(containerId);
  }

  private tick(): void {
    if (!this.started) return;
    const statuses = this.deps.statuses();
    const now = this.now();
    const candidates: string[] = [];
    for (const [containerId, state] of statuses) {
      if (state !== "connected") continue;
      if (this.inFlight.has(containerId)) continue;
      const last = this.lastPulled.get(containerId);
      if (last !== undefined && now - last < this.intervalMs) continue;
      candidates.push(containerId);
    }
    for (const containerId of candidates) {
      if (this.inFlight.size >= this.parallel) break;
      this.startPull(containerId);
    }
  }

  private startPull(containerId: string): void {
    this.inFlight.add(containerId);
    void this.deps.latestQuery(containerId).then(
      () => this.finish(containerId, true),
      () => this.finish(containerId, false),
    );
  }

  private finish(containerId: string, ok: boolean): void {
    this.inFlight.delete(containerId);
    this.lastPulled.set(containerId, this.now());
    this.deps.onResult?.(containerId, ok);
  }
}
