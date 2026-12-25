import type { FastifyInstance } from "fastify";
import type { ISqlDatabase } from "@gd-monorepo/core";
import { TamperLogger } from "tamper-logger";
import type { User } from "@gd-monorepo/shared-types";
import { siteParamsKey } from "@gd-monorepo/management-runtime";

import { SiteParamsStore, normalizeParams } from "../../infrastructure/persistence/site-params-store";

/**
 * Site parametreleri uçları (SPEC T-6) — `/api/site/params`:
 * - GET: oturum sahibi herkes okur (UI Admin ekranı + extension'lar).
 * - PUT: yalnız admin/teknik (configure seviyesi); audit FAIL-CLOSED —
 *   denetim kaydı yazılamazsa değişiklik DB'ye gitmez.
 */
export async function siteParamsRoutes(
  fastify: FastifyInstance,
  deps: {
    postgres: ISqlDatabase;
    logger: TamperLogger;
    /** Parametre değişimi management-service'e Redis ile duyurulur. */
    redis?: { client(): { set(key: string, value: string): Promise<unknown> } };
    fieldId?: string;
  },
): Promise<void> {
  const store = new SiteParamsStore(deps.postgres);
  await store.initialize();

  fastify.get("/params", async (_request, reply) => {
    return reply.send(await store.get());
  });

  fastify.put("/params", async (request, reply) => {
    const user = (request as unknown as { user: User }).user;
    if (user.role !== "admin" && user.role !== "teknik" && user.role !== "developer") {
      return reply.status(403).send({ error: "Site parametreleri icin yetkiniz yok" });
    }
    const normalized = normalizeParams(request.body);
    if (!normalized.ok) {
      return reply.status(400).send({ error: normalized.error });
    }
    try {
      await deps.logger.log({
        level: "info",
        category: "audit",
        eventCode: "site_params_updated",
        message: "Site parametreleri guncellendi",
        context: {
          by: user.username,
          keys: Object.keys(normalized.value),
          params: normalized.value,
        },
      });
    } catch {
      return reply.status(500).send({ error: "Denetim kaydi yazilamadi; degisiklik reddedildi" });
    }
    await store.put(normalized.value, user.username);
    // Runtime tazelemesi: management-service aynı anahtarı her çevrimde okur.
    if (deps.redis) {
      try {
        await deps.redis
          .client()
          .set(
            siteParamsKey(deps.fieldId ?? process.env.FIELD_ID ?? "default"),
            JSON.stringify(normalized.value),
          );
      } catch (err) {
        // Redis yazımı başarısızsa DB kaydı geçerlidir; uyarı basılır.
        console.warn(`[site-params] Redis yayini basarisiz: ${String(err)}`);
      }
    }
    return reply.send({ params: normalized.value });
  });
}
