import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DeviceService } from "./device-service";
import type { IDevice, ReadDeviceJob, CommandDeviceJob, DeviceAlarmRule } from "@gd-monorepo/shared-types";

import type { IMessageQueue, ISqlDatabase } from "@gd-monorepo/core";
import { TamperLogger } from "tamper-logger";

import type { DeviceScheduler } from "./device-scheduler";

/**
 * device-service sözleşmesi (Faz 0 T0.11):
 *
 * KARAKTERİZASYON (değişiklik öncesi, doğrulandı — Açık 1): read() hatası
 * try/catch'siz processor'a SIZIYORDU; write hatası ham console.error'dı.
 * T0.11 ile bu davranış BİLİNÇLİ değişti:
 *
 * - read hatası: processor reject ETMEZ (poll devam, attempts:1); logger varsa
 *   online→offline GEÇİŞİNDE 1× error `modbus_read_failed` + `devices.status='offline'`;
 *   sürekli hatada 60 sn'de 1 debug; offline→online geçişinde 1× info
 *   `device_online` + status='online'.
 * - komut: write hatası → audit `command_rejected` + app `modbus_write_failed`;
 *   başarılı → audit `command_executed` (audit fail-closed — log hatası job'ı düşürür).
 * - Logger yoksa eski davranış korunur (geriye uyumluluk).
 */

function fakeDevice(overrides: Partial<IDevice> = {}): IDevice {
  return {
    id: "bsc-1",
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
    read: vi.fn().mockResolvedValue([
      {
        name: "Voltage",
        value: 220,
        timestamp: new Date().toISOString(),
        deviceId: "bsc-1",
        description: "Voltage reading",
        unit: "V",
      },
    ]),
    write: vi.fn().mockResolvedValue(undefined),
    writeAtomic: vi.fn(),
    ...overrides,
  };
}

function mockMq(capture: { processor?: (job: never) => Promise<unknown> }): IMessageQueue {
  const byType: Record<string, (job: never) => Promise<unknown>> = {};
  return {
    addJob: vi.fn(),
    executeAndWait: vi.fn(),
    addRepeatableJob: vi.fn(),
    addRepeatableJobEvery: vi.fn(),
    registerWorker: vi.fn(),
    registerWorkerFor: vi.fn().mockImplementation(
      (type: string, processor: (job: never) => Promise<unknown>) => {
        byType[type] = processor;
        capture.processor = (job: never) =>
          byType[(job as { type: string }).type](job);
      },
    ),
    close: vi.fn(),
    queueStatus: vi.fn(),
    queueStats: vi.fn(),
    health: vi.fn().mockResolvedValue(true),
  };
}

function mockScheduler(): DeviceScheduler {
  return {
    scheduleRead: vi.fn().mockResolvedValue(undefined),
    scheduleManagement: vi.fn().mockResolvedValue(undefined),
    publishTelemetry: vi.fn().mockResolvedValue({ writeEnqueued: true }),
    close: vi.fn().mockResolvedValue(undefined),
  } as unknown as DeviceScheduler;
}

function mockSql(): ISqlDatabase {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    execute: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(),
    queryOne: vi.fn(),
    health: vi.fn().mockResolvedValue(true),
  };
}

function mockLogger(): { logger: TamperLogger; log: ReturnType<typeof vi.fn> } {
  const log = vi.fn().mockResolvedValue(undefined);
  return { logger: { log } as unknown as TamperLogger, log };
}

function readJob(deviceId = "bsc-1"): ReadDeviceJob {
  return { jobId: "r-1", type: "READ_DEVICE", deviceId, timestamp: new Date().toISOString() };
}

function commandJob(overrides: Partial<CommandDeviceJob> = {}): CommandDeviceJob {
  return {
    jobId: "c-1",
    type: "COMMAND_DEVICE",
    deviceId: "bsc-1",
    timestamp: new Date().toISOString(),
    telemetries: [
      {
        name: "Power",
        value: 100,
        timestamp: new Date().toISOString(),
        deviceId: "bsc-1",
        description: "Güç",
        unit: "kW",
      },
    ],
    ...overrides,
  };
}

function buildService(
  device: IDevice,
  deps: {
    sql?: ISqlDatabase;
    logger?: TamperLogger;
    alarms?: DeviceAlarmRule[];
    tags?: Record<string, string>;
  } = {},
) {
  const capture: { processor?: (job: never) => Promise<unknown> } = {};
  const mq = mockMq(capture);
  const scheduler = mockScheduler();
  const service = new DeviceService(
    [{
      device,
      pollIntervalMs: 1000,
      name: "BSC 1",
      manufacturer: undefined,
      model: undefined,
      protocol: "modbus",
      type: "bsc",
      configConnection: {},
      alarms: deps.alarms,
    }],
    mq,
    scheduler,
    deps.sql,
    deps.tags,
    deps.logger,
  );
  return { service, mq, scheduler, capture };
}

describe("device-service — telemetri tag'leri (service.json#tags)", () => {
  it("yayınlanan telemetriye servis tag'leri + device_id basılır", async () => {
    const { service, capture, scheduler } = buildService(fakeDevice(), {
      tags: { container_id: "container-1", customer: "polatli" },
    });
    await service.start();

    await capture.processor!(readJob() as never);

    const published = (scheduler.publishTelemetry as unknown as {
      mock: { calls: Array<[string, Array<{ tags?: Record<string, string> }>]> };
    }).mock.calls[0]![1];
    expect(published[0]!.tags).toEqual({
      container_id: "container-1",
      customer: "polatli",
      device_id: "bsc-1",
    });
  });

  it("tag verilmezse yalnız device_id basılır", async () => {
    const { service, capture, scheduler } = buildService(fakeDevice());
    await service.start();

    await capture.processor!(readJob() as never);

    const published = (scheduler.publishTelemetry as unknown as {
      mock: { calls: Array<[string, Array<{ tags?: Record<string, string> }>]> };
    }).mock.calls[0]![1];
    expect(published[0]!.tags).toEqual({ device_id: "bsc-1" });
  });
});

describe("device-service T0.11 sözleşmesi (hata yolları + log)", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-24T10:00:00Z"));
  });

  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    vi.useRealTimers();
  });

  it("start(): yalnız READ_DEVICE/COMMAND_DEVICE worker kaydeder (çoklu-tüketici koruması)", async () => {
    const device = fakeDevice();
    const { service, mq } = buildService(device);
    await service.start();
    expect(mq.registerWorker).not.toHaveBeenCalled();
    const types = (mq.registerWorkerFor as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);
    expect(types).toEqual(["READ_DEVICE", "COMMAND_DEVICE"]);
  });

  describe("readDevice hata yolu (Açık 1 kapanışı)", () => {
    it("read hatası processor'ı REJECT ETMEZ — poll devam eder", async () => {
      const device = fakeDevice({ read: vi.fn().mockRejectedValue(new Error("Modbus timeout")) });
      const { service, scheduler, capture } = buildService(device);
      await service.start();
      await expect(capture.processor!(readJob() as never)).resolves.toBeUndefined();
      expect(scheduler.publishTelemetry).not.toHaveBeenCalled();
    });

    it("online→offline geçişinde 1× error log + devices.status='offline'", async () => {
      const device = fakeDevice({ read: vi.fn().mockRejectedValue(new Error("timeout")) });
      const sql = mockSql();
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(device, { sql, logger });
      await service.start();

      await capture.processor!(readJob() as never);

      expect(log).toHaveBeenCalledTimes(1);
      const input = log.mock.calls[0][0];
      expect(input.eventCode).toBe("modbus_read_failed");
      expect(input.level).toBe("error");
      expect(input.context.deviceId).toBe("bsc-1");
      expect(sql.execute).toHaveBeenCalledWith(
        expect.stringContaining("'offline'"),
        ["bsc-1"],
      );
    });

    it("sürekli hata 60 sn içinde yeni log üretmez (spam önleme)", async () => {
      const device = fakeDevice({ read: vi.fn().mockRejectedValue(new Error("timeout")) });
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(device, { logger });
      await service.start();

      await capture.processor!(readJob() as never);
      await capture.processor!(readJob() as never);
      await capture.processor!(readJob() as never);
      expect(log).toHaveBeenCalledTimes(1);
    });

    it("60 sn sonra debug hatırlatma üretir", async () => {
      const device = fakeDevice({ read: vi.fn().mockRejectedValue(new Error("timeout")) });
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(device, { logger });
      await service.start();

      await capture.processor!(readJob() as never);
      vi.advanceTimersByTime(60_001);
      await capture.processor!(readJob() as never);

      expect(log).toHaveBeenCalledTimes(2);
      expect(log.mock.calls[1][0].level).toBe("debug");
    });

    it("offline→online geçişinde info log + status='online'", async () => {
      const failing = fakeDevice({ read: vi.fn().mockRejectedValue(new Error("timeout")) });
      const sql = mockSql();
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(failing, { sql, logger });
      await service.start();

      await capture.processor!(readJob() as never);
      expect(log).toHaveBeenCalledTimes(1);

      (failing.read as ReturnType<typeof vi.fn>).mockResolvedValue([
        { name: "Voltage", value: 220, timestamp: new Date().toISOString(), deviceId: "bsc-1", description: "d", unit: "V" },
      ]);
      await capture.processor!(readJob() as never);

      const onlineLog = log.mock.calls[1][0];
      expect(onlineLog.eventCode).toBe("device_online");
      expect(onlineLog.level).toBe("info");
      expect(sql.execute).toHaveBeenCalledWith(
        expect.stringContaining("'online'"),
        ["bsc-1"],
      );
    });

    it("gecikmiş offline yazımı, araya giren başarılı okumanın online durumunu EZMEZ (yarış)", async () => {
      const device = fakeDevice({ read: vi.fn().mockRejectedValue(new Error("timeout")) });
      const sql = mockSql();
      const log = vi.fn();
      let markLogged!: () => void;
      let releaseLog!: () => void;
      const logged = new Promise<void>((resolve) => { markLogged = resolve; });
      const pendingLog = new Promise<void>((resolve) => { releaseLog = resolve; });
      log.mockImplementationOnce(async () => {
        markLogged();
        await pendingLog;
      });
      log.mockResolvedValue(undefined);
      const { service, capture } = buildService(device, {
        sql,
        logger: { log } as unknown as TamperLogger,
      });
      await service.start();

      // Okuma hatası: handleReadFailure logger.log'u beklerken askıda kalır.
      const firstFailure = capture.processor!(readJob() as never);
      await logged;

      // Araya giren başarılı okuma: markOnline DB'ye online yazar.
      (device.read as ReturnType<typeof vi.fn>).mockResolvedValue([
        { name: "Voltage", value: 220, timestamp: new Date().toISOString(), deviceId: "bsc-1", description: "d", unit: "V" },
      ]);
      await capture.processor!(readJob() as never);

      // İlk (gecikmiş) hata devam eder — offline yazımı ATLANMALI.
      releaseLog();
      await firstFailure;

      const writes = (sql.execute as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
      const offlineWrites = writes.filter((q) => q.includes("UPDATE devices SET status = 'offline'"));
      const onlineWrites = writes.filter((q) => q.includes("UPDATE devices SET status = 'online'"));
      expect(onlineWrites).toHaveLength(1);
      expect(offlineWrites).toHaveLength(0);
      expect(log.mock.calls.map((c) => c[0].eventCode)).toEqual([
        "modbus_read_failed",
        "device_online",
      ]);
    });

    it("online logu beklerken gelen yeni hata, gecikmiş online yazımını EZER", async () => {
      const failing = fakeDevice({ read: vi.fn().mockRejectedValue(new Error("timeout")) });
      const sql = mockSql();
      const log = vi.fn().mockResolvedValue(undefined);
      let markOnlineLogged!: () => void;
      let releaseOnlineLog!: () => void;
      const onlineLogged = new Promise<void>((resolve) => { markOnlineLogged = resolve; });
      const pendingOnlineLog = new Promise<void>((resolve) => { releaseOnlineLog = resolve; });
      log
        .mockResolvedValueOnce(undefined) // ilk offline logu
        .mockImplementationOnce(async () => {
          markOnlineLogged();
          await pendingOnlineLog;
        });
      const { service, capture } = buildService(failing, {
        sql,
        logger: { log } as unknown as TamperLogger,
      });
      await service.start();

      await capture.processor!(readJob() as never); // offline
      (failing.read as ReturnType<typeof vi.fn>).mockResolvedValue([
        { name: "Voltage", value: 220, timestamp: new Date().toISOString(), deviceId: "bsc-1", description: "d", unit: "V" },
      ]);
      const onlineRun = capture.processor!(readJob() as never);
      await onlineLogged;

      // Online logger'ı beklerken yeni hata gelir (offline geçişi yeniden başlar).
      (failing.read as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("timeout-2"));
      await capture.processor!(readJob() as never);

      releaseOnlineLog();
      await onlineRun;

      const writes = (sql.execute as ReturnType<typeof vi.fn>).mock.calls.map((c) => String(c[0]));
      expect(writes.filter((q) => q.includes("UPDATE devices SET status = 'online'"))).toHaveLength(0);
      expect(
        writes.filter((q) => q.includes("UPDATE devices SET status = 'offline'")).length,
      ).toBeGreaterThanOrEqual(2);
    });

    it("logger yoksa eski davranış korunur (console.warn)", async () => {
      const { service, capture } = buildService(fakeDevice());
      await service.start();
      await capture.processor!(readJob("yok") as never);
      expect(warn).toHaveBeenCalled();
    });
  });

  describe("executeCommand audit (T0.11)", () => {
    it("write hatası → audit command_rejected + app modbus_write_failed", async () => {
      const device = fakeDevice({ write: vi.fn().mockRejectedValue(new Error("Write failed")) });
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(device, { logger });
      await service.start();

      const result = await capture.processor!(commandJob() as never) as { success: boolean };
      expect(result.success).toBe(false);

      const events = log.mock.calls.map((c) => c[0]);
      const rejected = events.find((e: { eventCode: string }) => e.eventCode === "command_rejected");
      const writeFailed = events.find((e: { eventCode: string }) => e.eventCode === "modbus_write_failed");
      expect(rejected.category).toBe("audit");
      expect(rejected.context.deviceId).toBe("bsc-1");
      expect(rejected.context.telemetryNames).toEqual(["Power"]);
      expect(writeFailed.category).toBe("app");
      expect(error).not.toHaveBeenCalled();
    });

    it("başarılı yazma → audit command_executed", async () => {
      const device = fakeDevice();
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(device, { logger });
      await service.start();

      const result = await capture.processor!(commandJob() as never) as { success: boolean };
      expect(result.success).toBe(true);

      const executed = log.mock.calls
        .map((c) => c[0])
        .find((e: { eventCode: string }) => e.eventCode === "command_executed");
      expect(executed).toBeDefined();
      expect(executed.category).toBe("audit");
    });

    it("audit fail-closed: command_rejected logu başarısızsa job düşer", async () => {
      const device = fakeDevice({ write: vi.fn().mockRejectedValue(new Error("Write failed")) });
      const log = vi.fn().mockRejectedValue(new Error("audit sink down"));
      const { service, capture } = buildService(device, {
        logger: { log } as unknown as TamperLogger,
      });
      await service.start();

      await expect(capture.processor!(commandJob() as never)).rejects.toThrow();
    });
  });

  describe("validate.expect ilişki sözcükleri (PCS-WATTOX T-P3)", () => {
    function readBack(value: number): IDevice["read"] {
      return vi.fn().mockResolvedValue([
        {
          name: "Grid Active Power",
          value,
          timestamp: new Date().toISOString(),
          deviceId: "bsc-1",
          description: "",
          unit: "kW",
        },
      ]);
    }

    it("'positive' sağlanıyorsa → validated: true", async () => {
      const device = fakeDevice({ read: readBack(100) });
      const { service, capture } = buildService(device);
      await service.start();

      const promise = capture.processor!(commandJob({
        validate: {
          timeoutMs: 2000,
          reads: [{ name: "Grid Active Power", expect: "positive" }],
        },
      }) as never);
      await vi.advanceTimersByTimeAsync(100);
      const result = (await promise) as { success: boolean; validated?: boolean };
      expect(result.success).toBe(true);
      expect(result.validated).toBe(true);
    });

    it("ilişki sağlanmıyorsa timeout sonuna kadar poll → success: false, validated: false", async () => {
      const device = fakeDevice({ read: readBack(-100) });
      const { service, capture } = buildService(device);
      await service.start();

      const promise = capture.processor!(commandJob({
        validate: {
          timeoutMs: 2000,
          reads: [{ name: "Grid Active Power", expect: "positive" }],
        },
      }) as never);
      await vi.advanceTimersByTimeAsync(2100);
      const result = (await promise) as { success: boolean; validated?: boolean };
      expect(result.success).toBe(false); // NEW-3: timeout = başarısız
      expect(result.validated).toBe(false);
    });

    it("ilişki dışı string birebir eşitlik olarak kalır", async () => {
      const device = fakeDevice({
        read: vi.fn().mockResolvedValue([
          {
            name: "Mode",
            value: "open",
            timestamp: new Date().toISOString(),
            deviceId: "bsc-1",
            description: "",
            unit: "",
          },
        ]),
      });
      const { service, capture } = buildService(device);
      await service.start();

      const promise = capture.processor!(commandJob({
        validate: {
          timeoutMs: 2000,
          reads: [{ name: "Mode", expect: "open" }],
        },
      }) as never);
      await vi.advanceTimersByTimeAsync(100);
      const result = (await promise) as { success: boolean; validated?: boolean };
      expect(result.validated).toBe(true);
    });

    it("okuma her denemede hata verirse → validated:false + reason okuma hatasını içerir", async () => {
      const device = fakeDevice({ read: vi.fn().mockRejectedValue(new Error("modbus boom")) });
      const { service, capture } = buildService(device);
      await service.start();

      const promise = capture.processor!(commandJob({
        validate: {
          timeoutMs: 2000,
          reads: [{ name: "Grid Active Power", expect: "positive" }],
        },
      }) as never);
      await vi.advanceTimersByTimeAsync(2100);
      const result = (await promise) as { success: boolean; validated?: boolean; reason?: string };
      expect(result.success).toBe(false); // NEW-3
      expect(result.validated).toBe(false);
      expect(result.reason).toContain("last read failed");
      expect(result.reason).toContain("modbus boom");
    });
  });

  describe("bilinmeyen cihaz", () => {
    it("logger varsa request_rejected loglanır, publish yok", async () => {
      const { logger, log } = mockLogger();
      const { service, scheduler, capture } = buildService(fakeDevice(), { logger });
      await service.start();
      await capture.processor!(readJob("yok") as never);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0].eventCode).toBe("request_rejected");
      expect(scheduler.publishTelemetry).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe("cihaz alarm orkestrasyonu (Faz 0 eki)", () => {
    const ALARM_RULES: DeviceAlarmRule[] = [
      { telemetry: "BSC Fault", severity: "error", description: "BSC arızası" },
    ];

    function faultRead(value: number) {
      return fakeDevice({
        read: vi.fn().mockResolvedValue([
          {
            name: "BSC Fault",
            value,
            timestamp: new Date().toISOString(),
            deviceId: "bsc-1",
            description: "Arıza biti",
            unit: "-",
          },
        ]),
      });
    }

    it("yükselen kenar → activate UPSERT + tek device_alarm logu", async () => {
      const sql = mockSql();
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(faultRead(1), {
        sql,
        logger,
        alarms: ALARM_RULES,
      });
      await service.start();

      await capture.processor!(readJob() as never);

      expect(sql.execute).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO device_alarms"),
        expect.any(Array),
      );
      const alarmLogs = log.mock.calls
        .map((c) => c[0])
        .filter((e: { eventCode: string }) => e.eventCode === "device_alarm");
      expect(alarmLogs).toHaveLength(1);
      expect(alarmLogs[0].level).toBe("error");
      expect(alarmLogs[0].context.alarm).toBe("BSC Fault");
    });

    it("aktifken tekrar eden okumalar SESSİZDİR (dedup)", async () => {
      const sql = mockSql();
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(faultRead(1), {
        sql,
        logger,
        alarms: ALARM_RULES,
      });
      await service.start();

      await capture.processor!(readJob() as never);
      await capture.processor!(readJob() as never);
      await capture.processor!(readJob() as never);

      const alarmLogs = log.mock.calls.filter(
        (c) => c[0].eventCode === "device_alarm",
      );
      expect(alarmLogs).toHaveLength(1);
      const activates = (sql.execute as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => String(c[0]).includes("INSERT INTO device_alarms"),
      );
      expect(activates).toHaveLength(1);
    });

    it("düşen kenar → deactivate + device_alarm_cleared logu", async () => {
      const sql = mockSql();
      const { logger, log } = mockLogger();
      const device = faultRead(1);
      const { service, capture } = buildService(device, {
        sql,
        logger,
        alarms: ALARM_RULES,
      });
      await service.start();

      await capture.processor!(readJob() as never);
      (device.read as ReturnType<typeof vi.fn>).mockResolvedValue([
        {
          name: "BSC Fault",
          value: 0,
          timestamp: new Date().toISOString(),
          deviceId: "bsc-1",
          description: "Arıza biti",
          unit: "-",
        },
      ]);
      await capture.processor!(readJob() as never);

      expect(sql.execute).toHaveBeenCalledWith(
        expect.stringContaining("SET active = FALSE"),
        ["bsc-1", "BSC Fault"],
      );
      const cleared = log.mock.calls
        .map((c) => c[0])
        .find((e: { eventCode: string }) => e.eventCode === "device_alarm_cleared");
      expect(cleared).toBeDefined();
      expect(cleared.level).toBe("info");
    });

    it("çözülme sonrası yeniden oluşum → yeniden tek log", async () => {
      const sql = mockSql();
      const { logger, log } = mockLogger();
      const device = faultRead(1);
      const { service, capture } = buildService(device, {
        sql,
        logger,
        alarms: ALARM_RULES,
      });
      await service.start();

      await capture.processor!(readJob() as never);
      (device.read as ReturnType<typeof vi.fn>).mockResolvedValue([
        { name: "BSC Fault", value: 0, timestamp: "t", deviceId: "bsc-1", description: "d", unit: "-" },
      ]);
      await capture.processor!(readJob() as never);
      (device.read as ReturnType<typeof vi.fn>).mockResolvedValue([
        { name: "BSC Fault", value: 1, timestamp: "t", deviceId: "bsc-1", description: "d", unit: "-" },
      ]);
      await capture.processor!(readJob() as never);

      const alarmLogs = log.mock.calls.filter(
        (c) => c[0].eventCode === "device_alarm",
      );
      expect(alarmLogs).toHaveLength(2);
    });

    it("logger yoksa durum tablosu yine çalışır", async () => {
      const sql = mockSql();
      const { service, capture } = buildService(faultRead(1), {
        sql,
        alarms: ALARM_RULES,
      });
      await service.start();
      await capture.processor!(readJob() as never);
      expect(sql.execute).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO device_alarms"),
        expect.any(Array),
      );
    });

    it("sql yoksa yalnızca log çalışır (tablo yazımı atlanır)", async () => {
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(faultRead(1), {
        logger,
        alarms: ALARM_RULES,
      });
      await service.start();
      await capture.processor!(readJob() as never);
      expect(log.mock.calls.some((c) => c[0].eventCode === "device_alarm")).toBe(true);
    });

    it("alarm kuralları yoksa hiçbir alarm işlemi yapılmaz", async () => {
      const sql = mockSql();
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(faultRead(1), { sql, logger });
      await service.start();
      await capture.processor!(readJob() as never);
      expect(log).not.toHaveBeenCalled();
      const alarmSql = (sql.execute as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => String(c[0]).includes("device_alarms"),
      );
      // start() yalnızca DDL (CREATE + ALTER migration) + resetAll çalıştırır — activate/deactivate YOK
      expect(
        (sql.execute as ReturnType<typeof vi.fn>).mock.calls.some((c) =>
          String(c[0]).includes("INSERT INTO device_alarms"),
        ),
      ).toBe(false);
      expect(alarmSql.length).toBeLessThanOrEqual(3);
    });

    it("start() restart sonrası bayat aktifleri kapatır + dedup sıfırlar", async () => {
      const sql = mockSql();
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(faultRead(1), {
        sql,
        logger,
        alarms: ALARM_RULES,
      });
      await service.start();

      expect(sql.execute).toHaveBeenCalledWith(
        expect.stringContaining("SET active = FALSE"),
        [["bsc-1"]],
      );

      // start reset sonrası aktif koşul → yeni yükselen kenar (tek log)
      await capture.processor!(readJob() as never);
      const alarmLogs = log.mock.calls.filter(
        (c) => c[0].eventCode === "device_alarm",
      );
      expect(alarmLogs).toHaveLength(1);
    });

    it("durum tablosu hatası imzalı logu ATLAMAZ (katman bağımsızlığı)", async () => {
      const sql = mockSql();
      (sql.execute as ReturnType<typeof vi.fn>).mockImplementation(async (q: unknown) => {
        if (String(q).includes("INSERT INTO device_alarms")) throw new Error("db down");
      });
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(faultRead(1), {
        sql,
        logger,
        alarms: ALARM_RULES,
      });
      await service.start();

      await capture.processor!(readJob() as never);

      const alarmLogs = log.mock.calls
        .map((c) => c[0])
        .filter((e: { eventCode: string }) => e.eventCode === "device_alarm");
      expect(alarmLogs).toHaveLength(1);
      // hata sessiz yutulmaz — ops.warn (console fallback)
      expect(warn).toHaveBeenCalled();
    });

    it("log hatası UPSERT'i ATLAMAZ + poll'u kesmez", async () => {
      const sql = mockSql();
      const log = vi.fn().mockRejectedValue(new Error("sink down"));
      const { service, capture } = buildService(faultRead(1), {
        sql,
        logger: { log } as unknown as TamperLogger,
        alarms: ALARM_RULES,
      });
      await service.start();

      await expect(capture.processor!(readJob() as never)).resolves.toBeUndefined();

      expect(sql.execute).toHaveBeenCalledWith(
        expect.stringContaining("INSERT INTO device_alarms"),
        expect.any(Array),
      );
      expect(warn).toHaveBeenCalled();
    });

    it("iki eşzamanlı geçiş → 2 UPSERT + 2 log (allSettled)", async () => {
      const rules: DeviceAlarmRule[] = [
        { telemetry: "BSC Fault", severity: "error", description: "a" },
        { telemetry: "PCS Fault", severity: "warning", description: "b" },
      ];
      const device = fakeDevice({
        read: vi.fn().mockResolvedValue([
          { name: "BSC Fault", value: 1, timestamp: new Date().toISOString(), deviceId: "bsc-1", description: "", unit: "-" },
          { name: "PCS Fault", value: 1, timestamp: new Date().toISOString(), deviceId: "bsc-1", description: "", unit: "-" },
        ]),
      });
      const sql = mockSql();
      const { logger, log } = mockLogger();
      const { service, capture } = buildService(device, { sql, logger, alarms: rules });
      await service.start();

      await capture.processor!(readJob() as never);

      const activates = (sql.execute as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c) => String(c[0]).includes("INSERT INTO device_alarms"),
      );
      expect(activates).toHaveLength(2);
      const alarmLogs = log.mock.calls.filter((c) => c[0].eventCode === "device_alarm");
      expect(alarmLogs).toHaveLength(2);
    });
  });
});
