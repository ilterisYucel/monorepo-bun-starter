import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { TelemetryData } from "@gd-monorepo/shared-types";

/** Container görünümü — HubContainerView'in ihtiyaç duyulan yüzeyi. */
export interface ContainerTelemetryView {
  containerIds(): string[];
  latestQuery(containerId: string): Promise<TelemetryData[]>;
}

export interface InternalContainerRoutesDeps {
  containers?: ContainerTelemetryView;
  internalToken?: string;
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
