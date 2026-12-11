// gd-pms-site — site tier ürün kontrol extension'ı (SPEC: MANAGEMENT-EXTENSION).
// İlk tur: KONTROL YOK, yalnızca türetilmiş "son durum" yayınlar (POI, SOC/SOH,
// kullanılabilir güç, hazırlık eksenleri). Aktüasyon ayrı adımda eklenir.
//
// Parametreler (`site_params` → `gdPmsSite`):
//   { stations: [{ key, bsc: [deviceId…], pcs: [deviceId…] }], tempMinC?, tempMaxC? }
import type {
  DerivedPayload,
  ExtensionManifest,
  IManagementExtension,
  ManagementHost,
} from "@gd-monorepo/management-runtime";

export const GD_PMS_SITE_MANIFEST: ExtensionManifest = {
  id: "gd-pms-site",
  sdkVersion: ">=0.1.0 <1.0.0",
  tiers: ["site"],
};

export interface StationConfig {
  key: string;
  bsc: string[];
  pcs: string[];
}

/** POI kapalı çevrim parametreleri — varsayılan KAPALI (güvenlik). */
export interface PoiControlParams {
  enabled: boolean;
  setpointMW: number;
  deadbandMW: number;
  maxStepMW: number;
}

export interface SiteControlParams {
  stations: StationConfig[];
  tempMinC: number;
  tempMaxC: number;
  poi: PoiControlParams;
}

/** FL-02 "SOC'a kadar şarj/deşarj" programı (site_params düz anahtarları). */
export interface ProgramParams {
  active: boolean;
  dir: "chg" | "dis";
  targetSoc: number;
  startedAt?: number;
  stationKey?: string;
  /** Hedef tam şarj/deşarj sınırıysa "max"/"min" (rest timer için). */
  full?: "max" | "min";
  /** Full sonrası dinlenme süresi (referans: restOn + restH saat). */
  restOn?: boolean;
  restH?: number;
  /** BESS# (konteyner) numaraları — denetim birimi. */
  units: number[];
}

/** Program yürütme durumu (extension state store — restart'a dayanıklı). */
export interface ProgramRuntime {
  startedAt: number;
  stopped: number[];
  completed: boolean;
  /** Full şarj/deşarj sonrası dinlenme bitiş zamanı (epoch sn). */
  restUntil?: number;
}

export interface ProgramProgress {
  unit: number;
  soc?: number;
  done: boolean;
}

/** Birim bazlı rest zamanlayıcı (referans restSince) — yeni komutlara kapalı. */
interface RestState {
  stationKey: string;
  /** origin: resti başlatan programın startedAt'i — aynı program rest fazında bloklanmaz. */
  units: Record<string, { until: number; need: number; origin: number }>;
}

export interface ProgramUnitScope {
  unit: number;
  bsc: string[];
  pcs: string[];
}

type Row = { name: string; value: unknown; unit?: string; timestamp: string };

const DEFAULT_TEMP_MIN_C = 19;
const DEFAULT_TEMP_MAX_C = 25;

/** Sorgu — satır değeri (yoksa undefined). */
function valueOf(rows: readonly Row[], name: string): unknown {
  return rows.find((row) => row.name === name)?.value;
}

/** Sorgu — sayısal değer; birim kW ise MW'a çevrilir. */
function numberMw(rows: readonly Row[], name: string): number | undefined {
  const row = rows.find((candidate) => candidate.name === name);
  if (!row || typeof row.value !== "number" || !Number.isFinite(row.value)) return undefined;
  return row.unit === "kW" ? row.value / 1000 : row.value;
}

/** Sorgu — sayı (birim dönüşümü yok). */
function number(rows: readonly Row[], name: string): number | undefined {
  const row = rows.find((candidate) => candidate.name === name);
  return typeof row?.value === "number" && Number.isFinite(row.value)
    ? row.value
    : undefined;
}

/**
 * Sorgu — düz site_params anahtarlarından program (yoksa undefined).
 * `programActive|programDir|programTargetSoc|programStartedAt|programStation|programUnits`
 * (units: virgüllü "1,2"). Geçersiz/eksik → undefined (kademeli bozulma).
 */
export function readProgramParams(raw: Record<string, unknown>): ProgramParams | undefined {
  const active = raw.programActive;
  if (active === undefined) return undefined;
  const dir = raw.programDir === "chg" ? "chg" : raw.programDir === "dis" ? "dis" : undefined;
  const targetSoc = typeof raw.programTargetSoc === "number" ? raw.programTargetSoc : undefined;
  const units = typeof raw.programUnits === "string"
    ? raw.programUnits
        .split(",")
        .map((x) => Number(x.trim()))
        .filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (dir === undefined || targetSoc === undefined || !Number.isFinite(targetSoc) || units.length === 0) {
    return undefined;
  }
  return {
    active: active === true,
    dir,
    targetSoc,
    units,
    ...(typeof raw.programStartedAt === "number" ? { startedAt: raw.programStartedAt } : {}),
    ...(typeof raw.programStation === "string" && raw.programStation.length > 0
      ? { stationKey: raw.programStation }
      : {}),
    ...(raw.programFull === "max" || raw.programFull === "min" ? { full: raw.programFull } : {}),
    ...(typeof raw.programRestOn === "boolean" ? { restOn: raw.programRestOn } : {}),
    ...(typeof raw.programRestH === "number" ? { restH: raw.programRestH } : {}),
  };
}

/** Sorgu — BESS# kapsamı: BSC/PCS kimlikleri (konteyner n → unit n kuralı). */
export function unitScope(unit: number, station: StationConfig | undefined): ProgramUnitScope {
  const prefix = `container-${unit}:`;
  const bsc = (station?.bsc ?? []).filter((id) => id.startsWith(prefix));
  const pcs = [`PCS-${2 * unit - 1}`, `PCS-${2 * unit}`].filter(
    (id) => !station || station.pcs.includes(id),
  );
  return {
    unit,
    bsc: bsc.length > 0 ? bsc : [`container-${unit}:BSC-1`, `container-${unit}:BSC-2`],
    pcs: pcs.length > 0 ? pcs : [`PCS-${2 * unit - 1}`, `PCS-${2 * unit}`],
  };
}

/**
 * Sorgu — program ilerlemesi/kapanış (saf). Referans `sim.js` kuralı:
 * her bank hedefe ulaşınca (chg ≥ target−0.005 / dis ≤ target+0.005)
 * o BESS# başarılıdır; tüm kapsam bitince program tamamlanır.
 */
export function evaluateProgram(
  program: ProgramParams,
  runtime: ProgramRuntime,
  scopes: ProgramUnitScope[],
  rowsOf: (deviceId: string) => readonly Row[],
): { runtime: ProgramRuntime; progress: ProgramProgress[]; newlyDone: ProgramUnitScope[]; allDone: boolean } {
  const socOf = (deviceId: string): number | undefined => {
    const row = rowsOf(deviceId).find((candidate) => candidate.name === "BSC SOC");
    return typeof row?.value === "number" && Number.isFinite(row.value) ? row.value : undefined;
  };
  const reachedOf = (scope: ProgramUnitScope): { soc?: number; reached: boolean } => {
    const socs = scope.bsc
      .map(socOf)
      .filter((value): value is number => value !== undefined);
    const soc = socs.length > 0 ? socs.reduce((a, b) => a + b, 0) / socs.length : undefined;
    const reached =
      socs.length > 0 &&
      (program.dir === "chg"
        ? Math.min(...socs) >= program.targetSoc - 0.005
        : Math.max(...socs) <= program.targetSoc + 0.005);
    return { ...(soc !== undefined ? { soc } : {}), reached };
  };
  const evaluated = scopes.map((scope) => ({ scope, ...reachedOf(scope) }));
  const newlyDone = evaluated
    .filter((x) => x.reached && !runtime.stopped.includes(x.scope.unit))
    .map((x) => x.scope);
  const nextRuntime: ProgramRuntime = {
    ...runtime,
    stopped: [...runtime.stopped, ...newlyDone.map((scope) => scope.unit)],
  };
  const progress: ProgramProgress[] = evaluated.map(({ scope, soc }) => ({
    unit: scope.unit,
    ...(soc !== undefined ? { soc } : {}),
    done: nextRuntime.stopped.includes(scope.unit),
  }));
  const allDone = scopes.length > 0 && scopes.every((scope) => nextRuntime.stopped.includes(scope.unit));
  return { runtime: nextRuntime, progress, newlyDone, allDone };
}

/** Sorgu — parametre doğrulama (strict, fail-fast). */
export function readSiteParams(raw: unknown): SiteControlParams {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("[gd-pms-site] gdPmsSite parametresi nesne olmalı");
  }
  const candidate = raw as Record<string, unknown>;
  const stations = candidate.stations;
  if (!Array.isArray(stations) || stations.length === 0) {
    throw new Error("[gd-pms-site] en az bir istasyon gerekli");
  }
  const parsed: StationConfig[] = stations.map((entry, index) => {
    const station = entry as Record<string, unknown>;
    if (typeof station?.key !== "string" || station.key.length === 0) {
      throw new Error(`[gd-pms-site] stations[${index}].key gerekli`);
    }
    if (!Array.isArray(station.bsc) || !Array.isArray(station.pcs)) {
      throw new Error(`[gd-pms-site] stations[${index}] bsc/pcs listesi gerekli`);
    }
    return {
      key: station.key,
      bsc: station.bsc.filter((x): x is string => typeof x === "string"),
      pcs: station.pcs.filter((x): x is string => typeof x === "string"),
    };
  });
  const tempMinC = numberOr(candidate.tempMinC, DEFAULT_TEMP_MIN_C);
  const tempMaxC = numberOr(candidate.tempMaxC, DEFAULT_TEMP_MAX_C);
  if (tempMinC >= tempMaxC) {
    throw new Error("[gd-pms-site] tempMinC < tempMaxC olmalı");
  }
  const poi = readPoiParams(candidate.poi);
  return { stations: parsed, tempMinC, tempMaxC, poi };
}

/** Sorgu — POI parametreleri; yoksa kapalı ve güvenli varsayılanlar. */
function readPoiParams(raw: unknown): PoiControlParams {
  const candidate =
    raw !== null && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const setpointMW = numberOr(candidate.setpointMW, 0);
  const deadbandMW = numberOr(candidate.deadbandMW, 0.1);
  const maxStepMW = numberOr(candidate.maxStepMW, 0.5);
  if (deadbandMW < 0 || maxStepMW <= 0) {
    throw new Error("[gd-pms-site] poi.deadbandMW >= 0 ve poi.maxStepMW > 0 olmalı");
  }
  return {
    enabled: candidate.enabled === true,
    setpointMW,
    deadbandMW,
    maxStepMW,
  };
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Sorgu — tek istasyonun türetilmiş durumu (saf; test edilebilir). */
export function computeStation(
  station: StationConfig,
  rowsOf: (deviceId: string) => readonly Row[],
  params: { tempMinC: number; tempMaxC: number },
  now = new Date().toISOString(),
): DerivedPayload {
  const bscRows = station.bsc.map(rowsOf);
  const pcsRows = station.pcs.map(rowsOf);

  const socValues = bscRows.map((rows) => number(rows, "BSC SOC")).filter((v): v is number => v !== undefined);
  const sohValues = bscRows.map((rows) => number(rows, "BSC SOH")).filter((v): v is number => v !== undefined);
  const avg = (values: number[]) =>
    values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : undefined;

  const poiMw = pcsRows
    .map((rows) => numberMw(rows, "Grid Active Power"))
    .reduce<number | undefined>((acc, v) => (v === undefined ? acc : (acc ?? 0) + v), undefined);

  const bscChgMw = sumMw(bscRows, "Charge Power Limit");
  const bscDisMw = sumMw(bscRows, "Discharge Power Limit");
  const pcsChgMw = sumMw(pcsRows, "Max Allowable Charging Power", "Max Charging Power");
  const pcsDisMw = sumMw(pcsRows, "Max Allowable Discharging Power", "Max Discharging Power");
  const availableChargeMW = minDefined(bscChgMw, pcsChgMw);
  const availableDischargeMW = minDefined(bscDisMw, pcsDisMw);

  const online = bscRows.map((rows) => number(rows, "Online Rack No"));
  // BSC bu tier'da görünmüyorsa eksen "bilinmiyor" (undefined) — false değil.
  const bscOnline = bscRows.length > 0 ? online.every((v) => (v ?? 0) > 0) : undefined;

  const statuses = pcsRows.map((rows) => number(rows, "PCS Operation Status"));
  const pcsReady = statuses.length > 0 && statuses.every((s) => s !== undefined && s !== 6);

  const tMax = maxDefined(bscRows.map((rows) => number(rows, "Max Pack Temp")));
  const tMin = minDefined2(bscRows.map((rows) => number(rows, "Min Pack Temp")));
  const tempOk =
    tMax === undefined || tMin === undefined
      ? false
      : tMax <= params.tempMaxC && tMin >= params.tempMinC;

  return {
    poiMW: round(poiMw),
    socAvg: round(avg(socValues)),
    sohAvg: round(avg(sohValues)),
    availableChargeMW: round(availableChargeMW),
    availableDischargeMW: round(availableDischargeMW),
    tMaxC: round(tMax),
    tMinC: round(tMin),
    ready: bscOnline === true && pcsReady && tempOk,
    axes: { bscOnline, pcsReady, tempOk },
    updatedAt: now,
  };
}

function sumMw(rowsList: ReadonlyArray<readonly Row[]>, ...names: string[]): number | undefined {
  let total: number | undefined;
  for (const rows of rowsList) {
    for (const name of names) {
      const value = numberMw(rows, name);
      if (value !== undefined) {
        total = (total ?? 0) + value;
        break;
      }
    }
  }
  return total;
}

function minDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function maxDefined(values: Array<number | undefined>): number | undefined {
  const defined = values.filter((v): v is number => v !== undefined);
  return defined.length > 0 ? Math.max(...defined) : undefined;
}

function minDefined2(values: Array<number | undefined>): number | undefined {
  const defined = values.filter((v): v is number => v !== undefined);
  return defined.length > 0 ? Math.min(...defined) : undefined;
}

function round(value: number | undefined): number | undefined {
  return value === undefined ? undefined : Math.round(value * 100) / 100;
}

/** Sorgu — POI hatasını kapatan kademe (MW); deadband içindeyse 0. */
export function poiStep(errorMW: number, poi: PoiControlParams): number {
  if (Math.abs(errorMW) <= poi.deadbandMW) return 0;
  return Math.max(-poi.maxStepMW, Math.min(poi.maxStepMW, errorMW));
}

/**
 * Komut — POI kapalı çevrim: mevcut setpointlere kademe ekler.
 * Kapılar: `enabled`, istasyon `ready`, deadband, adım limiti, PCS güç limitleri.
 * PCS başına hedef: mevcut setpoint + (kademe / PCS sayısı), limitlerle kırpılır.
 * >0 → discharge, <0 → charge, 0 → set_power_zero (config komut adları).
 */
export async function applyPoiControl(
  host: ManagementHost,
  station: StationConfig,
  ready: boolean,
  poiMW: number | undefined,
  poi: PoiControlParams,
): Promise<{ applied: number; targetMW: number }> {
  if (!poi.enabled || !ready || poiMW === undefined) return { applied: 0, targetMW: poi.setpointMW };
  const step = poiStep(poi.setpointMW - poiMW, poi);
  if (step === 0) return { applied: 0, targetMW: poi.setpointMW };
  if (station.pcs.length === 0) return { applied: 0, targetMW: poi.setpointMW };

  const deltaKw = (step * 1000) / station.pcs.length;
  const writes = station.pcs.map(async (deviceId) => {
    const rows = host.snapshot.latest(deviceId);
    const current = number(rows, "Active Power Setpoint") ?? 0;
    const disLimit = number(rows, "Max Allowable Discharging Power");
    const chgLimit = number(rows, "Max Allowable Charging Power");
    const upper = disLimit !== undefined ? Math.abs(disLimit) : Number.POSITIVE_INFINITY;
    const lower = chgLimit !== undefined ? -Math.abs(chgLimit) : Number.NEGATIVE_INFINITY;
    const target = Math.max(lower, Math.min(upper, current + deltaKw));
    if (target > 0.5) {
      return host.actions.command({ deviceId, command: "discharge", params: { powerKw: target } });
    }
    if (target < -0.5) {
      return host.actions.command({ deviceId, command: "charge", params: { powerKw: -target } });
    }
    return host.actions.command({ deviceId, command: "set_power_zero" });
  });

  const results = await Promise.allSettled(writes);
  let applied = 0;
  results.forEach((result, index) => {
    if (result.status === "fulfilled" && result.value.success) applied += 1;
    else {
      const reason =
        result.status === "fulfilled" ? (result.value.reason ?? "rejected") : String(result.reason);
      void host.actions.log("warn", "POI setpoint yazımı başarısız", {
        deviceId: station.pcs[index],
        reason,
      });
    }
  });
  return { applied, targetMW: poi.setpointMW };
}

/**
 * Site extension'ı — `activate` parametreleri doğrular; `onControl` her
 * istasyon için türetilmiş durumu yayınlar; POI kapalı çevrim AÇIKSA setpoint
 * yazar (varsayılan kapalı; ready + deadband + adım limiti kapıları).
 */
export class GdPmsSiteExtension implements IManagementExtension {
  readonly manifest = GD_PMS_SITE_MANIFEST;
  private params: SiteControlParams | undefined;

  async activate(host: ManagementHost): Promise<void> {
    this.params = readSiteParams(host.params.gdPmsSite);
  }

  async onControl(host: ManagementHost, _elapsedMs?: number): Promise<void> {
    // Parametreler runtime'da her çevrimde tazelenir (site_params → Redis,
    // dosya tabanı üzerine overlay). Program aç/kapa buradan görülür.
    const params = readSiteParams(host.params.gdPmsSite);
    this.params = params;
    const program = readProgramParams(host.params);
    const programInfo = await this.superviseProgram(host, params, program);
    const now = new Date().toISOString();
    await Promise.all(
      params.stations.map(async (station) => {
        const payload = computeStation(
          station,
          (deviceId) => host.snapshot.latest(deviceId),
          params,
          now,
        );
        if (params.poi.enabled) {
          const control = await applyPoiControl(
            host,
            station,
            payload.ready === true,
            typeof payload.poiMW === "number" ? payload.poiMW : undefined,
            params.poi,
          );
          payload.poiControl = control;
        }
        if (programInfo !== undefined && programInfo.stationKey === station.key) {
          if (programInfo.payload !== undefined) payload.program = programInfo.payload;
          if (programInfo.rest !== undefined) {
            const nowSec = Math.floor(Date.now() / 1000);
            payload.rest = {
              units: Object.entries(programInfo.rest.units).map(([unit, entry]) => ({
                unit: Number(unit),
                until: entry.until,
                need: entry.need,
                elapsed: Math.max(0, entry.need - Math.max(0, entry.until - nowSec)),
              })),
            };
          }
        }
        try {
          const lastFull = await host.state.get<{ max?: number; min?: number }>("lastFull");
          if (lastFull !== undefined) payload.lastFull = lastFull;
        } catch {
          // lastFull okunamadı — görünümde "—"
        }
        await host.derived.put(station.key, payload);
      }),
    );
  }

  /**
   * Sorgu — FL-02 program denetimi: BESS# başına bank SOC hedefe ulaşınca o
   * birimin PCS'lerine S06=0 + S19 (FL-03 Idle) yazılır; tüm kapsam bitince
   * program tamamlanır. Durum extension store'da tutulur (K8 restart).
   */
  private async superviseProgram(
    host: ManagementHost,
    params: SiteControlParams,
    program: ProgramParams | undefined,
  ): Promise<
    { stationKey: string; payload?: Record<string, unknown>; rest?: RestState } | undefined
  > {
    if (program === undefined || !program.active) {
      let rest: RestState | undefined;
      try {
        rest = await host.state.get<RestState>("rest");
      } catch {
        rest = undefined;
      }
      if (rest !== undefined) {
        const nowSec = Math.floor(Date.now() / 1000);
        for (const [unit, entry] of Object.entries(rest.units)) {
          if (entry.until <= nowSec) delete rest.units[unit];
        }
        if (Object.keys(rest.units).length === 0) {
          try {
            await host.state.delete("rest");
          } catch {
            /* best-effort */
          }
          return undefined;
        }
        try {
          await host.state.put("rest", rest);
        } catch {
          /* best-effort */
        }
        return { stationKey: rest.stationKey, rest };
      }
      return undefined;
    }
    const station =
      params.stations.find((candidate) => candidate.key === program.stationKey) ?? params.stations[0];
    const nowSec0 = Math.floor(Date.now() / 1000);
    const startedAt = typeof program.startedAt === "number" ? program.startedAt : 0;
    let rest: RestState | undefined;
    try {
      rest = await host.state.get<RestState>("rest");
    } catch {
      rest = undefined;
    }
    if (rest !== undefined) {
      for (const [unit, entry] of Object.entries(rest.units)) {
        if (entry.until <= nowSec0) delete rest.units[unit];
      }
      if (Object.keys(rest.units).length === 0) {
        rest = undefined;
        try {
          await host.state.delete("rest");
        } catch {
          // best-effort
        }
      }
    }
    // Rest eden birimler YENİ programa alınmaz (referans: rest bitmeden serbest
    // bırakılmaz). Resti başlatan programın kendisi rest fazını sürdürür.
    const resting = new Set(
      Object.entries(rest?.units ?? {})
        .filter(([, entry]) => entry.until > nowSec0 && entry.origin !== startedAt)
        .map(([unit]) => Number(unit)),
    );
    const effectiveUnits = program.units.filter((unit) => !resting.has(unit));
    if (effectiveUnits.length === 0) {
      try {
        await host.state.put("rest", rest ?? { stationKey: station?.key ?? "", units: {} });
      } catch {
        /* best-effort */
      }
      return {
        stationKey: station?.key ?? program.stationKey ?? "",
        payload: {
          active: true,
          state: "blocked",
          reason: "rest",
          dir: program.dir,
          targetSoc: program.targetSoc,
          startedAt: program.startedAt ?? 0,
          units: [],
        },
        ...(rest !== undefined ? { rest } : {}),
      };
    }
    const scopes = effectiveUnits.map((unit) => unitScope(unit, station));
    let stored: ProgramRuntime | undefined;
    try {
      stored = await host.state.get<ProgramRuntime>("program");
    } catch {
      stored = undefined;
    }
    const runtime: ProgramRuntime =
      stored !== undefined && stored.startedAt === startedAt
        ? stored
        : { startedAt, stopped: [], completed: false };
    const result = evaluateProgram(program, runtime, scopes, (deviceId) => host.snapshot.latest(deviceId));
    for (const scope of result.newlyDone) {
      for (const deviceId of scope.pcs) {
        try {
          await host.actions.command({ deviceId, command: "set_power_zero" });
          await host.actions.command({ deviceId, command: "standby" });
        } catch {
          // komut hatası programı durdurmaz — sonraki çevrim yeniden dener
        }
      }
      try {
        await host.actions.log(
          "info",
          `Program: BESS#${scope.unit} hedef SOC ${program.targetSoc}% — FL-03 Idle (S06=0, S19)`,
          { unit: scope.unit },
        );
      } catch {
        // log best-effort
      }
    }
    const nowSec = Math.floor(Date.now() / 1000);
    let completed = result.runtime.completed;
    let restUntil = result.runtime.restUntil;
    if (result.allDone && !runtime.completed && restUntil === undefined) {
      const restH = typeof program.restH === "number" && Number.isFinite(program.restH) ? program.restH : 0;
      const full = program.full;
      if (full !== undefined) {
        try {
          const lastFull =
            (await host.state.get<{ max?: number; min?: number }>("lastFull")) ?? {};
          lastFull[full] = nowSec;
          await host.state.put("lastFull", lastFull);
        } catch {
          // best-effort
        }
      }
      if (full !== undefined && program.restOn === true && restH > 0) {
        restUntil = nowSec + Math.round(restH * 3600);
        const stationKey = station?.key ?? program.stationKey ?? "";
        const units = { ...(rest?.units ?? {}) };
        for (const unit of program.units) {
          units[String(unit)] = { until: restUntil, need: Math.round(restH * 3600), origin: startedAt };
        }
        rest = { stationKey, units };
      } else {
        completed = true;
      }
    }
    if (result.allDone && restUntil !== undefined && !completed && nowSec >= restUntil) {
      completed = true;
      restUntil = undefined;
    }
    if (result.allDone && !runtime.completed) {
      try {
        await host.actions.log(
          "info",
          restUntil !== undefined
            ? `Full ${program.dir === "chg" ? "şarj" : "deşarj"} tamam · dinlenme ${program.restH ?? 0} saat`
            : `Şarj/deşarj programı tamamlandı: ${program.dir === "chg" ? "şarj" : "deşarj"} → SOC ${program.targetSoc}%`,
        );
        await host.actions.notify(
          restUntil !== undefined
            ? `Full ${program.dir === "chg" ? "şarj" : "deşarj"} · dinlenme başladı`
            : `Program tamamlandı · SOC ${program.targetSoc}%`,
        );
      } catch {
        // notify best-effort
      }
    }
    try {
      if (rest !== undefined) await host.state.put("rest", rest);
    } catch {
      // rest state best-effort
    }
    try {
      await host.state.put("program", {
        ...result.runtime,
        completed,
        ...(restUntil !== undefined ? { restUntil } : {}),
      });
    } catch {
      // state yazılamadı — sonraki çevrim yeniden hesaplar
    }
    return {
      stationKey: station?.key ?? program.stationKey ?? "",
      payload: {
        active: !completed,
        state: completed ? "completed" : restUntil !== undefined ? "rest" : "run",
        dir: program.dir,
        targetSoc: program.targetSoc,
        startedAt,
        ...(restUntil !== undefined ? { restUntil } : {}),
        units: result.progress,
      },
      ...(rest !== undefined ? { rest } : {}),
    };
  }
}
