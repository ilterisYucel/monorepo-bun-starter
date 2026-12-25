import type { FastifyInstance } from "fastify";
import type { ISqlDatabase } from "@gd-monorepo/core";
import { TamperLogger } from "tamper-logger";

import type { User, DeviceAlarmState, AlarmSeverity } from "@gd-monorepo/shared-types";


interface AlarmRow {
  device_id: string;
  alarm_name: string;
  severity: string;
  description: string | null;
  active: boolean;
  started_at: string | null;
  ended_at: string | null;
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  acked_by: string | null;
  acked_at: string | null;
  resolve_note: string | null;
  last_changed_at: string;
}

function toState(row: AlarmRow): DeviceAlarmState {
  return {
    deviceId: row.device_id,
    alarmName: row.alarm_name,
    severity: row.severity as AlarmSeverity,
    description: row.description ?? undefined,
    active: row.active,
    startedAt: row.started_at ?? undefined,
    endedAt: row.ended_at ?? undefined,
    resolved: row.resolved,
    resolvedBy: row.resolved_by ?? undefined,
    resolvedAt: row.resolved_at ?? undefined,
    ackedBy: row.acked_by ?? undefined,
    ackedAt: row.acked_at ?? undefined,
    resolveNote: row.resolve_note ?? undefined,
    lastChangedAt: row.last_changed_at,
  };
}

/**
 * Alarm routes (Faz 0 eki) — `/api/unified/alarms`:
 * - GET: aktif (çözülmemiş önce) + son kapananlar.
 * - POST /resolve: admin/teknik; audit ÖNCE loglanır (fail-closed) —
 *   denetim kaydı yazılamazsa çözme işlemi DB'ye gitmez.
 * - Çözme sonrası SAHADA aktif alarm kalmadıysa `onAllClearRecovery` çağrılır
 *   (FL-06 tek yol — referans `resolveFault → recovery` davranışı; yeniden
 *   fault'a düşmüş grupları Standby'a döndürür). Tetik operatörün "çözüldü"
 *   işaretidir; telemetri kenarı DEĞİL — böylece kurtarma kendi fault
 *   temizliğiyle yeniden tetiklenmez (K16 çakışma kilidiyle birlikte).
 */
export interface AlarmRoutesDeps {
  postgres: ISqlDatabase;
  logger: TamperLogger;
  /** Sorgu — tüm aktif alarmlar temizlendiğinde kurtarma (site tier; yoksa atlanır). */
  onAllClearRecovery?: () => void | Promise<void>;
  /**
   * Sorgu — container alarm aynası (site tier; yoksa boş). Composite kimlikle
   * (`container-<n>:<deviceId>`) döner; site tablosuyla birleştirilir.
   */
  containerAlarms?: () => DeviceAlarmState[];
}

export async function alarmRoutes(
  fastify: FastifyInstance,
  deps: AlarmRoutesDeps,
): Promise<void> {
  const { postgres, logger } = deps;

  fastify.get("/alarms", async (_request, reply) => {
    const [activeRows, endedRows] = await Promise.all([
      postgres.query<AlarmRow>(
        `SELECT * FROM device_alarms
         WHERE active = TRUE
         ORDER BY resolved ASC, started_at DESC NULLS LAST`,
      ),
      postgres.query<AlarmRow>(
        `SELECT * FROM device_alarms
         WHERE active = FALSE AND ended_at IS NOT NULL
         ORDER BY ended_at DESC
         LIMIT 20`,
      ),
    ]);
    return reply.send({
      alarms: [
        ...activeRows.map(toState),
        ...endedRows.map(toState),
        // Site tier: konteyner alarm aynası (composite kimlik) — grup filtresi
        // `alarmsForStation` `container-<n>:` önekini üniteye eşler.
        ...(deps.containerAlarms?.() ?? []),
      ],
    });
  });

  fastify.post("/alarms/resolve", async (request, reply) => {
    const user = (request as unknown as { user: User }).user;
    if (user.role !== "admin" && user.role !== "teknik" && user.role !== "developer") {
      return reply
        .status(403)
        .send({ error: "Alarm cozme yetkiniz yok" });
    }

    const { deviceId, alarmName, note } = request.body as {
      deviceId?: string;
      alarmName?: string;
      note?: string;
    };
    if (typeof deviceId !== "string" || deviceId.length === 0 ||
        typeof alarmName !== "string" || alarmName.length === 0) {
      return reply
        .status(400)
        .send({ error: "deviceId ve alarmName gerekli" });
    }
    const cleanNote = typeof note === "string" ? note.trim().slice(0, 500) : "";

    // Fail-closed: audit kaydı tutulamazsa çözme işlemi reddedilir (NIS-2).
    try {
      await logger.log({
        level: "info",
        category: "audit",
        eventCode: "alarm_resolved",
        message: "Cihaz alarmi cozuldu isaretlendi",
        context: {
          deviceId,
          alarmName,
          resolvedBy: user.username,
          ...(cleanNote.length > 0 ? { note: cleanNote } : {}),
        },
      });
    } catch {
      return reply
        .status(500)
        .send({ error: "Denetim kaydi tutulamadi" });
    }

    const row = await postgres.queryOne<{ alarm_name: string }>(
      `UPDATE device_alarms
       SET resolved = TRUE, resolved_by = $3, resolved_at = NOW(),
           resolve_note = COALESCE(NULLIF($4, ''), resolve_note),
           last_changed_at = NOW()
       WHERE device_id = $1 AND alarm_name = $2 AND active = TRUE
       RETURNING alarm_name`,
      [deviceId, alarmName, user.username, cleanNote],
    );
    if (!row) {
      return reply
        .status(409)
        .send({ error: "Aktif alarm bulunamadi" });
    }

    // Tüm saha alarmları temizlendiyse kurtarma delegasyonu (best-effort;
    // hata çözmeyi geri almaz).
    if (deps.onAllClearRecovery) {
      try {
        // "Çözülmemiş" aktif alarm sayılır: fiziksel kapanma (active=FALSE)
        // kurtarmanın kendi S18/S17 adımlarıyla olur — onu beklemek kilitlenir.
        const remaining = await postgres.query<{ n: number }>(
          `SELECT COUNT(*)::int AS n FROM device_alarms WHERE active = TRUE AND resolved = FALSE`,
        );
        if ((remaining[0]?.n ?? 0) === 0) {
          void Promise.resolve(deps.onAllClearRecovery()).catch(() => undefined);
        }
      } catch {
        // sayım hatası kurtarmayı engellemez
      }
    }

    return reply.send({ resolved: true, deviceId, alarmName });
  });

  // T-5: operatör teyidi (ack) — kim/ne zaman; idempotent (ilk ack korunur).
  fastify.post("/alarms/ack", async (request, reply) => {
    const user = (request as unknown as { user: User }).user;
    if (user.role !== "admin" && user.role !== "teknik" && user.role !== "developer") {
      return reply.status(403).send({ error: "Alarm teyidi icin yetkiniz yok" });
    }
    const { deviceId, alarmName } = request.body as {
      deviceId?: string;
      alarmName?: string;
    };
    if (typeof deviceId !== "string" || deviceId.length === 0 ||
        typeof alarmName !== "string" || alarmName.length === 0) {
      return reply.status(400).send({ error: "deviceId ve alarmName gerekli" });
    }
    try {
      await logger.log({
        level: "info",
        category: "audit",
        eventCode: "alarm_acknowledged",
        message: "Cihaz alarmi operatör tarafindan teyit edildi",
        context: { deviceId, alarmName, ackedBy: user.username },
      });
    } catch {
      return reply.status(500).send({ error: "Denetim kaydi tutulamadi" });
    }
    const row = await postgres.queryOne<{ alarm_name: string }>(
      `UPDATE device_alarms
       SET acked_by = COALESCE(acked_by, $3),
           acked_at = COALESCE(acked_at, NOW()),
           last_changed_at = NOW()
       WHERE device_id = $1 AND alarm_name = $2 AND active = TRUE
       RETURNING alarm_name`,
      [deviceId, alarmName, user.username],
    );
    if (!row) {
      return reply.status(409).send({ error: "Aktif alarm bulunamadi" });
    }
    return reply.send({ acknowledged: true, deviceId, alarmName });
  });
}
