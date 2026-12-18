import { describe, expect, it, vi } from "vitest";
import type { HistoryPoint, ITimeseriesDatabase } from "@gd-monorepo/core";
import {
  GetTelemetryHistoryUseCase,
  type HistoryDeviceSource,
} from "./get-telemetry-history-use-case";

const POINT = (deviceId: string): HistoryPoint => ({
  deviceId,
  name: "Grid Active Power",
  timestamp: "2026-12-18T10:00:00.000Z",
  value: 1,
});

function setup(historyImpl?: (options: unknown) => Promise<HistoryPoint[]>) {
  const history = vi.fn(
    historyImpl ?? (async (options) => [POINT((options as { deviceId: string }).deviceId)]),
  );
  const timescale = { history } as unknown as ITimeseriesDatabase;
  const devices: HistoryDeviceSource = {
    refresh: vi.fn(async () => undefined),
    online: () => [{ id: "PCS-1" }, { id: "PCS-2" }],
  };
  const useCase = new GetTelemetryHistoryUseCase(timescale, devices);
  return { useCase, history, devices };
}

describe("GetTelemetryHistoryUseCase", () => {
  it("filtre yoksa tüm online cihazları sorgular; refresh çağrılır", async () => {
    const { useCase, history, devices } = setup();
    const out = await useCase.execute({
      from: new Date("2026-12-18T08:00:00Z"),
      to: new Date("2026-12-18T12:00:00Z"),
      points: 240,
      names: ["Grid Active Power"],
    });
    expect(devices.refresh).toHaveBeenCalled();
    expect(history).toHaveBeenCalledTimes(2);
    expect(out.map((p) => p.deviceId).sort()).toEqual(["PCS-1", "PCS-2"]);
  });

  it("deviceIds filtresi uygulanır", async () => {
    const { useCase, history } = setup();
    const out = await useCase.execute({
      deviceIds: ["PCS-2"],
      from: new Date("2026-12-18T08:00:00Z"),
      to: new Date("2026-12-18T12:00:00Z"),
    });
    expect(history).toHaveBeenCalledTimes(1);
    expect(out.map((p) => p.deviceId)).toEqual(["PCS-2"]);
  });

  it("bir cihazın hatası diğerlerini engellemez (allSettled)", async () => {
    const { useCase } = setup(async (options) => {
      const id = (options as { deviceId: string }).deviceId;
      if (id === "PCS-1") throw new Error("boom");
      return [POINT(id)];
    });
    const out = await useCase.execute({
      from: new Date("2026-12-18T08:00:00Z"),
      to: new Date("2026-12-18T12:00:00Z"),
    });
    expect(out.map((p) => p.deviceId)).toEqual(["PCS-2"]);
  });
});
