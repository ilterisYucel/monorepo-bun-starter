import { describe, expect, it } from "vitest";
import { MemoryDerivedValueStore, derivedKey } from "./derived";

describe("derivedKey — tek anahtar şeması", () => {
  it("fieldId + stationKey ile sabit önek üretir", () => {
    expect(derivedKey("field-1", "bess1")).toBe("management:derived:field-1:bess1");
  });
});

describe("MemoryDerivedValueStore", () => {
  it("put/get round-trip", async () => {
    const store = new MemoryDerivedValueStore();
    await store.put("field-1", "bess1", { poiMW: 12 });
    expect(await store.get("field-1", "bess1")).toEqual({ poiMW: 12 });
    expect(await store.get("field-1", "yok")).toBeUndefined();
  });
});
