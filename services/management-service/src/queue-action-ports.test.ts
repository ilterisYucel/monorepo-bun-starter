import { describe, expect, it, vi } from "vitest";
import { Result } from "@gd-monorepo/result";
import type { IMessageQueue } from "@gd-monorepo/core";
import type { CommandJobBuilder } from "@gd-monorepo/platform-commands";
import { QueueActionPorts } from "./queue-action-ports";

function fakeMq(result: { success: boolean; reason?: string } = { success: true }) {
  return {
    executeAndWait: vi.fn(async () => result),
    health: vi.fn(async () => true),
  } as unknown as IMessageQueue;
}

function fakeBuilder(
  outcome: ReturnType<typeof Result.ok> | ReturnType<typeof Result.err>,
) {
  return { build: vi.fn(() => outcome) } as unknown as CommandJobBuilder;
}

describe("QueueActionPorts — extension aksiyon portları (K9)", () => {
  it("command: adlandırılmış komut builder + executeAndWait", async () => {
    const mq = fakeMq();
    const builder = fakeBuilder(
      Result.ok({
        jobId: "j1",
        type: "COMMAND_DEVICE",
        deviceId: "BSC-1",
        timestamp: "2026-12-03T10:00:00Z",
        telemetries: [],
        validate: { timeoutMs: 1000, reads: [] },
      } as never),
    );
    const ports = new QueueActionPorts({ builder, mq });
    const result = await ports.command({ deviceId: "BSC-1", command: "start" });
    expect(result).toEqual({ success: true });
    expect(mq.executeAndWait).toHaveBeenCalledOnce();
  });

  it("command: çözümleme hatası reason döner", async () => {
    const builder = fakeBuilder(Result.err({ reason: "device_not_found" } as never));
    const ports = new QueueActionPorts({ builder, mq: fakeMq() });
    expect(await ports.command({ deviceId: "X", command: "start" })).toEqual({
      success: false,
      reason: "device_not_found",
    });
  });

  it("command: ham telemetri yazımı job üretir", async () => {
    const mq = fakeMq();
    const ports = new QueueActionPorts({
      builder: fakeBuilder(Result.err({ reason: "unused" } as never)),
      mq,
    });
    const result = await ports.command({
      deviceId: "HVAC-1",
      telemetries: [{ name: "Remote On/Off", value: 1 }],
    });
    expect(result).toEqual({ success: true });
    const job = (mq.executeAndWait as ReturnType<typeof vi.fn>).mock.calls[0]![0] as {
      type: string;
      telemetries: Array<{ name: string; value: unknown }>;
    };
    expect(job.type).toBe("COMMAND_DEVICE");
    expect(job.telemetries[0]).toMatchObject({ name: "Remote On/Off", value: 1 });
  });

  it("command: komut da telemetri de yoksa reddeder", async () => {
    const ports = new QueueActionPorts({ builder: fakeBuilder(Result.err({} as never)), mq: fakeMq() });
    expect(await ports.command({ deviceId: "X" })).toEqual({
      success: false,
      reason: "command_or_telemetries_required",
    });
  });

  it("maneuver: kanal yoksa fail (kademeli bozulma)", async () => {
    const ports = new QueueActionPorts({ builder: fakeBuilder(Result.err({} as never)), mq: fakeMq() });
    expect(await ports.maneuver("fl01_startup")).toEqual({
      ok: false,
      reason: "maneuver_channel_unavailable",
    });
  });
});
