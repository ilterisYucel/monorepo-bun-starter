import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { derivedKey } from "@gd-monorepo/management-runtime";
import { derivedRoutes } from "./derived-routes";

const topology = {
  stations: [
    { key: "bess1", name: "S1", feeders: { A: { cell: "H04", units: [1] }, B: { cell: "H05", units: [2] } }, units: [1, 2], containers: ["container-1"], pcs: ["PCS-1"], mvDeviceId: "DEMO-MV-1" },
    { key: "bess2", name: "S2", feeders: { A: { cell: "H04", units: [3] }, B: { cell: "H05", units: [4] } }, units: [3, 4], containers: ["container-2"], pcs: ["PCS-2"], mvDeviceId: "DEMO-MV-2" },
  ],
};

function topologyFile() {
  const dir = mkdtempSync(join(tmpdir(), "derived-"));
  const path = join(dir, "topology.json");
  writeFileSync(path, JSON.stringify(topology));
  return path;
}

function fakeRedis(entries: Record<string, string>) {
  return {
    client: () => ({
      get: async (key: string) => entries[key] ?? null,
    }),
  };
}

async function app(entries: Record<string, string>, path: string) {
  const fastify = Fastify();
  fastify.addHook("onRequest", async (request) => {
    (request as unknown as { user: unknown }).user = { role: "admin" };
  });
  await fastify.register(derivedRoutes, {
    prefix: "/api/fields",
    redis: fakeRedis(entries),
    topologyPath: path,
  });
  return fastify;
}

describe("derivedRoutes — GET /api/fields/:fieldId/derived", () => {
  it("istasyon anahtarına göre Redis değerlerini döner", async () => {
    const path = topologyFile();
    const fastify = await app(
      {
        [derivedKey("field-1", "bess1")]: JSON.stringify({ poiMW: 10 }),
        [derivedKey("field-1", "bess2")]: JSON.stringify({ poiMW: 20 }),
      },
      path,
    );
    const res = await fastify.inject({ method: "GET", url: "/api/fields/field-1/derived" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      fieldId: "field-1",
      stations: { bess1: { poiMW: 10 }, bess2: { poiMW: 20 } },
    });
    await fastify.close();
  });

  it("olmayan istasyon nesnesi atlanır", async () => {
    const path = topologyFile();
    const fastify = await app(
      { [derivedKey("field-1", "bess1")]: JSON.stringify({ poiMW: 10 }) },
      path,
    );
    const res = await fastify.inject({ method: "GET", url: "/api/fields/field-1/derived" });
    expect(res.json().stations).toEqual({ bess1: { poiMW: 10 } });
    await fastify.close();
  });

  it("oturum yoksa 401", async () => {
    const fastify = Fastify();
    await fastify.register(derivedRoutes, {
      prefix: "/api/fields",
      redis: fakeRedis({}),
      topologyPath: topologyFile(),
    });
    const res = await fastify.inject({ method: "GET", url: "/api/fields/f/derived" });
    expect(res.statusCode).toBe(401);
    await fastify.close();
  });
});
