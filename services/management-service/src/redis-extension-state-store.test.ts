import { describe, expect, it } from "vitest";
import { RedisExtensionStateStore } from "./redis-extension-state-store";

function fakeClient() {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key: string) => data.get(key) ?? null,
    set: async (key: string, value: string) => {
      data.set(key, value);
      return "OK";
    },
    del: async (key: string) => (data.delete(key) ? 1 : 0),
  };
}

describe("RedisExtensionStateStore — kalıcı state (A1)", () => {
  it("put/get JSON round-trip", async () => {
    const client = fakeClient();
    const store = new RedisExtensionStateStore(client);
    await store.put("rest", { until: 123, soc: 55 });
    expect(await store.get("rest")).toEqual({ until: 123, soc: 55 });
    expect(client.data.get("management:ext:rest")).toBe('{"until":123,"soc":55}');
  });

  it("yoksa undefined", async () => {
    const store = new RedisExtensionStateStore(fakeClient());
    expect(await store.get("yok")).toBeUndefined();
  });

  it("delete anahtarı siler", async () => {
    const client = fakeClient();
    const store = new RedisExtensionStateStore(client);
    await store.put("k", 1);
    await store.delete("k");
    expect(await store.get("k")).toBeUndefined();
  });

  it("bozuk JSON undefined döner (yeniden inşa)", async () => {
    const client = fakeClient();
    client.data.set("management:ext:bozuk", "{bozuk");
    const store = new RedisExtensionStateStore(client);
    expect(await store.get("bozuk")).toBeUndefined();
  });
});
