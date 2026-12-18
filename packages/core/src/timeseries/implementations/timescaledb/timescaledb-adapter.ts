// packages/core/src/timeseries/TimescaleDBAdapter.ts

import { Pool } from "pg";
import type { TelemetryData } from "@gd-monorepo/shared-types";
import type {
  ITimeseriesDatabase,
  TimeSeriesQuery,
  AggregateQuery,
  DownsampleOptions,
  HistoryOptions,
  HistoryPoint,
} from "../../interface";
import { selectHistoryInterval } from "./materialized-view-manager";
import type { TimescaleDBConfig } from "./timescaledb-config";

import type { PoolClient } from "pg";

export { type TimescaleDBConfig } from "./timescaledb-config";

const ALLOWED_AGGREGATE_FNS = new Set(["AVG", "SUM", "MIN", "MAX", "COUNT", "FIRST", "LAST"]);

/** Serileri ayıran tag anahtarı için güvenli ad (SQL interpolasyonu — enjeksiyon yüzeyi). */
const TAG_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** Downsampled seri metadata'sı (name + group-tag değeri kimliği ile). */
interface SeriesMeta {
  name: string;
  tagValue: string | null;
  unit: string;
  tags: Record<string, string>;
}

export class TimescaleDBAdapter implements ITimeseriesDatabase {
  private readonly pool: Pool;
  private readonly config: TimescaleDBConfig;
  private readonly tableCache: Set<string> = new Set();
  private readonly tableLocks: Map<string, Promise<void>> = new Map();
  /** Seri meta önbelleği: `deviceId → (name\0tagValue → {unit, tags})`. */
  private readonly seriesCache: Map<string, Map<string, SeriesMeta>> = new Map();

  constructor(config: TimescaleDBConfig, pool?: Pool) {
    this.config = config;
    // Pool testler için enjekte edilebilir (Grafana datasource plugin'lerindeki
    // origin kuralı: bucket ızgarası sorgunun `from` zamanına hizalanır)
    const created = pool === undefined;
    this.pool =
      pool ??
      new Pool({
        host: config.host,
        port: config.port,
        user: config.user,
        password: config.password,
        database: config.database,
        ssl: config.ssl,
        max: config.maxConnections ?? 5,
        statement_timeout: config.statementTimeoutMs,
        idleTimeoutMillis: config.idleTimeoutMs,
        connectionTimeoutMillis: config.connectionTimeoutMs,
      });
    if (created) {
      // Boşta bekleyen bağlantı PG tarafından kesilirse (57P01 admin_shutdown,
      // DB restart) Pool 'error' olayı yayar; dinleyici yoksa süreç çöker.
      this.pool.on("error", (error: Error) => {
        console.error(
          "[TimescaleDB] Havuz baglanti hatasi:",
          error.message,
        );
      });
    }
  }

  private getTableName(deviceId: string): string {
    // deviceId'deki özel karakterleri temizle
    const safeDeviceId = deviceId.replace(/[^a-zA-Z0-9_]/g, "_");
    return `device_${safeDeviceId}`;
  }

  private async ensureTableExists(deviceId: string): Promise<void> {
    const tableName = this.getTableName(deviceId);

    if (this.tableCache.has(tableName)) return;

    // Concurrent worker'lar ayni cihaz icin DDL yarisina girmesin —
    // ilk cagiran calistirir, digerleri ayni promise'i bekler.
    const pending = this.tableLocks.get(tableName);
    if (pending) {
      await pending;
      return;
    }

    const task = (async () => {
      const chunkInterval = this.config.chunkInterval;
      const query = `
        CREATE TABLE IF NOT EXISTS ${tableName} (
          name VARCHAR(100) NOT NULL,
          value DOUBLE PRECISION NOT NULL,
          unit VARCHAR(50),
          description TEXT,
          quality INTEGER DEFAULT 1,
          tags JSONB,
          timestamp TIMESTAMPTZ NOT NULL
        );
        SELECT create_hypertable('${tableName}', 'timestamp', if_not_exists => TRUE, chunk_time_interval => INTERVAL '${chunkInterval}');
        CREATE INDEX IF NOT EXISTS idx_${tableName}_name ON ${tableName} (name, timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_${tableName}_timestamp ON ${tableName} (timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_${tableName}_tags ON ${tableName} USING GIN (tags jsonb_path_ops);
      `;

      await this.pool.query(query);
      await this.setupCompression(tableName);
      await this.runRetention(deviceId);
      this.tableCache.add(tableName);
    })();

    this.tableLocks.set(tableName, task);
    try {
      await task;
    } finally {
      this.tableLocks.delete(tableName);
    }
  }

  private async isCompressionEnabled(tableName: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1 FROM timescaledb_information.compression_settings WHERE hypertable_name = $1 LIMIT 1`,
      [tableName.toLowerCase()],
    );
    return (result.rows.length ?? 0) > 0;
  }

  private async setupCompression(tableName: string): Promise<void> {
    try {
      // Zaten sikistirilmis tabloya ALTER atmak hata uretir (her restart'ta uyari
      // olarak loglaniyordu) — once catalog'dan kontrol et.
      if (!(await this.isCompressionEnabled(tableName))) {
        // eslint-disable-next-line energy/require-parameterized-query -- tableName getTableName() ile üretilen identifier; değerler parametreli
        await this.pool.query(`
          ALTER TABLE ${tableName} SET (
            timescaledb.compress,
            timescaledb.compress_segmentby = 'name'
          );
        `);
      }
      const compressAfter = this.config.compressAfter;
      // eslint-disable-next-line energy/require-parameterized-query -- tableName identifier; compressAfter yapılandırma değeri
      await this.pool.query(`
        SELECT add_compression_policy('${tableName}', INTERVAL '${compressAfter}', if_not_exists => true);
      `);
    } catch (err) {
      console.warn(`[TimescaleDB] Sikistirma politikasi kurulamadi: ${tableName}: ${String(err)}`);
    }
  }

  async runRetention(deviceId: string, retainAfter?: string): Promise<void> {
    const tableName = this.getTableName(deviceId);
    const after = retainAfter || this.config.retentionAfter;
    if (!after) return;
    try {
      // eslint-disable-next-line energy/require-parameterized-query -- tableName identifier; after yapılandırma değeri
      await this.pool.query(`
        SELECT add_retention_policy('${tableName}', INTERVAL '${after}', if_not_exists => true);
      `);
      console.log(`[TimescaleDB] Retention: ${tableName} --> ${after}`);
    } catch {
      console.warn(`[TimescaleDB] Retention politikasi kurulamadi: ${tableName}`);
    }
  }

  async write(telemetries: TelemetryData | TelemetryData[]): Promise<void> {
    const items = Array.isArray(telemetries) ? telemetries : [telemetries];
    if (items.length === 0) return;

    // deviceId'ye göre grupla
    const groupedByDevice = new Map<string, TelemetryData[]>();
    for (const item of items) {
      if (!groupedByDevice.has(item.deviceId)) {
        groupedByDevice.set(item.deviceId, []);
      }
      groupedByDevice.get(item.deviceId)!.push(item);
    }

    // Tablo olusturma yazimdan ONCE (pool uzerinde) — client transaction'i
    // icinde DDL karismaz, concurrent cagrilar ayni promise'i bekler.
    const allDeviceIds = Array.from(groupedByDevice.keys());
    const ensureResults = await Promise.allSettled(
      allDeviceIds.map((deviceId) => this.ensureTableExists(deviceId)),
    );
    // Tablosu hazirlanamayan cihazin yazimini ATLA — tablo yokken INSERT
    // denemek job'u fail ettirip (retry/onFailure zincirine girip) kademeli
    // bozulmaya yol aciyordu. O cihazin batch'i duser; sonraki poll tabloyu
    // yeniden kurmayi dener (ensureTableExists cache'te degil).
    const deviceIds = allDeviceIds.filter((_, i) => ensureResults[i]!.status === "fulfilled");
    const failedCount = allDeviceIds.length - deviceIds.length;
    if (failedCount > 0) {
      console.warn(
        `[TimescaleDB] ${failedCount}/${allDeviceIds.length} cihazin tablo hazirligi basarisiz — o batch'ler atlandi`,
      );
    }
    if (deviceIds.length === 0) return;

    // Her device icin tek client + tek multi-row INSERT — ayni client uzerinde
    // paralel query YASAK (pg client'i tek query calistirabilir).
    const devicePromises = deviceIds.map(async (deviceId) => {
      const deviceTelemetries = groupedByDevice.get(deviceId) ?? [];
      const tableName = this.getTableName(deviceId);
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        await this.writeBatch(client, tableName, deviceTelemetries);
        await client.query("COMMIT");
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // ELEGANT-EXCEPTION: rollback hatasi ikincildir, asil hata firlatilir
        }
        throw error;
      } finally {
        client.release();
      }
    });

    const results = await Promise.allSettled(devicePromises);
    const failures = results.filter(
      (r): r is PromiseRejectedResult => r.status === "rejected",
    );
    // K10: commit hatası YUTULMAZ — reject eder (tek-device batch). Böylece
    // data-service `TransientError` fırlatır ve BullMQ retry/onFailed tetiklenir.
    if (failures.length > 0) {
      const first = failures[0]!.reason;
      throw first instanceof Error ? first : new Error(String(first));
    }
  }

  private async writeBatch(
    client: PoolClient,
    tableName: string,
    telemetries: TelemetryData[],
  ): Promise<void> {
    // Tek statement icin cok buyuk SQL uretmemek adina 200 satirlik dilimler
    const BATCH_SIZE = 200;
    for (let offset = 0; offset < telemetries.length; offset += BATCH_SIZE) {
      const chunk = telemetries.slice(offset, offset + BATCH_SIZE);
      const values = chunk
        .map((_, i) => {
          const base = i * 7;
          return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7})`;
        })
        .join(", ");
      const params = chunk.flatMap((telemetry) => [
        telemetry.name,
        typeof telemetry.value === "number" ? telemetry.value : 0,
        telemetry.unit,
        telemetry.description,
        telemetry.value !== undefined && telemetry.value !== null ? 1 : 0,
        JSON.stringify(telemetry.tags ?? {}),
        new Date(telemetry.timestamp),
      ]);

      // eslint-disable-next-line energy/require-parameterized-query -- tableName identifier; tüm değerler $n parametreli
      await client.query(
        `INSERT INTO ${tableName} (name, value, unit, description, quality, tags, timestamp)
         VALUES ${values}`,
        params,
      );
    }
  }

  async query(query: TimeSeriesQuery): Promise<TelemetryData[]> {
    if (!query.deviceId) {
      throw new Error("deviceId is required for query");
    }

    await this.ensureTableExists(query.deviceId);
    const tableName = this.getTableName(query.deviceId);

    let sql = `
    SELECT name, value, unit, description, timestamp, tags
    FROM ${tableName}
    WHERE timestamp BETWEEN $1 AND $2
  `;
    const params: unknown[] = [query.from, query.to];
    let paramIndex = 3;

    if (query.names && query.names.length > 0) {
      const placeholders = query.names
        .map((_, i) => `$${paramIndex + i}`)
        .join(", ");
      sql += ` AND name IN (${placeholders})`;
      params.push(...query.names);
      paramIndex += query.names.length;
    }

    if (query.tags) {
      for (const [key, value] of Object.entries(query.tags)) {
        sql += ` AND tags->>'${key}' = $${paramIndex}`;
        params.push(value);
        paramIndex++;
      }
    }

    if (query.order) {
      sql += ` ORDER BY timestamp ${query.order}`;
    }

    if (query.limit) {
      sql += ` LIMIT $${paramIndex}`;
      params.push(query.limit);
    }

    const result = await this.pool.query(sql, params);

    return result.rows.map((row) =>
      this.rowToTelemetryData(row, query.deviceId!),
    );
  }

  async aggregate(
    query: AggregateQuery,
  ): Promise<{ bucket: Date; value: number }[]> {
    if (!query.deviceId) {
      throw new Error("deviceId is required for aggregate");
    }

    await this.ensureTableExists(query.deviceId);
    const tableName = this.getTableName(query.deviceId);

    const aggregateFn = ALLOWED_AGGREGATE_FNS.has(query.aggregateFn) ? query.aggregateFn : "AVG";
    const interval = query.interval;

    let sql = `
      SELECT 
        time_bucket('${interval}', timestamp, $1) AS bucket,
        ${aggregateFn}(value) AS value
      FROM ${tableName}
      WHERE timestamp BETWEEN $1 AND $2
    `;
    const params: unknown[] = [query.from, query.to];
    let paramIndex = 3;

    if (query.names && query.names.length > 0) {
      const placeholders = query.names
        .map((_, i) => `$${paramIndex + i}`)
        .join(", ");
      sql += ` AND name IN (${placeholders})`;
      params.push(...query.names);
      paramIndex += query.names.length;
    }

    if (query.tags) {
      for (const [key, value] of Object.entries(query.tags)) {
        sql += ` AND tags->>'${key}' = $${paramIndex}`;
        params.push(value);
        paramIndex++;
      }
    }

    sql += ` GROUP BY bucket ORDER BY bucket ${query.order ?? "ASC"}`;

    const result = await this.pool.query(sql, params);
    return result.rows.map((row) => ({
      bucket: row.bucket,
      value: Number.parseFloat(row.value),
    }));
  }

  async getLatest(
    deviceId: string,
    name?: string,
    tags?: Record<string, string>,
  ): Promise<TelemetryData | null> {
    const results = await this.getLatestN(deviceId, 1, name ? [name] : undefined, tags);
    return results[0] ?? null;
  }

  async getLatestN(
    deviceId: string,
    limit: number,
    names?: string[],
    tags?: Record<string, string>,
  ): Promise<TelemetryData[]> {
    await this.ensureTableExists(deviceId);
    const tableName = this.getTableName(deviceId);

    let sql = `
    SELECT name, value, unit, description, timestamp, tags
    FROM ${tableName}
    WHERE 1=1
  `;
    const params: unknown[] = [];
    let paramIndex = 1;

    if (names && names.length > 0) {
      sql += ` AND name = ANY($${paramIndex})`;
      params.push(names);
      paramIndex++;
    }

    if (tags) {
      for (const [key, value] of Object.entries(tags)) {
        sql += ` AND tags->>'${key}' = $${paramIndex}`;
        params.push(value);
        paramIndex++;
      }
    }

    sql += ` ORDER BY timestamp DESC LIMIT $${paramIndex}`;
    params.push(limit);

    const result = await this.pool.query(sql, params);

    // 🔥 Tek bir dönüşüm fonksiyonu
    return result.rows.map((row) => this.rowToTelemetryData(row, deviceId));
  }

  /**
   * Her telemetri adı için en yeni satır (tek cihaz) — `latest` modu.
   * `DISTINCT ON (name)` + `ORDER BY name, timestamp DESC` → `(name, timestamp)`
   * indeksini kullanır; `windowMs` dışındaki adlar döner (bayat veri sızmaz).
   */
  async getLatestPerName(
    deviceId: string,
    options: { names?: string[]; windowMs?: number } = {},
  ): Promise<TelemetryData[]> {
    await this.ensureTableExists(deviceId);
    const tableName = this.getTableName(deviceId);
    const windowMs = options.windowMs ?? 30_000;
    const since = new Date(Date.now() - windowMs);

    const params: unknown[] = [since];
    let sql = `
    SELECT DISTINCT ON (name) name, value, unit, description, timestamp, tags
    FROM ${tableName}
    WHERE timestamp >= $1
  `;
    if (options.names && options.names.length > 0) {
      sql += ` AND name = ANY($2)`;
      params.push(options.names);
    }
    sql += ` ORDER BY name, timestamp DESC`;

    const result = await this.pool.query(sql, params);
    return result.rows.map((row) => this.rowToTelemetryData(row, deviceId));
  }

  async listDevices(): Promise<string[]> {    const result = await this.pool.query(`
      SELECT hypertable_name 
      FROM timescaledb_information.hypertables
      WHERE hypertable_name LIKE 'device_%'
      ORDER BY hypertable_name
    `);
    return result.rows.map((row) => row.hypertable_name.replace("device_", ""));
  }

  async deleteDevice(deviceId: string): Promise<void> {
    const tableName = this.getTableName(deviceId);
    // eslint-disable-next-line energy/require-parameterized-query -- tableName identifier (identifier parametrelenemez)
    await this.pool.query(`DROP TABLE IF EXISTS ${tableName}`);
    this.tableCache.delete(tableName);
    for (const key of [...this.seriesCache.keys()]) {
      if (key === deviceId || key.startsWith(`${deviceId}\u0000`)) {
        this.seriesCache.delete(key);
      }
    }
  }

  async executeRaw(sql: string, params?: unknown[]): Promise<unknown> {
    const result = await this.pool.query(sql, params);
    return result;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async health(): Promise<boolean> {
    try {
      await this.pool.query("SELECT 1");
      return true;
    } catch (error) {
      console.error("[TimescaleDB] Health check failed:", error);
      return false;
    }
  }

  private rowToTelemetryData(row: any, deviceId: string): TelemetryData {
    return {
      name: row.name,
      description: row.description ?? "",
      value: row.value,
      unit: row.unit ?? "",
      timestamp: row.timestamp.toISOString(),
      deviceId: deviceId,
      tags: row.tags ?? {},
    } as TelemetryData;
  }

  /**
   * Downsampled veri alır.
   * Zaman aralığını istenen nokta sayısına böler,
   * her dilimin ortalamasını hesaplar.
   *
   * @param options - Downsample seçenekleri
   * @param options.from - Başlangıç zamanı (ISO string veya Date)
   * @param options.to - Bitiş zamanı (ISO string veya Date)
   * @param options.points - İstenen nokta sayısı (varsayılan: 120)
   * @param options.deviceId - Cihaz ID'si (tablo adı olarak kullanılır)
   * @param options.names - Filtrelenecek telemetry isimleri (opsiyonel)
   * @param options.tags - Filtrelenecek tag'ler (opsiyonel)
   * @returns Promise<TelemetryData[]> - Downsampled telemetry verileri
   *
   * @example
   * // Son 1 saat, 120 nokta
   * const data = await adapter.getDownsampledData({
   *   from: new Date(Date.now() - 3600000),
   *   to: new Date(),
   *   points: 120,
   *   deviceId: 'xrack-simulator'
   * });
   *
   * @example
   * // Son 1 gün, sadece Voltage ve Current, 500 nokta
   * const data = await adapter.getDownsampledData({
   *   from: new Date(Date.now() - 86400000),
   *   to: new Date(),
   *   points: 500,
   *   deviceId: 'xrack-simulator',
   *   names: ['Voltage', 'Current']
   * });
   */
  async getDownsampledData(
    options: DownsampleOptions,
  ): Promise<TelemetryData[]> {
    const { from, to, points = 120, deviceId, names, tags } = options;
    // Jenerik grup anahtarı — cihaza özgü DEĞİL; geçersizse name-only'e düşülür.
    const tag =
      options.tag !== undefined && TAG_KEY_RE.test(options.tag)
        ? options.tag
        : undefined;
    const groupExpr = tag !== undefined ? `tags->>'${tag}'` : undefined;

    await this.ensureTableExists(deviceId);

    const totalSeconds = (to.getTime() - from.getTime()) / 1000;
    const bucketSeconds = Math.max(1, Math.floor(totalSeconds / points));
    const bucketInterval = this.getBucketInterval(bucketSeconds);

    console.log(
      `[TimescaleDB] Downsampling: total=${totalSeconds}s, target=${points}pts, bucket=${bucketInterval}, tag=${tag ?? "-"}`,
    );

    const meta = await this.getOrFetchSeriesMeta(deviceId, from, to, tag);

    let selectedNames = names;
    if (!selectedNames || selectedNames.length === 0) {
      selectedNames = [...new Set([...meta.values()].map((m) => m.name))];
    }
    if (selectedNames.length === 0) {
      console.warn("[TimescaleDB] No telemetry names found");
      return [];
    }

    // Uzun-format: her (bucket, name[, tag]) tek satır. `GROUP BY tags` (JSONB
    // kombinasyon patlaması) yerine yalnız anahtar çıkarımı.
    const whereConditions = [
      `timestamp >= '${from.toISOString()}'`,
      `timestamp <= '${to.toISOString()}'`,
    ];
    const params: unknown[] = [];
    let paramIndex = 1;

    whereConditions.push(`name = ANY($${paramIndex})`);
    params.push(selectedNames);
    paramIndex++;

    if (tags) {
      for (const [key, value] of Object.entries(tags)) {
        whereConditions.push(`tags->>'${key}' = $${paramIndex}`);
        params.push(value);
        paramIndex++;
      }
    }

    const tableName = this.getTableName(deviceId);
    const locfCarryMs = this.config.locfCarryMs ?? 0;
    const gapfill = locfCarryMs > 0;
    const isoFrom = `'${from.toISOString()}'::timestamptz`;

    // K7: gapfill yalnız locfCarryMs>0 iken; taşıma sınırı JS'te uygulanır (seri-bazlı).
    const bucketExpr = gapfill
      ? `time_bucket_gapfill('${bucketInterval}', timestamp, ${isoFrom}, '${to.toISOString()}'::timestamptz)`
      : `time_bucket('${bucketInterval}', timestamp, ${isoFrom})`;
    const aggExpr = gapfill ? `locf(AVG(value)) AS avg, COUNT(value) AS n` : `AVG(value) AS avg`;
    const tagSelect = groupExpr ? `,\n      ${groupExpr} AS tag_value` : "";
    const tagGroupBy = groupExpr ? `, ${groupExpr}` : "";

    const query = `
    SELECT
      ${bucketExpr} AS bucket,
      name${tagSelect},
      ${aggExpr}
    FROM ${tableName}
    WHERE ${whereConditions.join(" AND ")}
    GROUP BY bucket, name${tagGroupBy}
    ORDER BY bucket ASC
  `;

    const result = params.length > 0
      ? await this.pool.query(query, params)
      : await this.pool.query(query);

    if (result.rows.length === 0) {
      console.log("[TimescaleDB] No data found in time range");
      return [];
    }

    const telemetries: TelemetryData[] = [];
    const lastRealBySeries = new Map<string, number>();

    for (const row of result.rows) {
      const seriesKey = tag !== undefined
        ? `${row.name}\u0000${row.tag_value ?? ""}`
        : row.name;
      const bucketMs = new Date(row.bucket as string).getTime();

      if (gapfill) {
        const n = Number(row.n ?? 0);
        if (n > 0) {
          lastRealBySeries.set(seriesKey, bucketMs);
        } else {
          const lastReal = lastRealBySeries.get(seriesKey);
          // Taşıma sınırı dışı (gerçek gözlemden çok uzak) → doldurulmaz.
          if (lastReal === undefined || bucketMs - lastReal > locfCarryMs) continue;
        }
      }

      const avgValue = row.avg;
      if (avgValue === null || avgValue === undefined) continue;

      const series = meta.get(seriesKey);

      telemetries.push({
        name: row.name,
        description: `Downsampled (${bucketInterval} buckets) - ${row.name}`,
        value: Number.parseFloat(Number.parseFloat(avgValue).toFixed(4)),
        unit: series?.unit ?? "",
        timestamp: row.bucket,
        deviceId,
        tags: series?.tags ?? {},
      });
    }

    console.log(
      `[TimescaleDB] Downsampled: ${result.rows.length} satır → ${telemetries.length} telemetri`,
    );

    return telemetries;
  }

  /**
   * Tarihsel sorgu — hedef bucket'a en yakın CA seviyesini kullanır; kısa
   * pencereler (veya CA yoksa) ham tabloda `time_bucket` yapar. Tek SQL
   * noktası burasıdır (presentation/use-case SQL bilmez).
   */
  async history(options: HistoryOptions): Promise<HistoryPoint[]> {
    const { deviceId, from, to, points = 240, names } = options;
    await this.ensureTableExists(deviceId);
    const tableName = this.getTableName(deviceId);
    const totalSeconds = Math.max(1, (to.getTime() - from.getTime()) / 1000);
    const targetBucket = Math.max(1, Math.floor(totalSeconds / Math.max(1, points)));
    const interval = selectHistoryInterval(targetBucket);
    const bucketInterval = this.getBucketInterval(targetBucket);

    const meta = await this.getOrFetchSeriesMeta(deviceId, from, to);
    const selectedNames =
      names && names.length > 0 ? names : [...new Set([...meta.values()].map((m) => m.name))];
    if (selectedNames.length === 0) return [];

    const params = [from, to, selectedNames];
    const rawSql = `
      SELECT
        time_bucket('${bucketInterval}', timestamp) AS bucket,
        name,
        AVG(value) AS avg_value,
        MIN(value) AS min_value,
        MAX(value) AS max_value,
        LAST(value, timestamp) AS last_value,
        COUNT(*) AS sample_count
      FROM ${tableName}
      WHERE timestamp >= $1 AND timestamp <= $2 AND name = ANY($3)
      GROUP BY 1, 2
      ORDER BY bucket ASC
    `;
    const caSql = interval
      ? `
      SELECT
        time_bucket('${bucketInterval}', bucket) AS bucket,
        name,
        AVG(avg_value) AS avg_value,
        MIN(min_value) AS min_value,
        MAX(max_value) AS max_value,
        LAST(last_value, bucket) AS last_value,
        SUM(sample_count) AS sample_count
      FROM ${tableName}_${interval.name}
      WHERE bucket >= $1 AND bucket <= $2 AND name = ANY($3)
      GROUP BY 1, 2
      ORDER BY bucket ASC
    `
      : undefined;

    let result: { rows: Record<string, unknown>[] };
    if (caSql !== undefined) {
      try {
        result = await this.pool.query(caSql, params);
      } catch (err) {
        console.warn(
          `[TimescaleDB] history CA sorgusu basarisiz (${tableName}_${interval?.name}), ham tabloya dusuluyor:`,
          err instanceof Error ? err.message : String(err),
        );
        result = await this.pool.query(rawSql, params);
      }
    } else {
      result = await this.pool.query(rawSql, params);
    }

    const round = (v: unknown): number | undefined => {
      const n = typeof v === "string" || typeof v === "number" ? Number(v) : Number.NaN;
      return Number.isFinite(n) ? Number.parseFloat(n.toFixed(4)) : undefined;
    };

    const pointsOut: HistoryPoint[] = [];
    for (const row of result.rows) {
      const name = String(row.name);
      const avg = round(row.avg_value);
      if (avg === undefined) continue;
      const series = meta.get(name);
      pointsOut.push({
        deviceId,
        name,
        timestamp: new Date(String(row.bucket)).toISOString(),
        value: avg,
        min: round(row.min_value),
        max: round(row.max_value),
        last: round(row.last_value),
        count: round(row.sample_count),
        unit: series?.unit ?? "",
        tags: series?.tags ?? {},
      });
    }
    return pointsOut;
  }

  /**
   * Zaman aralığını TimescaleDB'in anlayacağı interval string'ine çevirir
   *
   * @param seconds - Saniye cinsinden zaman aralığı
   * @returns string - TimescaleDB interval string'i
   *
   * @example
   * getBucketInterval(30)    // returns "30 seconds"
   * getBucketInterval(120)   // returns "2 minutes"
   * getBucketInterval(7200)  // returns "2 hours"
   * getBucketInterval(172800) // returns "2 days"
   */
  private getBucketInterval(seconds: number): string {
    if (seconds < 60) return `${seconds} seconds`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} minutes`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)} hours`;
    return `${Math.floor(seconds / 86400)} days`;
  }

  private async getOrFetchSeriesMeta(
    deviceId: string,
    from: Date,
    to: Date,
    tag?: string,
  ): Promise<Map<string, SeriesMeta>> {
    const cacheKey = `${deviceId}\u0000${tag ?? ""}`;
    const cached = this.seriesCache.get(cacheKey);
    if (cached) return cached;

    const tableName = this.getTableName(deviceId);
    const groupExpr = tag !== undefined ? `tags->>'${tag}'` : undefined;
    const select = groupExpr
      ? `name, ${groupExpr} AS tag_value, unit, tags`
      : `name, unit, tags`;
    const distinctOn = groupExpr ? `(name, ${groupExpr})` : `(name)`;

    const query = `
    SELECT DISTINCT ON ${distinctOn} ${select}
    FROM ${tableName}
    WHERE timestamp >= '${from.toISOString()}'
      AND timestamp <= '${to.toISOString()}'
  `;

    const result = await this.pool.query(query);
    const map = new Map<string, SeriesMeta>();

    for (const row of result.rows) {
      const tagValue: string | null = groupExpr !== undefined ? (row.tag_value ?? null) : null;
      const key = groupExpr !== undefined
        ? `${row.name}\u0000${tagValue ?? ""}`
        : row.name;
      map.set(key, {
        name: row.name,
        tagValue,
        unit: row.unit ?? "",
        tags: row.tags ?? {},
      });
    }

    this.seriesCache.set(cacheKey, map);
    return map;
  }
}
