// gd-ems-container — container tier ürün extension'ı.
// İlk tur: KONTROL YOK, yalnızca konteyner türetilmiş durumu (SOC/SOH, DC V/I,
// sıcaklık bandı, HVAC, güvenlik/IMD eksenleri) yayınlar.
//
// Parametreler (`site_params` → `gdEmsContainer`):
//   { containers: [{ key, bsc:[…], hvac:[…], fss?:[…], imd?:[…], panel?:[…] }],
//     tempMinC?, tempMaxC?, imdMinKOhm? }
import type {
  DerivedPayload,
  ExtensionManifest,
  IManagementExtension,
  ManagementHost,
} from "@gd-monorepo/management-runtime";

export const GD_EMS_CONTAINER_MANIFEST: ExtensionManifest = {
  id: "gd-ems-container",
  sdkVersion: ">=0.1.0 <1.0.0",
  tiers: ["container"],
};

export interface ContainerConfig {
  key: string;
  bsc: string[];
  hvac: string[];
  fss?: string[];
  imd?: string[];
  panel?: string[];
}

export interface ContainerControlParams {
  containers: ContainerConfig[];
  tempMinC: number;
  tempMaxC: number;
  imdMinKOhm: number;
}

type Row = { name: string; value: unknown; unit?: string; timestamp: string };

const DEFAULT_TEMP_MIN_C = 19;
const DEFAULT_TEMP_MAX_C = 25;
const DEFAULT_IMD_MIN_KOHM = 100;

function number(rows: Row[], name: string): number | undefined {
  const row = rows.find((candidate) => candidate.name === name);
  return typeof row?.value === "number" && Number.isFinite(row.value) ? row.value : undefined;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function defined<T>(values: Array<T | undefined>): T[] {
  return values.filter((v): v is T => v !== undefined);
}

function avg(values: number[]): number | undefined {
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
}

function round(value: number | undefined): number | undefined {
  return value === undefined ? undefined : Math.round(value * 100) / 100;
}

/** Sorgu — parametre doğrulama (strict, fail-fast). */
export function readContainerParams(raw: unknown): ContainerControlParams {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("[gd-ems-container] gdEmsContainer parametresi nesne olmalı");
  }
  const candidate = raw as Record<string, unknown>;
  const containers = candidate.containers;
  if (!Array.isArray(containers) || containers.length === 0) {
    throw new Error("[gd-ems-container] en az bir konteyner gerekli");
  }
  const parsed: ContainerConfig[] = containers.map((entry, index) => {
    const container = entry as Record<string, unknown>;
    if (typeof container?.key !== "string" || container.key.length === 0) {
      throw new Error(`[gd-ems-container] containers[${index}].key gerekli`);
    }
    if (!Array.isArray(container.bsc) || !Array.isArray(container.hvac)) {
      throw new Error(`[gd-ems-container] containers[${index}] bsc/hvac listesi gerekli`);
    }
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : [];
    return {
      key: container.key,
      bsc: strings(container.bsc),
      hvac: strings(container.hvac),
      ...(Array.isArray(container.fss) ? { fss: strings(container.fss) } : {}),
      ...(Array.isArray(container.imd) ? { imd: strings(container.imd) } : {}),
      ...(Array.isArray(container.panel) ? { panel: strings(container.panel) } : {}),
    };
  });
  const tempMinC = numberOr(candidate.tempMinC, DEFAULT_TEMP_MIN_C);
  const tempMaxC = numberOr(candidate.tempMaxC, DEFAULT_TEMP_MAX_C);
  if (tempMinC >= tempMaxC) {
    throw new Error("[gd-ems-container] tempMinC < tempMaxC olmalı");
  }
  return {
    containers: parsed,
    tempMinC,
    tempMaxC,
    imdMinKOhm: numberOr(candidate.imdMinKOhm, DEFAULT_IMD_MIN_KOHM),
  };
}

/** Sorgu — tek konteynerin türetilmiş durumu (saf; test edilebilir). */
export function computeContainer(
  container: ContainerConfig,
  rowsOf: (deviceId: string) => Row[],
  params: { tempMinC: number; tempMaxC: number; imdMinKOhm: number },
  now = new Date().toISOString(),
): DerivedPayload {
  const bscRows = container.bsc.map(rowsOf);
  const hvacRows = container.hvac.map(rowsOf);
  const fssRows = (container.fss ?? []).map(rowsOf);
  const imdRows = (container.imd ?? []).map(rowsOf);
  const panelRows = (container.panel ?? []).map(rowsOf);

  const socValues = defined(bscRows.map((rows) => number(rows, "BSC SOC")));
  const sohValues = defined(bscRows.map((rows) => number(rows, "BSC SOH")));
  const vdcValues = defined(bscRows.map((rows) => number(rows, "BSC DC Voltage")));
  const idcValues = defined(bscRows.map((rows) => number(rows, "BSC DC Current")));

  const tMax = defined(bscRows.map((rows) => number(rows, "Max Pack Temp")));
  const tMin = defined(bscRows.map((rows) => number(rows, "Min Pack Temp")));
  const tMaxC = tMax.length > 0 ? Math.max(...tMax) : undefined;
  const tMinC = tMin.length > 0 ? Math.min(...tMin) : undefined;
  const tempOk =
    tMaxC === undefined || tMinC === undefined
      ? false
      : tMaxC <= params.tempMaxC && tMinC >= params.tempMinC;

  const bscOnline = bscRows.length > 0 && bscRows.every((rows) => (number(rows, "Online Rack No") ?? 0) > 0);

  const hvacStatuses = hvacRows.map((rows) => number(rows, "Equipment Status"));
  const hvacOn = hvacStatuses.filter((s) => s !== undefined).length;
  const hvacReported = hvacRows.length > 0 && hvacOn === hvacRows.length;

  const safetyOk = computeSafety(fssRows, panelRows);
  const imdOk = computeImd(imdRows, params.imdMinKOhm);

  const ready = bscOnline && hvacReported && tempOk && safetyOk && imdOk;

  return {
    socAvg: round(avg(socValues)),
    sohAvg: round(avg(sohValues)),
    vdcAvg: round(avg(vdcValues)),
    idcSum: round(idcValues.length > 0 ? idcValues.reduce((a, b) => a + b, 0) : undefined),
    tMaxC: round(tMaxC),
    tMinC: round(tMinC),
    hvacOn,
    hvacTotal: hvacRows.length,
    ready,
    axes: { bscOnline, hvacReported, tempOk, safetyOk, imdOk },
    updatedAt: now,
  };
}

/** FSS + panel: yangın/fire, release ve kapı açıklığı güvenli mi? */
function computeSafety(fssRows: Row[][], panelRows: Row[][]): boolean {
  const hasSource = fssRows.length > 0 || panelRows.length > 0;
  if (!hasSource) return false;
  const fire = defined(panelRows.map((rows) => number(rows, "Fire")));
  const released = defined(fssRows.map((rows) => number(rows, "Released")));
  const batteryDoor = defined(panelRows.map((rows) => number(rows, "Battery Door Open")));
  const panelDoor = defined(panelRows.map((rows) => number(rows, "Panel Door Open")));
  return (
    fire.every((v) => v === 0) &&
    released.every((v) => v === 0) &&
    batteryDoor.every((v) => v === 0) &&
    panelDoor.every((v) => v === 0)
  );
}

/** IMD: alarm yok ve yalıtım direnci eşik üstünde mi? */
function computeImd(imdRows: Row[][], minKOhm: number): boolean {
  if (imdRows.length === 0) return false;
  return imdRows.every((rows) => {
    const alarm = number(rows, "Insulation Alarm");
    const resistance = number(rows, "Insulation Resistance");
    return alarm === 0 && resistance !== undefined && resistance >= minKOhm;
  });
}

/** Container extension'ı — activate parametreleri doğrular; onControl yayınlar. */
export class GdEmsContainerExtension implements IManagementExtension {
  readonly manifest = GD_EMS_CONTAINER_MANIFEST;
  private params: ContainerControlParams | undefined;

  async activate(host: ManagementHost): Promise<void> {
    this.params = readContainerParams(host.params.gdEmsContainer);
  }

  async onControl(host: ManagementHost): Promise<void> {
    if (this.params === undefined) return;
    const now = new Date().toISOString();
    await Promise.all(
      this.params.containers.map(async (container) => {
        const payload = computeContainer(
          container,
          (deviceId) => host.snapshot.latest(deviceId),
          this.params!,
          now,
        );
        await host.derived.put(container.key, payload);
      }),
    );
  }
}
