// Konteyner alarm geçişlerinin site zincirine yazımı — site tier'a özel.
//
// Her geçiş site'ın TamperLogger zincirine (IAuditLog portu) `device_alarm` /
// `device_alarm_cleared` olarak yazılır; context kaynak konteyner zincirine
// referans taşır. Yazım başarısız olursa geçiş bellekte kuyruğa alınır ve bir
// sonraki turda yeniden denenir (kaynak konteyner zinciri otorite — kayıp yok).

import type { IAuditLog } from "../../../../domain/services/IAuditLog";
import type { AlarmTransition } from "./alarm-mirror";

export class AlarmTransitionLogger {
  private pending: AlarmTransition[] = [];

  constructor(private readonly audit: IAuditLog) {}

  /** Komut — geçişleri site zincirine yazar; hata alanlar kuyrukta kalır. */
  async record(transitions: readonly AlarmTransition[]): Promise<void> {
    if (transitions.length > 0) this.pending.push(...transitions);
    if (this.pending.length === 0) return;
    const queue = this.pending;
    this.pending = [];
    for (const transition of queue) {
      try {
        await this.audit.log({
          level: transition.kind === "raised" ? "warn" : "info",
          category: "audit",
          eventCode: transition.kind === "raised" ? "device_alarm" : "device_alarm_cleared",
          message:
            transition.kind === "raised"
              ? `Konteyner alarmi: ${transition.alarm.compositeId} ${transition.alarm.alarmName}`
              : `Konteyner alarmi kapandi: ${transition.alarm.compositeId} ${transition.alarm.alarmName}`,
          context: {
            // UI fault geçmişi context.deviceId ile eşleşir (composite kimlik).
            deviceId: transition.alarm.compositeId,
            containerId: transition.alarm.containerId,
            sourceDeviceId: transition.alarm.deviceId,
            alarmName: transition.alarm.alarmName,
            severity: transition.alarm.severity,
            ...(transition.alarm.startedAt !== undefined
              ? { startedAt: transition.alarm.startedAt }
              : {}),
            ...(transition.alarm.endedAt !== undefined ? { endedAt: transition.alarm.endedAt } : {}),
          },
        });
      } catch {
        this.pending.push(transition); // sonraki turda yeniden denenir
      }
    }
  }

  /** Sorgu — bekleyen (yazılamamış) geçiş sayısı (gözlem). */
  pendingCount(): number {
    return this.pending.length;
  }
}
