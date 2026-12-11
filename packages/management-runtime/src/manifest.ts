// Manifest doğrulama — strict, fail-fast (SPEC K6/K7).
// Runtime sdkVersion aralığı plugin-sdk'nin minimal SemVerRange'iyle denetlenir.
import { SemVerRange } from "@gd-monorepo/plugin-sdk";
import type { ExtensionManifest, ManagementTier } from "./extension.js";

/** Bu runtime'ın sözleşme sürümü — extension manifest'leri buna göre kapılanır. */
export const MANAGEMENT_SDK_VERSION = "0.1.0";

const TIERS: readonly ManagementTier[] = ["container", "site", "boss"];
const ID_RE = /^[a-z][a-z0-9-]{1,63}$/;

/** Sorgu — manifest geçerli mi? (saf fonksiyon; unit test edilebilir). */
export function validateManifest(
  raw: unknown,
  sdkVersion = MANAGEMENT_SDK_VERSION,
): { ok: true; value: ExtensionManifest } | { ok: false; error: string } {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "manifest bir nesne olmalı" };
  }
  const candidate = raw as Record<string, unknown>;
  const { id, sdkVersion: range, tiers } = candidate;

  if (typeof id !== "string" || !ID_RE.test(id)) {
    return { ok: false, error: "geçersiz extension id (kebab-case bekleniyor)" };
  }
  if (typeof range !== "string" || range.trim().length === 0) {
    return { ok: false, error: "sdkVersion aralığı gerekli" };
  }
  if (!Array.isArray(tiers) || tiers.length === 0) {
    return { ok: false, error: "en az bir tier gerekli" };
  }
  const invalidTier = tiers.find(
    (tier) => typeof tier !== "string" || !TIERS.includes(tier as ManagementTier),
  );
  if (invalidTier !== undefined) {
    return { ok: false, error: `geçersiz tier: ${String(invalidTier)}` };
  }
  try {
    const parsed = new SemVerRange(range);
    if (!parsed.includes(sdkVersion)) {
      return {
        ok: false,
        error: `sdkVersion uyumsuz: ${range} (runtime ${sdkVersion})`,
      };
    }
  } catch (err) {
    return { ok: false, error: `sdkVersion aralığı geçersiz: ${String(err)}` };
  }
  return {
    ok: true,
    value: { id, sdkVersion: range, tiers: [...(tiers as ManagementTier[])] },
  };
}

/** Sorgu — extension bu tier'da yüklenmeli mi? (K6). */
export function appliesToTier(
  manifest: ExtensionManifest,
  tier: ManagementTier,
): boolean {
  return manifest.tiers.includes(tier);
}
