import type { HistoryPoint, ITimeseriesDatabase } from "@gd-monorepo/core";

/** Tarihsel sorgu parametreleri (presentation'dan ham query sonrası). */
export interface TelemetryHistoryQuery {
  deviceIds?: string[];
  names?: string[];
  from: Date;
  to: Date;
  points?: number;
}

/** Uygulama katmanı — çevrimiçi cihaz listesi + tarihsel sorgu portu. */
export interface HistoryDeviceSource {
  refresh(): Promise<void>;
  online(): Array<{ id: string }>;
}

/**
 * GetTelemetryHistoryUseCase — tarihsel (Grafana benzeri) telemetri sorgusu.
 *
 * Sözleşme:
 * - Çevrimiçi cihazlar (registry) + `deviceIds` filtresi kesişimi sorgulanır;
 *   filtre yoksa tüm online cihazlar (mevcut `/telemetry/latest` deseni).
 * - Cihaz başına sorgular `Promise.allSettled` ile paralel; bir cihazın
 *   hatası diğerlerini engellemez (kademeli bozulma).
 * - Bucket/CA seçimi adaptörün (ITimeseriesDatabase.history) işidir.
 */
export class GetTelemetryHistoryUseCase {
  constructor(
    private readonly timescale: ITimeseriesDatabase,
    private readonly devices: HistoryDeviceSource,
  ) {}

  async execute(query: TelemetryHistoryQuery): Promise<HistoryPoint[]> {
    await this.devices.refresh();
    const ids = query.deviceIds ?? [];
    const targets = this.devices
      .online()
      .filter((device) => ids.length === 0 || ids.includes(device.id));

    const results = await Promise.allSettled(
      targets.map((device) =>
        this.timescale.history({
          deviceId: device.id,
          from: query.from,
          to: query.to,
          ...(query.points !== undefined ? { points: query.points } : {}),
          ...(query.names !== undefined ? { names: query.names } : {}),
        }),
      ),
    );
    return results.flatMap((result) =>
      result.status === "fulfilled" ? result.value : [],
    );
  }
}
