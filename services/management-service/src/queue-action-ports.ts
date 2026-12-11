// QueueActionPorts — extension aksiyonlarını mevcut kanallara bağlar (SPEC K9).
// command → CommandJobBuilder + BullMQ executeAndWait; maneuver/operation →
// mevcut HTTP kanalı; log/notify → TamperLogger (varsa) + console.
import type { IMessageQueue } from "@gd-monorepo/core";
import type { CommandDeviceJob, TelemetryData } from "@gd-monorepo/shared-types";
import type { TamperLogger } from "tamper-logger";
import type { ActionPorts } from "@gd-monorepo/management-runtime";
import type { CommandJobBuilder } from "@gd-monorepo/platform-commands";
import type { IManeuverOperationChannel } from "./maneuver-operation-channel";

const DEFAULT_COMMAND_TIMEOUT_MS = 3000;
const DEFAULT_COMMAND_TIMEOUT_BUFFER_MS = 2000;

export interface QueueActionPortsConfig {
  builder: CommandJobBuilder;
  mq: IMessageQueue;
  maneuverOperations?: IManeuverOperationChannel;
  logger?: TamperLogger;
  commandTimeoutBufferMs?: number;
}

export class QueueActionPorts implements ActionPorts {
  private readonly builder: CommandJobBuilder;
  private readonly mq: IMessageQueue;
  private readonly maneuverOperations: IManeuverOperationChannel | undefined;
  private readonly logger: TamperLogger | undefined;
  private readonly bufferMs: number;

  constructor(config: QueueActionPortsConfig) {
    this.builder = config.builder;
    this.mq = config.mq;
    this.maneuverOperations = config.maneuverOperations;
    this.logger = config.logger;
    this.bufferMs =
      config.commandTimeoutBufferMs ?? DEFAULT_COMMAND_TIMEOUT_BUFFER_MS;
  }

  async command(input: {
    deviceId: string;
    command?: string;
    telemetries?: Array<{ name: string; value: unknown; unit?: string }>;
    params?: Record<string, unknown>;
  }): Promise<{ success: boolean; reason?: string }> {
    const job = this.buildJob(input);
    if (!job.ok) return { success: false, reason: job.reason };
    const timeoutMs =
      (job.value.validate?.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS) + this.bufferMs;
    try {
      const result = await this.mq.executeAndWait(job.value, timeoutMs);
      return {
        success: result.success,
        ...(result.reason !== undefined ? { reason: result.reason } : {}),
      };
    } catch (err) {
      return { success: false, reason: String(err) };
    }
  }

  async maneuver(name: string, params?: Record<string, unknown>): Promise<unknown> {
    if (!this.maneuverOperations) {
      return { ok: false, reason: "maneuver_channel_unavailable" };
    }
    return this.maneuverOperations.execute("maneuver", name, params, "ext:runtime");
  }

  async operation(name: string, params?: Record<string, unknown>): Promise<unknown> {
    if (!this.maneuverOperations) {
      return { ok: false, reason: "operation_channel_unavailable" };
    }
    return this.maneuverOperations.execute("operation", name, params, "ext:runtime");
  }

  async log(
    level: "info" | "warn" | "error",
    message: string,
    context?: Record<string, unknown>,
  ): Promise<void> {
    await this.writeLog(level, message, context);
  }

  async notify(message: string, context?: Record<string, unknown>): Promise<void> {
    await this.writeLog("info", message, context);
  }

  private async writeLog(
    level: "info" | "warn" | "error",
    message: string,
    context?: Record<string, unknown>,
  ): Promise<void> {
    if (!this.logger) {
      const sink = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
      sink(`[ManagementRuntime] ${message}`, context ?? "");
      return;
    }
    try {
      await this.logger.log({
        level,
        category: "app",
        // Doğrulayıcı yalnızca auto_rule_* dinamik kodlarını kabul eder.
        eventCode: "auto_rule_runtime",
        message,
        ...(context !== undefined ? { context } : {}),
      });
    } catch {
      // log yazımı aksiyonu düşürmez (best-effort)
    }
  }

  private buildJob(input: {
    deviceId: string;
    command?: string;
    telemetries?: Array<{ name: string; value: unknown; unit?: string }>;
    params?: Record<string, unknown>;
  }):
    | { ok: true; value: CommandDeviceJob }
    | { ok: false; reason: string } {
    if (input.command) {
      const built = this.builder.build(input.deviceId, input.command, input.params);
      if (built.isErr()) return { ok: false, reason: built.error().reason };
      return { ok: true, value: built.unwrap() };
    }
    if (input.telemetries?.length) {
      const now = new Date().toISOString();
      const telemetries: TelemetryData[] = input.telemetries.map((t) => ({
        name: t.name,
        value: t.value as TelemetryData["value"],
        unit: t.unit ?? "",
        description: t.name,
        timestamp: now,
        deviceId: input.deviceId,
      }));
      return {
        ok: true,
        value: {
          jobId: `${input.deviceId}-ext-${Date.now()}`,
          type: "COMMAND_DEVICE",
          deviceId: input.deviceId,
          timestamp: now,
          telemetries,
          atomic: true,
        },
      };
    }
    return { ok: false, reason: "command_or_telemetries_required" };
  }
}
