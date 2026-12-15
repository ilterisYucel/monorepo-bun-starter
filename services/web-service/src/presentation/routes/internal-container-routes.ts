import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { TelemetryData } from "@gd-monorepo/shared-types";
import type { ISqlDatabase } from "@gd-monorepo/core";

/** Container görünümü — HubContainerView'in ihtiyaç duyulan yüzeyi. */
export interface ContainerTelemetryView {
  containerIds(): string[];
  latestQuery(containerId: string): Promise<TelemetryData[]>;
}

export interface InternalContainerRoutesDeps {
  containers?: ContainerTelemetryView;
  internalToken?: string;
  /** `external_series` okuma (EPİAŞ PTF/SMF) — site management-service kanalı. */
  postgres?: ISqlDatabase;
}

function tokenMatches(provided: string | undefined, expected: string | undefined): boolean {
  if (expected === undefined || expected.length === 0) return false; // fail-closed
  if (provided === undefined) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * İç telemetri köprüsü — `GET /api/internal/containers/telemetry`.
 *
 * Site management-service'in çevrimde çektiği uç: HubContainerView cache'inden
 * (TTL) container başına son satırları döner. Kimlik: `x-internal-token`
 * (fail-closed — token tanımsızsa 403). RBAC public önekinde; route kendi
 * kimlik doğrulamasını yapar.
 */
export async function internalContainerRoutes(
  fastify: FastifyInstance,
  deps: InternalContainerRoutesDeps,
): Promise<void> {
  // EPİAŞ market serisi — site management-service arbitraj motoru okur.
  // Whitelist: (source=epias, series ∈ ptf|gip_wap|smf); parametreli sorgu.
  fastify.get("/market/series", async (request, reply) => {
    const header = request.headers["x-internal-token"];
    const provided = Array.isArray(header) ? header[0] : header;
    if (!tokenMatches(provided, deps.internalToken)) {
      return reply.status(403).send({ error: "internal_token_required" });
    }
    const { series, from, to } = request.query as { series?: string; from?: string; to?: string };
    const ser = typeof series === "string" && ["ptf", "gip_wap", "smf"].includes(series) ? series : undefined;
    if (ser === undefined) return reply.status(400).send({ error: "series gerekli (ptf|gip_wap|smf)" });
    if (deps.postgres === undefined) return reply.send({ series: ser, points: [] });
    const toDate = typeof to === "string" && !Number.isNaN(Date.parse(to)) ? new Date(to) : new Date();
    const fromDate =
      typeof from === "string" && !Number.isNaN(Date.parse(from))
        ? new Date(from)
        : new Date(toDate.getTime() - 36 * 3600 * 1000);
    try {
      const rows = await deps.postgres.query<{ timestamp: Date | string; value: number }>(
        `SELECT timestamp, value FROM external_series
         WHERE source = 'epias' AND series = $1 AND timestamp >= $2 AND timestamp <= $3
         ORDER BY timestamp ASC LIMIT 500`,
        [ser, fromDate.toISOString(), toDate.toISOString()],
      );
      return reply.send({
        series: ser,
        points: rows.map((r) => ({
          timestamp: new Date(r.timestamp).toISOString(),
          value: r.value,
        })),
      });
    } catch {
      return reply.send({ series: ser, points: [] });
    }
  });

  fastify.get("/containers/telemetry", async (request, reply) => {
    const header = request.headers["x-internal-token"];
    const provided = Array.isArray(header) ? header[0] : header;
    if (!tokenMatches(provided, deps.internalToken)) {
      return reply.status(403).send({ error: "internal_token_required" });
    }
    if (deps.containers === undefined) {
      return reply.send({ containers: {} });
    }
    const ids = deps.containers.containerIds();
    const settled = await Promise.allSettled(
      ids.map(async (id) => [id, await deps.containers!.latestQuery(id)] as const),
    );
    const containers: Record<string, TelemetryData[]> = {};
    for (const result of settled) {
      if (result.status === "fulfilled") containers[result.value[0]] = result.value[1];
    }
    return reply.send({ containers });
  });
}
