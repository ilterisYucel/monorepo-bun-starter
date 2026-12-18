// packages/core/src/timeseries/ITimeseriesDatabase.ts

import type { TelemetryData } from "@gd-monorepo/shared-types";

export interface TimeSeriesQuery {
  deviceId?: string;
  names?: string[]; // "Voltage", "Current", "SoC" (opsiyonel)
  from: Date;
  to: Date;
  tags?: Record<string, string>;
  limit?: number;
  order?: "ASC" | "DESC";
}

export interface AggregateQuery extends TimeSeriesQuery {
  aggregateFn: "AVG" | "MAX" | "MIN" | "SUM" | "COUNT";
  interval: string; // '1 minute', '5 minutes', '1 hour'
}

export interface DownsampleOptions {
  from: Date;
  to: Date;
  points?: number; // İstenen nokta sayısı (varsayılan: 100)
  deviceId: string;
  names?: string[];
  tags?: Record<string, string>;
  /**
   * Serileri ayıran tag ANAHTARI (jenerik). Verilirse `GROUP BY bucket, name, tags->>'<tag>'`;
   * verilmezse `GROUP BY bucket, name`. Cihaza özgü değer (BSC: "rack_id") ÇAĞIRAN tarafından
   * geçirilir — çekirdek cihaz bilmez. Güvenlik: `^[a-zA-Z_][a-zA-Z0-9_]*$`.
   */
  tag?: string;
}

/** Tarihsel (history) sorgu seçenekleri — bucket seviyesini adaptör seçer. */
export interface HistoryOptions {
  deviceId: string;
  from: Date;
  to: Date;
  points?: number;
  names?: string[];
}

/** Tarihsel bucket noktası — avg + min/max/last/count (Grafana benzeri). */
export interface HistoryPoint {
  deviceId: string;
  name: string;
  /** Bucket zamanı (ISO 8601). */
  timestamp: string;
  /** Bucket ortalaması (grafik ana değeri). */
  value: number;
  min?: number;
  max?: number;
  last?: number;
  count?: number;
  unit?: string;
  tags?: Record<string, string>;
}

export interface ITimeseriesDatabase {
  /**
   * TelemetryData yazar (direkt)
   */
  write(telemetries: TelemetryData | TelemetryData[]): Promise<void>;

  /**
   * Ham veri sorgular (TelemetryData döner)
   */
  query(query: TimeSeriesQuery): Promise<TelemetryData[]>;

  /**
   * Aggregate sorgu (ortalama, max, min, vs.)
   */
  aggregate(query: AggregateQuery): Promise<{ bucket: Date; value: number }[]>;

  getDownsampledData(options: DownsampleOptions): Promise<TelemetryData[]>;

  /**
   * Tarihsel sorgu — CA/ham görünüm seçimini adaptör yapar. Dönen her nokta
   * bucket ortalaması (`value`) + `min/max/last/count` taşır.
   */
  history(options: HistoryOptions): Promise<HistoryPoint[]>;
  /**
   * Son değeri getir
   */
  getLatest(
    deviceId: string,
    name?: string,
    tags?: Record<string, string>,
  ): Promise<TelemetryData | null>;

  /**
   * Son N değeri getir
   */
  getLatestN(
    deviceId: string,
    limit: number,
    names?: string[],
    tags?: Record<string, string>,
  ): Promise<TelemetryData[]>;

  /**
   * Her telemetri adı için EN YENİ satır (tek cihaz) — `latest` modu
   * (talep-üzeri taze snapshot). `windowMs` penceresi dışındaki adlar atlanır.
   */
  getLatestPerName(
    deviceId: string,
    options?: { names?: string[]; windowMs?: number },
  ): Promise<TelemetryData[]>;

  /**
   * Verisi bulunan cihaz id'lerini listeler
   */
  listDevices(): Promise<string[]>;

  /**
   * Cihaz hypertable'i icin retention/compress/chunk politikalari uygular.
   * Politika zaten varsa tekrar eklenmez.
   */
  runRetention(deviceId: string, retainAfter?: string): Promise<void>;

  /**
   * Ham sorgu çalıştır (backend'in yerel dilinde: SQL/Flux — bakım işlemleri için)
   */
  executeRaw(sql: string, params?: unknown[]): Promise<unknown>;

  /**
   * Bağlantıyı kapat
   */
  close(): Promise<void>;

  /**
   * Sağlık kontrolü
   */
  health(): Promise<boolean>;
}
