import { SITE_TOPOLOGY } from "../topology.js";
import { buildPePcs, isPeRows } from "./pcs-pe.js";

// Snapshot eşleme — TelemetryData satırlarından UI durum parçaları (T-2).
// Değer yoksa `undefined`/`null` döner; sentetik değer ÜRETİLMEZ (K3).
// Görünümler `sim.getState()` şeklini bekler; bu modül o şeklin veri
// parçalarını gerçek telemetriden kurar.

/** Sorgu — satırları isimle arar (yoksa undefined). */
export function valueOf(rows, name) {
  const row = rows?.find?.((r) => r?.name === name);
  return row?.value;
}

/** Sorgu — sayısal değer (boolean/string → undefined). */
export function numberOf(rows, name) {
  const value = valueOf(rows, name);
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Sorgu — 1/0 (veya on/off) → kapalı/açık. Bilinmeyen → undefined. */
export function contactOf(rows, name) {
  const value = valueOf(rows, name);
  if (value === 1 || value === true || value === "on") return "closed";
  if (value === 0 || value === false || value === "off") return "open";
  return undefined;
}

export const BSC_STATE_TEXT = {
  0: "None",
  1: "NotInit",
  2: "Init",
  3: "Normal",
  4: "NPS",
  5: "Manual",
  6: "Emergency",
};

export const PCS_STATE_TEXT = {
  0: "Stopped",
  1: "Standby",
  2: "Charging",
  3: "Discharging",
  4: "Zero output",
  5: "Off-grid",
  6: "Fault",
};

/** Sorgu — konum kelimesi: b15–b8 üst byte, b7–b0 alt byte (Rev AF). */
function decodeLoc(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return { hi: undefined, lo: undefined };
  return { hi: (value >> 8) & 0xff, lo: value & 0xff };
}

/**
 * Sorgu — BSC raf blokları (R1…R8) — canlı telemetriden.
 * Kaynak adlar: `Rack State R1` … `Rack Max Diff Temp Pack R1` (Rev AF 30220+150·(r−1)).
 * Veri yoksa boş dizi (görünüm satır çizmez — sentetik yok, K3).
 */
export function buildRacks(rows, bus) {
  const out = [];
  for (let r = 1; r <= 8; r += 1) {
    const state = numberOf(rows, `Rack State R${r}`);
    const soc = numberOf(rows, `Rack SOC R${r}`);
    if (state === undefined && soc === undefined) continue;
    const cvMax = decodeLoc(numberOf(rows, `Rack Max Cell Location R${r}`));
    const cvMin = decodeLoc(numberOf(rows, `Rack Min Cell Location R${r}`));
    const tMax = decodeLoc(numberOf(rows, `Rack Max Temp Location R${r}`));
    const tMin = decodeLoc(numberOf(rows, `Rack Min Temp Location R${r}`));
    const diffPack = numberOf(rows, `Rack Max Diff Temp Pack R${r}`);
    out.push({
      no: (bus === "B" ? 8 : 0) + r,
      state,
      soc,
      soh: numberOf(rows, `Rack SOH R${r}`),
      v: numberOf(rows, `Rack Cell Sum Voltage R${r}`),
      i: numberOf(rows, `Rack Current R${r}`),
      cvmax: numberOf(rows, `Rack Max Cell Voltage R${r}`),
      cvmin: numberOf(rows, `Rack Min Cell Voltage R${r}`),
      cvLoc: {
        max: { pack: cvMax.hi, cell: cvMax.lo },
        min: { pack: cvMin.hi, cell: cvMin.lo },
      },
      tmax: numberOf(rows, `Rack Max Pack Temp R${r}`),
      tmin: numberOf(rows, `Rack Min Pack Temp R${r}`),
      tavg: numberOf(rows, `Rack Avg Pack Temp R${r}`),
      tLoc: { max: tMax.hi, min: tMin.hi, smax: tMax.lo, smin: tMin.lo },
      // 17 pack'in tek tek sıcaklığı map'te yok; paket içi fark register'ı taşınır.
      mods: diffPack !== undefined ? [diffPack, 0] : [],
      dTpack: diffPack,
      mc: undefined,
    });
  }
  return out;
}

/** Sorgu — BSC bankası (SOC/SOH/DC V-I/limitler/durum). */
export function buildBank(rows, bus) {
  if (!rows?.length) return null;
  const bscState = numberOf(rows, "BSC State");
  const racks = buildRacks(rows, bus);
  const soh = numberOf(rows, "BSC SOH");
  const soc = numberOf(rows, "BSC SOC");
  const cap =
    soh !== undefined
      ? (SITE_TOPOLOGY.unit.containerMWh / SITE_TOPOLOGY.unit.banks.length) * (soh / 100)
      : undefined;
  return {
    soc,
    soh,
    cap,
    mwh: cap !== undefined && soc !== undefined ? (cap * soc) / 100 : undefined,
    vdc: numberOf(rows, "BSC DC Voltage"),
    idc: numberOf(rows, "BSC DC Current"),
    tmax: numberOf(rows, "Max Pack Temp"),
    tmin: numberOf(rows, "Min Pack Temp"),
    tavg: numberOf(rows, "Avg Pack Temp"),
    // Görünüm sözleşmesi MW bekler (referans sim state'i); telemetri kW.
    chgLimit: numberOf(rows, "Charge Power Limit") !== undefined ? numberOf(rows, "Charge Power Limit") / 1000 : undefined,
    disLimit:
      numberOf(rows, "Discharge Power Limit") !== undefined
        ? numberOf(rows, "Discharge Power Limit") / 1000
        : undefined,
    online: numberOf(rows, "Online Rack No"),
    bscState,
    bscStateText: bscState !== undefined ? BSC_STATE_TEXT[bscState] : undefined,
    recal: (numberOf(rows, "Recalibration Racks") ?? 0) > 0,
    racks,
    rk: racks,
    sec: [],
    hot: false,
    restSince: null,
  };
}

/** Sorgu — IGBT sıcaklıklarının en yükseği (yoksa undefined). */
function igbtMax(rows) {
  const values = ["IGBT Temp A1", "IGBT Temp B1", "IGBT Temp C1", "IGBT Temp A2"]
    .map((name) => numberOf(rows, name))
    .filter(Number.isFinite);
  return values.length ? Math.max(...values) : undefined;
}

/** Sorgu — PCS ünitesi (durum + güç + sıcaklık). */
export function buildPcs(rows) {
  if (!rows?.length) return null;
  // PE PCSK 4390 + BCI (SPEC SIMULATOR-PE-BCI) — 3003 kodları Wattox'tan farklı.
  if (isPeRows(rows)) return buildPePcs(rows);
  const operationStatus = numberOf(rows, "PCS Operation Status");
  const stateMap = { 0: "stop", 1: "stby", 2: "chg", 3: "dis", 4: "stby", 5: "off", 6: "fault" };
  return {
    operationStatus,
    state: operationStatus !== undefined ? stateMap[operationStatus] : undefined,
    stateText:
      operationStatus !== undefined ? PCS_STATE_TEXT[operationStatus] : undefined,
    gridActivePower: numberOf(rows, "Grid Active Power"),
    pMW:
      numberOf(rows, "Grid Active Power") !== undefined
        ? numberOf(rows, "Grid Active Power") / 1000
        : undefined,
    reactivePower: numberOf(rows, "Reactive Power"),
    dcVoltage: numberOf(rows, "Battery Voltage"),
    dcCurrent: numberOf(rows, "DC Current"),
    vac: numberOf(rows, "Grid Voltage AB"),
    q: numberOf(rows, "Grid Reactive Power"),
    // Wattox MPCS V1.0: A60–A65 IGBT (0x2F54–56, 0x2F80–82), A66–A67 reaktör,
    // A69 iç hacim (0x2027), A71 ortam (0x2F57), A74/A75 izolasyon (0x2F6A/87).
    igbt: [
      numberOf(rows, "IGBT Temp A1"),
      numberOf(rows, "IGBT Temp B1"),
      numberOf(rows, "IGBT Temp C1"),
      numberOf(rows, "IGBT Temp A2"),
    ],
    igbtC: igbtMax(rows),
    igbtTemp: igbtMax(rows),
    igbtB2: numberOf(rows, "IGBT Temp B2"),
    igbtC2: numberOf(rows, "IGBT Temp C2"),
    reactorT: numberOf(rows, "Reactor Temperature 1"),
    reactorTemp: numberOf(rows, "Reactor Temperature 1"),
    reactorT2: numberOf(rows, "Reactor Temperature 2"),
    cavityT: numberOf(rows, "Internal Cavity Temperature"),
    ambientC: numberOf(rows, "Ambient Temperature"),
    insulK: numberOf(rows, "Grounding Insulation Impedance 1"),
    humidity: numberOf(rows, "Ambient Humidity"),
    // Günlük enerji sayaçları (PCS sayfası "TODAY" alanı).
    eDis: numberOf(rows, "Daily Discharge Amount"),
    eChg: numberOf(rows, "Daily Charge Amount"),
    // A53: 1 = Open (Rev AF) — contactOf 1'i "closed" sayar; PCS'te ters.
    acBreaker: valueOf(rows, "AC Circuit Breaker Status") === 1 ? "open" : valueOf(rows, "AC Circuit Breaker Status") === 0 ? "closed" : undefined,
    estop: numberOf(rows, "Emergency Stop Button Status"),
    limited: false,
  };
}

/** Panonun gerilimli sayıldığı alt sınır (V, faz arası; nominal 400 V). */
const AUX_LIVE_V = 50;

/**
 * Sorgu — istasyon AUX panosu (H02 AUX trafosunun 400 V tarafındaki PM5340).
 * `live`: true = gerilim var, false = pano gerilimsiz, undefined = ölçüm yok.
 */
export function buildStationAux(rows) {
  const v = numberOf(rows, "Voltage L-L Avg");
  return {
    live: v !== undefined ? v > AUX_LIVE_V : undefined,
    kW: numberOf(rows, "Active Power Total"),
    kvar: numberOf(rows, "Reactive Power Total"),
    kva: numberOf(rows, "Apparent Power Total"),
    pf: numberOf(rows, "Power Factor Total"),
    v,
    hz: numberOf(rows, "Frequency"),
    iA: numberOf(rows, "Current Avg"),
    eKWh: numberOf(rows, "Active Energy Delivered"),
    peakKW: numberOf(rows, "Peak Demand Power"),
  };
}

/** Sorgu — HVAC ünitesi (durum + sıcaklıklar). */
export function buildHvac(rows) {
  if (!rows?.length) return null;
  return {
    status: numberOf(rows, "Equipment Status"),
    supplyT: numberOf(rows, "Supply Temp"),
    returnT: numberOf(rows, "Current Temp"),
    outsideT: numberOf(rows, "Outside Temp"),
    condenserT: numberOf(rows, "Condenser Temp"),
    evaporatorT: numberOf(rows, "Evaporator Temp"),
    compressor: numberOf(rows, "Compressor Status"),
    heater: numberOf(rows, "Electric Heating On"),
    rh: numberOf(rows, "Return Humidity"),
    on: valueOf(rows, "Remote On/Off") === 1 || numberOf(rows, "Equipment Status") === 2,
    forced: valueOf(rows, "Forced Standby") === 1,
    comp: (numberOf(rows, "Compressor Status") ?? 0) > 0,
    pct: (numberOf(rows, "Compressor Status") ?? 0) > 0 ? 1 : 0,
    inFan: valueOf(rows, "Indoor Fan Status") === 1,
    inRpm: numberOf(rows, "Internal Fan Speed"),
    outFan: valueOf(rows, "Outdoor Fan Status") === 1,
    outRpm: numberOf(rows, "External Fan Speed"),
    acV: numberOf(rows, "AC Input Voltage"),
    condT: numberOf(rows, "Condenser Temp"),
    evapT: numberOf(rows, "Evaporator Temp"),
    runH: numberOf(rows, "Equipment Runtime"),
    compH: numberOf(rows, "Compressor Runtime"),
    compStarts: numberOf(rows, "Compressor Action Count"),
    alarms: (rows ?? [])
      .filter((r) => /(Alarm|Failure|Fault)$/.test(r?.name ?? "") && r.value === 1)
      .map((r) => r.name),
  };
}

/** Sorgu — FSS paneli (yangın söndürme) — canlı telemetriden. */
export function buildFss(rows) {
  if (!rows?.length) return null;
  const one = (name) => valueOf(rows, name) === 1;
  const released = one("Released");
  const first = one("First Stage");
  const second = one("Second Stage");
  const zoneState = (i) => {
    const v = numberOf(rows, `Zone ${i} State`);
    return v === 1 ? "fire" : v === 2 ? "fault" : v === 0 ? "normal" : "unknown";
  };
  const detector = (i) => ({
    id: i,
    lel: numberOf(rows, `Detector ${i} H2`),
    voc: numberOf(rows, `Detector ${i} VOC`),
    rh: numberOf(rows, `Detector ${i} RH`),
    t: numberOf(rows, `Detector ${i} Temp`),
    alarm: false,
    fault: false,
  });
  return {
    released,
    firstStage: first,
    secondStage: second,
    imminent: !released && (first || second),
    countdown: numberOf(rows, "Countdown"),
    status: released ? "fire" : first || second ? "alarm" : "normal",
    mode: numberOf(rows, "Mode") === 1 ? "auto" : "manual",
    power: "—",
    extract: one("Extract Fan"),
    vent: one("Ventilation"),
    buzzer: one("Buzzer"),
    vents: one("Vents Open") ? "Open" : "Closed",
    zones: [1, 2, 3].map((i) => ({ id: i, name: `Zone ${i}`, state: zoneState(i) })),
    det: [detector(1), detector(2)],
    dis: {
      dE: one("Disable dE"),
      dt: one("Disable dt"),
      dc: one("Disable dc"),
      dP: one("Disable dP"),
      dA: one("Disable dA"),
      db: one("Disable db"),
    },
  };
}

/** Sorgu — MV istasyonu (kesici/toprak/kV/Hz). */
export function buildMvStation(rows) {
  if (!rows?.length) return null;
  return {
    H01: contactOf(rows, "H01 Breaker"),
    H02: contactOf(rows, "H02 Breaker"),
    H04: contactOf(rows, "H04 Breaker"),
    H05: contactOf(rows, "H05 Breaker"),
    es: {
      H01: contactOf(rows, "H01 Earth"),
      H04: contactOf(rows, "H04 Earth"),
      H05: contactOf(rows, "H05 Earth"),
    },
    busKv: numberOf(rows, "Bus Voltage"),
    hz: numberOf(rows, "Frequency"),
  };
}

/**
 * Sorgu — alarm satırlarını UI arıza şekline çevirir.
 * `state`: aktif → "active"; kapanmış → "resolved".
 */
/** Sorgu — PCS kimliğinden ünite numarası (2 PCS/ünite); diğerleri undefined. */
function unitFromDevice(deviceId) {
  const id = String(deviceId ?? "");
  // Konteyner cihaz kimliği: container-<n>:<cihaz> → BESS#n
  const container = /^container-(\d+):/.exec(id);
  if (container) return Number(container[1]);
  const m = /^PCS-(\d+)$/.exec(id);
  return m ? Math.floor((Number(m[1]) - 1) / 2) + 1 : undefined;
}

/**
 * Sorgu — TamperLogger `log_events` satırlarından arıza zaman çizelgesi.
 * Log `details` alanı `[kategori/olay] {json}` biçimindedir; context'teki
 * `deviceId` eşleşen olaylar ilgili arızaya eklenir. Saf fonksiyon.
 */
export function attachFaultHistory(faults, logs) {
  const EVENT = {
    device_alarm: "raised",
    device_alarm_cleared: "resolved",
    alarm_acknowledged: "ack",
    alarm_ack: "ack",
    alarm_resolved: "resolved",
    auto_rule_fired: "auto",
    command_rejected: "info",
  };
  const parsed = (logs ?? []).map((log) => {
    const text = String(log?.details ?? "");
    const m = /\]\s*(\{.*\})\s*$/.exec(text);
    let context = {};
    if (m) {
      try {
        context = JSON.parse(m[1]);
      } catch {
        context = {};
      }
    }
    return { log, context, code: (/\[([^/]+)\/([^\]]+)\]/.exec(text) ?? [])[2] };
  });
  return (faults ?? []).map((fault) => {
    const events = [];
    if (fault.startedAt) {
      events.push({
        ev: "raised",
        t: Math.floor(Date.parse(fault.startedAt) / 1000),
        txt: fault.detail ?? fault.title,
        by: "system",
      });
    }
    if (fault.ack) events.push({ ev: "ack", t: fault.ack.t, txt: "Acknowledged", by: fault.ack.by ?? "—" });
    if (fault.resolved && fault.resolvedAt) {
      events.push({
        ev: "resolved",
        t: Math.floor(Date.parse(fault.resolvedAt) / 1000),
        txt: "Resolved",
        by: "—",
      });
    }
    for (const { log, context, code } of parsed) {
      if (context?.deviceId !== fault.deviceId) continue;
      const ev = EVENT[code];
      if (!ev) continue;
      const ts = Date.parse(log.timestamp);
      if (Number.isNaN(ts)) continue;
      events.push({
        ev,
        t: Math.floor(ts / 1000),
        txt: log.message ?? code,
        by: context.username ?? context.user ?? "system",
      });
    }
    const seen = new Set();
    const history = events
      .filter((e) => Number.isFinite(e.t))
      .sort((a, b) => a.t - b.t)
      .filter((e) => {
        const key = `${e.ev}:${e.t}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    return { ...fault, history };
  });
}

export function alarmsToFaults(alarms) {
  return (alarms ?? []).map((alarm) => ({
    id: `${alarm.deviceId}:${alarm.alarmName}`,
    deviceId: alarm.deviceId,
    title: alarm.description ?? alarm.alarmName,
    kind: "alarm",
    sev: alarm.severity === "error" ? "alarm" : alarm.severity === "warning" ? "warn" : "info",
    state: alarm.active ? "active" : "resolved",
    acked: typeof alarm.ackedAt === "string",
    ackedBy: alarm.ackedBy,
    resolved: alarm.resolved === true,
    resolvedAt: alarm.endedAt,
    startedAt: alarm.startedAt,
    endedAt: alarm.endedAt,
    // Görünümlerin beklediği ek alanlar.
    unit: unitFromDevice(alarm.deviceId),
    source: alarm.deviceId,
    detail: alarm.description ?? alarm.alarmName,
    t: alarm.startedAt ? Math.floor(Date.parse(alarm.startedAt) / 1000) : Math.floor(Date.now() / 1000),
    ack: typeof alarm.ackedAt === "string" ? { by: alarm.ackedBy, t: Math.floor(Date.parse(alarm.ackedAt) / 1000) } : null,
    isolation: [],
    history: [],
  }));
}

/**
 * Sorgu — alarmları istasyona göre ayıklar: yalnız o istasyonun PCS/MV cihazları
 * ve konteyner önekli (`container-<n>:`) cihazları. Hiçbir istasyona ait olmayan
 * (saha-geneli) alarmlar yalnız `includeUnmatched` verilen istasyonda kalır.
 *
 * `allStationDeviceIds`: tüm istasyonların PCS + MV cihaz kimlikleri (unmatched
 * tespiti için). Böylece aynı alarm iki istasyona birden sayılmaz (rozet şişmez).
 */
export function alarmsForStation(
  alarms,
  station,
  { allStationDeviceIds, includeUnmatched = false } = {},
) {
  const units = new Set(station?.units ?? []);
  const pcs = new Set(station?.pcs ?? []);
  return (alarms ?? []).filter((alarm) => {
    const deviceId = alarm?.deviceId;
    if (typeof deviceId !== "string") return false;
    if (pcs.has(deviceId)) return true;
    if (station?.mvDeviceId !== undefined && deviceId === station.mvDeviceId) return true;
    if (station?.auxDeviceId !== undefined && deviceId === station.auxDeviceId) return true;
    const container = /^container-(\d+):/.exec(deviceId);
    if (container) return units.has(Number(container[1]));
    return includeUnmatched && !(allStationDeviceIds?.has?.(deviceId) ?? false);
  });
}

/**
 * Sorgu — tek istasyonun UI state parçası (canlı mod için; saf).
 * Eşleme kuralları (onaylı saha kompozisyonu):
 *  - ünite n → konteyner `<n>`; bank A = `<n>:BSC-1`, bank B = `<n>:BSC-2`
 *  - PCS: istasyonun pcs listesi ünitelere SIRAYLA eşit bölünür
 *  - HVAC: `<n>:HVAC-1..8` (conteyner başına 8)
 *  - fider: üniteyi içeren fider (A/B)
 */
export function buildLiveStationState({ station, derived, alarms, rowsOf } = {}) {
  if (!station?.units?.length) return { units: [], faults: alarmsToFaults(alarms), derived };
  const faults = alarmsToFaults(alarms);
  const activeFaults = faults.filter((f) => f.state === "active");
  const pcsPerUnit = Math.max(1, Math.ceil((station.pcs?.length ?? 0) / station.units.length));
  const mvRows = station.mvDeviceId ? rowsOf(station.mvDeviceId) : [];
  const mv = buildMvStation(mvRows);
  const aux = buildStationAux(station.auxDeviceId ? rowsOf(station.auxDeviceId) : []);
  const units = station.units.map((n, index) => {
    const feeder =
      station.feeders?.A?.units?.includes(n) ? "A" : station.feeders?.B?.units?.includes(n) ? "B" : undefined;
    const hvac = Array.from({ length: 8 }, (_, i) => {
      const unit = buildHvac(rowsOf(`container-${n}:HVAC-${i + 1}`));
      return unit ? { ...unit, id: i + 1 } : null;
    }).filter(Boolean);
    const banks = [1, 2].map((bus) => {
      const bank = buildBank(rowsOf(`container-${n}:BSC-${bus}`), bus === 1 ? "A" : "B");
      if (!bank) return null;
      const cb = rowsOf(`container-${n}:CB-${bus}`);
      const dcState = contactOf(cb, "Is Closed");
      // IMD/termal bölümler ünite seviyesinde (her bank için aynı analizör).
      return { ...bank, id: bus === 1 ? "A" : "B", dcb: dcState };
    });
    const imdRows = rowsOf(`container-${n}:IMD-1`);
    const imdOhm = numberOf(imdRows, "Insulation Resistance");
    const pcs = (station.pcs ?? [])
      .slice(index * pcsPerUnit, index * pcsPerUnit + pcsPerUnit)
      .map((id, i) => {
        const pcsUnit = buildPcs(rowsOf(id));
        return pcsUnit ? { ...pcsUnit, id: i === 0 ? "A" : "B" } : null;
      })
      .filter(Boolean);
    // Termal bölümler: 2 × MC90 → 4 raf; sıcaklıklar HVAC dönüş havasından.
    const roomA = hvac.slice(0, 4).map((h) => h.returnT).filter(Number.isFinite);
    const roomB = hvac.slice(4).map((h) => h.returnT).filter(Number.isFinite);
    const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
    const sec = [{ air: avg(roomA) }, { air: avg(roomB) }];
    for (const bank of banks) {
      if (!bank) continue;
      bank.imdK = imdOhm !== undefined ? imdOhm / 1000 : undefined;
      bank.sec = sec;
      bank.online = bank.online ?? 0;
    }
    // Ünite RMU zinciri: H01 = grup MV kesici (fider A→H04, B→H05),
    // H02 = PCS AC şalteri, H03 = DC şalter (bank A). Toprak: fider ES.
    const feederBreaker = mv ? (feeder === "A" ? mv.H04 : mv.H05) : undefined;
    const rmu = {
      H01: feederBreaker,
      // RMU H02 = MV ayırıcı (demo-mv-station "H02 Breaker" + H02_open/H02_close
      // komutları). PCS AC şalteri için PE haritasında uzak komut yok; H02
      // pozisyonu MV telemetrisinden gelir (tek istasyon modeli: 4 ünite aynı
      // H02'yi gösterir — saha modeli sınırı).
      H02: mv?.H02,
      H03: banks[0]?.dcb,
      es: mv && feeder ? (feeder === "A" ? mv.es?.H04 : mv.es?.H05) === "closed" : false,
    };
    const feederDef = feeder ? station.feeders?.[feeder] : undefined;
    const row = feederDef?.units ? feederDef.units.indexOf(n) : undefined;
    const comps = hvac.filter((h) => h.comp);
    const heats = hvac.filter((h) => h.heater);
    const rooms = hvac.map((h) => h.returnT).filter(Number.isFinite);
    const ctrl = {
      comp: comps.length > 0,
      heat: heats.length > 0,
      pct: hvac.length ? comps.length / hvac.length : 0,
      room: rooms.length ? Math.max(...rooms) : undefined,
      roomMin: rooms.length ? Math.min(...rooms) : undefined,
    };
    const unitFaults = activeFaults.filter((f) => f.unit === n);
    const banksOk = banks.filter(Boolean);
    const blockers = unitFaults.map((f) => f.title);
    if (banksOk.some((b) => b.bscStateText === "Manual")) blockers.push("maintenance mode (BSC Manual)");
    if (banksOk.some((b) => b.bscState === 6)) blockers.push("BSC emergency");
    const limits = SITE_TOPOLOGY.limits;
    const tHot = Math.max(...banksOk.map((b) => b.tmax ?? -Infinity), -Infinity);
    const tCold = Math.min(...banksOk.map((b) => b.tmin ?? Infinity), Infinity);
    const thermalOk =
      banksOk.length > 0 &&
      Number.isFinite(tHot) &&
      Number.isFinite(tCold) &&
      tHot <= limits.tempMax &&
      tCold >= limits.tempMin;
    const pmRows = rowsOf(`container-${n}:PM5340-1`);
    return {
      n,
      ...(feeder !== undefined ? { feeder } : {}),
      ...(row !== undefined && row >= 0 ? { row } : {}),
      ...(feederDef?.side !== undefined ? { side: feederDef.side } : {}),
      banks: banks.filter(Boolean),
      pcs,
      hvac,
      rmu,
      status: unitFaults.length
        ? { text: unitFaults[0].title, sev: "alarm" }
        : { text: "In service", sev: null },
      blockers,
      thermalOk,
      mode: "normal",
      trLive: true,
      cal: {},
      th: [],
      blockers: [],
      fss: buildFss(rowsOf(`container-${n}:FSS-1`)) ?? {
        released: false,
        imminent: false,
        countdown: 0,
        status: "normal",
        mode: "auto",
      },
      ctrl,
      auxKW: {
        total: numberOf(pmRows, "Active Power Total"),
        kvar: numberOf(pmRows, "Reactive Power Total"),
        v: numberOf(pmRows, "Voltage L-L Avg"),
        iA: numberOf(pmRows, "Current Avg"),
      },
      auxKWh: numberOf(pmRows, "Active Energy Delivered"),
    };
  });
  const unitP = (u) =>
    u.pcs.reduce((x, p) => x + (typeof p.pMW === "number" ? p.pMW : 0), 0);
  const feederMW = {
    A: units.filter((u) => u.feeder === "A").reduce((x, u) => x + unitP(u), 0),
    B: units.filter((u) => u.feeder === "B").reduce((x, u) => x + unitP(u), 0),
  };
  const totalP = feederMW.A + feederMW.B;
  const poiMW = typeof derived?.poiMW === "number" ? derived.poiMW : totalP;
  const kv = mv?.busKv ?? 34.5;
  const mvAmps = (mw) => (Math.abs(mw) * 1000) / (Math.sqrt(3) * kv);
  const amps = mvAmps(poiMW);
  const feederAux = units.map((u) => u.auxKW.total);
  const iA = {
    H01: amps,
    // H02 OG tarafıdır: AUX trafosunun görünür gücü 34,5 kV'a indirgenir.
    H02: aux.kva !== undefined ? aux.kva / (Math.sqrt(3) * kv) : undefined,
    H03: amps,
    H04: mvAmps(feederMW.A),
    H05: mvAmps(feederMW.B),
  };
  const amb = units
    .map((u) => u.pcs.find((p) => typeof p.ambientC === "number")?.ambientC)
    .find((v) => typeof v === "number");
  return {
    units,
    faults,
    derived,
    amb,
    poiMW,
    feederMW,
    station: mv
      ? { ...mv, kV: mv.busKv, hz: mv.hz, iA }
      : { H01: undefined, H02: undefined, H04: undefined, H05: undefined, es: {}, iA },
    meter: { pMW: totalP, iA: [amps, amps, amps], vkV: [kv, kv, kv] },
    aux: {
      ...aux,
      // İstasyon yardımcıları ayrı ölçülmez: pano toplamı − konteyner fiderleri.
      stationKW:
        aux.live === true && feederAux.every((v) => v !== undefined)
          ? Math.max(0, aux.kW - feederAux.reduce((x, v) => x + v, 0))
          : undefined,
    },
  };
}

