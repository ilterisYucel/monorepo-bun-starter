// Site parametreleri deposu — saha başına runtime parametreler (SPEC T-6).
// Şema bilinçli olarak düz (boolean | number | string); iç içe yapı/config
// ifadesi KABUL EDİLMEZ (config kodlaşmaz kuralı).
import type { ISqlDatabase } from "@gd-monorepo/core";

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS site_params (
    id          TEXT PRIMARY KEY,
    params      JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL,
    updated_by  TEXT NOT NULL
  );
`;

const SELECT_ROW = `
  SELECT params, updated_at, updated_by FROM site_params WHERE id = 'site'
`;

const UPSERT_ROW = `
  INSERT INTO site_params (id, params, updated_at, updated_by)
  VALUES ('site', $1::jsonb, now(), $2)
  ON CONFLICT (id) DO UPDATE
    SET params = EXCLUDED.params,
        updated_at = EXCLUDED.updated_at,
        updated_by = EXCLUDED.updated_by
`;

export type SiteParamValue = string | number | boolean;
export type SiteParams = Record<string, SiteParamValue>;

const KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
const MAX_KEYS = 64;
const MAX_STRING = 256;

/**
 * Sorgu — gövdeyi doğrular ve normalize eder; hata → `{ ok:false, error }`.
 * Saf fonksiyon (unit test edilebilir). Bilinmeyen tip REDDEDİLİR.
 */
export function normalizeParams(
  input: unknown,
): { ok: true; value: SiteParams } | { ok: false; error: string } {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "params bir nesne olmalı" };
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_KEYS) {
    return { ok: false, error: `en fazla ${MAX_KEYS} parametre` };
  }
  const out: SiteParams = {};
  for (const [key, value] of entries) {
    if (!KEY_RE.test(key)) return { ok: false, error: `geçersiz anahtar: ${key}` };
    if (typeof value === "boolean") {
      out[key] = value;
    } else if (typeof value === "number") {
      if (!Number.isFinite(value)) return { ok: false, error: `geçersiz sayı: ${key}` };
      out[key] = value;
    } else if (typeof value === "string") {
      if (value.length > MAX_STRING) return { ok: false, error: `çok uzun değer: ${key}` };
      out[key] = value;
    } else {
      return { ok: false, error: `geçersiz değer: ${key} (boolean|number|string)` };
    }
  }
  return { ok: true, value: out };
}

export interface SiteParamsRow {
  params: SiteParams;
  updatedAt?: string;
  updatedBy?: string;
}

/** Site parametreleri kalıcılığı (PG). */
export class SiteParamsStore {
  constructor(private readonly db: ISqlDatabase) {}

  /** Komut — tabloyu hazırlar (idempotent). */
  async initialize(): Promise<void> {
    await this.db.query(CREATE_TABLE);
  }

  /** Sorgu — kayıt yoksa boş nesne. */
  async get(): Promise<SiteParamsRow> {
    const rows = await this.db.query<{
      params: SiteParams;
      updated_at: string;
      updated_by: string;
    }>(SELECT_ROW);
    const row = rows[0];
    if (!row) return { params: {} };
    return { params: row.params ?? {}, updatedAt: row.updated_at, updatedBy: row.updated_by };
  }

  /** Komut — tüm parametre setini değiştirir (UPSERT). */
  async put(params: SiteParams, actor: string): Promise<void> {
    await this.db.query(UPSERT_ROW, [JSON.stringify(params), actor]);
  }
}
