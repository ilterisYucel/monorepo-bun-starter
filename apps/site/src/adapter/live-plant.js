// Canlı plant/sim facade — UI'ın beklediği yüzeyi backend verisiyle doldurur.
// Görünüm kodu değişmez; `sim.getState()` gerçek telemetriden beslenir.
// Sağlanamayan değerler boş/undefined kalır (K3: sentetik yok).
import { fetchLiveSnapshot } from "./live.js";
import {
  fetchAuxEnergyToday,
  fetchAuxSamples,
  fetchEnergyToday,
  fetchPcsHistory,
  fetchPlantSamples,
  mergeSamples,
  mergeTail,
} from "./history.js";
import { attachFaultHistory } from "./snapshot.js";
import { startProgram, stopProgram, getSiteParams, patchSiteParams } from "./site-params.js";
import { request } from "./api.js";
import { resolveFieldId } from "./field.js";
import { buildStationTopologies } from "./topology.js";
import { executeCommand } from "./commands.js";
import { ackAlarm, resolveAlarm } from "./alarms.js";
import { liveLayout, plantLayout } from "../projects.js";
import { SITE_TOPOLOGY } from "../topology.js";
import { siteStatus, SITE_STATUS } from "./site-status.js";

const POLL_MS = 2_000;

/** Sorgu — ünitenin fider harfi ve fiderdeki sırası (telemetriden bağımsız, topolojiden). */
function feederPlace(topo, n) {
  const found = Object.entries(topo?.feeders ?? {}).find(([, def]) => def?.units?.includes(n));
  return found ? { feeder: found[0], row: found[1].units.indexOf(n) } : {};
}

function emptyState(stationName, topo) {
  const unitNumbers = [
    ...(topo?.feeders?.A?.units ?? []),
    ...(topo?.feeders?.B?.units ?? []),
  ];
  return {
    t: Math.floor(Date.now() / 1000),
    clock: "",
    speed: 1,
    plantLock: null,
    adv: {},
    stationName,
    params: {},
    site: { status: SITE_STATUS.NO_DATA, reasons: [] },
    aux: {},
    amb: undefined,
    trim: 0,
    station: {},
    meter: {},
    poiMW: 0,
    feederMW: {},
    energization: { units: {} },
    earthing: { feeders: {} },
    units: unitNumbers.map((n) => ({
      n,
      noData: true,
      ...feederPlace(topo, n),
      banks: [
        { id: "A", racks: [], rk: [], sec: [], hot: false, restSince: null },
        { id: "B", racks: [], rk: [], sec: [], hot: false, restSince: null },
      ],
      pcs: [],
      hvac: [],
      rmu: { H01: undefined, H02: undefined, H03: undefined, es: false },
      status: { text: "—", sev: null },
      mode: "normal",
      trLive: true,
      cal: {},
      th: [],
      blockers: [],
      fss: { released: false, imminent: false, countdown: 0, status: "normal", mode: "auto" },
      ctrl: {},
      auxKW: {},
    })),
    program: null,
    sched: [],
    seqs: [],
    faults: [],
    trace: [],
    lastFull: {},
    hist: [],
    phases: [],
    log: [],
  };
}

/** Sorgu — istasyon AUX güçlerinin toplamı; bir istasyon ölçülemiyorsa toplam da bilinmez. */
const auxTotalKW = (values) =>
  values.length && values.every((v) => v !== undefined) ? values.reduce((x, v) => x + v, 0) : undefined;

/** Sorgu — 8 raf iskeleti (veri yokken tablo satırları görünsün; değerler '—'). */
function skeletonRacks(bus) {
  return Array.from({ length: 8 }, (_, r) => ({ no: (bus === "B" ? 8 : 0) + r + 1, mods: [] }));
}

/** İmzalı log kayıtlarını (audit feed) UI olay satırına eşler (sev ∈ alarm|warn|info). */
const LOG_SEVERITY = { error: "alarm", warn: "warn", info: "info", maint: "maint", audit: "info" };
function mapLogs(logs) {
  return (Array.isArray(logs) ? logs : []).map((entry) => {
    const parsed = Date.parse(typeof entry?.timestamp === "string" ? entry.timestamp : "");
    return {
      t: Number.isFinite(parsed) ? Math.floor(parsed / 1000) : Math.floor(Date.now() / 1000),
      msg: typeof entry?.message === "string" ? entry.message : String(entry?.message ?? ""),
      sev: LOG_SEVERITY[String(entry?.type ?? "info").toLowerCase()] ?? "info",
      by: typeof entry?.source === "string" && entry.source.length > 0 ? entry.source : "PMS",
    };
  });
}

/**
 * Sorgu — telemetrisi henüz gelmemiş ünite. `noData` görünüme "değer yok" der:
 * anahtar konumu / BSC durumu uydurulmaz, '—' basılır.
 */
export function placeholderUnit(n, topo) {
  return {
    n,
    noData: true,
    ...feederPlace(topo, n),
    banks: [
      { id: "A", racks: skeletonRacks("A"), rk: skeletonRacks("A"), sec: [], hot: false, restSince: null },
      { id: "B", racks: skeletonRacks("B"), rk: skeletonRacks("B"), sec: [], hot: false, restSince: null },
    ],
    pcs: [],
    hvac: [],
    rmu: { H01: undefined, H02: undefined, H03: undefined, es: false },
    status: { text: "—", sev: null },
    mode: "normal",
    trLive: true,
    cal: {},
    th: [],
    blockers: [],
    fss: { released: false, imminent: false, countdown: 0, status: "normal", mode: "auto" },
    ctrl: {},
    auxKW: {},
  };
}

/** Canlı sim — UI yüzeyi; state poll döngüsünden gelir. */
function createLiveSim({ stationRef, stationName, project, historyRef, runsRef, paramsRef, logsRef, pcsHistRef, siteSinceRef }) {
  // MV hücre / RMU operasyonları — backend komut haritası (demo-mv-station.json):
  // H01/H02/H04/H05 open/close + H01/H04/H05 earth close/open. Interlock'lar demo
  // `canOperate` ile aynı; pozisyonlar canlı telemetriden (station + unit.rmu).
  const canOperateLive = (target, action) => {
    const st = stationRef.state;
    if (!st) return { ok: false, reason: "Canlı durum bekleniyor" };
    const t = String(target ?? "");
    const mv = st.station ?? {};
    if (t.startsWith("U")) {
      const u = (st.units ?? []).find((x) => x.n === Number(t.slice(1)));
      if (!u) return { ok: false, reason: "Grup bulunamadı" };
      if (action === "h2_open" || action === "h2_close") {
        // RMU H02 = MV ayırıcı (demo-mv-station H02_open/H02_close komutları).
        const pos = mv.H02;
        if (action === "h2_open") {
          return pos === "closed" ? { ok: true, motor: true } : { ok: false, reason: "H02 already open" };
        }
        if (pos === "closed") return { ok: false, reason: "H02 already closed" };
        if (u.rmu?.es) return { ok: false, reason: "Interlock: earthing switch closed" };
        if ((u.blockers ?? []).length) {
          return { ok: false, reason: `Interlock: active fault (${u.blockers[0]})` };
        }
        return { ok: true, motor: true };
      }
      const cell = u.feeder === "A" ? "H04" : u.feeder === "B" ? "H05" : undefined;
      if (!cell) return { ok: false, reason: "Fider bilinmiyor" };
      if (action === "es_close") {
        if (u.rmu?.es) return { ok: false, reason: "Already earthed" };
        if (mv[cell] === "closed" || u.rmu?.H02 === "closed") {
          return { ok: false, reason: "Interlock: breaker closed – open it first" };
        }
        if ((u.blockers ?? []).length) {
          return { ok: false, reason: `Interlock: active fault (${u.blockers[0]})` };
        }
        return { ok: true, motor: false };
      }
      if (action === "es_open") {
        return u.rmu?.es ? { ok: true, motor: false } : { ok: false, reason: "Already open" };
      }
      return { ok: false, reason: "Unknown action" };
    }
    const pos = mv[t];
    const es = mv.es?.[t] === "closed";
    if (action === "cb_open") {
      return pos === "closed" ? { ok: true, motor: true } : { ok: false, reason: "Already open" };
    }
    if (action === "cb_close") {
      if (pos === "closed") return { ok: false, reason: "Already closed" };
      if (es) return { ok: false, reason: "Interlock: earthing switch closed – open it first" };
      return { ok: true, motor: true };
    }
    if (action === "es_close") {
      if (es) return { ok: false, reason: "Already earthed" };
      if (pos === "closed") return { ok: false, reason: "Interlock: breaker closed – open it first" };
      if (t === "H01") {
        return {
          ok: false,
          reason:
            "Interlock: incoming cable is live from the POI. Earthing needs the remote end opened and voltage absence confirmed.",
        };
      }
      return { ok: true, motor: false };
    }
    if (action === "es_open") {
      return es ? { ok: true, motor: false } : { ok: false, reason: "Already open" };
    }
    return { ok: false, reason: "Unknown action" };
  };
  const operateLive = async (target, action) => {
    const chk = canOperateLive(target, action);
    if (!chk.ok) return chk;
    const t = String(target ?? "");
    const mvDevice = stationRef.topo?.mvDeviceId;
    let command;
    if (t.startsWith("U")) {
      const u = (stationRef.state?.units ?? []).find((x) => x.n === Number(t.slice(1)));
      const cell = u?.feeder === "A" ? "H04" : u?.feeder === "B" ? "H05" : undefined;
      if (cell && action === "es_close") command = `${cell}_earth_close`;
      else if (cell && action === "es_open") command = `${cell}_earth_open`;
      else if (action === "h2_open") command = "H02_open";
      else if (action === "h2_close") command = "H02_close";
    } else if (action === "cb_open") command = `${t}_open`;
    else if (action === "cb_close") command = `${t}_close`;
    else if (action === "es_close") command = `${t}_earth_close`;
    else if (action === "es_open") command = `${t}_earth_open`;
    if (!mvDevice || !command) return { ok: false, reason: "Uzak komut tanımlı değil" };
    try {
      await executeCommand({ deviceId: mvDevice, command });
      return { ok: true, manual: chk.motor === false };
    } catch (err) {
      return {
        ok: false,
        reason: err?.data?.error ?? err?.message ?? String(err ?? "command failed"),
      };
    }
  };

  const sim = {
    topo: stationRef.topo,
    advance() {},
    getState() {
      const state = stationRef.state;
      const base = emptyState(stationRef.topo?.station?.name ?? stationName, stationRef.topo);
      const merged = { ...base, ...(state ?? {}) };
      // İmzalı log feed'i (audit) UI olay satırlarına çevrilir — Event Log kaynağı.
      merged.log = mapLogs(logsRef?.logs);
      // Birim listesi asla boş kalmasın ve topolojideki TÜM üniteler bulunsun
      // (mimic, topo fiderlerindeki her üniteyi bekler).
      const topoUnits = [
        ...(stationRef.topo?.feeders?.A?.units ?? []),
        ...(stationRef.topo?.feeders?.B?.units ?? []),
      ];
      const byN = new Map((merged.units ?? []).map((u) => [u.n, u]));
      const emptyBank = (id) => ({
        id,
        racks: skeletonRacks(id),
        rk: skeletonRacks(id),
        sec: [],
        hot: false,
        restSince: null,
      });
      merged.units = topoUnits.map((n) => {
        const unit = byN.get(n) ?? placeholderUnit(n, stationRef.topo);
        const banks = [0, 1].map((i) => {
          const bank = (unit.banks ?? [])[i] ?? emptyBank(i ? "B" : "A");
          // `racks` = sayı (max pack °C); `rk` nesne kalır (cihaz detayı).
          return { ...bank, racks: rackTemps(bank) };
        });
        return { ...unit, banks };
      });
      if (!merged.units.length) merged.units = base.units;
      // Görünümlerin beklediği alt nesneler (veri yoksa boş).
      merged.station = { iA: {}, ...(merged.station ?? {}), es: earthedCells(merged.station?.es) };
      merged.meter = { iA: [], ...(merged.meter ?? {}) };
      const now = new Date();
      const p2 = (v) => String(v).padStart(2, "0");
      merged.clock = `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`;
      const site = siteStatus({
        derived: merged.derived,
        faults: merged.faults,
        units: merged.units,
        containerStatus: merged.containerStatus ?? {},
        expectedContainers:
          merged.expectedContainers ?? stationRef.topo?.containers ?? [],
      });
      if (site.status === SITE_STATUS.READY && siteSinceRef?.at === undefined) {
        siteSinceRef.at = Math.floor(now.getTime() / 1000);
      }
      if (site.status !== SITE_STATUS.READY && siteSinceRef) siteSinceRef.at = undefined;
      merged.site = {
        status: site.status,
        reasons: site.reasons,
        since: siteSinceRef?.at,
      };
      merged.faults = attachFaultHistory(merged.faults, logsRef?.logs ?? []);
      const restMap = new Map(
        (merged.derived?.rest?.units ?? []).map((x) => [x.unit, x]),
      );
      merged.units = merged.units.map((unit) => {
        const rest = restMap.get(unit.n);
        return {
          ...unit,
          ...(rest ? { rest: { elapsed: rest.elapsed, need: rest.need, done: false } } : {}),
          pcs: (unit.pcs ?? []).map((pcs, i) => ({
            ...pcs,
            h: pcsHistRef[pcsIdFor(unit.n, i)] ?? pcs.h ?? [],
          })),
        };
      });
      return {
        ...merged,
        params: { restH: paramsRef.restH, restOn: paramsRef.restOn },
        program: runsRef?.program ?? null,
        seqs: runsRef?.seqs ?? [],
        hist: historyRef?.hist ?? [],
        t: Math.floor(now.getTime() / 1000),
      };
    },
    summary() {
      const state = stationRef.state;
      const units = state?.units ?? [];
      const banks = units.flatMap((u) => u.banks ?? []);
      const socs = banks.map((b) => b.soc).filter((v) => typeof v === "number");
      const derived = state?.derived ?? {};
      const activeFaults = (state?.faults ?? []).filter((f) => f.state === "active").length;
      const site = siteStatus({
        derived: state?.derived,
        faults: state?.faults ?? [],
        units,
        containerStatus: state?.containerStatus ?? {},
        expectedContainers:
          state?.expectedContainers ?? stationRef.topo?.containers ?? [],
      });
      return {
        t: Math.floor(Date.now() / 1000),
        id: project.id,
        name: project.name,
        kV: 34.5,
        hz: 50,
        bscChg: derived.availableChargeMW ?? 0,
        bscDis: derived.availableDischargeMW ?? 0,
        bscN: units.length * 2,
        poi: derived.poiMW ?? 0,
        q: 0,
        kV: undefined,
        hz: undefined,
        status: site.status,
        statusReasons: site.reasons,
        soc: socs.length ? socs.reduce((a, b) => a + b, 0) / socs.length : 0,
        soh: 0,
        ...storedEnergy(banks, SITE_TOPOLOGY.limits),
        avD: capPoi(derived.availableDischargeMW, project.connMW),
        avC: capPoi(derived.availableChargeMW, project.connMW),
        n: units.length,
        first: units[0]?.n ?? 0,
        last: units[units.length - 1]?.n ?? 0,
        eligible: derived.ready ? units.length : 0,
        faults: activeFaults,
        prog: null,
        run: units.reduce((a, u) => a + (u.pcs ?? []).filter((p) => p.stateText === "Charging" || p.stateText === "Discharging").length, 0),
        us: units.map((u) => ({
          n: u.n,
          mode: "normal",
          feeder: u.feeder,
          fault: false,
          live: true,
          soc: (u.banks ?? []).reduce((x, b) => x + (b.soc ?? 0), 0) / Math.max(1, (u.banks ?? []).length),
          p: 0,
          tmax: Math.max(...(u.banks ?? []).map((b) => b.tmax ?? 0), 0),
          rest: false,
        })),
        feederMW: {},
        iA: {},
        H01: state?.station?.H01,
        auxKW: state?.aux?.kW,
        bscChg: 0,
        bscDis: 0,
        bscN: banks.length,
        tmax: Math.max(...banks.map((b) => b.tmax ?? 0), 0),
        cycles: 0,
      };
    },
    command(cmd) {
      // UI komutunu gerçek kanala çevir (kapsam: charge/discharge/standby).
      const state = stationRef.state;
      const units = (state?.units ?? []).filter((u) =>
        cmd?.scope === undefined || cmd.scope.length === 0 || cmd.scope.includes(u.n),
      );
      const pcsIds = units.flatMap((u) => (u.pcs ?? []).map((_, i) => pcsIdFor(u.n, i)));
      if (cmd?.type === "chgdis" && pcsIds.length > 0) {
        const perPcs = (Math.abs(cmd.sp) * 1000) / pcsIds.length;
        // PE BCI (K-BCI): BSC'leri BCI yönetir — PMS-02 FL-PMS-03 operasyonu, BSC kapsamı YOK.
        const pe = units.some((u) => (u.pcs ?? []).some((p) => p.kind === "pe-bci"));
        const operation = pe
          ? cmd.dir === "chg" ? "pms03_field_charge" : "pms03_field_discharge"
          : cmd.dir === "chg" ? "field_charge" : "field_discharge";
        const targetSoc =
          typeof cmd.target === "number" && Number.isFinite(cmd.target)
            ? cmd.target
            : cmd.dir === "chg"
              ? SITE_TOPOLOGY.limits.socMax
              : SITE_TOPOLOGY.limits.socMin;
        // Zaman/enerji sınırı → operasyon timer'ı (delayed stop) + programStopAt.
        // Enerji = güç × süre: sabit güç setpointinde süreye çevrilir; SOC limiti
        // yine erken durdurabilir (iki sınırdan önce gelen geçerlidir).
        const nowSec = Math.floor(Date.now() / 1000);
        let durationSeconds;
        if (cmd.stop?.kind === "time" && typeof cmd.stop.at === "number") {
          durationSeconds = Math.max(1, Math.round(cmd.stop.at - nowSec));
        } else if (
          cmd.stop?.kind === "energy" &&
          typeof cmd.stop.mwh === "number" &&
          Number.isFinite(cmd.stop.mwh) &&
          cmd.sp > 0
        ) {
          durationSeconds = Math.max(1, Math.round((cmd.stop.mwh / cmd.sp) * 3600));
        }
        const stopAt = durationSeconds !== undefined ? nowSec + durationSeconds : undefined;
        // Programı management'a kaydet (SOC denetimi orada) — komutlar ayrı koşar.
        const limits = SITE_TOPOLOGY.limits;
        const full =
          cmd.stop?.kind === "soc"
            ? targetSoc >= limits.socMax
              ? "max"
              : targetSoc <= limits.socMin
                ? "min"
                : undefined
            : undefined;
        const registered = startProgram({
          dir: cmd.dir,
          targetSoc,
          stationKey: stationRef.topo?.id,
          units: units.map((u) => u.n),
          full,
          restOn: paramsRef.restOn,
          restH: paramsRef.restH,
          ...(stopAt !== undefined ? { stopAt } : {}),
        }).catch(() => undefined);
        // Ramp (PE 207/208): setpoint yazılmadan ÖNCE her PCS'e uygula —
        // sonraki güç değişimi rampayla gider (best-effort, kademeli bozulma).
        const rampSetup =
          typeof cmd.ramp === "number" && cmd.ramp > 0
            ? Promise.allSettled(
                pcsIds.map((deviceId) =>
                  executeCommand({ deviceId, command: "set_ramp", params: { ratePct: cmd.ramp } }),
                ),
              ).catch(() => undefined)
            : undefined;
        // Ham setpoint değil TANIMLI operasyon: fault_reset → komut kaynağı →
        // S16 Start → S06 setpoint (PCS stop'tayken de doğru sırayla başlar).
        return registered
          .then(() => rampSetup)
          .then(() =>
            request(`/api/operations/${operation}/execute`, {
              method: "POST",
              // Kapsam: yalnız seçilen grupların PCS'leri sürülür (aksi halde
              // operasyon 8 PCS'in hepsini şarj eder, supervisor kapsam dışını
              // durdurmaz → denetimsiz şarj). BSC adları bsc_prepare adımları
              // için kapsamda kalır (idempotent).
              body: {
                params: { powerKw: Math.round(perPcs) },
                deviceIds: pe ? [...pcsIds, "CB-1", "CB-2"] : [...pcsIds, "BSC-1", "BSC-2"],
                ...(durationSeconds !== undefined ? { timer: { durationSeconds } } : {}),
              },
            }),
          )
          .then(() => ({ ok: true }))
          .catch((err) => ({
            ok: false,
            // Sebep UI'da görünür: HTTP hatası (401/403/409/400…) veya ağ hatası.
            reason: err?.data?.error ?? err?.message ?? String(err ?? "islem basarisiz"),
          }));
      }
      if (cmd?.type === "end") {
        // "End program": programı kapat + PCS'leri standby'a al.
        return Promise.allSettled(pcsIds.map((deviceId) => executeCommand({ deviceId, command: "standby" })))
          .then(() => stopProgram().catch(() => undefined))
          .then(() => ({ ok: true }));
      }
      if (cmd?.type === "standby") {
        return Promise.allSettled(pcsIds.map((deviceId) => executeCommand({ deviceId, command: "standby" })))
          .then(() => stopProgram().catch(() => undefined))
          .then(() => ({ ok: true }));
      }
      return { ok: false, reason: "live_mode_unsupported_command" };
    },
    permissives(cmd) {
      const units = stationRef.state?.units ?? [];
      const banks = units.flatMap((u) => u.banks ?? []);
      const pcsOk = units.some((u) => (u.pcs ?? []).some((p) => p.state !== "fault" && p.state !== "off"));
      const bscOk = banks.length > 0 && banks.every((b) => b.bscState === 3 && (b.online ?? 0) > 0);
      const mvOk = units.every((u) => u.rmu?.H01 === "closed" && !u.rmu?.es);
      const thermalOk = units.length > 0 && units.every((u) => u.thermalOk !== false);
      const safeOk = units.every((u) => !(u.blockers ?? []).length);
      const resting = stationRef.state?.derived?.rest?.units ?? [];
      const dir = cmd?.dir === "chg" ? "chg" : "dis";
      return [
        { label: "MV path (incomer · feeder CB · RMU H02) closed, no earthing", ok: mvOk, detail: mvOk ? "closed" : "open / earthed" },
        { label: "BSC Normal (30036 = 3) with racks online", ok: bscOk, detail: bscOk ? "all banks" : "not normal / no rack" },
        { label: `PCS ready (${dir === "chg" ? "charge" : "discharge"} limits)`, ok: pcsOk, detail: pcsOk ? "available" : "fault / off" },
        { label: "Temperature inside the band", ok: thermalOk, detail: thermalOk ? "in band" : "outside band" },
        { label: "No active fault / maintenance", ok: safeOk, detail: safeOk ? "clear" : (units.find((u) => (u.blockers ?? []).length)?.blockers?.[0] ?? "fault") },
        {
          label: "Rest time complete (groups not released until it ends)",
          ok: resting.length === 0,
          detail: resting.length
            ? `BESS#${resting.map((x) => x.unit).join(", #")} resting`
            : "no group resting",
        },
      ];
    },
    availableMW: (_scope, dir) => availableFor(stationRef.state, dir),
    availablePoiMW(_scope, dir) {
      return capPoi(availableFor(stationRef.state, dir), project.connMW);
    },
    eligibleGroups: () => {
      const resting = new Set(
        (stationRef.state?.derived?.rest?.units ?? []).map((x) => x.unit),
      );
      return (stationRef.state?.units ?? [])
        .filter((u) => {
          if (resting.has(u.n)) return false;
          const banks = u.banks ?? [];
          const bscOk = banks.length > 0 && banks.every((b) => b.bscState === 3 && (b.online ?? 0) > 0);
          const pcsOk = (u.pcs ?? []).some((p) => p.state !== "fault" && p.state !== "off");
          return bscOk && pcsOk;
        })
        .map((u) => u.n);
    },
    canOperate: (target, action) => canOperateLive(target, action),
    operate: (target, action) => operateLive(target, action),
    confirmManual: () => false,
    resolveFault: (id, note) => {
      const [deviceId, alarmName] = String(id).split(":");
      return resolveAlarm(deviceId, alarmName, note);
    },
    ackFault: (id) => {
      const [deviceId, alarmName] = String(id).split(":");
      return ackAlarm(deviceId, alarmName);
    },
    injectFault: () => undefined,
    setActor: () => undefined,
    note: () => undefined,
    plantSetpoint: () => ({ ok: false }),
    setPlantLock: () => undefined,
    run: () => undefined,
    unitNumbers: () => (stationRef.topo?.feeders ? [...(stationRef.topo.feeders.A?.units ?? []), ...(stationRef.topo.feeders.B?.units ?? [])] : []),
    getT: () => Math.floor(Date.now() / 1000),
    setSpeed: () => undefined,
    params: () => ({ restH: paramsRef.restH, restOn: paramsRef.restOn }),
    setParams(patch) {
      if (patch && typeof patch === "object") {
        const body = {};
        if (typeof patch.restH === "number" && Number.isFinite(patch.restH)) {
          paramsRef.restH = patch.restH;
          body.restH = patch.restH;
        }
        if (typeof patch.restOn === "boolean") {
          paramsRef.restOn = patch.restOn;
          body.restOn = patch.restOn;
        }
        // Kalıcılık: site params'a yazılır (reload'da UI aynı ayarlarla açılır).
        if (Object.keys(body).length > 0) {
          void patchSiteParams(body).catch(() => undefined);
        }
      }
      return { ok: true };
    },
  };
  return sim;
}

/** Sorgu — toprak ayırıcı konumları ("closed"/"open") → görünümlerin beklediği boolean (true = topraklı). */
export function earthedCells(es) {
  return Object.fromEntries(Object.entries(es ?? {}).map(([cell, v]) => [cell, v === true || v === "closed"]));
}

/** Sorgu — POI'de kullanılabilir güç (MW): lisans/bağlantı gücünü aşamaz. */
export function capPoi(mw, connMW) {
  const v = mw ?? 0;
  return connMW > 0 ? Math.min(v, connMW) : v;
}

/**
 * Sorgu — bankalarda duran enerji (MWh): şimdiki, SOC alt sınırına kadar
 * verilebilir, SOC üst sınırına kadar alınabilir. `cap` = banka enerjisi × SOH;
 * SOC/cap'i bilinmeyen banka toplama girmez.
 */
export function storedEnergy(banks, limits) {
  const known = banks.filter((b) => Number.isFinite(b?.soc) && Number.isFinite(b?.cap));
  const total = (pct) => known.reduce((a, b) => a + (Math.max(0, pct(b)) / 100) * b.cap, 0);
  return {
    eNow: total((b) => b.soc),
    eDis: total((b) => b.soc - limits.socMin),
    eChg: total((b) => limits.socMax - b.soc),
  };
}

/** Sorgu — rest etmeyen ünitelerin BSC şarj/deşarj limitleri toplamı (MW). */
function availableFor(state, dir) {
  const resting = new Set((state?.derived?.rest?.units ?? []).map((x) => x.unit));
  return (state?.units ?? [])
    .filter((u) => !resting.has(u.n))
    .flatMap((u) => u.banks ?? [])
    .reduce((sum, b) => {
      const limit = dir === "chg" ? b.chgLimit : b.disLimit;
      return sum + (typeof limit === "number" ? limit : 0);
    }, 0);
}

/**
 * Sorgu — mimic "Rack temperatures" satırı için banka raf sıcaklıkları.
 * Referans `sim.js#746`: `b.racks = b.rk.map(r => r.tmax)` — UI sayı dizisi
 * bekler; snapshot raf NESNELERİNİ taşır (Devices sayfası `rk` kullanır).
 */
function rackTemps(bank) {
  return (bank?.racks ?? bank?.rk ?? []).map((r) =>
    typeof r === "number" ? r : r?.tmax,
  );
}

/** PCS kimliği — saha kompozisyonu kuralı: unit n → PCS-2(n-1)+1/2. */
function pcsIdFor(unit, index) {
  return `PCS-${2 * (unit - 1) + index + 1}`;
}

/** Canlı plant — UI'ın plant yüzeyi; poll döngüsü stationRef.state'i tazeler. */
export function createLivePlant(config, baseTopology, onRefresh) {
  // Kurulu saha değerleri (lisans gücü, konteyner sayısı) demo istasyon değerlerinin önüne geçer.
  const project = { ...config, ...(config.live ?? {}) };
  // Temiz şablon: `baseTopology` aktif görünümdür ve istasyon değişince içeriği değişir.
  const template = JSON.parse(JSON.stringify(baseTopology));
  const cloneTopo = () => JSON.parse(JSON.stringify(template));
  const historyRef = { hist: [] };
  const runsRef = { seqs: [], program: null };
  const paramsRef = { restH: 2, restOn: false };
  const logsRef = { logs: [] };
  const energyRef = { exp: undefined, imp: undefined };
  const pcsHistRef = {};
  const siteSinceRef = { at: undefined };
  const refs = [];
  const sims = [];
  let topologyResolved = false;
  // Plant denetim modu — site params kalıcılığı (PUT /api/site/params).
  const controlRef = { mode: "manual", rules: [], arbMW: 10, arbSocMax: 90, reserveSoc: 5, peakMW: 15, disMaxMW: 15 };
  const CONTROL_PARAMS = {
    mode: "plantMode",
    arbMW: "plantArbMW",
    arbSocMax: "plantArbSocMax",
    reserveSoc: "plantReserveSoc",
    peakMW: "plantPeakMW",
    disMaxMW: "plantDisMaxMW",
  };
  // Kural anahtarları — management extension `readPlantControlParams` ile aynı.
  const RULE_SUFFIX = { ptf: "Ptf", smf: "Smf", poi0: "Poi0", src: "Src" };
  /** Kural listesi → site_params düz anahtarları (tüm sinyaller yazılır). */
  const rulesToParams = (rules) => {
    const out = {};
    for (const [sig, suffix] of Object.entries(RULE_SUFFIX)) {
      const rule = (rules ?? []).find((r) => r.sig === sig);
      out[`plantRule${suffix}On`] = rule?.on === true;
      out[`plantRule${suffix}Op`] = rule?.op === "<" ? "<" : ">";
      out[`plantRule${suffix}Val`] = typeof rule?.val === "number" ? rule.val : 0;
      out[`plantRule${suffix}Act`] = rule?.act === "chg" ? "chg" : "dis";
      out[`plantRule${suffix}Mw`] = typeof rule?.mw === "number" ? rule.mw : 0;
    }
    return out;
  };
  /** site_params → kural listesi (UI kural editörü için). */
  const paramsToRules = (p) => {
    const rules = [];
    for (const [sig, suffix] of Object.entries(RULE_SUFFIX)) {
      if (p[`plantRule${suffix}On`] !== true) continue;
      rules.push({
        id: `r-${sig}`,
        sig,
        on: true,
        op: p[`plantRule${suffix}Op`] === "<" ? "<" : ">",
        val: typeof p[`plantRule${suffix}Val`] === "number" ? p[`plantRule${suffix}Val`] : 0,
        act: p[`plantRule${suffix}Act`] === "chg" ? "chg" : "dis",
        mw: typeof p[`plantRule${suffix}Mw`] === "number" ? p[`plantRule${suffix}Mw`] : 0,
      });
    }
    return rules;
  };
  const applyParamView = (p) => {
    if (!p || typeof p !== "object") return;
    if (typeof p.plantMode === "string") controlRef.mode = p.plantMode;
    for (const [field, key] of Object.entries(CONTROL_PARAMS)) {
      if (field !== "mode" && typeof p[key] === "number" && Number.isFinite(p[key])) controlRef[field] = p[key];
    }
    if (typeof p.restOn === "boolean") paramsRef.restOn = p.restOn;
    if (typeof p.restH === "number" && Number.isFinite(p.restH)) paramsRef.restH = p.restH;
    const rules = paramsToRules(p);
    if (rules.length > 0) controlRef.rules = rules;
  };
  void getSiteParams().then(applyParamView).catch(() => undefined);
  // Giriş sonrası / başka sekmede değişen parametreleri periyodik tazele
  // (init'te token yoksa ilk okuma 401 döner; mod/kural UI'da bayat kalmasın).
  const paramsTimer = setInterval(() => {
    void getSiteParams().then(applyParamView).catch(() => undefined);
  }, 10_000);
  if (typeof paramsTimer?.unref === "function") paramsTimer.unref();

  const ensureStation = (k, topo) => {
    if (!refs[k]) refs[k] = { topo, state: null };
    else refs[k].topo = topo;
    if (!sims[k]) {
      sims[k] = createLiveSim({
        stationRef: refs[k],
        stationName: topo.station?.name,
        project,
        historyRef,
        runsRef,
        paramsRef,
        logsRef,
        pcsHistRef,
        siteSinceRef,
      });
    }
  };
  ensureStation(0, cloneTopo());

  const plant = {
    P: project,
    stations: [{ topo: refs[0].topo, sim: sims[0], _ref: refs[0] }],
    layout: plantLayout(project),
    control: controlRef,
    source: { type: "none" },
    advance() {},
    tick() {},
    setControl(patch) {
      if (!patch || typeof patch !== "object") return;
      const body = {};
      if (Array.isArray(patch.rules)) {
        controlRef.rules = patch.rules;
        Object.assign(body, rulesToParams(patch.rules));
      }
      for (const [field, key] of Object.entries(CONTROL_PARAMS)) {
        if (patch[field] === undefined) continue;
        if (field === "mode") {
          controlRef.mode = String(patch.mode);
          body[key] = controlRef.mode;
        } else if (typeof patch[field] === "number" && Number.isFinite(patch[field])) {
          controlRef[field] = patch[field];
          body[key] = patch[field];
        }
      }
      if (Object.keys(body).length > 0) {
        void patchSiteParams(body).catch(() => undefined);
      }
    },
    setSource() {},
    getState() {
      const st = refs[0]?.state;
      const derived = st?.derived ?? {};
      const allBanks = refs.flatMap((r) => (r.state?.units ?? []).flatMap((u) => u.banks ?? []));
      const socs = allBanks.map((b) => b.soc).filter((v) => typeof v === "number");
      const sohs = allBanks.map((b) => b.soh).filter((v) => typeof v === "number");
      const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
      const faults = refs.reduce(
        (sum, r) => sum + (r.state?.faults ?? []).filter((f) => f.state === "active").length,
        0,
      );
      return {
        t: Math.floor(Date.now() / 1000),
        id: project.id,
        name: project.name,
        location: project.location ?? "—",
        // Saha durumu — tek kaynak: siteStatus (Ready / Fault / Not ready / No data).
        status: siteStatus({
          derived,
          faults: refs.flatMap((r) => r.state?.faults ?? []),
          units: refs.flatMap((r) => r.state?.units ?? []),
          containerStatus: refs.reduce(
            (acc, r) => ({ ...acc, ...(r.state?.containerStatus ?? {}) }),
            {},
          ),
          expectedContainers: refs[0]?.topo?.containers ?? [],
        }).status,
        kV: 34.5,
        hz: 50,
        auxKW: auxTotalKW(refs.map((r) => r.state?.aux?.kW)),
        bscChg: derived.availableChargeMW ?? 0,
        bscDis: derived.availableDischargeMW ?? 0,
        bscN: (refs[0]?.state?.units ?? []).length * 2,
        poi: derived.poiMW ?? 0,
        bess: derived.poiMW ?? 0,
        sp:
          st?.derived?.plantControl !== undefined
            ? st.derived.plantControl.active === true
              ? (st.derived.plantControl.dir === "chg" ? -1 : 1) * (st.derived.plantControl.mw ?? 0)
              : 0
            : null,
        // Aktif plant-controller kuralı (market ekranı vurgusu) — sinyal → r-<sig>
        rule:
          typeof st?.derived?.plantControl?.rule === "string"
            ? `r-${st.derived.plantControl.rule}`
            : undefined,
        faults,
        soc: mean(socs),
        soh: mean(sohs),
        q: 0,
        hist: historyRef.hist,
        log: [],
        layout: plant.layout,
        control: plant.control,
        src: { ...plant.source, p: 0, irr: 0, tMod: 0, wind: 0, flow: 0 },
        groups:
          (st?.units ?? []).length ||
          (refs[0]?.topo?.units ?? []).length ||
          project.groups ||
          plant.layout.groupsPerStation,
        connMW: project.connMW ?? 0,
        energy: {
          dis: energyRef.exp,
          chg: energyRef.imp,
          exp: energyRef.exp,
          imp: energyRef.imp,
          src: undefined,
          curt: undefined,
          aux: energyRef.aux,
        },
        cyc: { rte: null, cur: null, lastChg: null },
        // POI'de lisans gücü (connMW) üst sınırdır.
        avD: capPoi(derived.availableDischargeMW, project.connMW),
        avC: capPoi(derived.availableChargeMW, project.connMW),
        ...storedEnergy(allBanks, SITE_TOPOLOGY.limits),
        stations: plant.stations.map((station, k) => {
          const state = station._ref.state ?? {};
          const units = state.units ?? [];
          return {
            key: station.topo.id ?? `bess${k + 1}`,
            name: station.topo.station?.name ?? `BESS MV STATION #${k + 1}`,
            faults: (state.faults ?? []).filter((f) => f.state === "active").length,
            auxKW: state.aux?.kW,
            feederMW: state.feederMW ?? {},
            iA: state.station?.iA ?? {},
            us: units.map((u) => ({
              n: u.n,
              mode: "normal",
              feeder: u.feeder,
              fault: false,
              live: true,
              soc: (u.banks ?? []).reduce((x, b) => x + (b.soc ?? 0), 0) / Math.max(1, (u.banks ?? []).length),
              p: 0,
              tmax: Math.max(...(u.banks ?? []).map((b) => b.tmax ?? 0), 0),
              rest: false,
            })),
          };
        }),
      };
    },
  };

  const rebuildStations = (topos) => {
    while (refs.length > topos.length) { refs.pop(); sims.pop(); }
    topos.forEach((topo, k) => ensureStation(k, topo));
    plant.stations = refs.map((ref, k) => ({ topo: ref.topo, sim: sims[k], _ref: ref }));
    plant.layout = liveLayout(project, topos);
  };

  // İlk tur + periyodik tazeleme (kademeli bozulma: hata state'i bozmaz).
  const refresh = async () => {
    if (!topologyResolved) {
      try {
        const fieldId = await resolveFieldId();
        if (fieldId) {
          const fieldTopology = await request(
            `/api/fields/${encodeURIComponent(fieldId)}/topology`,
          );
          const merged = buildStationTopologies({ ...template, powerMW: project.connMW }, fieldTopology);
          if (merged?.length) {
            rebuildStations(merged);
            topologyResolved = true;
            void refreshHistory(); // topoloji geldi → trendleri hemen yükle
            void refreshEnergy();
            void refreshPcsHistory();
          }
        }
      } catch {
        // oturum yok / topoloji alınamadı — sonraki turda tekrar denenir
      }
    }
    let changed = false;
    for (let k = 0; k < plant.stations.length; k += 1) {
      try {
        const key = plant.stations[k].topo.id ?? `bess${k + 1}`;
        const snapshot = await fetchLiveSnapshot({ stationKey: key });
        refs[k].state = snapshot.state;
        // FL-02 "SOC'a kadar" programı — gerçek denetim management'ta (site params
        // + derived.program). Koşu bittiğinde operasyon "completed" olur; program
        // ise targetSoc'a ulaşana kadar sürer → kart derived'dan beslenir.
        const prog = snapshot.state?.derived?.program;
        if (!prog || prog.active !== true) {
          // Program bitti / parametre silindi → kart TEMİZLENİR (undefined'da da).
          runsRef.program = null;
        } else {
          const startedAt = typeof prog.startedAt === "number" ? prog.startedAt : Math.floor(Date.now() / 1000);
          runsRef.program = {
            dir: prog.dir === "chg" ? "chg" : "dis",
            label: prog.dir === "chg" ? "Charge" : "Discharge",
            scope: (prog.units ?? []).map((u) => (typeof u === "object" && u.unit !== undefined ? u.unit : u)),
            phase: prog.state === "rest" ? "rest" : "run",
            startedAt,
            phaseElapsed: Math.max(0, Math.floor(Date.now() / 1000) - startedAt),
            target: prog.targetSoc,
            e: 0,
          };
        }
        changed = true;
      } catch {
        // veri yok — mevcut state korunur
      }
    }
    if (changed) {
      try {
        onRefresh?.();
      } catch {
        // görünüm hatası canlı akışı durdurmaz
      }
    }
  };
  const auxDeviceIds = () => plant.stations.map((st) => st.topo?.auxDeviceId).filter((id) => id !== undefined);
  // Trendler: son 4 saat, 1 dk kovalar (gerçek TimescaleDB sorgusu).
  const refreshHistory = async () => {
    try {
      const fieldId = await resolveFieldId();
      if (!fieldId) return;
      const units = plant.stations.flatMap((st) => st.topo?.units ?? []);
      if (!units.length) return;
      const to = new Date();
      const from = new Date(to.getTime() - 4 * 3600 * 1000);
      const range = { from: from.toISOString(), to: to.toISOString(), points: 240 };
      const [samples, auxSamples] = await Promise.all([
        fetchPlantSamples({ fieldId, containerIds: units.map((n) => `container-${n}`), ...range }),
        fetchAuxSamples({ deviceIds: auxDeviceIds(), ...range }),
      ]);
      if (samples.length || auxSamples.length) historyRef.hist = mergeSamples(samples, auxSamples);
    } catch {
      // geçmiş alınamadı — grafik boş kalır, canlı akış sürer
    }
  };
  // Kuyruk tazeleme: son 10 dk'yı 10 sn'de bir çek, mevcut hist'in son
  // kovalarını güncelle (tam 4h penceresi 60 sn'de bir kalır).
  const refreshHistoryTail = async () => {
    try {
      const fieldId = await resolveFieldId();
      if (!fieldId) return;
      const units = plant.stations.flatMap((st) => st.topo?.units ?? []);
      if (!units.length) return;
      const to = new Date();
      const from = new Date(to.getTime() - 10 * 60 * 1000);
      const range = { from: from.toISOString(), to: to.toISOString(), points: 10 };
      const [samples, auxSamples] = await Promise.all([
        fetchPlantSamples({ fieldId, containerIds: units.map((n) => `container-${n}`), ...range }),
        fetchAuxSamples({ deviceIds: auxDeviceIds(), ...range }),
      ]);
      const tail = mergeSamples(samples, auxSamples);
      if (tail.length) historyRef.hist = mergeTail(historyRef.hist, tail);
    } catch {
      // kuyruk tazeleme başarısız — mevcut geçmiş korunur
    }
  };
  // Operasyon koşuları (backend) → program + sequence paneli (gerçek durum).
  const parseRunTime = (value) => {
    if (!value) return Date.now();
    let iso = String(value).replace(" ", "T");
    if (/[+-]\d{2}$/.test(iso)) iso += ":00";
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? Date.now() : ms;
  };
  const RUN_STATE = { done: "done", await_manual: "await", running: "run", failed: "failed", pending: "pending", cancelled: "failed" };
  const runStatus = (run) => {
    const states = (run.steps?.state ?? []).map((x) => x.status);
    if (run.status === "completed") return "done";
    if (run.status === "failed" || run.status === "rolled_back" || run.status === "cancelled") return "failed";
    if (states.includes("await_manual")) return "await";
    return "running";
  };
  const refreshRuns = async () => {
    try {
      const data = await request("/api/operations/runs?limit=10");
      const runs = data?.runs ?? [];
      runsRef.seqs = runs.slice(0, 6).map((run) => ({
        id: run.id,
        label: run.name,
        status: runStatus(run),
        startedAt: Math.floor(parseRunTime(run.startedAt) / 1000),
        steps: (run.steps?.state ?? []).map((x) => ({
          label: x.label,
          state: RUN_STATE[x.status] ?? "pending",
          manual: x.status === "await_manual" ? (x.detail ?? "operator confirmation") : undefined,
        })),
      }));
      // Program kartı operation koşusundan DEĞİL, derived.program'dan beslenir
      // (operasyon saniyeler içinde "completed" olur; SOC hedefi ayrı sürer).
    } catch {
      // koşular alınamadı — program/sequence boş kalır
    }
  };
  // Günlük enerji: PM5340 kümülatif sayaç deltası (gün başından beri).
  const refreshPcsHistory = async () => {
    try {
      const pcsIds = plant.stations.flatMap((st) => st.topo?.pcsIds ?? []);
      if (!pcsIds.length) return;
      const to = new Date();
      const from = new Date(to.getTime() - 4 * 3600 * 1000);
      const map = await fetchPcsHistory({
        pcsIds,
        from: from.toISOString(),
        to: to.toISOString(),
        points: 240,
      });
      Object.assign(pcsHistRef, map);
    } catch {
      // PCS geçmişi alınamadı — grafik boş kalır
    }
  };
  const refreshEnergy = async () => {
    try {
      const fieldId = await resolveFieldId();
      if (!fieldId) return;
      const units = plant.stations.flatMap((st) => st.topo?.units ?? []);
      if (!units.length) return;
      const now = new Date();
      const midnight = new Date(now);
      midnight.setHours(0, 0, 0, 0);
      const e = await fetchEnergyToday({
        fieldId,
        containerIds: units.map((n) => `container-${n}`),
        from: midnight.toISOString(),
        to: now.toISOString(),
      });
      energyRef.exp = e.exp;
      energyRef.imp = e.imp;
      energyRef.aux = await fetchAuxEnergyToday({ deviceIds: auxDeviceIds(), from: midnight.toISOString(), to: now.toISOString() });
    } catch {
      // sayaç alınamadı — enerji kutuları boş kalır
    }
  };
  // Arıza zaman çizelgesi: TamperLogger olayları (15 sn'de bir).
  const refreshLogs = async () => {
    try {
      const data = await request("/api/logs?limit=300");
      logsRef.logs = data?.logs ?? [];
    } catch {
      // log alınamadı — zaman çizelgesi boş kalır
    }
  };
  void refresh();
  void refreshHistory();
  void refreshRuns();
  void refreshLogs();
  void refreshEnergy();
  void refreshPcsHistory();
  const timer = setInterval(() => void refresh(), POLL_MS);
  const historyTimer = setInterval(() => void refreshHistory(), 60_000);
  const historyTailTimer = setInterval(() => void refreshHistoryTail(), 10_000);
  const runsTimer = setInterval(() => void refreshRuns(), 5_000);
  const logsTimer = setInterval(() => void refreshLogs(), 15_000);
  const energyTimer = setInterval(() => void refreshEnergy(), 120_000);
  const pcsHistTimer = setInterval(() => void refreshPcsHistory(), 60_000);
  if (typeof timer?.unref === "function") timer.unref();
  if (typeof historyTimer?.unref === "function") historyTimer.unref();
  if (typeof historyTailTimer?.unref === "function") historyTailTimer.unref();
  if (typeof runsTimer?.unref === "function") runsTimer.unref();
  if (typeof logsTimer?.unref === "function") logsTimer.unref();
  if (typeof energyTimer?.unref === "function") energyTimer.unref();
  if (typeof pcsHistTimer?.unref === "function") pcsHistTimer.unref();
  return plant;
}
