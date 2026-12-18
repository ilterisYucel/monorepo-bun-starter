import { beforeEach, describe, expect, it, vi } from "vitest";
import { request } from "./api.js";
import { resolveFieldId } from "./field.js";
import { fetchLiveSnapshot } from "./live.js";

vi.mock("./api.js", () => ({ request: vi.fn() }));
vi.mock("./field.js", () => ({ resolveFieldId: vi.fn(async () => "field-1") }));

const row = (deviceId, name, value) => ({
  deviceId,
  name,
  value,
  unit: "",
  description: name,
  timestamp: "2026-12-03T10:00:00Z",
});

const topology = {
  stations: [
    {
      key: "bess1",
      name: "S1",
      units: [1],
      feeders: { A: { cell: "H04", units: [1] }, B: { cell: "H05", units: [] } },
      containers: ["container-1"],
      pcs: ["PCS-1", "PCS-2"],
      mvDeviceId: "DEMO-MV-1",
    },
  ],
};

describe("fetchLiveSnapshot — canlı iki kaynak birleşimi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveFieldId.mockResolvedValue("field-1");
  });

  it("container satırları + site PCS + derived birleşir", async () => {
    request.mockImplementation(async (path) => {
      if (path.includes("/topology")) return topology;
      if (path.includes("/containers")) {
        return [
          {
            containerId: "container-1",
            connectionStatus: "connected",
            latestTelemetry: [
              row("BSC-1", "BSC SOC", 55),
              row("BSC-2", "BSC SOC", 57),
              row("HVAC-1", "Equipment Status", 1),
            ],
          },
        ];
      }
      if (path.includes("/derived")) return { stations: { bess1: { ready: true, poiMW: 1.2 } } };
      if (path.includes("/unified/alarms")) {
        return { alarms: [{ deviceId: "BSC-1", alarmName: "Max Pack Temp", severity: "error", active: true }] };
      }
      if (path.includes("/unified/telemetry")) {
        return {
          telemetries: [
            row("PCS-1", "PCS Operation Status", 1),
            row("PCS-2", "PCS Operation Status", 2),
          ],
        };
      }
      throw new Error(`beklenmeyen yol: ${path}`);
    });

    const result = await fetchLiveSnapshot({ stationKey: "bess1" });
    expect(result.state.units).toHaveLength(1);
    expect(result.state.units[0].banks.map((b) => b.soc)).toEqual([55, 57]);
    expect(result.state.units[0].pcs.map((p) => p.stateText)).toEqual(["Standby", "Charging"]);
    expect(result.state.units[0].hvac).toHaveLength(1);
    expect(result.state.derived).toEqual({ ready: true, poiMW: 1.2 });
    expect(result.state.faults).toHaveLength(1);
    expect(result.state.containerStatus).toEqual({ "container-1": "connected" });
    expect(result.state.expectedContainers).toEqual(["container-1"]);
    const requested = request.mock.calls.map((call) => String(call[0]));
    expect(
      requested.some((path) => path.includes("/containers?fields=deviceId,name,value,unit,timestamp")),
    ).toBe(true);
    expect(
      requested.some((path) =>
        path.includes("/latest-per-name?fields=deviceId,name,value,unit,timestamp"),
      ),
    ).toBe(true);
  });

  it("stationKey yoksa ilk istasyon", async () => {
    request.mockResolvedValueOnce(topology).mockResolvedValueOnce([]).mockResolvedValueOnce({ telemetries: [] }).mockResolvedValueOnce({ alarms: [] }).mockResolvedValueOnce({ stations: {} });
    const result = await fetchLiveSnapshot();
    expect(result.station.key).toBe("bess1");
  });

  it("fieldId çözülemezse hata", async () => {
    resolveFieldId.mockResolvedValue(null);
    await expect(fetchLiveSnapshot()).rejects.toThrow("field_id_unresolved");
  });

  it("topoloji boşsa station_not_found", async () => {
    request.mockResolvedValueOnce({ stations: [] }).mockResolvedValueOnce([]).mockResolvedValueOnce({ telemetries: [] }).mockResolvedValueOnce({ alarms: [] }).mockResolvedValueOnce({ stations: {} });
    await expect(fetchLiveSnapshot()).rejects.toThrow("station_not_found");
  });
});
