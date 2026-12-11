import { describe, expect, it } from "vitest";
import { commandPlan, splitAlarmId } from "./live-ems.js";

describe("splitAlarmId", () => {
  it("deviceId:alarmName biçimini parçalar", () => {
    expect(splitAlarmId("BSC-1:BSC Fault Status")).toEqual({ deviceId: "BSC-1", alarmName: "BSC Fault Status" });
    expect(splitAlarmId("no-colon")).toBeNull();
    expect(splitAlarmId(undefined)).toBeNull();
  });
});

describe("commandPlan — konsol komutu → backend çağrısı", () => {
  it("startup → fl01_start manevrası", () => {
    expect(commandPlan({ type: "startup" })).toMatchObject({ kind: "maneuver", name: "fl01_start" });
  });

  it("shutdown/stop → bsc_stop + DC şalter açma", () => {
    const plan = commandPlan({ type: "shutdown" });
    expect(plan).toMatchObject({ kind: "maneuver", name: "bsc_stop" });
    expect(plan.after.map((x) => x.deviceId)).toEqual(["CB-1", "CB-2"]);
    expect(commandPlan({ type: "stop" }).name).toBe("bsc_stop");
  });

  it("bakım gir/çıkış ve kalibrasyon kataloğa bağlanır", () => {
    expect(commandPlan({ type: "maintEnter" }).name).toBe("fl10_maintenance_enter");
    expect(commandPlan({ type: "maintExit" }).name).toBe("fl10_maintenance_exit");
    expect(commandPlan({ type: "calSchedule" }).name).toBe("dc_calibration_request");
  });

  it("DC şalter ve raf kontaktörü banka eşlemesi", () => {
    expect(commandPlan({ type: "dcb", bank: "A", close: true })).toMatchObject({ kind: "command", deviceId: "CB-1", command: "close" });
    expect(commandPlan({ type: "dcb", bank: "B", close: false })).toMatchObject({ deviceId: "CB-2", command: "open" });
    expect(commandPlan({ type: "contactor", bank: "B", close: true })).toMatchObject({ deviceId: "BSC-2", command: "close_contactors" });
    expect(commandPlan({ type: "contactor", bank: "A", close: false })).toMatchObject({ deviceId: "BSC-1", command: "open_contactors" });
  });

  it("HVAC aç/kapa ve mod", () => {
    expect(commandPlan({ type: "hvac", idx: 2, on: true })).toMatchObject({ kind: "command", deviceId: "HVAC-3", command: "on" });
    expect(commandPlan({ type: "hvac", idx: 0, on: false })).toMatchObject({ deviceId: "HVAC-1", command: "off" });
    expect(commandPlan({ type: "hvacMode", mode: "cool" })).toMatchObject({ kind: "bulk", mode: "force_cool" });
    expect(commandPlan({ type: "hvacMode", mode: "auto" })).toMatchObject({ kind: "bulk", mode: "force_off" });
  });

  it("desteklenmeyen komutlar net ret döner", () => {
    expect(commandPlan({ type: "hvacSet" })).toMatchObject({ kind: "unsupported" });
    expect(commandPlan({ type: "bogus" }).kind).toBe("unsupported");
  });
});
