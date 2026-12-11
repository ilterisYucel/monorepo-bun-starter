import { describe, expect, it } from "vitest";
import { derivedKey } from "@gd-monorepo/management-runtime";
import { RedisDerivedValueStore } from "./redis-derived-value-store";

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

describe("RedisDerivedValueStore — türetilmiş değerler (Redis)", () => {
  it("put → anahtar şemasıyla yazar, get geri okur", async () => {
    const client = fakeClient();
    const store = new RedisDerivedValueStore(client);
    await store.put("field-1", "bess1", { poiMW: 12.3, ready: true });
    expect(client.data.get(derivedKey("field-1", "bess1"))).toBe(
      '{"poiMW":12.3,"ready":true}',
    );
    expect(await store.get("field-1", "bess1")).toEqual({ poiMW: 12.3, ready: true });
  });

  it("yoksa undefined", async () => {
    const store = new RedisDerivedValueStore(fakeClient());
    expect(await store.get("f", "yok")).toBeUndefined();
  });

  it("bozuk JSON undefined (kademeli bozulma)", async () => {
    const client = fakeClient();
    client.data.set(derivedKey("f", "s"), "{bozuk");
    const store = new RedisDerivedValueStore(client);
    expect(await store.get("f", "s")).toBeUndefined();
  });
});
