// Site durum makinesi — tek kaynak (saf fonksiyon).
//
// UI'da "unknown"/"undefined" gösterilmez. Durum önceliği:
//   1. Ready      — derived.ready === true ve aktif alarm yok
//   2. Fault      — veri var ve anormal koşul var (aktif alarm, sıcaklık band
//                   dışı, PCS fault, BSC emergency, bağlı konteynerde cihaz
//                   telemetrisi kayıp)
//   3. Not ready  — veri var, arıza yok; hazırlık koşulu yok (BSC başlamamış,
//                   kontaktör/raflar açık, PCS off, MV fideri açık/topraklı)
//   4. No data    — veri yok / veri kesintisi (derived yok, konteyner bağlantısı
//                   yok, hiç telemetri yok, zorunlu eksen verisi eksik)
//
// Girdi: derived (ready + axes), faults (alarm listesi), units (snapshot
// birimleri), containerStatus (containerId → connectionStatus) ve topolojiden
// beklenen konteyner kimlikleri.

export const SITE_STATUS = Object.freeze({
  READY: "Ready",
  FAULT: "Fault",
  NOT_READY: "Not ready",
  NO_DATA: "No data",
});

const unique = (items) => [...new Set(items.filter(Boolean))];

const formatTemp = (derived) => {
  const vals = [derived?.tMaxC, derived?.tMinC].filter(
    (v) => typeof v === "number" && Number.isFinite(v),
  );
  return vals.length ? ` (${Math.min(...vals)}–${Math.max(...vals)} °C)` : "";
};

/**
 * Sorgu — site durum nesnesi `{ status, reasons }`.
 * `reasons`: kullanıcıya gösterilebilir kısa sebepler (ör. "Cell temperature
 * out of band (40.6–44.8 °C)", "container-4 connection lost", "BESS#4 BSC B
 * telemetry missing").
 */
export function siteStatus({
  derived,
  faults = [],
  units = [],
  containerStatus = {},
  expectedContainers = [],
} = {}) {
  const active = (Array.isArray(faults) ? faults : []).filter((f) => f?.state === "active");
  const unitList = Array.isArray(units) ? units : [];
  const containerIds =
    expectedContainers.length > 0 ? expectedContainers : Object.keys(containerStatus ?? {});
  const hasDerived =
    derived !== null && typeof derived === "object" && typeof derived.ready === "boolean";

  const faultReasons = [];
  const notReadyReasons = [];
  const dataReasons = [];

  for (const cid of containerIds) {
    if (containerStatus?.[cid] !== "connected") {
      dataReasons.push(`${cid} connection lost`);
    }
  }
  if (!hasDerived) dataReasons.push("Station status not received yet");
  const hasTelemetry = unitList.some(
    (u) => !u?.noData && ((u?.banks?.length ?? 0) > 0 || (u?.pcs?.length ?? 0) > 0),
  );
  if (!hasTelemetry) dataReasons.push("No telemetry from containers");

  const axes =
    hasDerived && typeof derived.axes === "object" && derived.axes !== null ? derived.axes : {};

  if (active.length > 0) {
    const first = active[0]?.title ?? active[0]?.id ?? "alarm";
    faultReasons.push(
      active.length === 1 ? `${first}` : `${active.length} active alarms (${first})`,
    );
  }
  if (axes.tempOk === false) {
    faultReasons.push(`Cell temperature out of band${formatTemp(derived)}`);
  }
  if (axes.pcsReady === false) faultReasons.push("PCS fault");

  for (const unit of unitList) {
    const n = unit?.n;
    const banks = Array.isArray(unit?.banks) ? unit.banks : [];
    const pcs = Array.isArray(unit?.pcs) ? unit.pcs : [];
    const cid = `container-${n}`;
    const status = containerStatus?.[cid];
    const connected = status === undefined || status === "connected";

    if (unit?.noData || (banks.length === 0 && pcs.length === 0)) {
      if (hasTelemetry && connected) faultReasons.push(`BESS#${n} telemetry missing`);
      continue;
    }

    // BSC bankları: her ünite 2 bank (BSC-1 = A, BSC-2 = B).
    if (banks.length > 0 && banks.length < 2 && connected) {
      const present = new Set(banks.map((b) => b?.id));
      const missing = ["A", "B"].filter((id) => !present.has(id));
      faultReasons.push(`BESS#${n} BSC ${missing.join("/")} telemetry missing`);
    }
    for (const bank of banks) {
      const label = `BESS#${n} BSC ${bank?.id ?? "?"}`;
      if (bank?.bscState === 6) {
        faultReasons.push(`${label} emergency`);
      } else if (bank?.bscState !== undefined && bank?.bscState !== 3) {
        notReadyReasons.push(`${label} ${bank?.bscStateText ?? "not normal"}`);
      } else if (bank?.bscState === 3 && !((bank?.online ?? 0) > 0)) {
        notReadyReasons.push(`${label} contactors open`);
      }
    }

    if (pcs.length > 0) {
      if (pcs.some((p) => p?.state === "fault")) faultReasons.push(`BESS#${n} PCS fault`);
      if (pcs.some((p) => p?.state === "off")) notReadyReasons.push(`BESS#${n} PCS off`);
    } else if (banks.length > 0 && connected) {
      faultReasons.push(`BESS#${n} PCS telemetry missing`);
    }

    if (unit?.rmu?.es === true) {
      notReadyReasons.push(`BESS#${n} earthed`);
    } else if (unit?.rmu?.H01 !== undefined && unit.rmu.H01 !== "closed") {
      notReadyReasons.push(`BESS#${n} MV feeder open`);
    }
  }

  const hasFault = (re) => faultReasons.some((r) => re.test(r));
  const hasNotReady = (re) => notReadyReasons.some((r) => re.test(r));

  if (axes.bscOnline === false && !hasFault(/BSC|alarm/i) && !hasNotReady(/BSC/)) {
    faultReasons.push("BSC racks offline");
  }
  if (
    axes.bscOnline === undefined &&
    hasTelemetry &&
    !hasFault(/BSC/) &&
    !hasNotReady(/BSC/)
  ) {
    dataReasons.push("BSC telemetry missing");
  }
  if (axes.pcsReady === undefined && hasTelemetry && !hasFault(/PCS/)) {
    dataReasons.push("PCS telemetry missing");
  }
  if (axes.tempOk === undefined && hasTelemetry && !hasFault(/temperature/i)) {
    dataReasons.push("Temperature telemetry missing");
  }

  const reasons = unique([...faultReasons, ...notReadyReasons, ...dataReasons]);
  if (
    active.length === 0 &&
    hasDerived &&
    derived.ready === true &&
    reasons.length === 0
  ) {
    return { status: SITE_STATUS.READY, reasons: [] };
  }

  const status =
    faultReasons.length > 0
      ? SITE_STATUS.FAULT
      : notReadyReasons.length > 0
        ? SITE_STATUS.NOT_READY
        : dataReasons.length > 0 || !hasDerived || !hasTelemetry
          ? SITE_STATUS.NO_DATA
          : SITE_STATUS.NOT_READY;

  if (reasons.length === 0) {
    reasons.push(status === SITE_STATUS.NO_DATA ? "No telemetry" : "Readiness conditions not met");
  }
  return { status, reasons };
}
