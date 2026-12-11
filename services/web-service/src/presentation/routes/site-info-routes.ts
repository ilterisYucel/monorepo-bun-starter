import type { FastifyInstance } from "fastify";

/**
 * Saha bilgisi — `GET /api/site/info`.
 * UI'ın container-tier sorguları için FIELD_ID'ye ihtiyacı var; kimlik
 * doğrulanmış herkes okuyabilir (gizli değil, yalnız routing anahtarı).
 */
export async function siteInfoRoutes(
  fastify: FastifyInstance,
  deps: { fieldId?: string | undefined },
): Promise<void> {
  fastify.get("/info", async (request, reply) => {
    const user = (request as unknown as { user?: { role?: string } }).user;
    if (user === undefined) {
      return reply.status(401).send({ error: "Yetkilendirme gerekli" });
    }
    return reply.send({ fieldId: deps.fieldId ?? null });
  });
}
