import type { FastifyInstance } from "fastify";
import { derivedKey } from "@gd-monorepo/management-runtime";
import { readFieldTopology } from "./topology-routes";

/** Test edilebilirlik için dar Redis yüzeyi. */
export interface DerivedRedisReader {
  get(key: string): Promise<string | null>;
}

export interface DerivedRoutesDeps {
  redis: { client(): DerivedRedisReader };
  /** Test enjeksiyonu — verilmezse `FIELD_TOPOLOGY_PATH` env'i. */
  topologyPath?: string;
}

/**
 * Türetilmiş değerler ucu (PMS entegrasyonu) — `GET /api/fields/:fieldId/derived`.
 * Extension'ların Redis'e yazdığı "son durum" nesnelerini (POI, availability,
 * readiness…) istasyon anahtarına göre döner. Topoloji yoksa 404 (kademeli).
 */
export async function derivedRoutes(
  fastify: FastifyInstance,
  deps: DerivedRoutesDeps,
): Promise<void> {
  fastify.get("/:fieldId/derived", async (request, reply) => {
    const user = (request as unknown as { user?: { role?: string } }).user;
    if (user === undefined) {
      return reply.status(401).send({ error: "Yetkilendirme gerekli" });
    }
    const { fieldId } = request.params as { fieldId: string };
    const topology = readFieldTopology(deps.topologyPath);
    if (topology === undefined) {
      return reply.status(404).send({ error: "Topoloji tanimli degil" });
    }
    const client = deps.redis.client();
    const stations: Record<string, unknown> = {};
    await Promise.all(
      topology.stations.map(async (station) => {
        const raw = await client.get(derivedKey(fieldId, station.key));
        if (raw === null || raw === undefined) return;
        try {
          stations[station.key] = JSON.parse(raw);
        } catch {
          // bozuk değer atlanır — UI "veri yok" gösterir
        }
      }),
    );
    return reply.send({ fieldId, stations });
  });
}
