// Runtime parametre kaynağı — site_params Redis anahtarı öncelikli,
// dosya (SITE_PARAMS_PATH) yedek. Her çevrimde tazelenir (host.params).
import { readFile } from "node:fs/promises";
import { siteParamsKey } from "@gd-monorepo/management-runtime";

export interface ParamsRedis {
  get(key: string): Promise<string | null>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Sorgu — derin birleştirme: dosya config tabanı + Redis runtime overlay.
 * Redis yalnızca düz anahtar/değer taşır (site_params şeması); overlay
 * dosyadaki iç içe config'i (gdPmsSite.gdEmsContainer) SİLMEZ, üzerine yazar.
 */
export function mergeParams(
  base: Record<string, unknown>,
  overlay: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    out[key] = isPlainObject(out[key]) && isPlainObject(value)
      ? mergeParams(out[key] as Record<string, unknown>, value)
      : value;
  }
  return out;
}

/** Sorgu — güncel parametreler: dosya tabanı → Redis overlay → boş. */
export async function loadRuntimeParams(
  client: ParamsRedis,
  fieldId: string,
  filePath?: string,
): Promise<Record<string, unknown>> {
  let base: Record<string, unknown> = {};
  if (filePath) {
    try {
      const parsed = asRecord(JSON.parse(await readFile(filePath, "utf8")));
      if (parsed !== undefined) base = parsed;
    } catch {
      // dosya yok/bozuk — boş taban
    }
  }
  try {
    const raw = await client.get(siteParamsKey(fieldId));
    if (raw !== null && raw !== undefined) {
      const parsed = asRecord(JSON.parse(raw));
      if (parsed !== undefined) return mergeParams(base, parsed);
    }
  } catch {
    // bozuk/kapalı Redis — dosya tabanına düş
  }
  return base;
}
