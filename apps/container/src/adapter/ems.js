// Konteyner EMS state eşlemesi — konteyner telemetrisi + alarmlar + loglar →
// konsolun beklediği sim-benzeri state (KONTEYNER-EMS-UI-MIMARISI UC-2).
// Sentetik değer ÜRETİLMEZ: backend satırı yoksa alan undefined → "—".
import {
  alarmsToFaults,
  buildFss,
  buildLiveStationState,
  numberOf,
  valueOf,
} from "./snapshot.js";

const CONTAINER = 1;
/** buildLiveStationState için tek konteynerlik istasyon kabuğu. */
const STATION = {
  key: `container-${CONTAINER}`,
  units: [CONTAINER],
  pcs: [],
  feeders: { A: { units: [CONTAINER] }, B: { units: [] } },
  containers: [`container-${CONTAINER}`],
};

/** Sorgu — düz satır listesi → deviceId anahtarlı harita. */
export function rowsByDevice(rows) {
  const map = {};
  for (const row of rows ?? []) {
    if (typeof row?.deviceId !== "string" || typeof row?.name !== "string") continue;
    (map[row.deviceId] ??= []).push(row);
  }
  return map;
}

/** Sorgu — cihaz kimliği → EMS fault türü (rozet/desen sınıflandırması). */
export function deviceKind(deviceId) {
  if (/^BSC/.test(deviceId)) return "bsc";
  if (/^HVAC/.test(deviceId)) return "hvac";
  if (/^FSS/.test(deviceId)) return "fss";
  return "aux";
}

/** Sorgu — alarmları konsol fault şekline çevirir (kind + unit=1). */
export function emsFaults(alarms) {
  return alarmsToFaults(alarms ?? []).map((fault) => ({
    ...fault,
    kind: deviceKind(fault.deviceId),
    unit: CONTAINER,
  }));
}

/** Sorgu — 8 raf iskeleti (değerler undefined → "—"; yalnız yapı). */
export function skeletonRacks(bus) {
  return Array.from({ length: 8 }, (_, r) => ({
    no: (bus === "B" ? 8 : 0) + r + 1,
    mods: [],
    mc: false,
  }));
}

/** Sorgu — koşu kayıtlarını olay günlüğü satırına çevirir (EMS'e değerli olaylar). */
export function runLogLines(runs) {
  return (runs ?? []).map((run) => {
    const status = String(run?.status ?? "");
    return {
      t: run?.startedAt ? Math.floor(Date.parse(run.startedAt) / 1000) : 0,
      sev: status === "failed" || status === "rolled_back" ? "alarm" : status === "completed" ? "info" : "warn",
      msg: `${run?.name ?? "run"} ${status}`,
      by: run?.createdBy ?? "system",
    };
  });
}

/** Sorgu — ham satır setinden konsol state'i (saf; test edilebilir). */
export function buildEmsState({ rows, alarms, logs, runs, now } = {}) {
  const byDevice = rowsByDevice(rows);
  const rowsOf = (id) => byDevice[typeof id === "string" && id.includes(":") ? id.split(":")[1] : id] ?? [];
  const faults = emsFaults(alarms);
  const base = buildLiveStationState({ station: STATION, derived: {}, alarms: alarms ?? [], rowsOf });
  const raw = base.units?.[0] ?? {};
  // Yükleniyor/veri yokken de 2 banka İSKELETİ verilir (değerler undefined → "—");
  // görünümler all[0]/all[1] bekler — sentetik DEĞER üretilmez.
  const rawBanks = raw.banks ?? [];
  const bankList = rawBanks.length > 0 ? rawBanks : [
    { id: "A", racks: [], rk: [], sec: [], hot: false, restSince: null },
    { id: "B", racks: [], rk: [], sec: [], hot: false, restSince: null },
  ];
  const banks = bankList.map((bank) => {
    // Raf nesneleri: kontaktor kapalı bayrağı `mc` (rozet/raf şeritleri bekler).
    const rk = (bank.rk ?? []).length > 0
      ? (bank.rk ?? []).map((r) => ({ ...r, mc: r.mc ?? (r.online === 1 || r.state === 9) }))
      : skeletonRacks(bank.id);
    return {
      ...bank,
      rk,
      // Konsol "Rack temperatures" satırı SAYI bekler; `rk` nesne kalır.
      racks: rk.map((r) => r?.tmax),
    };
  });
  const rawHvac = raw.hvac ?? [];
  // 8 HVAC yuvası her zaman vardır: eksik ünite iskelet (değerler undefined → "—").
  const hvac = Array.from({ length: 8 }, (_, i) => {
    const h = rawHvac[i];
    return {
      ...(h ?? {}),
      id: i + 1,
      section: Math.floor(i / 2) + 1,
      powered: h !== undefined,
      force: h?.forced ? "stby" : undefined,
    };
  });
  const fss = raw.fss ?? buildFss(rowsOf("FSS-1")) ?? {
    released: false,
    firstStage: false,
    imminent: false,
    countdown: 0,
    status: "normal",
    mode: "auto",
    det: [],
    zones: [],
  };
  const activeFault = (kind) => faults.some((f) => f.state === "active" && f.kind === kind);
  const bscManual = banks.some((b) => b.bscState === 5);
  const bscNormal = banks.length > 0 && banks.every((b) => b.bscState === 3);
  const mode = bscManual
    ? "maintenance"
    : activeFault("bsc") || activeFault("fss")
      ? "isolated"
      : "normal";
  const pm = rowsOf("PM5340-1");
  const auxKW = numberOf(pm, "Active Power Total");
  const t = Number.isFinite(now) ? now : Math.floor(Date.now() / 1000);
  return {
    t,
    clock: new Date(t * 1000).toTimeString().slice(0, 8),
    speed: 1,
    site: { status: bscNormal ? "Ready" : "Stopped", since: undefined },
    station: { H01: "closed", H02: "closed", es: {}, kV: undefined, hz: undefined, iA: {} },
    meter: { iA: [0, 0, 0], pMW: undefined, qMvar: undefined, pf: undefined, hz: undefined },
    aux: {
      live: pm.length > 0,
      v: numberOf(pm, "Voltage L-N Avg"),
      hz: numberOf(pm, "Frequency"),
      kW: auxKW,
      kvar: numberOf(pm, "Reactive Power Total"),
      eKWh: numberOf(pm, "Active Energy Delivered"),
      stationKW: undefined,
    },
    amb: undefined,
    trim: 0,
    units: [
      {
        ...raw,
        n: CONTAINER,
        feeder: "A",
        mode,
        lights: valueOf(rowsOf("CONTROL-PANEL-IO-1"), "Light") === 1,
        sockets: false,
        banks,
        // PCS konteyner dışında (üst seviye); sayfa iskeleti iki yuva bekler.
        pcs: (raw.pcs ?? []).length > 0 ? raw.pcs : [{ id: "A" }, { id: "B" }],
        hvac,
        fss,
        auxKW: { total: auxKW },
        auxKWh: numberOf(pm, "Active Energy Delivered"),
        cal: raw.cal ?? {},
        th: raw.th ?? [],
      },
    ],
    program: null,
    sched: [],
    seqs: [],
    faults,
    trace: [],
    lastFull: { max: null, min: null },
    hist: [],
    phases: [],
    // Olay günlüğü: imzalı log satırları + manevra/operasyon koşuları (A2).
    log: [
      ...(logs ?? []).map((row) => ({
        t: row?.timestamp ? Math.floor(Date.parse(row.timestamp) / 1000) : t,
        sev: row?.level === "error" || row?.level === "fault" ? "alarm" : row?.level === "warn" ? "warn" : "info",
        msg: String(row?.message ?? row?.msg ?? "").replace(/^\[[^\]]+\]\s*/, ""),
        by: row?.context?.by ?? row?.service ?? "EMS",
      })),
      ...runLogLines(runs),
    ]
      .sort((a, b) => b.t - a.t)
      .slice(0, 200),
  };
}
