// Çekim sağlığı sayaçları — site tier'a özel.
//
// Otonom çekicinin başarı/başarısızlık oranını izler; eşik aşılırsa (varsayılan
// %50 hata, en az 20 örnek) `shouldAlert()` true döner. Çağıran uyarıyı yazar ve
// `reset()` ile pencereyi kapatır. Framework bilmez; saf sayaç + zaman (inject).

export interface PullHealthConfig {
  /** Uyarı için asgari örnek sayısı. */
  readonly minSamples?: number;
  /** Hata oranı eşiği (0..1). */
  readonly failureRateThreshold?: number;
  /** İki uyarı arası asgari süre (ms). */
  readonly alertCooldownMs?: number;
  readonly now?: () => number;
}

export interface PullHealthSnapshot {
  readonly total: number;
  readonly failed: number;
  readonly failureRate: number;
}

export class PullHealth {
  private readonly minSamples: number;
  private readonly failureRateThreshold: number;
  private readonly alertCooldownMs: number;
  private readonly now: () => number;
  private total = 0;
  private failed = 0;
  private lastAlertAt = Number.NEGATIVE_INFINITY;

  constructor(config: PullHealthConfig = {}) {
    this.minSamples = Math.max(1, config.minSamples ?? 20);
    this.failureRateThreshold = Math.min(1, Math.max(0, config.failureRateThreshold ?? 0.5));
    this.alertCooldownMs = Math.max(0, config.alertCooldownMs ?? 60_000);
    this.now = config.now ?? (() => Date.now());
  }

  /** Komut — bir çekim sonucunu kaydeder. */
  record(ok: boolean): void {
    this.total += 1;
    if (!ok) this.failed += 1;
  }

  /** Sorgu — pencere özeti. */
  snapshot(): PullHealthSnapshot {
    return {
      total: this.total,
      failed: this.failed,
      failureRate: this.total > 0 ? this.failed / this.total : 0,
    };
  }

  /** Sorgu — uyarı gerekli mi (asgari örnek + oran + cooldown). */
  shouldAlert(): boolean {
    if (this.total < this.minSamples) return false;
    if (this.failed / this.total < this.failureRateThreshold) return false;
    return this.now() - this.lastAlertAt >= this.alertCooldownMs;
  }

  /** Komut — pencereyi sıfırlar ve uyarı zamanını işaretler. */
  reset(): void {
    this.total = 0;
    this.failed = 0;
    this.lastAlertAt = this.now();
  }
}
