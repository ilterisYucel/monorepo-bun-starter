// Komut adapter — UI komutlarını gerçek web-service uçlarına çevirir (SPEC K3/T-3).
// Sunucu şeması: `{ deviceId, command?, telemetries?, params?, timer? }` (command-routes).
import { request } from "./api.js";

/**
 * Sorgu — UI komut nesnesinden sunucu gövdesi üretir; tanımsız alanlar
 * gönderilmez (strict şema). Saf fonksiyon: test edilebilir.
 */
export function commandPayload(input) {
  const body = { deviceId: input.deviceId };
  if (input.command !== undefined) body.command = input.command;
  if (input.telemetries !== undefined) {
    body.telemetries = input.telemetries.map((t) => {
      const row = { name: t.name, value: t.value };
      if (t.unit !== undefined) row.unit = t.unit;
      return row;
    });
  }
  if (input.params !== undefined) body.params = input.params;
  if (input.timer !== undefined) body.timer = input.timer;
  return body;
}

/** Komut — tek cihaz komutu (read-back/validate sunucuda). */
export async function executeCommand(input) {
  return request("/api/commands/execute", { method: "POST", body: commandPayload(input) });
}

/** Komut — çok adımlı komut (paralel/sıralı). */
export async function executeMulti({ commands, mode = "parallel", onFailure = "stop" }) {
  return request("/api/commands/execute-multi", {
    method: "POST",
    body: { commands: commands.map(commandPayload), mode, onFailure },
  });
}

/** Komut — manevra yürütür (katalogdan). */
export async function executeManeuver(name, body = {}) {
  return request(`/api/maneuvers/${encodeURIComponent(name)}/execute`, { method: "POST", body });
}

/** Komut — operasyon yürütür (katalogdan). */
export async function executeOperation(name, body = {}) {
  return request(`/api/operations/${encodeURIComponent(name)}/execute`, { method: "POST", body });
}

/** Sorgu — son koşular (T-7: limit/offset/kind/status/name). */
export async function listRuns({ limit = 20, offset = 0, kind, status, name } = {}) {
  const q = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (kind) q.set("kind", kind);
  if (status) q.set("status", status);
  if (name) q.set("name", name);
  const data = await request(`/api/operations/runs?${q}`);
  return data?.runs ?? data ?? [];
}

/** Sorgu — tek koşu (canlı adım durumları `steps.state[]`). */
export async function getRun(id) {
  return request(`/api/operations/runs/${encodeURIComponent(id)}`);
}

/** Komut — çalışan koşuyu iptal eder (terminal `cancelled`; rollback yok). */
export async function cancelRun(id) {
  return request(`/api/operations/runs/${encodeURIComponent(id)}/cancel`, { method: "POST" });
}

/** Komut — `await_manual` adımını onaylar. */
export async function confirmStep(id, index) {
  return request(
    `/api/operations/runs/${encodeURIComponent(id)}/steps/${encodeURIComponent(String(index))}/confirm`,
    { method: "POST" },
  );
}
