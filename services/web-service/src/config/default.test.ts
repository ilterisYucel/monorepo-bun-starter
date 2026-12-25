import { describe, it, expect, afterEach, vi } from "vitest";
import { ConfigLoader, EnvSource, ALL_CONFIG_DEFINITIONS } from "@gd-monorepo/shared-utils";
import { authConfig, seedUsers, developerSeed, siteFieldConfig, mfaRequiredRoles } from "./default";

/**
 * default.ts T1.6 + T2.3 sözleşmesi:
 * - Seed kullanıcıları `mustChangePassword: true` ile üretilir.
 * - site/boss tier'da SEED_*_PASSWORD zorunludur — yoksa fırlatır
 *   (fail-fast); container tier dev default'larını korur.
 * - site/boss tier'da dev/default JWT_SECRET ile açılış REDDEDİLİR.
 * - Container kaydı agent üzerinden yapılır; natif peer config'i yoktur
 *   (SPEC KONTEYNER-AGENT-KAYIT K1).
 */

function makeLoader(env: Record<string, string> = {}): ConfigLoader {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(env)) {
    saved[key] = process.env[key];
    process.env[key] = env[key];
  }
  const loader = new ConfigLoader(ALL_CONFIG_DEFINITIONS, [new EnvSource()]);
  loader.load();
  for (const key of Object.keys(saved)) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  return loader;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const key of ["SERVICE_TIER", "JWT_SECRET", "SEED_ADMIN_PASSWORD", "SEED_BOSS_PASSWORD", "SEED_GUEST_PASSWORD", "HUB_PEER_ENABLED", "HUB_PEER_URL", "HUB_PEER_TOKEN", "CONTAINER_ID", "FIELD_ID", "FIELD_NAME", "MFA_ENABLED", "AUTH_MFA_REQUIRED_ROLES", "FIELD_TUNNEL_ALLOWED_PREFIXES"]) {
    delete process.env[key];
  }
});

describe("seedUsers (T1.6 + 2026-08-30)", () => {
  it("container tier: dev default'ları + admin/boss mustChangePassword true, guest FALSE (otomatik guest)", () => {
    const seeds = seedUsers();
    expect(seeds).toHaveLength(3);
    expect(seeds[0].mustChangePassword).toBe(true); // admin
    expect(seeds[1].mustChangePassword).toBe(true); // boss
    expect(seeds[2].mustChangePassword).toBe(false); // guest
    expect(seeds[0].password).toBe("admin123");
  });

  it("site tier: SEED_*_PASSWORD yoksa fırlatır (fail-fast)", () => {
    process.env.SERVICE_TIER = "site";
    expect(() => seedUsers()).toThrow();
  });

  it("site tier: env şifreleri kullanılır; guest bayrağı false kalır", () => {
    process.env.SERVICE_TIER = "site";
    process.env.SEED_ADMIN_PASSWORD = "guclu-admin-parola";
    process.env.SEED_BOSS_PASSWORD = "guclu-boss-parola";
    process.env.SEED_GUEST_PASSWORD = "guclu-guest-parola";
    const seeds = seedUsers();
    expect(seeds[0].password).toBe("guclu-admin-parola");
    expect(seeds.filter((s) => s.role === "admin").every((s) => s.mustChangePassword)).toBe(true);
    expect(seeds.filter((s) => s.role === "boss").every((s) => s.mustChangePassword)).toBe(true);
    expect(seeds.find((s) => s.role === "guest")?.mustChangePassword).toBe(false);
  });

  it("site tier: 8 karakterden kısa env değeri de fırlatır", () => {
    process.env.SERVICE_TIER = "site";
    process.env.SEED_ADMIN_PASSWORD = "kisa";
    expect(() => seedUsers()).toThrow();
  });
});

describe("authConfig (T1.6)", () => {
  it("site tier + dev secret → fırlatır", () => {
    const loader = makeLoader({ SERVICE_TIER: "site" });
    expect(() => authConfig(loader)).toThrow();
  });

  it("site tier + geçerli secret → ok", () => {
    const loader = makeLoader({
      SERVICE_TIER: "site",
      JWT_SECRET: "uzun-ve-guvenli-bir-jwt-secret-degeri-12345",
    });
    const cfg = authConfig(loader);
    expect(cfg.jwtSecret).toBe("uzun-ve-guvenli-bir-jwt-secret-degeri-12345");
  });

  it("container tier + dev secret → ok (dev ortamı)", () => {
    const loader = makeLoader({ SERVICE_TIER: "container" });
    expect(authConfig(loader).jwtSecret).toBe("dev-secret-change-in-production");
  });
});

/**
 * siteFieldConfig sözleşmesi (2026-08-28 — env'den saha kimliği):
 * - site tier: FIELD_ID zorunlu + geçerli UUID; eksik/bozuk değer fail-fast.
 * - container/boss tier: undefined döner (FIELD_ID opsiyonel — ileride boss).
 * - FIELD_NAME opsiyonel; yoksa varsayılan "Saha".
 */
const VALID_FIELD_ID = "5d5e49dc-7757-4f3e-a026-0263c2966bc6";

describe("siteFieldConfig (FIELD_ID env)", () => {
  it("site tier + geçerli UUID → config döner", () => {
    const loader = makeLoader({ SERVICE_TIER: "site", FIELD_ID: VALID_FIELD_ID });
    const cfg = siteFieldConfig(loader, "site");
    expect(cfg).toEqual({ fieldId: VALID_FIELD_ID, fieldName: "Saha" });
  });

  it("site tier + FIELD_ID yoksa fail-fast fırlatır", () => {
    const loader = makeLoader({ SERVICE_TIER: "site" });
    expect(() => siteFieldConfig(loader, "site")).toThrow(/FIELD_ID/);
  });

  it("site tier + geçersiz UUID fail-fast fırlatır", () => {
    const loader = makeLoader({
      SERVICE_TIER: "site",
      FIELD_ID: "saha-bir",
    });
    expect(() => siteFieldConfig(loader, "site")).toThrow(/UUID/);
  });

  it("site tier + FIELD_NAME env'den isim alır", () => {
    process.env.FIELD_NAME = "Gunes Santrali";
    const loader = makeLoader({ SERVICE_TIER: "site", FIELD_ID: VALID_FIELD_ID });
    const cfg = siteFieldConfig(loader, "site");
    expect(cfg?.fieldName).toBe("Gunes Santrali");
  });

  it("container tier → undefined (FIELD_ID opsiyonel)", () => {
    const loader = makeLoader({ SERVICE_TIER: "container", FIELD_ID: VALID_FIELD_ID });
    expect(siteFieldConfig(loader, "container")).toBeUndefined();
  });

  it("boss tier → undefined (çok saha ileride)", () => {
    const loader = makeLoader({ SERVICE_TIER: "boss", FIELD_ID: VALID_FIELD_ID });
    expect(siteFieldConfig(loader, "boss")).toBeUndefined();
  });
});

/**
 * mfaRequiredRoles sözleşmesi (2026-08-28 — MFA_ENABLED debug flag'i):
 * - site/boss tier varsayılan: ["admin", "teknik"] (Faz 6 davranışı korunur).
 * - MFA_ENABLED=false → [] (enforcement kapalı — debug/geçici kurulum).
 * - AUTH_MFA_REQUIRED_ROLES boş string → [] (açık kapatma da mümkün).
 * - container tier her zaman [].
 */
describe("mfaRequiredRoles (MFA_ENABLED flag)", () => {
  it("site tier varsayılan: admin,teknik", () => {
    const loader = makeLoader({ SERVICE_TIER: "site" });
    expect(mfaRequiredRoles(loader, "site")).toEqual(["admin", "teknik"]);
  });

  it("MFA_ENABLED=false → [] (debug)", () => {
    const loader = makeLoader({ SERVICE_TIER: "site", MFA_ENABLED: "false" });
    expect(mfaRequiredRoles(loader, "site")).toEqual([]);
  });

  it("MFA_ENABLED=false + AUTH_MFA_REQUIRED_ROLES dolu → yine [] (bayrak öncelikli)", () => {
    const loader = makeLoader({
      SERVICE_TIER: "boss",
      MFA_ENABLED: "false",
      AUTH_MFA_REQUIRED_ROLES: "admin,boss",
    });
    expect(mfaRequiredRoles(loader, "boss")).toEqual([]);
  });

  it("AUTH_MFA_REQUIRED_ROLES boş string → []", () => {
    const loader = makeLoader({
      SERVICE_TIER: "site",
      AUTH_MFA_REQUIRED_ROLES: "",
    });
    expect(mfaRequiredRoles(loader, "site")).toEqual([]);
  });

  it("container tier her zaman []", () => {
    const loader = makeLoader({ SERVICE_TIER: "container" });
    expect(mfaRequiredRoles(loader, "container")).toEqual([]);
  });
});

describe("developerSeed (2026-12-25 — opsiyonel developer hesabı)", () => {
  it("şifre yoksa developer hesabı seed edilmez", () => {
    expect(developerSeed(undefined)).toEqual([]);
  });

  it("8 karakterden kısa şifre reddedilir (hesap açılmaz)", () => {
    expect(developerSeed("kisa")).toEqual([]);
  });

  it("geçerli şifreyle developer rolünde, zorunlu değişimsiz tek hesap döner", () => {
    const seeds = developerSeed("gelistirici-1");
    expect(seeds).toHaveLength(1);
    expect(seeds[0]).toMatchObject({ username: "developer", role: "developer", mustChangePassword: false });
    expect(seeds[0].password).toBe("gelistirici-1");
  });
});
