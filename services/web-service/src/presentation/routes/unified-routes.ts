import type { FastifyInstance } from "fastify";
import type { ITimeseriesDatabase } from "@gd-monorepo/core";
import type { MaterializedViewManager } from "@gd-monorepo/core";
import type { ISqlDatabase } from "@gd-monorepo/core";
import type { TelemetryData } from "@gd-monorepo/shared-types";
import { DeviceRegistry } from "../../infrastructure/persistence/device-registry";
import { loadDeviceConfig } from "../../infrastructure/config-loader";
import { fieldProjection, projectTelemetryRow } from "./row-projection";
import type { GetTelemetryHistoryUseCase } from "../../application/telemetry/get-telemetry-history-use-case";

/** Grup anahtarı tag adı — SQL interpolasyonu güvenliği (enjeksiyon sınırı). */
const TAG_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export async function unifiedRoutes(
  fastify: FastifyInstance,
  options: {
    registry: DeviceRegistry;
    timescale: ITimeseriesDatabase;
    mvManager: MaterializedViewManager;
    postgres: ISqlDatabase;
    /** Tarihsel sorgu use-case'i (CA-hızlandırmalı). */
    historyUseCase?: GetTelemetryHistoryUseCase;
  },
) {
  const { registry, timescale, mvManager, postgres } = options;

  /**
   * Eklemeli okuma ucu (SPEC UC-9/T-23, K9/K11): `external_series` serileri.
   * `source`/`series` whitelist + parametreli sorgu (SQL injection yok);
   * tablo/seri yoksa veya hata olursa boş döner (uydurma veri YOK).
   */
  fastify.get("/timeseries/external", async (request, reply) => {
    const { source, series, from, to, limit } = request.query as {
      source?: string;
      series?: string;
      from?: string;
      to?: string;
      limit?: string;
    };
    const token = (v?: string): string | undefined =>
      typeof v === "string" && /^[A-Za-z0-9_]{1,64}$/.test(v) ? v : undefined;
    const src = token(source);
    const ser = token(series);
    if (!src || !ser) {
      return reply.status(400).send({ error: "source ve series gerekli" });
    }
    const parsedLimit = Number(limit);
    const cap =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(2000, Math.floor(parsedLimit))
        : 500;
    const toDate = typeof to === "string" && !Number.isNaN(Date.parse(to)) ? new Date(to) : new Date();
    const fromDate =
      typeof from === "string" && !Number.isNaN(Date.parse(from))
        ? new Date(from)
        : new Date(toDate.getTime() - 7 * 24 * 3600 * 1000);
    try {
      const rows = await postgres.query<{
        timestamp: Date | string;
        value: number;
        unit: string;
      }>(
        `SELECT timestamp, value, unit
         FROM external_series
         WHERE source = $1 AND series = $2 AND timestamp >= $3 AND timestamp <= $4
         ORDER BY timestamp ASC
         LIMIT $5`,
        [src, ser, fromDate.toISOString(), toDate.toISOString(), cap],
      );
      return reply.send({
        source: src,
        series: ser,
        points: rows.map((r) => ({
          timestamp: new Date(r.timestamp).toISOString(),
          value: r.value,
          unit: r.unit,
        })),
      });
    } catch {
      return reply.send({ source: src, series: ser, points: [] });
    }
  });

  /**
   * Her (deviceId,name) için en yeni satır — `getLatestPerName` (pencere bazlı).
   * Hub relay telemetrisi bu ucu kullanır; `getLatestN` limit taramasından ucuzdur.
   */
  fastify.get("/telemetry/latest-per-name", async (request, reply) => {
    await registry.refresh();
    const { deviceIds, names, windowMs, fields } = request.query as {
      deviceIds?: string;
      names?: string;
      windowMs?: string;
      fields?: string;
    };
    const ids = deviceIds ? deviceIds.split(",") : [];
    const nameFilter = names ? names.split(",") : undefined;
    const projection = fieldProjection(fields);
    const parsedWindow = Number(windowMs);
    const targetWindowMs =
      Number.isFinite(parsedWindow) && parsedWindow > 0
        ? Math.min(parsedWindow, 24 * 3600 * 1000)
        : 5 * 60 * 1000;
    const targets = registry.online().filter(
      (d) => ids.length === 0 || ids.includes(d.id),
    );
    const results = await Promise.allSettled(
      targets.map((d) =>
        timescale.getLatestPerName(d.id, {
          windowMs: targetWindowMs,
          ...(nameFilter !== undefined ? { names: nameFilter } : {}),
        }),
      ),
    );
    const rows = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    return reply.send({
      telemetries:
        projection === undefined
          ? rows
          : rows.map((row) =>
              projectTelemetryRow(row as unknown as Record<string, unknown>, projection),
            ),
    });
  });

  /**
   * Tarihsel sorgu (Grafana benzeri) — `from`/`to` zorunlu, `points` opsiyonel.
   * Odak: tüm iş kuralı use-case'te, bucket/CA seçimi adaptörde; burada yalnız
   * parametre doğrulama + çağrı vardır.
   */
  fastify.get("/telemetry/history", async (request, reply) => {
    if (!options.historyUseCase) {
      return reply.status(503).send({ error: "history_unavailable" });
    }
    const query = request.query as {
      deviceIds?: string;
      names?: string;
      from?: string;
      to?: string;
      points?: string;
    };
    if (!query.from || !query.to) {
      return reply.status(400).send({ error: "from ve to parametreleri gerekli" });
    }
    const from = new Date(query.from);
    const to = new Date(query.to);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
      return reply.status(400).send({ error: "geçersiz zaman aralığı" });
    }
    const parsedPoints = query.points !== undefined ? Number.parseInt(query.points, 10) : 240;
    const points =
      Number.isFinite(parsedPoints) && parsedPoints > 0
        ? Math.min(5000, Math.max(1, parsedPoints))
        : 240;
    const deviceIds = query.deviceIds
      ? query.deviceIds.split(",").map((id) => id.trim()).filter(Boolean)
      : undefined;
    const names = query.names
      ? query.names.split(",").map((name) => name.trim()).filter(Boolean)
      : undefined;
    const telemetries = await options.historyUseCase.execute({
      ...(deviceIds !== undefined && deviceIds.length > 0 ? { deviceIds } : {}),
      ...(names !== undefined && names.length > 0 ? { names } : {}),
      from,
      to,
      points,
    });
    return reply.send({ telemetries });
  });

  fastify.get("/telemetry/latest", async (request, reply) => {
    await registry.refresh();

    const { deviceIds, names, limit } = request.query as { deviceIds?: string; names?: string; limit?: string };
    const ids = deviceIds ? deviceIds.split(",") : [];
    const nameFilter = names ? names.split(",") : undefined;

    const targetDevices = registry.online().filter(
      (d) => ids.length === 0 || ids.includes(d.id),
    );

    const parsedLimit = Number(limit);
    // Yüksek telemetrili cihazlar (BSC ~450, PCS ~300 satır/poll) için pencere
    // yeterince geniş olmalı; yavaş değişen sinyaller (connector 5 sn) düşmesin.
    const LATEST_TELEMETRY_LIMIT =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(20000, Math.floor(parsedLimit))
        : 20000;
    const results = await Promise.allSettled(
      targetDevices.map(async (d) => {
        // Yeni N satır hızlı sinyalleri taşır; yavaş/sessiz sinyaller (kendini
        // tekrar etmeyen ölçümler, ör. `BSC SOH`) N satırın dışında kalabilir.
        // `latest-per-name` ile isim başına en yeni satırı ekle (isim başına en
        // yeni timestamp kazanır) — sessiz sinyal de latest'ta döner.
        const [recent, perName] = await Promise.all([
          timescale.getLatestN(d.id, LATEST_TELEMETRY_LIMIT, nameFilter),
          timescale.getLatestPerName(d.id, { names: nameFilter, windowMs: 5 * 60_000 }),
        ]);
        // Davranış korunur: yeni N satır aynen döner; yalnız bu pencerede HİÇ
        // görünmeyen (sessiz) sinyaller isim başına en yeni satırla eklenir.
        const present = new Set(recent.map((row) => row.name));
        const missing = perName.filter((row) => !present.has(row.name));
        return [...recent, ...missing];
      }),
    );
    const allTelemetries = results.flatMap((r) =>
      r.status === "fulfilled" ? r.value : [],
    );
    const failedCount = results.filter((r) => r.status === "rejected").length;
    if (failedCount > 0) {
      console.warn(
        `[UnifiedRoutes] telemetry/latest: ${failedCount}/${results.length} cihaz sorgusu basarisiz`,
      );
    }

    return reply.send({ telemetries: allTelemetries });
  });

  fastify.get("/telemetry/downsampled", async (request, reply) => {
    await registry.refresh();

    const {
      deviceIds,
      from,
      to,
      points,
      names,
      rack_id,
      tag,
    } = request.query as {
      deviceIds?: string;
      from?: string;
      to?: string;
      points?: string;
      names?: string;
      rack_id?: string;
      tag?: string;
    };

    if (!from || !to) {
      return reply
        .status(400)
        .send({ error: "from ve to parametreleri gerekli" });
    }
    if (tag !== undefined && !TAG_KEY_RE.test(tag)) {
      return reply.status(400).send({ error: "geçersiz tag anahtarı" });
    }

    const ids = deviceIds ? deviceIds.split(",") : [];
    const nameFilter = names ? names.split(",") : undefined;
    const targetPoints = points ? parseInt(points) : 120;

    const targetDevices2 = registry.online().filter(
      (d) => ids.length === 0 || ids.includes(d.id),
    );

    const tagFilter = rack_id ? { rack_id } : undefined;
    const results = await Promise.allSettled(
      targetDevices2.map((d) =>
        timescale.getDownsampledData({
          deviceId: d.id,
          names: nameFilter,
          from: new Date(from),
          to: new Date(to),
          points: targetPoints,
          tags: tagFilter,
          ...(tag !== undefined ? { tag } : {}),
        }),
      ),
    );
    const allTelemetries = results.flatMap((r) =>
      r.status === "fulfilled" ? r.value : [],
    );
    const failedCount = results.filter((r) => r.status === "rejected").length;
    if (failedCount > 0) {
      console.warn(
        `[UnifiedRoutes] telemetry/downsampled: ${failedCount}/${results.length} cihaz sorgusu basarisiz`,
      );
    }

    return reply.send({ telemetries: allTelemetries });
  });

  fastify.get("/telemetry/:deviceId", async (request, reply) => {
    const { deviceId } = request.params as { deviceId: string };
    const {
      from,
      to,
      interval,
      registers,
    } = request.query as {
      from?: string;
      to?: string;
      interval?: string;
      registers?: string;
    };

    const fromDate = from ? new Date(from) : new Date(Date.now() - 3600000);
    const toDate = to ? new Date(to) : new Date();

    const timeRange = { from: fromDate, to: toDate };

    const tableName = `device_${deviceId.replace(/[^a-zA-Z0-9_]/g, "_")}`;
    await mvManager.ensureMaterializedViews(tableName);

    let selectedView: string;
    if (interval && interval !== "auto") {
      selectedView = `${tableName}_${interval}`;
    } else {
      selectedView = mvManager.selectView(tableName, timeRange);
    }

    const isRawView = selectedView === tableName;

    let sql: string;
    const params: unknown[] = [fromDate.toISOString(), toDate.toISOString()];

    if (isRawView) {
      sql = `
        SELECT name, value, unit, description, timestamp, tags
        FROM ${selectedView}
        WHERE timestamp BETWEEN $1 AND $2
      `;
    } else {
      sql = `
        SELECT
          bucket AS timestamp,
          name,
          avg_value AS value,
          min_value,
          max_value,
          last_value,
          sample_count
        FROM ${selectedView}
        WHERE bucket BETWEEN $1 AND $2
      `;
    }

    if (registers) {
      const registerList = registers.split(",");
      const placeholders = registerList
        .map((_, i) => `$${i + 3}`)
        .join(", ");
      sql += ` AND name IN (${placeholders})`;
      params.push(...registerList);
    }

    sql += ` ORDER BY ${isRawView ? "timestamp" : "bucket"} ASC`;

    const result = await timescale.executeRaw(sql, params) as any;
    const data = result?.rows ?? [];

    const viewInterval = isRawView
      ? "raw"
      : selectedView.replace(`${tableName}_`, "");

    return reply.send({
      deviceId,
      interval: viewInterval,
      dataPointCount: data.length,
      data,
    });
  });

  fastify.get("/devices/:deviceId/telemetry-config", async (request, reply) => {
    const { deviceId } = request.params as { deviceId: string };
    const configDir =
      process.env.DEVICE_CONFIG_DIR ?? "../../deployment/v1/dev/container/device-configs";

    const config = loadDeviceConfig(configDir, deviceId);
    if (!config) {
      return reply.status(404).send({ error: `${deviceId} icin konfigurasyon bulunamadi` });
    }

    return reply.send({
      deviceId: config.deviceId,
      name: config.name,
      manufacturer: config.manufacturer,
      model: config.model,
      protocol: config.protocol,
      connection: config.connection,
      telemetry: config.telemetry,
      commands: config.commands ? Object.keys(config.commands) : [],
    });
  });

  fastify.get("/timeseries/hypertables", async (_request, reply) => {
    const result = await timescale.executeRaw(`
      SELECT
        hypertable_name,
        hypertable_schema,
        num_chunks,
        compression_enabled,
        total_size
      FROM timescaledb_information.hypertables
      ORDER BY hypertable_name
    `) as any;

    return reply.send({ hypertables: result?.rows ?? [] });
  });

  fastify.get("/timeseries/hypertables/:name", async (request, reply) => {
    const { name } = request.params as { name: string };

    // Retention ile uyumlu zaman filtresi — tüm chunk'ları taramayı önler.
    // TIMESCALE_RETENTION_AFTER env değişkeni yoksa varsayılan 90 gün kullanılır.
    const retentionDays = process.env.TIMESCALE_RETENTION_AFTER
      ? parseInt(process.env.TIMESCALE_RETENTION_AFTER) || 90
      : 90;

    const safeName = name.replace(/[^a-zA-Z0-9_]/g, "_");

    const [columnsResult, statsResult] = await Promise.allSettled([
      timescale.executeRaw(`
        SELECT DISTINCT name, COUNT(*) as data_points
        FROM ${safeName}
        WHERE timestamp >= NOW() - INTERVAL '${retentionDays} days'
        GROUP BY name
        ORDER BY name
      `) as any,
      timescale.executeRaw(`
        SELECT
          MIN(timestamp) as first_data,
          MAX(timestamp) as last_data,
          COUNT(*) as total_points
        FROM ${safeName}
        WHERE timestamp >= NOW() - INTERVAL '${retentionDays} days'
      `) as any,
    ]);

    const columns = columnsResult.status === "fulfilled" ? (columnsResult.value as any) : undefined;
    const stats = statsResult.status === "fulfilled" ? (statsResult.value as any) : undefined;

    return reply.send({
      hypertable: name,
      telemetryNames: columns?.rows ?? [],
      stats: stats?.rows?.[0] ?? {},
    });
  });

  fastify.get("/timeseries/materialized-views", async (_request, reply) => {
    const views = await mvManager.existingViews();
    return reply.send({ materializedViews: views });
  });

  fastify.post("/timeseries/materialized-views", async (request, reply) => {
    const { hypertable } = request.body as {
      hypertable: string;
      intervals?: string[];
    };

    if (!hypertable) {
      return reply
        .status(400)
        .send({ error: "hypertable parametresi gerekli" });
    }

    await mvManager.ensureMaterializedViews(hypertable);

    return reply.send({
      success: true,
      hypertable,
      message: "Materialized view'ler olusturuldu",
    });
  });

  await postgres.execute(`
    CREATE TABLE IF NOT EXISTS projects (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(255) NOT NULL,
      nodes JSONB DEFAULT '[]',
      edges JSONB DEFAULT '[]',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);

  fastify.get("/projects", async (_request, reply) => {
    const projects = await postgres.query(
      `SELECT id, name, nodes, edges, created_at, updated_at FROM projects ORDER BY updated_at DESC`
    );
    return reply.send({ projects });
  });

  fastify.get("/projects/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const rows = await postgres.query<{ id: string; name: string; nodes: unknown; edges: unknown }>(
      `SELECT id, name, nodes, edges, created_at, updated_at FROM projects WHERE id = $1`,
      [id]
    );
    if (rows.length === 0) {
      return reply.status(404).send({ error: "Proje bulunamadi" });
    }
    return reply.send(rows[0]);
  });

  fastify.post("/projects", async (request, reply) => {
    const { name, nodes, edges } = request.body as {
      name: string;
      nodes: unknown;
      edges: unknown;
    };
    const rows = await postgres.query<{ id: string }>(
      `INSERT INTO projects (name, nodes, edges) VALUES ($1, $2, $3) RETURNING id`,
      [name, JSON.stringify(nodes), JSON.stringify(edges)]
    );
    return reply.status(201).send({ id: rows[0]?.id });
  });

  fastify.put("/projects/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { name, nodes, edges } = request.body as {
      name: string;
      nodes: unknown;
      edges: unknown;
    };
    await postgres.execute(
      `UPDATE projects SET name = $1, nodes = $2, edges = $3, updated_at = NOW() WHERE id = $4`,
      [name, JSON.stringify(nodes), JSON.stringify(edges), id]
    );
    return reply.send({ id });
  });

  fastify.delete("/projects/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    await postgres.execute(`DELETE FROM projects WHERE id = $1`, [id]);
    return reply.send({ success: true });
  });
}
