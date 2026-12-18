import { describe, it, expect, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { HubConsumerClient, HubConsumerError } from "./hub-consumer-client";

function jsonResponse(data: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => data } as unknown as Response;
}

function makeClient(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as unknown as typeof fetch;
  const client = new HubConsumerClient({ baseUrl: "http://hub:5003/", token: "ct", fetchImpl });
  return { client, calls };
}

describe("HubConsumerClient", () => {
  it("AK-1.1: peers() tipli liste döner + auth başlığı taşır", async () => {
    const { client, calls } = makeClient(() =>
      jsonResponse({ peers: [{ peerId: "p-1", peerType: "device", status: "connected", services: [] }] }),
    );
    const peers = await client.peers();
    expect(peers[0]?.peerId).toBe("p-1");
    expect(calls[0]?.url).toBe("http://hub:5003/peers");
    expect((calls[0]?.init?.headers as Record<string, string>).authorization).toBe("Bearer ct");
  });

  it("openSession POST /sessions", async () => {
    const { client, calls } = makeClient(() =>
      jsonResponse({ sessionId: "s-1", token: "jwt", expiresInSec: 3600 }),
    );
    const session = await client.openSession({
      peerId: "p-1",
      user: { id: "u-1", username: "op", role: "operator" },
    });
    expect(session.sessionId).toBe("s-1");
    expect(calls[0]?.url).toBe("http://hub:5003/sessions");
  });

  it("access programatik erişim URL'i kurar", async () => {
    const { client, calls } = makeClient(() => jsonResponse({ ok: true }));
    await client.access({ peerId: "p-1", serviceId: "local-admin", path: "/api/maneuvers/x/execute", method: "POST" });
    expect(calls[0]?.url).toBe(
      "http://hub:5003/peers/p-1/services/local-admin/api/maneuvers/x/execute",
    );
  });

  it("ok olmayan yanıt HubConsumerError fırlatır", async () => {
    const { client } = makeClient(() => jsonResponse({}, false, 503));
    await expect(client.peers()).rejects.toBeInstanceOf(HubConsumerError);
  });

});

describe("HubConsumerClient — erişim zaman aşımı (stream slotu sızıntısı)", () => {
  it("kaybolan yanıt AbortSignal ile iptal edilir (fetch sonsuza asılı kalmaz)", async () => {
    const fetchImpl = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("access aborted")));
      })) as unknown as typeof fetch;
    const client = new HubConsumerClient({
      baseUrl: "http://hub:5003",
      token: "ct",
      fetchImpl,
      timeoutMs: 25,
    });
    await expect(
      client.access({ peerId: "container-1", serviceId: "container-api", path: "/api/health" }),
    ).rejects.toThrow("access aborted");
  });

  it("access gzip yanıt gövdesini açar + Accept-Encoding gönderir", async () => {
    const payload = { telemetries: [{ name: "BSC SOC", value: 55 }] };
    let seenHeaders: Record<string, string> | undefined;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenHeaders = init?.headers as Record<string, string>;
      return new Response(gzipSync(JSON.stringify(payload)), {
        status: 200,
        headers: { "content-encoding": "gzip", "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const client = new HubConsumerClient({ baseUrl: "http://hub:5003", token: "ct", fetchImpl });
    const response = await client.access({
      peerId: "container-1",
      serviceId: "container-api",
      path: "/api/unified/telemetry/latest-per-name",
    });
    expect(seenHeaders?.["accept-encoding"]).toBe("gzip, br");
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(await response.json()).toEqual(payload);
  });

  it("access isteği AbortSignal taşır (varsayılan 90 sn)", async () => {
    let seen: AbortSignal | undefined;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen = init?.signal ?? undefined;
      return jsonResponse({ ok: true });
    }) as unknown as typeof fetch;
    const client = new HubConsumerClient({ baseUrl: "http://hub:5003", token: "ct", fetchImpl });
    await client.access({ peerId: "p-1", serviceId: "s-1", path: "/api/health" });
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(false);
  });
});
