import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { siteParamsKey } from "@gd-monorepo/management-runtime";
import { loadRuntimeParams, mergeParams } from "./params-source";

function redis(get: (key: string) => string | null) {
  return { get: async (key: string) => get(key) };
}

describe("loadRuntimeParams — Redis öncelikli, dosya yedek", () => {
  it("Redis'te değer varsa onu döner", async () => {
    const client = redis((key) =>
      key === siteParamsKey("f1") ? JSON.stringify({ gdPmsSite: { stations: [] } }) : null,
    );
    expect(await loadRuntimeParams(client, "f1")).toEqual({
      gdPmsSite: { stations: [] },
    });
  });

  it("Redis boşsa dosyaya düşer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "params-"));
    const path = join(dir, "params.json");
    writeFileSync(path, JSON.stringify({ gdEmsContainer: { containers: [] } }));
    expect(await loadRuntimeParams(redis(() => null), "f1", path)).toEqual({
      gdEmsContainer: { containers: [] },
    });
  });

  it("ikisi de yoksa boş nesne", async () => {
    expect(await loadRuntimeParams(redis(() => null), "f1")).toEqual({});
  });

  it("bozuk Redis ve dosya → boş nesne (kademeli bozulma)", async () => {
    const client = redis(() => "{bozuk");
    expect(await loadRuntimeParams(client, "f1", "/yok/boyle/dosya.json")).toEqual({});
  });
});

describe("mergeParams — dosya tabanı + Redis overlay", () => {
  it("iç içe config'i silmeden düz runtime anahtarlarını üzerine yazar", () => {
    const merged = mergeParams(
      { gdPmsSite: { stations: [{ key: "bess1" }], tempMinC: 19 }, other: 1 },
      { programActive: true, programTargetSoc: 97, gdPmsSite: { tempMaxC: 25 } },
    );
    expect(merged).toEqual({
      gdPmsSite: { stations: [{ key: "bess1" }], tempMinC: 19, tempMaxC: 25 },
      other: 1,
      programActive: true,
      programTargetSoc: 97,
    });
  });

  it("Redis overlay'i dosya tabanını boşaltmaz (önceki davranışın aksine)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "params-"));
    const path = join(dir, "params.json");
    writeFileSync(path, JSON.stringify({ gdPmsSite: { stations: [{ key: "bess1" }] } }));
    const out = await loadRuntimeParams(
      redis((key) => (key === siteParamsKey("f1") ? JSON.stringify({ programActive: true }) : null)),
      "f1",
      path,
    );
    expect(out.gdPmsSite).toEqual({ stations: [{ key: "bess1" }] });
    expect(out.programActive).toBe(true);
  });
});
