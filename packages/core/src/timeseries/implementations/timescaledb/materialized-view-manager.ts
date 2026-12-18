import type { ITimeseriesDatabase } from "../../interface";

export interface MaterializedInterval {
  name: string;
  bucket: string;
  /** Bucket genişliği saniye (görünüm seçimi için). */
  bucketSeconds: number;
  startOffset: string;
  endOffset: string;
  scheduleInterval: string;
  compressAfter?: string;
  /**
   * Kaynak: `"raw"` (ham hypertable) veya alt seviye interval adı (ör. "1m").
   * Hiyerarşik CA: üst seviyeler alttaki continuous aggregate'ten beslenir
   * (policy job sayısını ve raw tarama yükünü düşürür).
   */
  source?: string;
}

export interface TimeRange {
  from: Date;
  to: Date;
}

export interface MvOptions {
  intervals?: MaterializedInterval[];
}

/**
 * Varsayılan CA kademesi — 1 yıllık geçmiş vaadini kapsar.
 * 1m tabandan; 15m/1h/1d/1w/1mo/1y hiyerarşik türetilir.
 * Raw retention (7g) üst seviyeleri etkilemez; bucket'lar ham silinmeden
 * materialize olur. Short (<1m) sorgular ham tablodan time_bucket ile yapılır.
 */
const DEFAULT_INTERVALS: MaterializedInterval[] = [
  {
    name: "1m",
    bucket: "1 minute",
    bucketSeconds: 60,
    source: "raw",
    // Policy penceresi en az 2 bucket kapsamalı (TS kısıtı).
    startOffset: "5 minutes",
    endOffset: "1 minute",
    scheduleInterval: "30 seconds",
    compressAfter: "7 days",
  },
  {
    name: "15m",
    bucket: "15 minutes",
    bucketSeconds: 900,
    source: "1m",
    startOffset: "1 hour",
    endOffset: "5 minutes",
    scheduleInterval: "5 minutes",
    compressAfter: "30 days",
  },
  {
    name: "1h",
    bucket: "1 hour",
    bucketSeconds: 3600,
    source: "1m",
    startOffset: "6 hours",
    endOffset: "1 hour",
    scheduleInterval: "15 minutes",
    compressAfter: "90 days",
  },
  {
    name: "1d",
    bucket: "1 day",
    bucketSeconds: 86400,
    source: "1h",
    startOffset: "7 days",
    endOffset: "1 day",
    scheduleInterval: "1 hour",
    compressAfter: "365 days",
  },
  {
    name: "1w",
    bucket: "1 week",
    bucketSeconds: 604800,
    source: "1h",
    startOffset: "4 weeks",
    endOffset: "1 week",
    scheduleInterval: "1 day",
  },
  {
    name: "1mo",
    bucket: "1 month",
    bucketSeconds: 2592000,
    source: "1d",
    startOffset: "6 months",
    endOffset: "1 month",
    scheduleInterval: "1 day",
  },
  {
    name: "1y",
    bucket: "1 year",
    bucketSeconds: 31536000,
    source: "1d",
    startOffset: "4 years",
    endOffset: "1 year",
    scheduleInterval: "1 day",
  },
];

/** Sorgu — hedef bucket genişliği için en uygun CA seviyesi (yoksa ham tablo). */
export function selectHistoryInterval(
  targetBucketSeconds: number,
): MaterializedInterval | undefined {
  const target = Math.max(1, Math.floor(targetBucketSeconds));
  let best: MaterializedInterval | undefined;
  for (const interval of DEFAULT_INTERVALS) {
    if (interval.bucketSeconds <= target) {
      if (!best || interval.bucketSeconds > best.bucketSeconds) best = interval;
    }
  }
  return best;
}

export class MaterializedViewManager {
  private viewCache: Set<string> = new Set();

  constructor(
    private readonly db: ITimeseriesDatabase,
  ) {}

  async createMaterializedViews(
    hypertableName: string,
    options?: MvOptions,
  ): Promise<void> {
    const intervals = options?.intervals ?? DEFAULT_INTERVALS;
    // Hiyerarşik sıra: kaynak (source) önce oluşturulmalı.
    const ordered = [...intervals].sort(
      (a, b) =>
        (a.source === "raw" ? 0 : a.source === undefined ? 0 : 1) -
          (b.source === "raw" ? 0 : b.source === undefined ? 0 : 1) ||
        a.bucketSeconds - b.bucketSeconds,
    );
    for (const interval of ordered) {
      await this.createSingleMV(hypertableName, interval, intervals);
    }
  }

  private getViewName(
    hypertable: string,
    interval: MaterializedInterval,
  ): string {
    return `${hypertable}_${interval.name}`;
  }

  private viewNameForInterval(hypertable: string, name: string): string {
    const safeHypertable = hypertable.replace(/[^a-zA-Z0-9_]/g, "_");
    return `${safeHypertable}_${name}`;
  }

  private async createSingleMV(
    hypertable: string,
    interval: MaterializedInterval,
    allIntervals: MaterializedInterval[],
  ): Promise<void> {
    const safeName = hypertable.replace(/[^a-zA-Z0-9_]/g, "_");
    const viewName = this.getViewName(safeName, interval);

    if (this.viewCache.has(viewName)) return;

    const sourceName = interval.source ?? "raw";
    const isRaw = sourceName === "raw";
    const sourceTable = isRaw
      ? safeName
      : this.viewNameForInterval(safeName, sourceName);
    if (!isRaw && !allIntervals.some((candidate) => candidate.name === sourceName)) {
      throw new Error(
        `[MaterializedViewManager] bilinmeyen CA kaynagi: ${sourceName} (${viewName})`,
      );
    }

    // Hiyerarşik CA'da kaynak görünümün bucket kolonu zaman eksenidir;
    // Timescale sürekli agregasyon doğrulaması time_bucket'ı GROUP BY 1,2 ile
    // tanır (kolon adıyla GROUP BY reddedilir).
    const selectSql = isRaw
      ? `
      SELECT
        time_bucket('${interval.bucket}', timestamp) AS bucket,
        name,
        AVG(value) AS avg_value,
        MIN(value) AS min_value,
        MAX(value) AS max_value,
        LAST(value, timestamp) AS last_value,
        COUNT(*) AS sample_count,
        STDDEV(value) AS stddev_value
      FROM ${sourceTable}
      GROUP BY bucket, name
    `
      : `
      SELECT
        time_bucket('${interval.bucket}', bucket) AS bucket,
        name,
        AVG(avg_value) AS avg_value,
        MIN(min_value) AS min_value,
        MAX(max_value) AS max_value,
        LAST(last_value, bucket) AS last_value,
        SUM(sample_count) AS sample_count
      FROM ${sourceTable}
      GROUP BY 1, 2
    `;

    // WITH NO DATA: mevcut büyük tabloda yaratılışta tam tarama/refresh
    // yapmasın (health/startup bloklanmaz); policy + real-time aggregation
    // güncel kovaları doldurur.
    await this.db.executeRaw(`
      SET lock_timeout = '10s';
      CREATE MATERIALIZED VIEW IF NOT EXISTS ${viewName}
      WITH (timescaledb.continuous) AS
      ${selectSql}
      WITH NO DATA
    `);
    // Real-time aggregation: son (kapanmamış) bucket'lar alt seviyeden/raw'dan
    // anında birleşir — Grafana hissi için zorunlu (aksi halde policy
    // end_offset kadar gecikme olur). Mevcut görünümler için de idempotent.
    await this.db.executeRaw(`
      ALTER MATERIALIZED VIEW ${viewName} SET (timescaledb.materialized_only = false)
    `);

    await this.db.executeRaw(`
      SELECT add_continuous_aggregate_policy('${viewName}',
        start_offset => INTERVAL '${interval.startOffset}',
        end_offset => INTERVAL '${interval.endOffset}',
        schedule_interval => INTERVAL '${interval.scheduleInterval}',
        if_not_exists => TRUE
      )
    `);

    if (interval.compressAfter) {
      try {
        await this.db.executeRaw(`
          ALTER MATERIALIZED VIEW ${viewName} SET (timescaledb.compress = true)
        `);
        await this.db.executeRaw(`
          SELECT add_compression_policy('${viewName}',
            INTERVAL '${interval.compressAfter}',
            if_not_exists => TRUE
          )
        `);
      } catch (err) {
        // CA sıkıştırma kurulamazsa görünüm yine kullanılabilir kalır.
        console.warn(
          `[MaterializedViewManager] ${viewName} compression policy kurulamadi:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    this.viewCache.add(viewName);
    console.log(
      `[MaterializedViewManager] MV olusturuldu: ${viewName} (bucket: ${interval.bucket})`,
    );
  }

  selectView(
    hypertable: string,
    timeRange: TimeRange,
  ): string {
    const diffSeconds =
      (timeRange.to.getTime() - timeRange.from.getTime()) / 1000;

    if (diffSeconds <= 300) return hypertable;
    if (diffSeconds <= 3600) return hypertable;
    if (diffSeconds <= 86400) return `${hypertable}_1m`;
    if (diffSeconds <= 604800) return `${hypertable}_15m`;
    if (diffSeconds <= 2592000) return `${hypertable}_1h`;
    if (diffSeconds <= 7776000) return `${hypertable}_1d`;
    if (diffSeconds <= 31536000) return `${hypertable}_1w`;
    return `${hypertable}_1mo`;
  }

  async ensureMaterializedViews(hypertableName: string): Promise<void> {
    // Eski 5s CA kaldırıldı (kısa pencereler ham tablodan). Mevcut kurulumlarda
    // kalan görünüm/policy job'ı worker ve depolama tüketmesin — best-effort sil.
    try {
      await this.db.executeRaw(
        `DROP MATERIALIZED VIEW IF EXISTS ${hypertableName}_5s`,
      );
    } catch (err) {
      console.warn(
        `[MaterializedViewManager] eski ${hypertableName}_5s kaldirilamadi:`,
        err instanceof Error ? err.message : String(err),
      );
    }
    await this.createMaterializedViews(hypertableName);
  }

  async dropMaterializedViews(hypertableName: string): Promise<void> {
    const intervals = DEFAULT_INTERVALS;

    const results = await Promise.allSettled(
      intervals.map(async (interval) => {
        const viewName = this.getViewName(hypertableName, interval);
        await this.db.executeRaw(`DROP MATERIALIZED VIEW IF EXISTS ${viewName}`);
        this.viewCache.delete(viewName);
      }),
    );

    for (const r of results) {
      if (r.status === "rejected") {
        console.warn(
          `[MaterializedViewManager] MV silinirken hata: ${hypertableName}`,
          r.reason,
        );
      }
    }
    if (results.some((r) => r.status === "fulfilled")) {
      console.log(`[MaterializedViewManager] MV'ler silindi: ${hypertableName}`);
    }
  }

  async existingViews(): Promise<string[]> {
    const result = await this.db.executeRaw(`
      SELECT view_name
      FROM timescaledb_information.continuous_aggregates
      ORDER BY view_name
    `) as { rows: { view_name: string }[] };

    if (!result?.rows) return [];
    return result.rows.map((row) => row.view_name);
  }

  getDefaultIntervals(): MaterializedInterval[] {
    return [...DEFAULT_INTERVALS];
  }
}
