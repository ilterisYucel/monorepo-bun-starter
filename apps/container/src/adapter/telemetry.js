// Telemetri deposu — backend poll'larının UI tarafındaki önbelleği (SPEC K6).
// Site-tier cihazlar unified uçtan; container-tier cihazlar hub snapshot'undan
// (/api/fields/:fid/containers) beslenir. Sentetik değer ÜRETİLMEZ (K3).
import { request } from "./api.js";
import { resolveFieldId } from "./field.js";

/** deviceId → (telemetry name → TelemetryData) */
const devices = new Map();
let updatedAt = 0;
let lastError = null;

/** Komut — backend satırlarını önbelleğe işler (aynı ad → son değer). */
export function ingest(rows) {
  for (const row of rows ?? []) {
    if (!row?.deviceId || !row?.name) continue;
    const map = devices.get(row.deviceId) ?? new Map();
    map.set(row.name, row);
    devices.set(row.deviceId, map);
  }
  updatedAt = Date.now();
}

/** Sorgu — tek değer; yoksa undefined ("yok" görünümü — sentetik değil). */
export function getValue(deviceId, name) {
  return devices.get(deviceId)?.get(name)?.value;
}

/** Sorgu — cihazın tüm son satırları. */
export function getRows(deviceId) {
  return [...(devices.get(deviceId)?.values() ?? [])];
}

/** Sorgu — önbellek durumu (gözlemlenebilirlik). */
export function status() {
  return { devices: devices.size, updatedAt, lastError };
}

/** Komut — site-tier cihazların son değerlerini çeker. */
export async function refreshLatest({ deviceIds, names } = {}) {
  const q = new URLSearchParams();
  if (deviceIds?.length) q.set("deviceIds", deviceIds.join(","));
  if (names?.length) q.set("names", names.join(","));
  try {
    const data = await request(`/api/unified/telemetry/latest-per-name?${q}`);
    const rows = data?.telemetries ?? [];
    ingest(rows);
    lastError = null;
    return rows;
  } catch (err) {
    lastError = err?.message ?? String(err);
    throw err;
  }
}

/** Komut — container-tier cihazların son değerlerini hub snapshot'undan çeker. */
export async function refreshContainers() {
  const fieldId = await resolveFieldId();
  if (!fieldId) return [];
  try {
    const data = await request(`/api/fields/${encodeURIComponent(fieldId)}/containers`);
    const rows = Array.isArray(data) ? data : (data?.containers ?? []);
    for (const row of rows) ingest(row?.latestTelemetry ?? []);
    lastError = null;
    return rows;
  } catch (err) {
    lastError = err?.message ?? String(err);
    throw err;
  }
}
