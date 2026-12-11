import { describe, expect, it } from "vitest";
import { commandPayload } from "./commands.js";

describe("commandPayload — UI komutu → sunucu gövdesi (strict şema)", () => {
  it("yalnız tanımlı alanları taşır", () => {
    expect(commandPayload({ deviceId: "BSC-1", command: "start" })).toEqual({
      deviceId: "BSC-1",
      command: "start",
    });
  });

  it("telemetri satırlarında unit yalnız verilmişse gönderilir", () => {
    expect(
      commandPayload({
        deviceId: "HVAC-1",
        telemetries: [
          { name: "Remote On/Off", value: 1 },
          { name: "Cooling Setpoint", value: 22, unit: "°C" },
        ],
      }),
    ).toEqual({
      deviceId: "HVAC-1",
      telemetries: [
        { name: "Remote On/Off", value: 1 },
        { name: "Cooling Setpoint", value: 22, unit: "°C" },
      ],
    });
  });

  it("params ve timer aynen geçer", () => {
    expect(
      commandPayload({
        deviceId: "PCS-1",
        command: "charge",
        params: { powerKw: 1000 },
        timer: { durationMs: 60_000, stopCommand: "stop" },
      }),
    ).toEqual({
      deviceId: "PCS-1",
      command: "charge",
      params: { powerKw: 1000 },
      timer: { durationMs: 60_000, stopCommand: "stop" },
    });
  });

  it("tanımsız alanlar gövdeye sızmaz", () => {
    const body = commandPayload({ deviceId: "CB-1", command: undefined, params: undefined });
    expect(Object.keys(body)).toEqual(["deviceId"]);
  });
});
