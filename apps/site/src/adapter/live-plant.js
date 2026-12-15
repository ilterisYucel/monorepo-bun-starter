// Canlı plant/sim facade — UI'ın beklediği yüzeyi backend verisiyle doldurur.
// Görünüm kodu değişmez; `sim.getState()` gerçek telemetriden beslenir.
// Sağlanamayan değerler boş/undefined kalır (K3: sentetik yok).
import { fetchLiveSnapshot } from "./live.js";
import { fetchPlantSamples, fetchEnergyToday, fetchPcsHistory } from "./history.js";
import { attachFaultHistory } from "./snapshot.js";
import { startProgram, stopProgram } from "./site-params.js";
import { request } from "./api.js";
import { resolveFieldId } from "./field.js";
import { buildStationTopologies } from "./topology.js";
import { executeCommand } from "./commands.js";
import { ackAlarm, resolveAlarm } from "./alarms.js";
import { liveLayout, plantLayout } from "../projects.js";
import { SITE_TOPOLOGY } from "../topology.js";

const POLL_MS = 2_000;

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
    site: { status: "unknown" },
    aux: { kW: 0 },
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

/** Sorgu — 8 raf iskeleti (veri yokken tablo satırları görünsün; değerler '—'). */
function skeletonRacks(bus) {
  return Array.from({ length: 8 }, (_, r) => ({ no: (bus === "B" ? 8 : 0) + r + 1, mods: [] }));
}

function placeholderUnit(n) {
  return {
    n,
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
  const sim = {
    topo: stationRef.topo,
    advance() {},
    getState() {
      const state = stationRef.state;
      const base = emptyState(stationRef.topo?.station?.name ?? stationName, stationRef.topo);
      const merged = { ...base, ...(state ?? {}) };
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
        const unit = byN.get(n) ?? placeholderUnit(n);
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
      const ready = Boolean(merged.derived?.ready);
      if (ready && siteSinceRef?.at === undefined) siteSinceRef.at = Math.floor(now.getTime() / 1000);
      if (!ready && siteSinceRef) siteSinceRef.at = undefined;
      merged.site = { status: ready ? "Ready" : "unknown", since: siteSinceRef?.at };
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
      return {
        t: Math.floor(Date.now() / 1000),
        id: project.id,
        name: project.name,
        kV: 34.5,
        hz: 50,
        auxKW: 0,
        bscChg: 0,
        bscDis: 0,
        bscN: 0,
        poi: derived.poiMW ?? 0,
        q: 0,
        kV: undefined,
        hz: undefined,
        status: derived.ready ? "Ready" : "unknown",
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
        auxKW: 0,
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
        const command = cmd.dir === "chg" ? "charge" : "discharge";
        const targetSoc =
          typeof cmd.target === "number" && Number.isFinite(cmd.target)
            ? cmd.target
            : cmd.dir === "chg"
              ? SITE_TOPOLOGY.limits.socMax
              : SITE_TOPOLOGY.limits.socMin;
        // Programı management'a kaydet (SOC denetimi orada) — komutlar ayrı koşar.
        const limits = SITE_TOPOLOGY.limits;
        const full = targetSoc >= limits.socMax ? "max" : targetSoc <= limits.socMin ? "min" : undefined;
        const registered = startProgram({
          dir: cmd.dir,
          targetSoc,
          stationKey: stationRef.topo?.id,
          units: units.map((u) => u.n),
          full,
          restOn: paramsRef.restOn,
          restH: paramsRef.restH,
        }).catch(() => undefined);
        return registered
          .then(() => Promise.allSettled(
            pcsIds.map((deviceId) => executeCommand({ deviceId, command, params: { powerKw: perPcs } })),
          ))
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
    canOperate: () => ({ ok: false, reason: "Canlı mod: operasyonlar Operations kataloğu üzerinden yürütülür" }),
    operate: () => ({ ok: false, reason: "live_mode_read_only" }),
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
        if (typeof patch.restH === "number") paramsRef.restH = patch.restH;
        if (typeof patch.restOn === "boolean") paramsRef.restOn = patch.restOn;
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
    control: { mode: "manual", rules: [] },
    source: { type: "none" },
    advance() {},
    tick() {},
    setControl() {},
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
        kV: 34.5,
        hz: 50,
        auxKW: 0,
        bscChg: 0,
        bscDis: 0,
        bscN: 0,
        poi: derived.poiMW ?? 0,
        bess: derived.poiMW ?? 0,
        sp: null,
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
          aux: undefined,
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
            auxKW: 0,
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
  // Trendler: son 4 saat, 1 dk kovalar (gerçek TimescaleDB sorgusu).
  const refreshHistory = async () => {
    try {
      const fieldId = await resolveFieldId();
      if (!fieldId) return;
      const units = plant.stations.flatMap((st) => st.topo?.units ?? []);
      if (!units.length) return;
      const to = new Date();
      const from = new Date(to.getTime() - 4 * 3600 * 1000);
      const samples = await fetchPlantSamples({
        fieldId,
        containerIds: units.map((n) => `container-${n}`),
        from: from.toISOString(),
        to: to.toISOString(),
        points: 240,
      });
      if (samples.length) historyRef.hist = samples;
    } catch {
      // geçmiş alınamadı — grafik boş kalır, canlı akış sürer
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
      const running = runs.find((run) => run.status === "running" && /charge|discharge/i.test(run.name ?? ""));
      if (!running) {
        runsRef.program = null;
      } else {
        const dir = /discharge/i.test(running.name) ? "dis" : "chg";
        const units = plant.stations.flatMap((st) => st.topo?.units ?? []);
        const startedAt = Math.floor(parseRunTime(running.startedAt) / 1000);
        runsRef.program = {
          dir,
          label: running.name,
          scope: units,
          phase: "run",
          phaseElapsed: Math.max(0, Math.floor(Date.now() / 1000) - startedAt),
          startedAt,
          target: dir === "chg" ? SITE_TOPOLOGY.limits.socMax : SITE_TOPOLOGY.limits.socMin,
          e: 0,
        };
      }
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
  const runsTimer = setInterval(() => void refreshRuns(), 5_000);
  const logsTimer = setInterval(() => void refreshLogs(), 15_000);
  const energyTimer = setInterval(() => void refreshEnergy(), 120_000);
  const pcsHistTimer = setInterval(() => void refreshPcsHistory(), 60_000);
  if (typeof timer?.unref === "function") timer.unref();
  if (typeof historyTimer?.unref === "function") historyTimer.unref();
  if (typeof runsTimer?.unref === "function") runsTimer.unref();
  if (typeof logsTimer?.unref === "function") logsTimer.unref();
  if (typeof energyTimer?.unref === "function") energyTimer.unref();
  if (typeof pcsHistTimer?.unref === "function") pcsHistTimer.unref();
  return plant;
}
