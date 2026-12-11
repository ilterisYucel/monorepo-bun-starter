import { describe, expect, it } from "vitest";
import type { ISqlDatabase } from "@gd-monorepo/core";
import { normalizeParams, SiteParamsStore } from "./site-params-store";

describe("normalizeParams — site parametre şeması (T-6)", () => {
  it("boolean/number/string kabul eder", () => {
    expect(normalizeParams({ restOn: true, restH: 2, mode: "auto" })).toEqual({
      ok: true,
      value: { restOn: true, restH: 2, mode: "auto" },
    });
  });

  it("nesne/array/NaN/undefined REDDEDİLİR", () => {
    expect(normalizeParams([]).ok).toBe(false);
    expect(normalizeParams(null).ok).toBe(false);
    expect(normalizeParams({ nested: { a: 1 } }).ok).toBe(false);
    expect(normalizeParams({ x: Number.NaN }).ok).toBe(false);
    expect(normalizeParams({ x: undefined }).ok).toBe(false);
  });

  it("geçersiz anahtar REDDEDİLİR", () => {
    expect(normalizeParams({ "1bad": 1 }).ok).toBe(false);
    expect(normalizeParams({ "a b": 1 }).ok).toBe(false);
  });

  it("çok uzun string REDDEDİLİR", () => {
    expect(normalizeParams({ s: "x".repeat(257) }).ok).toBe(false);
  });
});

describe("SiteParamsStore — PG erişimi", () => {
  function fakeDb() {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const db = {
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        return [];
      },
    } as unknown as ISqlDatabase;
    return { db, calls };
  }

  it("initialize tabloyu oluşturur", async () => {
    const { db, calls } = fakeDb();
    await new SiteParamsStore(db).initialize();
    expect(calls[0]?.sql).toContain("CREATE TABLE IF NOT EXISTS site_params");
  });

  it("put JSON gövdeyi ve aktörü yazar", async () => {
    const { db, calls } = fakeDb();
    await new SiteParamsStore(db).put({ restOn: true }, "admin");
    expect(calls[0]?.sql).toContain("ON CONFLICT");
    expect(calls[0]?.params).toEqual([JSON.stringify({ restOn: true }), "admin"]);
  });

  it("get kayıt yoksa boş nesne döner", async () => {
    const { db } = fakeDb();
    await expect(new SiteParamsStore(db).get()).resolves.toEqual({ params: {} });
  });
});
