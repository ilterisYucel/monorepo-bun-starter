// Canlı snapshot istemcisi — topoloji + container satırları + site telemetrisi
// + türetilmiş değerler + alarmlar tek turda çekilir ve `buildLiveStationState`
// ile UI state parçasına eşlenir. Görünüm wiring'i bir sonraki adımda bunu
// tüketir; bu modül görünüm bilmez (K2).
import { request } from "./api.js";
import { resolveFieldId } from "./field.js";
import { getDerived } from "./derived.js";
import { alarmsForStation, buildLiveStationState } from "./snapshot.js";

/** Canlı snapshot'ın ihtiyaç duyduğu telemetri satırı alanları (tags/description yok). */
const LIVE_FIELDS = "deviceId,name,value,unit,timestamp";

/** Sorgu — tek istasyonun canlı state parçası. */
export async function fetchLiveSnapshot({ stationKey } = {}) {
  const fieldId = await resolveFieldId();
  if (!fieldId) throw new Error("field_id_unresolved");

  const [topology, containers, latest, alarmsBody, derived] = await Promise.all([
    request(`/api/fields/${encodeURIComponent(fieldId)}/topology`),
    request(
      `/api/fields/${encodeURIComponent(fieldId)}/containers?fields=${LIVE_FIELDS}`,
    ).catch(() => []),
    request(`/api/unified/telemetry/latest-per-name?fields=${LIVE_FIELDS}`).catch(() => ({
      telemetries: [],
    })),
    request(`/api/unified/alarms`).catch(() => ({ alarms: [] })),
    getDerived(fieldId).catch(() => ({})),
  ]);

  const station =
    (stationKey !== undefined
      ? (topology?.stations ?? []).find((candidate) => candidate.key === stationKey)
      : undefined) ?? topology?.stations?.[0];
  if (station === undefined) throw new Error("station_not_found");

  const containerRows = {};
  const containerStatus = {};
  for (const row of Array.isArray(containers) ? containers : (containers?.containers ?? [])) {
    if (typeof row?.containerId === "string") {
      containerRows[row.containerId] = row.latestTelemetry ?? [];
      if (typeof row.connectionStatus === "string") {
        containerStatus[row.containerId] = row.connectionStatus;
      }
    }
  }
  const siteRows = {};
  for (const row of latest?.telemetries ?? []) {
    if (typeof row?.deviceId !== "string") continue;
    (siteRows[row.deviceId] ??= []).push(row);
  }

  const rowsOf = (deviceId) => {
    if (deviceId.includes(":")) {
      const [containerId, inner] = deviceId.split(":");
      return (containerRows[containerId] ?? []).filter((row) => row.deviceId === inner);
    }
    return siteRows[deviceId] ?? [];
  };

  // Alarmlar istasyon başına ayrılır: aynı alarm iki istasyonda sayılmaz
  // (nav rozeti = Σ istasyon aktif fault sayısı).
  const allStationDeviceIds = new Set(
    (topology?.stations ?? []).flatMap((candidate) => [
      ...(candidate.pcs ?? []),
      ...(candidate.mvDeviceId !== undefined ? [candidate.mvDeviceId] : []),
      ...(candidate.auxDeviceId !== undefined ? [candidate.auxDeviceId] : []),
    ]),
  );
  const stationAlarms = alarmsForStation(alarmsBody?.alarms ?? [], station, {
    allStationDeviceIds,
    includeUnmatched: station === topology?.stations?.[0],
  });

  const state = buildLiveStationState({
    station,
    derived: derived[station.key],
    alarms: stationAlarms,
    rowsOf,
  });
  state.containerStatus = containerStatus;
  state.expectedContainers = station.containers ?? [];
  return { fieldId, topology, station, state };
}
