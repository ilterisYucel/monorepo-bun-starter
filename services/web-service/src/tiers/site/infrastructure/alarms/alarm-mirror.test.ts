import { describe, it, expect } from "vitest";
import { AlarmMirror, compositeDeviceId, type RemoteAlarm } from "./alarm-mirror";

/** AK-1.x — konteyner alarm aynası (SAHA-ALARM-RELAY SPEC). */
const alarm = (over: Partial<RemoteAlarm> = {}): RemoteAlarm => ({
  deviceId: "BSC-1",
  alarmName: "BSC Alarm",
  severity: "warning",
  active: true,
  startedAt: "2026-12-14T10:00:00.000Z",
  ...over,
});

describe("AlarmMirror", () => {
  it("AK-1.2 — composite kimlik ayrışır (aynı alarm iki konteynerde)", () => {
    expect(compositeDeviceId("container-1", "BSC-1")).toBe("container-1:BSC-1");
    const mirror = new AlarmMirror();
    mirror.update("container-1", [alarm()]);
    mirror.update("container-2", [alarm()]);
    const ids = mirror.snapshot().map((a) => a.compositeId).sort();
    expect(ids).toEqual(["container-1:BSC-1", "container-2:BSC-1"]);
  });

  it("AK-1.1 — baseline sonrası yükselen kenar geçiş üretir", () => {
    const mirror = new AlarmMirror();
    // İlk tur = baseline: geçiş YOK
    expect(mirror.update("container-1", [alarm({ active: false })])).toEqual([]);
    const transitions = mirror.update("container-1", [alarm({ active: true })]);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]).toMatchObject({ kind: "raised" });
    expect(transitions[0]?.alarm.compositeId).toBe("container-1:BSC-1");
  });

  it("AK-1.3 — aynı durum tekrar gelirse geçiş üretilmez (dedup)", () => {
    const mirror = new AlarmMirror();
    mirror.update("container-1", [alarm({ active: false })]);
    expect(mirror.update("container-1", [alarm({ active: true })])).toHaveLength(1);
    expect(mirror.update("container-1", [alarm({ active: true })])).toEqual([]);
  });

  it("düşen kenar ve yanıttan kaybolan alarm cleared üretir", () => {
    const mirror = new AlarmMirror();
    mirror.update("container-1", [alarm()]);
    const inactive = mirror.update("container-1", [alarm({ active: false })]);
    expect(inactive[0]).toMatchObject({ kind: "cleared" });
    // kaybolan alarm
    mirror.update("container-1", [alarm({ active: true })]);
    const vanished = mirror.update("container-1", []);
    expect(vanished[0]).toMatchObject({ kind: "cleared" });
  });

  it("snapshot son bilinen durumu döner", () => {
    const mirror = new AlarmMirror();
    mirror.update("container-1", [alarm(), alarm({ deviceId: "HVAC-1", alarmName: "HVAC Alarm" })]);
    expect(mirror.snapshot()).toHaveLength(2);
  });
});
