import { describe, expect, it } from "vitest";
import type { ExtensionManifest, IManagementExtension, ManagementHost } from "./extension";
import { ExtensionRegistry, isLoadable } from "./registry";

function extension(
  manifest: Partial<ExtensionManifest> = {},
): IManagementExtension {
  return {
    manifest: {
      id: "gd-pms-site",
      sdkVersion: ">=0.1.0 <1.0.0",
      tiers: ["site"],
      ...manifest,
    },
    activate: async (_host: ManagementHost) => undefined,
  };
}

describe("ExtensionRegistry — statik yükleme (K7)", () => {
  it("geçerli extension kaydedilir", () => {
    const registry = new ExtensionRegistry();
    expect(registry.register(extension())).toEqual({ ok: true });
    expect(registry.size()).toBe(1);
    expect(registry.get("gd-pms-site")).toBeDefined();
  });

  it("aynı id ikinci kez reddedilir", () => {
    const registry = new ExtensionRegistry();
    registry.register(extension());
    const second = registry.register(extension());
    expect(second.ok).toBe(false);
    expect(second.error).toContain("zaten kayıtlı");
  });

  it("uyumsuz sdkVersion reddedilir ve kaydedilmez", () => {
    const registry = new ExtensionRegistry();
    const result = registry.register(
      extension({ id: "eski-extension", sdkVersion: ">=1.0.0 <2.0.0" }),
    );
    expect(result.ok).toBe(false);
    expect(registry.size()).toBe(0);
  });

  it("tier filtresi uygulanır (K6)", () => {
    const registry = new ExtensionRegistry();
    registry.register(extension());
    registry.register(extension({ id: "gd-ems-container", tiers: ["container"] }));
    expect(registry.forTier("site").map((e) => e.manifest.id)).toEqual(["gd-pms-site"]);
    expect(registry.forTier("container").map((e) => e.manifest.id)).toEqual([
      "gd-ems-container",
    ]);
    expect(registry.forTier("boss")).toEqual([]);
  });

  it("clear tüm kayıtları siler", () => {
    const registry = new ExtensionRegistry();
    registry.register(extension());
    registry.clear();
    expect(registry.size()).toBe(0);
  });
});

describe("isLoadable — registry dışı ön kontrol", () => {
  it("geçerli manifest döner", () => {
    const result = isLoadable(extension());
    expect(result.ok).toBe(true);
  });

  it("bozuk manifest hata döner", () => {
    const result = isLoadable(extension({ tiers: [] }));
    expect(result.ok).toBe(false);
  });
});
