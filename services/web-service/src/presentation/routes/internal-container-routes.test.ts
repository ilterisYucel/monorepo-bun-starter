import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { TelemetryData } from "@gd-monorepo/shared-types";
import { internalContainerRoutes } from "./internal-container-routes";

const row = (deviceId: string, name: string, value: number): TelemetryData => ({
  deviceId,
  name,
  value,
  unit: "",
  description: name,
  timestamp: "2026-12-03T10:00:00Z",
});

function containers(rows: Record<string, TelemetryData[]>) {
  return {
    containerIds: () => Object.keys(rows),
    latestQuery: async (id: string) => rows[id] ?? [],
  };
}

async function app(rows: Record<string, TelemetryData[]>, token = "secret") {
  const fastify = Fastify();
  await fastify.register(internalContainerRoutes, {
    prefix: "/api/internal",
    containers: containers(rows),
    internalToken: token,
  });
  return fastify;
}

describe("internalContainerRoutes — GET /api/internal/containers/telemetry", () => {
  it("container başına son satırları döner", async () => {
    const fastify = await app({
      "container-1": [row("BSC-1", "BSC SOC", 55)],
      "container-2": [row("BSC-1", "BSC SOC", 60)],
    });
    const res = await fastify.inject({
      method: "GET",
      url: "/api/internal/containers/telemetry",
      headers: { "x-internal-token": "secret" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().containers["container-1"][0]).toMatchObject({
      deviceId: "BSC-1",
      name: "BSC SOC",
      value: 55,
    });
    await fastify.close();
  });

  it("yanlış token 403", async () => {
    const fastify = await app({});
    const res = await fastify.inject({
      method: "GET",
      url: "/api/internal/containers/telemetry",
      headers: { "x-internal-token": "yanlis" },
    });
    expect(res.statusCode).toBe(403);
    await fastify.close();
  });

  it("token tanımsızsa fail-closed (403)", async () => {
    const fastify = Fastify();
    await fastify.register(internalContainerRoutes, {
      prefix: "/api/internal",
      containers: containers({}),
    });
    const res = await fastify.inject({
      method: "GET",
      url: "/api/internal/containers/telemetry",
      headers: { "x-internal-token": "secret" },
    });
    expect(res.statusCode).toBe(403);
    await fastify.close();
  });

  it("görünüm yoksa boş nesne", async () => {
    const fastify = Fastify();
    await fastify.register(internalContainerRoutes, {
      prefix: "/api/internal",
      internalToken: "secret",
    });
    const res = await fastify.inject({
      method: "GET",
      url: "/api/internal/containers/telemetry",
      headers: { "x-internal-token": "secret" },
    });
    expect(res.json()).toEqual({ containers: {} });
    await fastify.close();
  });
});
