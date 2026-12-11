import { describe, expect, it } from "vitest";
import {
  MANAGEMENT_SDK_VERSION,
  appliesToTier,
  validateManifest,
} from "./manifest";

const good = {
  id: "gd-pms-site",
  sdkVersion: ">=0.1.0 <1.0.0",
  tiers: ["site"],
};

describe("validateManifest — strictly fail-fast (K7)", () => {
  it("geçerli manifest kabul edilir", () => {
    const result = validateManifest(good);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.id).toBe("gd-pms-site");
      expect(result.value.tiers).toEqual(["site"]);
    }
  });

  it("nesne olmayan / boş girdi reddedilir", () => {
    expect(validateManifest(null).ok).toBe(false);
    expect(validateManifest([]).ok).toBe(false);
    expect(validateManifest("x").ok).toBe(false);
  });

  it("geçersiz id reddedilir", () => {
    expect(validateManifest({ ...good, id: "Bad_ID" }).ok).toBe(false);
    expect(validateManifest({ ...good, id: "1abc" }).ok).toBe(false);
  });

  it("boş tier listesi ve bilinmeyen tier reddedilir", () => {
    expect(validateManifest({ ...good, tiers: [] }).ok).toBe(false);
    expect(validateManifest({ ...good, tiers: ["edge"] }).ok).toBe(false);
  });

  it("uyumsuz sdkVersion aralığı reddedilir", () => {
    expect(validateManifest({ ...good, sdkVersion: ">=1.0.0 <2.0.0" }).ok).toBe(false);
  });

  it("geçersiz aralık ifadesi reddedilir", () => {
    expect(validateManifest({ ...good, sdkVersion: "1.0.0" }).ok).toBe(false);
  });

  it("runtime sdk sürümü aralığa dahildir", () => {
    expect(MANAGEMENT_SDK_VERSION).toBe("0.1.0");
  });
});

describe("appliesToTier — tier bağlama (K6)", () => {
  it("manifest tier listesine göre karar verir", () => {
    const manifest = { id: "gd-ems-container", sdkVersion: ">=0.1.0 <1.0.0", tiers: ["container" as const] };
    expect(appliesToTier(manifest, "container")).toBe(true);
    expect(appliesToTier(manifest, "site")).toBe(false);
  });
});
