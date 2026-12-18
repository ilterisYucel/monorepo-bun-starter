import { describe, expect, it, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { ContainerTelemetrySource } from "./container-telemetry-source";

function response(body: unknown, ok = true) {
  return { ok, json: async () => body } as unknown as Response;
}

describe("ContainerTelemetrySource — hub cache köprüsü", () => {
  it("kompozit kimlikle satırları toplar", async () => {
    const fetchImpl = vi.fn(async () =>
      response({
        containers: {
          "container-1": [
            { deviceId: "BSC-1", name: "BSC SOC", value: 55, unit: "%", timestamp: "2026-12-03T10:00:00Z" },
            { deviceId: "BSC-2", name: "BSC SOC", value: 57, unit: "%", timestamp: "2026-12-03T10:00:00Z" },
          ],
          "container-2": [
            { deviceId: "BSC-1", name: "BSC SOC", value: 60, unit: "%", timestamp: "2026-12-03T10:00:00Z" },
          ],
        },
      }),
    );
    const source = new ContainerTelemetrySource({
      baseUrl: "http://web:5002",
      internalToken: "secret",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await source.refresh();
    const snapshot = source.snapshot();
    expect(snapshot.get("container-1:BSC-1")?.[0]).toMatchObject({ name: "BSC SOC", value: 55 });
    expect(snapshot.get("container-2:BSC-1")?.[0]).toMatchObject({ value: 60 });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://web:5002/api/internal/containers/telemetry",
      expect.objectContaining({
        headers: { "x-internal-token": "secret", "accept-encoding": "gzip, br" },
      }),
    );
  });

  it("gzip sıkıştırılmış yanıt gövdesini şeffafça açar", async () => {
    const payload = {
      containers: {
        "container-1": [
          { deviceId: "BSC-1", name: "BSC SOC", value: 55, unit: "%", timestamp: "2026-12-03T10:00:00Z" },
        ],
      },
    };
    const body = gzipSync(JSON.stringify(payload));
    const fetchImpl = vi.fn(async () =>
      new Response(body, {
        status: 200,
        headers: { "content-encoding": "gzip", "content-type": "application/json" },
      }),
    );
    const source = new ContainerTelemetrySource({
      baseUrl: "http://web:5002",
      internalToken: "secret",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await source.refresh();
    expect(source.snapshot().get("container-1:BSC-1")?.[0]).toMatchObject({
      name: "BSC SOC",
      value: 55,
    });
  });

  it("token yoksa çekmez (fail-closed)", async () => {
    const fetchImpl = vi.fn(async () => response({ containers: {} }));
    const source = new ContainerTelemetrySource({
      baseUrl: "http://web:5002",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await source.refresh();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("runtime gövdeyi zaten açmışsa (content-encoding başlığı kalmış) ham gövdeyi kullanır", async () => {
    const payload = {
      containers: {
        "container-1": [{ deviceId: "BSC-1", name: "BSC SOC", value: 55 }],
      },
    };
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-encoding": "br", "content-type": "application/json" },
      }),
    );
    const source = new ContainerTelemetrySource({
      baseUrl: "http://web:5002",
      internalToken: "secret",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await source.refresh();
    expect(source.snapshot().get("container-1:BSC-1")?.[0]).toMatchObject({ value: 55 });
  });

  it("hata/başarısız yanıtta önceki satırları korur", async () => {
    let fail = false;
    const fetchImpl = vi.fn(async () => {
      if (fail) return response({}, false);
      return response({ containers: { "container-1": [{ deviceId: "BSC-1", name: "BSC SOC", value: 55 }] } });
    });
    const source = new ContainerTelemetrySource({
      baseUrl: "http://web:5002",
      internalToken: "secret",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await source.refresh();
    fail = true;
    await source.refresh();
    expect(source.snapshot().get("container-1:BSC-1")?.[0]).toMatchObject({ value: 55 });
  });
});
