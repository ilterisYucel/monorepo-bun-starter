// Konteyner alarm aynası — site tier'a özel.
//
// Konteynerlerin `/api/unified/alarms` yanıtı burada birleştirilir:
// - Composite kimlik: `container-<n>:<deviceId>` (ör. container-1:BSC-1).
// - İlk tur (restart sonrası) BASELINE'dır: geçiş üretilmez (yanlış log yok).
// - Sonraki turlarda yükselen/düşen kenarlar geçiş olarak döner (dedup: aynı
//   geçiş iki kez üretilmez; durum haritası tek kaynaktır).
//
// Saf sınıf: I/O yok; çekim ve log yazımı çağıranın sorumluluğunda.

export interface RemoteAlarm {
  readonly deviceId: string;
  readonly alarmName: string;
  readonly severity?: string;
  readonly active: boolean;
  readonly startedAt?: string;
  readonly endedAt?: string;
}

export interface MirroredAlarm extends RemoteAlarm {
  readonly containerId: string;
  /** UI ve Faults filtresi bu kimliği kullanır (ör. container-1:BSC-1). */
  readonly compositeId: string;
}

export interface AlarmTransition {
  readonly kind: "raised" | "cleared";
  readonly alarm: MirroredAlarm;
}

/** Sorgu — composite cihaz kimliği (tek yer). */
export function compositeDeviceId(containerId: string, deviceId: string): string {
  return `${containerId}:${deviceId}`;
}

export class AlarmMirror {
  private readonly state = new Map<string, Map<string, RemoteAlarm>>();
  private readonly baselined = new Set<string>();

  /**
   * Komut — bir konteynerin alarm anlık görüntüsünü işler.
   * İlk turda baseline kurar (geçiş döndürmez); sonraki turlarda fark döner.
   */
  update(containerId: string, alarms: readonly RemoteAlarm[]): AlarmTransition[] {
    const previous = this.state.get(containerId) ?? new Map<string, RemoteAlarm>();
    const next = new Map<string, RemoteAlarm>();
    const isBaseline = !this.baselined.has(containerId);
    const transitions: AlarmTransition[] = [];
    const wrap = (alarm: RemoteAlarm): MirroredAlarm => ({
      ...alarm,
      containerId,
      compositeId: compositeDeviceId(containerId, alarm.deviceId),
    });
    for (const alarm of alarms) {
      const key = `${alarm.deviceId}|${alarm.alarmName}`;
      next.set(key, alarm);
      if (isBaseline) continue;
      const before = previous.get(key);
      if (alarm.active && before?.active !== true) {
        transitions.push({ kind: "raised", alarm: wrap(alarm) });
      } else if (!alarm.active && before?.active === true) {
        transitions.push({ kind: "cleared", alarm: wrap(alarm) });
      }
    }
    // Konteyner yanıtında KAYBOLAN alarmlar (aktifken düşmüş) → cleared.
    for (const [key, before] of previous) {
      if (!next.has(key) && before.active && !isBaseline) {
        transitions.push({ kind: "cleared", alarm: wrap(before) });
      }
    }
    this.state.set(containerId, next);
    this.baselined.add(containerId);
    return transitions;
  }

  /** Sorgu — birleşik görünüm için son bilinen alarmlar. */
  snapshot(): MirroredAlarm[] {
    const out: MirroredAlarm[] = [];
    for (const [containerId, alarms] of this.state) {
      for (const alarm of alarms.values()) {
        out.push({
          ...alarm,
          containerId,
          compositeId: compositeDeviceId(containerId, alarm.deviceId),
        });
      }
    }
    return out;
  }
}
