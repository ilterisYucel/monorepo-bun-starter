// Alarm adapter — `/api/unified/alarms` (T-5).
// Ack + çözüm yalnız admin/teknik; audit fail-closed sunucuda.
import { request } from "./api.js";

/** Sorgu — aktif + son kapanan alarmlar (ack/çözüm alanlarıyla). */
export async function getAlarms() {
  const data = await request("/api/unified/alarms");
  return data?.alarms ?? [];
}

/** Komut — operatör teyidi (idempotent). */
export async function ackAlarm(deviceId, alarmName) {
  return request("/api/unified/alarms/ack", {
    method: "POST",
    body: { deviceId, alarmName },
  });
}

/** Komut — çözüldü işareti (not opsiyonel). */
export async function resolveAlarm(deviceId, alarmName, note) {
  return request("/api/unified/alarms/resolve", {
    method: "POST",
    body: { deviceId, alarmName, ...(note ? { note } : {}) },
  });
}
