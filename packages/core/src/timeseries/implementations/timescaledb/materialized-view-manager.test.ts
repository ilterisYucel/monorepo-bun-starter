import { describe, expect, it, vi } from "vitest";
import {
  MaterializedViewManager,
  selectHistoryInterval,
} from "./materialized-view-manager";
import type { ITimeseriesDatabase } from "../../interface";

function makeDb(): { db: ITimeseriesDatabase; sql: string[] } {
  const sql: string[] = [];
  const db = {
    executeRaw: vi.fn(async (statement: string) => {
      sql.push(statement);
      return { rows: [] };
    }),
  } as unknown as ITimeseriesDatabase;
  return { db, sql };
}

describe("MaterializedViewManager — 1 yıllık hiyerarşik CA", () => {
  it("varsayılan seviyeler 1m..1y kapsar; 1y bucket'ı 1 yıl genişliğindedir", () => {
    const { db } = makeDb();
    const intervals = new MaterializedViewManager(db).getDefaultIntervals();
    expect(intervals.map((i) => i.name)).toEqual([
      "1m",
      "15m",
      "1h",
      "1d",
      "1w",
      "1mo",
      "1y",
    ]);
    const year = intervals.find((i) => i.name === "1y");
    expect(year?.bucketSeconds).toBe(31536000);
    expect(year?.source).toBe("1d");
  });

  it("hedef bucket'a en yakın CA seviyesini seçer; çok küçükte ham (undefined)", () => {
    expect(selectHistoryInterval(1)).toBeUndefined();
    expect(selectHistoryInterval(60)?.name).toBe("1m");
    expect(selectHistoryInterval(120)?.name).toBe("1m");
    expect(selectHistoryInterval(900)?.name).toBe("15m");
    expect(selectHistoryInterval(3600)?.name).toBe("1h");
    expect(selectHistoryInterval(86400)?.name).toBe("1d");
    expect(selectHistoryInterval(604800)?.name).toBe("1w");
    expect(selectHistoryInterval(2592000)?.name).toBe("1mo");
    expect(selectHistoryInterval(31536000)?.name).toBe("1y");
    expect(selectHistoryInterval(99999999)?.name).toBe("1y");
  });

  it("hiyerarşik görünümü kaynak CA'dan üretir (time_bucket + LAST, GROUP BY 1,2)", async () => {
    const { db, sql } = makeDb();
    await new MaterializedViewManager(db).ensureMaterializedViews("device_bsc_1");
    const hour = sql.find(
      (s) => s.includes("device_bsc_1_1h") && s.includes("CREATE MATERIALIZED VIEW"),
    );
    expect(hour).toContain("FROM device_bsc_1_1m");
    expect(hour).toContain("time_bucket('1 hour', bucket)");
    expect(hour).toContain("LAST(last_value, bucket)");
    expect(hour).toContain("GROUP BY 1, 2");
    expect(hour).toContain("WITH NO DATA");
    // 1m taban CA ham tablodan gelir
    const minute = sql.find(
      (s) => s.includes("device_bsc_1_1m") && s.includes("CREATE MATERIALIZED VIEW"),
    );
    expect(minute).toContain("FROM device_bsc_1\n");
    // eski 5s CA temizliği (worker/depolama serbest)
    expect(sql.some((s) => s.includes("DROP MATERIALIZED VIEW IF EXISTS device_bsc_1_5s"))).toBe(true);
    expect(minute).toContain("LAST(value, timestamp)");
    // policy'ler eklenir + CA sıkıştırma öncesi compress=true açılır
    expect(sql.some((s) => s.includes("add_continuous_aggregate_policy('device_bsc_1_1y'"))).toBe(true);
    expect(sql.some((s) => s.includes("ALTER MATERIALIZED VIEW device_bsc_1_1m SET (timescaledb.compress = true)"))).toBe(true);
    expect(sql.some((s) => s.includes("SET (timescaledb.materialized_only = false)"))).toBe(true);
  });
});
