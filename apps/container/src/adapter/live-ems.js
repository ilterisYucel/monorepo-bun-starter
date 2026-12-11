// Canlı EMS adaptörü — konteyner backend'i (kendi web-service'i) ile konsol
// arasındaki TEK veri yolu (KONTEYNER-EMS-UI-MIMARISI UC-2).
// `?demo=1` yolu bu modülü hiç kullanmaz; sim aynen kalır.
import { request } from "./api.js";
import { ackAlarm, resolveAlarm } from "./alarms.js";
import { executeCommand } from "./commands.js";
import { buildEmsState } from "./ems.js";

const POLL_MS = 3000;
const LOG_LIMIT = 120;

/** Sorgu — alarm id'sini (`deviceId:alarmName`) parçalar. */
export function splitAlarmId(id) {
  const text = String(id ?? "");
  const at = text.indexOf(":");
  return at > 0 ? { deviceId: text.slice(0, at), alarmName: text.slice(at + 1) } : null;
}

/** Sorgu — konsol komutunu backend çağrısına çevirir (saf; test edilebilir). */
export function commandPlan(cmd) {
  const type = cmd?.type;
  const bank = cmd?.bank === "B" ? 2 : 1;
  switch (type) {
    case "startup":
      return { kind: "maneuver", name: "fl01_start" };
    case "shutdown":
      return {
        kind: "maneuver",
        name: "bsc_stop",
        after: [
          { deviceId: "CB-1", command: "open" },
          { deviceId: "CB-2", command: "open" },
        ],
      };
    case "stop":
      return commandPlan({ type: "shutdown" });
    case "maintEnter":
      return { kind: "maneuver", name: "fl10_maintenance_enter" };
    case "maintExit":
      return { kind: "maneuver", name: "fl10_maintenance_exit" };
    case "calSchedule":
      return { kind: "maneuver", name: "dc_calibration_request" };
    case "dcb":
      return { kind: "command", deviceId: `CB-${bank}`, command: cmd?.close ? "close" : "open" };
    case "contactor":
      return {
        kind: "command",
        deviceId: `BSC-${bank}`,
        command: cmd?.close ? "close_contactors" : "open_contactors",
      };
    case "hvac":
      return {
        kind: "command",
        deviceId: `HVAC-${Number(cmd?.idx ?? 0) + 1}`,
        command: cmd?.on ? "on" : "off",
      };
    case "hvacMode": {
      const mode = cmd?.mode === "cool" ? "force_cool" : cmd?.mode === "heat" ? "force_heat" : cmd?.mode === "stby" ? "force_standby" : "force_off";
      return { kind: "bulk", targets: mode === "force_off" ? [] : undefined, mode };
    }
    case "hvacSet":
      return { kind: "unsupported", reason: "HVAC setpoint write is not in the device command catalog yet" };
    default:
      return { kind: "unsupported", reason: `command '${String(type)}' is not mapped in live mode` };
  }
}

/** Komut — tek manevra ya da komut yürütür; `{ ok, reason }` döner. */
async function run(plan) {
  if (plan.kind === "unsupported") return { ok: false, reason: plan.reason };
  if (plan.kind === "maneuver") {
    const res = await request(`/api/maneuvers/${encodeURIComponent(plan.name)}/execute`, {
      method: "POST",
      body: { params: {} },
    });
    const status = res?.status ?? "running";
    const ok = status !== "failed" && status !== "rejected";
    const results = await Promise.allSettled(
      (plan.after ?? []).map((step) => executeCommand(step)),
    );
    const afterOk = results.every((r) => r.status === "fulfilled" && r.value?.success !== false);
    return ok && afterOk ? { ok: true } : { ok: false, reason: `maneuver ${status}` };
  }
  if (plan.kind === "command") {
    const res = await executeCommand({ deviceId: plan.deviceId, command: plan.command });
    return res?.success === false ? { ok: false, reason: res.reason ?? "command rejected" } : { ok: true };
  }
  if (plan.kind === "bulk") {
    // HVAC modu 8 üniteye aynı anda yazılır (paralel; kademeli bozulma).
    const targets = plan.targets ?? Array.from({ length: 8 }, (_, i) => `HVAC-${i + 1}`);
    const results = await Promise.allSettled(
      targets.map((deviceId) => executeCommand({ deviceId, command: plan.mode })),
    );
    const ok = results.every((r) => r.status === "fulfilled" && r.value?.success !== false);
    return ok ? { ok: true } : { ok: false, reason: "some HVAC units rejected the mode" };
  }
  return { ok: false, reason: "unknown command" };
}

/**
 * Canlı EMS — `createSim` yerine geçer (aynı sim arayüzü: getState/advance/
 * command/note/resolveFault/ackFault/confirmManual/setActor/setSpeed).
 * Poll: telemetri + alarmlar + olay günlüğü (EMS için değerli olaylar).
 */
export function createLiveEms({ pollMs = POLL_MS, onRefresh } = {}) {
  let state = buildEmsState({ rows: [], alarms: [], logs: [], now: Math.floor(Date.now() / 1000) });
  let stopped = false;
  let pending = false;

  const refresh = async () => {
    if (pending) return;
    pending = true;
    try {
      const [latest, alarmBody, logBody, runBody] = await Promise.all([
        request("/api/unified/telemetry/latest-per-name").catch(() => ({ telemetries: [] })),
        request("/api/unified/alarms").catch(() => ({ alarms: [] })),
        request(`/api/logs?limit=${LOG_LIMIT}`).catch(() => ({ logs: [] })),
        request("/api/operations/runs?limit=30").catch(() => ({ runs: [] })),
      ]);
      state = buildEmsState({
        rows: latest?.telemetries ?? [],
        alarms: alarmBody?.alarms ?? [],
        logs: logBody?.logs ?? [],
        runs: runBody?.runs ?? [],
        now: Math.floor(Date.now() / 1000),
      });
      try {
        onRefresh?.();
      } catch {
        // görünüm hatası canlı akışı durdurmaz
      }
    } finally {
      pending = false;
    }
  };

  void refresh();
  const timer = setInterval(() => {
    if (stopped) return;
    void refresh();
  }, pollMs);
  if (typeof timer?.unref === "function") timer.unref();

  return {
    live: true,
    advance() {},
    setSpeed() {},
    setActor() {},
    note(sev, msg) {
      // Yerel görünüm kaydı; kalıcı/signed log backend'de zaten yazılıyor.
      state = { ...state, log: [{ t: state.t, sev, msg, by: "EMS" }, ...(state.log ?? [])].slice(0, 500) };
    },
    getState() {
      return state;
    },
    async command(cmd) {
      try {
        const result = await run(commandPlan(cmd));
        void refresh();
        return result;
      } catch (err) {
        return { ok: false, reason: String(err?.message ?? err) };
      }
    },
    async resolveFault(id, note) {
      const target = splitAlarmId(id);
      if (!target) return { ok: false, reason: "unknown fault id" };
      try {
        await resolveAlarm(target.deviceId, target.alarmName, note);
        void refresh();
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: String(err?.message ?? err) };
      }
    },
    async ackFault(id) {
      const target = splitAlarmId(id);
      if (!target) return { ok: false, reason: "unknown fault id" };
      try {
        await ackAlarm(target.deviceId, target.alarmName);
        void refresh();
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: String(err?.message ?? err) };
      }
    },
    async confirmManual() {
      return { ok: false, reason: "Manual step confirmation is not wired in the live console yet" };
    },
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
