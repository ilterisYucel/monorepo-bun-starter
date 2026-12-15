// packages/platform/messaging/src/platform-message-queue.ts

import type { JobsOptions } from "bullmq";
import {
  BullMQAdapter,
  type BullMQQueue,
  type RedisConnection,
  type IMessageQueue,
  type QueueStatus,
  type WorkerOptions,
} from "@gd-monorepo/core";

import type { DeviceJob, JobType, JobResult } from "@gd-monorepo/shared-types";

/**
 * Job bazlı retry politikası (Faz 0 ek 3) — SİSTEM varsayılanları.
 * Generic adapter (core) retry politikası bilmez; bu değerler bu pakette
 * yaşar ve `PlatformMessageQueueConfig.retryOptions` ile override edilir.
 *
 * - READ_DEVICE: attempts 1 — poll = doğal retry; bayat örnek ve retry
 *   fırtınası önlenir.
 * - WRITE_TELEMETRY: attempts 1 — telemetri 1 sn'de eskir, sonraki poll taze
 *   veriyi getirir; retry gereksizdir ve `moveToDelayed` yolu (AWS'te
 *   missing-key sarmalı → worker yuva sızıntısı → yazım ölümü) yalnızca
 *   retry'larda tetiklenir. Başarısızlık tek seferde dead-letter'a düşer
 *   (removeOnFail 500, onFailed gerçek nedeni loglar).
 * - COMMAND_DEVICE: attempts 1 — bir komut retry'landığında `moveToDelayed`
 *   yoluna girer ve AWS'te missing-key sarmalı → manevra asılı kalır (field
 *   120 sn remote timeout → failed/rolled_back). Retry yerine hızlı fail:
 *   operasyon saniyeler içinde ROLLED BACK/FAILED olur, kullanıcı tekrar
 *   basar; kama oluşamaz.
 * - MANAGEMENT / WS_BROADCAST: 1-2 — türetilmiş işler.
 * - FETCH_EXTERNAL: 3 — dış toplayıcı.
 */
export const JOB_RETRY_OPTIONS: Record<JobType, JobsOptions> = {
  READ_DEVICE: {
    attempts: 1,
    removeOnComplete: 100,
    removeOnFail: 50,
  },
  WRITE_TELEMETRY: {
    attempts: 1,
    removeOnComplete: 100,
    removeOnFail: 500,
  },
  COMMAND_DEVICE: {
    attempts: 1,
    removeOnComplete: 100,
    removeOnFail: 50,
  },
  MANAGEMENT: {
    attempts: 1,
    removeOnComplete: 100,
    removeOnFail: 50,
  },
  WS_BROADCAST: {
    attempts: 2,
    removeOnComplete: 100,
    removeOnFail: 50,
  },
  FETCH_EXTERNAL: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1000 },
    removeOnComplete: 100,
    removeOnFail: 50,
  },
};

/** Varsayılan kuyruk adları — ürün config'i PlatformMessageQueueConfig ile override edebilir. */
export const QUEUE_NAMES: Record<JobType, string> = {
  READ_DEVICE: "queue_read_device",
  WRITE_TELEMETRY: "queue_write_telemetry",
  COMMAND_DEVICE: "queue_command_device",
  MANAGEMENT: "queue_management",
  WS_BROADCAST: "queue_ws_broadcast",
  FETCH_EXTERNAL: "queue_fetch_external",
};

/**
 * Bekleyen iş limitleri (backpressure) — KUYRUK-GUVENILIRLIK SPEC K2.
 * Yalnız liste dışı OLMAYAN tipler limitlenir; kontrol tipleri (COMMAND_DEVICE,
 * MANAGEMENT) ASLA düşürülmez. WRITE_TELEMETRY latest-wins: tüketici yavaşken
 * bekleyen iş birikmesin (her iş büyük gövde taşır → Redis OOM deadlock).
 */
export const QUEUE_PENDING_LIMITS: Partial<Record<JobType, number>> = {
  WRITE_TELEMETRY: 200,
};

/** Kuyruk olayı — backpressure (düşürülen iş) veya OOM (Redis yazamadı). */
export interface QueueEvent {
  readonly kind: "backpressure" | "oom";
  readonly type: JobType;
  readonly pending?: number;
  readonly limit?: number;
  readonly error?: string;
}

/** Bilinen JobType listesi — retry haritasının anahtarlarından türetilir (tek kaynak). */
const JOB_TYPES: ReadonlySet<JobType> = new Set(Object.keys(JOB_RETRY_OPTIONS) as JobType[]);

/**
 * PlatformMessageQueue dışarıdan verilebilir yapılandırması.
 * Sistem kuyruklarının adları ve retry politikaları ÜRÜN config'inden verilir.
 */
export interface PlatformMessageQueueConfig {
  /**
   * JobType başına kuyruk adı override'ları.
   * Verilmeyen tipler varsayılan adı (QUEUE_NAMES) kullanır.
   * Bilinmeyen anahtarlar yok sayılır.
   */
  queueNames?: Partial<Record<JobType, string>>;
  /**
   * JobType başına retry seçeneği override'ları.
   * Verilen tipin VARSAYILAN seçenekleri TAMAMEN değiştirilir
   * (kısmi birleştirme YAPILMAZ).
   */
  retryOptions?: Partial<Record<JobType, JobsOptions>>;
  /**
   * JobType başına bekleyen iş limiti override'ları (backpressure).
   * Verilen değer varsayılanı değiştirir; 0/negatif = o tip için kapalı.
   */
  pendingLimits?: Partial<Record<JobType, number>>;
  /** Kuyruk olayları (backpressure/OOM) — logger platform katmanına sızmaz (K4). */
  onQueueEvent?: (event: QueueEvent) => void;
  /** Aynı tip+olay için olay bildirimi cooldown'ı (ms); varsayılan 30 000. */
  notifyCooldownMs?: number;
  /** Test enjeksiyonu — zaman kaynağı. */
  now?: () => number;
}

/**
 * PlatformMessageQueue — IMessageQueue sözleşmesinin sistem implementasyonu.
 *
 * Katmanlar (bkz. docs/roadmap/mesajlasma-katmanlari.md):
 * - Generic `BullMQAdapter` (core) adlarla çalışır — JobType bilmez.
 * - JobType'ı bilen TEK yer burasıdır: kuyruk adları + retry politikaları
 *   varsayılanları burada yaşar; `PlatformMessageQueueConfig` ile override
 *   edilir.
 *
 * Sözleşme:
 * - Kuyruklar LAZY açılır (ilk kullanımda); aynı tip tek örnek önbelleklenir.
 * - executeAndWait: hata/timeout'ta throw ETMEZ — `{ success: false, reason }`.
 * - Repeatable jobId formatı: `${type}-${deviceId}-${name}`.
 * - queueStatus/queueStats: `name` = JobType; reddedilen sayaç 0 sayılır
 *   (allSettled — kademeli bozulma).
 * - health: redis ping + READ_DEVICE kuyruğu açıksa jobCounts denetimi.
 * - close: adapter üzerinden tüm kaynakları kapatır.
 */
export class PlatformMessageQueue implements IMessageQueue {
  private readonly adapter: BullMQAdapter;
  private readonly opened: Map<JobType, BullMQQueue> = new Map();
  private readonly queueNames: Record<JobType, string>;
  private readonly retryOptions: Record<JobType, JobsOptions>;
  private readonly pendingLimits: Partial<Record<JobType, number>>;
  private readonly onQueueEvent?: (event: QueueEvent) => void;
  private readonly notifyCooldownMs: number;
  private readonly now: () => number;
  private readonly lastNotifiedAt = new Map<string, number>();

  constructor(
    connection: RedisConnection,
    config: PlatformMessageQueueConfig = {},
  ) {
    this.adapter = new BullMQAdapter(connection);
    this.queueNames = this.resolveOverrides(QUEUE_NAMES, config.queueNames);
    this.retryOptions = this.resolveOverrides(
      JOB_RETRY_OPTIONS,
      config.retryOptions,
    );
    this.pendingLimits = {
      ...QUEUE_PENDING_LIMITS,
      ...(config.pendingLimits ?? {}),
    };
    this.onQueueEvent = config.onQueueEvent;
    this.notifyCooldownMs = Math.max(0, config.notifyCooldownMs ?? 30_000);
    this.now = config.now ?? (() => Date.now());
  }

  /**
   * Varsayılanların üzerine config override'larını uygular.
   * Yalnızca bilinen JobType anahtarları kabul edilir — bilinmeyen anahtar
   * (JS'ten gelen ürün config'i) sessizce yok sayılır.
   */
  private resolveOverrides<T>(
    defaults: Record<JobType, T>,
    overrides?: Partial<Record<JobType, T>>,
  ): Record<JobType, T> {
    const resolved = { ...defaults };
    for (const key of Object.keys(overrides ?? {}) as JobType[]) {
      if (JOB_TYPES.has(key) && overrides?.[key] !== undefined) {
        resolved[key] = overrides[key]!;
      }
    }
    return resolved;
  }

  /** Tip için kuyruk facade'ını döner — yoksa generic adapter üzerinden açar. */
  private async queueFor(type: JobType): Promise<BullMQQueue> {
    const existing = this.opened.get(type);
    if (existing) return existing;

    const queue = await this.adapter.openQueue(this.queueNames[type], {
      retryOptions: this.retryOptions[type],
    });
    this.opened.set(type, queue);
    return queue;
  }

  /**
   * Kuyruğa tek job ekler.
   *
   * Backpressure (KUYRUK-GUVENILIRLIK K2): tipin bekleyen-iş limiti tanımlıysa
   * (`QUEUE_PENDING_LIMITS` / config) `prioritized+waiting+delayed` sayılır;
   * limit aşıldıysa iş EKLENMEDEN düşürülür ve `backpressure` olayı bildirilir
   * (latest-wins telemetri; kontrol tipleri limit dışıdır). Redis OOM hatası
   * (`OOM command not allowed`) yutulur ve `oom` olayı bildirilir (K3).
   *
   * @param job - Eklenecek job (DeviceJob)
   * @param opts - Opsiyonel gecikme (ms) — delay ile gelecekte çalışır
   */
  async addJob(job: DeviceJob, opts?: { delay?: number }): Promise<void> {
    const queue = await this.queueFor(job.type);
    const limit = this.pendingLimits[job.type];
    if (limit !== undefined && limit > 0) {
      try {
        const counts = await queue.jobCounts();
        if (counts !== undefined) {
          const pending =
            (counts.prioritized ?? 0) +
            (counts.waiting ?? 0) +
            (counts.delayed ?? 0);
          if (pending >= limit) {
            this.notify({
              kind: "backpressure",
              type: job.type,
              pending,
              limit,
            });
            return;
          }
        }
      } catch {
        // sayım okunamazsa kademeli: eklemeyi dene
      }
    }
    try {
      await queue.add(job.type, job, {
        jobId: job.jobId,
        priority: job.priority ?? 10,
        ...(opts?.delay ? { delay: opts.delay } : undefined),
      });
    } catch (error) {
      if (isOomError(error)) {
        this.notify({
          kind: "oom",
          type: job.type,
          error: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      throw error;
    }
  }

  /** Olay bildirimi — tip+olay başına cooldown (K4). */
  private notify(event: QueueEvent): void {
    const callback = this.onQueueEvent;
    if (!callback) return;
    const key = `${event.kind}:${event.type}`;
    const now = this.now();
    const last = this.lastNotifiedAt.get(key);
    if (last !== undefined && now - last < this.notifyCooldownMs) return;
    this.lastNotifiedAt.set(key, now);
    try {
      callback(event);
    } catch {
      // callback hatası kuyruk akışını etkilemez
    }
  }

  /**
   * Job ekler ve tamamlanmasını bekler (senkron request-response).
   * Hata/timeout'ta throw ETMEZ — `{ success: false, reason }` döner.
   */
  async executeAndWait(
    jobData: DeviceJob,
    timeoutMs: number,
  ): Promise<JobResult> {
    const queue = await this.queueFor(jobData.type);
    const result = await queue.executeAndWait(
      jobData.type,
      jobData,
      timeoutMs,
      { jobId: jobData.jobId, priority: jobData.priority ?? 10 },
    );
    return result as JobResult;
  }

  /** Cron pattern ile tekrarlayan job ekler (jobId: `${type}-${deviceId}-${name}`). */
  async addRepeatableJob(
    name: string,
    job: DeviceJob,
    pattern: string,
  ): Promise<void> {
    const queue = await this.queueFor(job.type);
    await queue.addRepeatablePattern(name, job, pattern, {
      jobId: `${job.type}-${job.deviceId}-${name}`,
    });
  }

  /**
   * Milisaniye aralığıyla tekrarlayan job ekler.
   * startDate verilmezse BullMQ `Date.now() + everyMs`'i kullanır.
   */
  async addRepeatableJobEvery(
    name: string,
    job: DeviceJob,
    everyMs: number,
    startDate?: Date,
  ): Promise<void> {
    const queue = await this.queueFor(job.type);
    await queue.addRepeatable(name, job, everyMs, {
      jobId: `${job.type}-${job.deviceId}-${name}`,
      ...(startDate ? { startDate } : undefined),
    });
  }

  /** Tek tip için worker kaydeder. */
  async registerWorkerFor(
    type: JobType,
    processor: (job: DeviceJob) => Promise<unknown>,
    options?: WorkerOptions,
  ): Promise<void> {
    const queue = await this.queueFor(type);
    await queue.registerWorker(
      (data) => processor(data as DeviceJob),
      this.adaptWorkerOptions(options),
    );
  }

  /** TÜM bilinen tipler için aynı processor ile worker kaydeder. */
  async registerWorker(
    processor: (job: DeviceJob) => Promise<unknown>,
    options?: WorkerOptions,
  ): Promise<void> {
    // Tipimiz artık fonksiyon dizisi değil, çalışan işlerin (Promise) dizisi
    const promises: Promise<void>[] = [];

    for (const type of JOB_TYPES) {
      // Fonksiyonu yaratıp () ile anında tetikliyoruz
      const task = (async () => {
        const queue = await this.queueFor(type);
        await queue.registerWorker(
          (data) => processor(data as DeviceJob),
          this.adaptWorkerOptions(options),
        );
      })();

      promises.push(task);
    }

    // Set içindeki tüm tipler paralel olarak kaydedilir
    await Promise.allSettled(promises);
  }

  /** IMessageQueue WorkerOptions → jenerik QueueWorkerOptions uyarlaması. */
  private adaptWorkerOptions(options?: WorkerOptions) {
    if (!options) return undefined;
    return {
      concurrency: options.concurrency,
      ...(options.stalledInterval !== undefined
        ? { stalledInterval: options.stalledInterval }
        : undefined),
      ...(options.onCompleted
        ? {
            onCompleted: (data: unknown) =>
              options.onCompleted!(data as DeviceJob),
          }
        : undefined),
      ...(options.onFailed
        ? {
            onFailed: (data: unknown, error: Error) =>
              options.onFailed!(data as DeviceJob, error),
          }
        : undefined),
    };
  }

  /** Açılmış tüm kuyrukların sayaçlarını döner (name = JobType). */
  async queueStatus(): Promise<QueueStatus[]> {
    return Promise.all(
      [...this.opened.entries()].map(async ([type, queue]) => {
        const stats = await queue.stats();
        return { ...stats, name: type };
      }),
    );
  }

  /** Tek tipin sayaçlarını döner; kuyruk hiç açılmamışsa null. */
  async queueStats(type: JobType): Promise<QueueStatus | null> {
    const queue = this.opened.get(type);
    if (!queue) return null;
    const stats = await queue.stats();
    return { ...stats, name: type };
  }

  /**
   * Sağlık kontrolü: redis ping; READ_DEVICE kuyruğu açıksa job sayıları da
   * denetlenir. Hata durumunda throw ETMEZ — false döner.
   */
  async health(): Promise<boolean> {
    try {
      const redisHealth = await this.adapter.health();
      if (!redisHealth) return false;

      const queue = this.opened.get("READ_DEVICE");
      if (queue) {
        const counts = await queue.jobCounts();
        return counts !== undefined;
      }
      return true;
    } catch (error) {
      console.error("[PlatformMessageQueue] Health check failed:", error);
      return false;
    }
  }

  /** Tüm worker, QueueEvents ve Queue kaynaklarını kapatır. */
  async close(): Promise<void> {
    await this.adapter.close();
  }
}

/** Redis OOM hatası tanıma — `OOM command not allowed when used memory > 'maxmemory'`. */
function isOomError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.toLowerCase().includes("oom command not allowed");
}
