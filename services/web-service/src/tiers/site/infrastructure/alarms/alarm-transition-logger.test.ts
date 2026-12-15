import { describe, it, expect, vi } from "vitest";
import type { IAuditLog, AuditLogEntry } from "../../../../domain/services/IAuditLog";
import { AlarmTransitionLogger } from "./alarm-transition-logger";
import type { AlarmTransition } from "./alarm-mirror";

/** AK-2.x — geçişlerin site zincirine yazımı (SAHA-ALARM-RELAY SPEC). */
const transition = (kind: "raised" | "cleared"): AlarmTransition => ({
  kind,
  alarm: {
    containerId: "container-2",
    deviceId: "BSC-1",
    compositeId: "container-2:BSC-1",
    alarmName: "BSC Alarm",
    severity: "warning",
    active: kind === "raised",
    startedAt: "2026-12-14T10:00:00.000Z",
    ...(kind === "cleared" ? { endedAt: "2026-12-14T10:05:00.000Z" } : {}),
  },
});

function fakeAudit(failFirst = false) {
  const entries: AuditLogEntry[] = [];
  let shouldFail = failFirst;
  const audit: IAuditLog = {
    log: vi.fn(async (entry: AuditLogEntry) => {
      if (shouldFail) {
        shouldFail = false;
        throw new Error("audit yazilamadi");
      }
      entries.push(entry);
    }),
  };
  return { audit, entries };
}

describe("AlarmTransitionLogger", () => {
  it("AK-2.1 — yükselen kenar device_alarm olarak yazılır", async () => {
    const { audit, entries } = fakeAudit();
    await new AlarmTransitionLogger(audit).record([transition("raised")]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ eventCode: "device_alarm", category: "audit" });
  });

  it("AK-2.2 — düşen kenar device_alarm_cleared olarak yazılır", async () => {
    const { audit, entries } = fakeAudit();
    await new AlarmTransitionLogger(audit).record([transition("cleared")]);
    expect(entries[0]).toMatchObject({ eventCode: "device_alarm_cleared" });
  });

  it("AK-2.4 — context kaynak konteyner referansını taşır", async () => {
    const { audit, entries } = fakeAudit();
    await new AlarmTransitionLogger(audit).record([transition("raised")]);
    expect(entries[0]?.context).toMatchObject({
      deviceId: "container-2:BSC-1",
      containerId: "container-2",
      sourceDeviceId: "BSC-1",
      alarmName: "BSC Alarm",
    });
  });

  it("AK-2.3 — yazım hatası geçişi kuyrukta tutar, sonraki turda yeniden yazar", async () => {
    const { audit, entries } = fakeAudit(true);
    const logger = new AlarmTransitionLogger(audit);
    await logger.record([transition("raised")]);
    expect(entries).toHaveLength(0);
    expect(logger.pendingCount()).toBe(1);
    await logger.record([]);
    expect(entries).toHaveLength(1);
    expect(logger.pendingCount()).toBe(0);
  });
});

describe("AlarmTransitionLogger — içerik ve toplu işleme", () => {
  it("mesaj ve seviye geçiş türüne göre yazılır", async () => {
    const { audit, entries } = fakeAudit();
    const logger = new AlarmTransitionLogger(audit);
    await logger.record([transition("raised"), transition("cleared")]);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.level).toBe("warn");
    expect(entries[0]?.message).toContain("Konteyner alarmi");
    expect(entries[1]?.level).toBe("info");
    expect(entries[1]?.message).toContain("kapandi");
  });

  it("context endedAt taşır, startedAt yoksa alan eklenmez", async () => {
    const { audit, entries } = fakeAudit();
    await new AlarmTransitionLogger(audit).record([transition("cleared")]);
    expect(entries[0]?.context).toMatchObject({
      endedAt: "2026-12-14T10:05:00.000Z",
      containerId: "container-2",
    });
    await new AlarmTransitionLogger(audit).record([]);
  });

  it("boş geçiş listesi audit'e yazmaz", async () => {
    const { audit, entries } = fakeAudit();
    await new AlarmTransitionLogger(audit).record([]);
    expect(entries).toHaveLength(0);
  });

  it("birden çok hata birikirse hepsi kuyrukta tutulur ve sırayla yazılır", async () => {
    let fails = 2;
    const written: string[] = [];
    const audit: IAuditLog = {
      log: vi.fn(async (entry: AuditLogEntry) => {
        if (fails > 0) {
          fails -= 1;
          throw new Error("yazilamadi");
        }
        written.push(entry.eventCode);
      }),
    };
    const logger = new AlarmTransitionLogger(audit);
    await logger.record([transition("raised"), transition("raised"), transition("cleared")]);
    expect(logger.pendingCount()).toBe(2);
    expect(written).toEqual(["device_alarm_cleared"]);
    await logger.record([]);
    expect(logger.pendingCount()).toBe(0);
    // Kuyruk sırayla yazılır: önce başarılı cleared, sonra iki raised.
    expect(written).toEqual(["device_alarm_cleared", "device_alarm", "device_alarm"]);
  });
});

describe("AlarmTransitionLogger — tam metin/alan sözleşmesi", () => {
  it("yükselen mesaj metni birebir, context startedAt taşır", async () => {
    const { audit, entries } = fakeAudit();
    await new AlarmTransitionLogger(audit).record([transition("raised")]);
    expect(entries[0]?.message).toBe("Konteyner alarmi: container-2:BSC-1 BSC Alarm");
    expect(entries[0]?.eventCode).toBe("device_alarm");
    expect(entries[0]?.context?.startedAt).toBe("2026-12-14T10:00:00.000Z");
    expect(entries[0]?.context && "endedAt" in entries[0].context).toBe(false);
  });

  it("düşen mesaj metni birebir", async () => {
    const { audit, entries } = fakeAudit();
    await new AlarmTransitionLogger(audit).record([transition("cleared")]);
    expect(entries[0]?.message).toBe(
      "Konteyner alarmi kapandi: container-2:BSC-1 BSC Alarm",
    );
  });
});
