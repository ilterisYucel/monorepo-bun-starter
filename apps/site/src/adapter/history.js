// History adapter — TimescaleDB sorgu yüzeyi (SPEC K8).
// Site-tier cihazlar (PCS/MV) doğrudan unified telemetri uçlarından;
// container-tier cihazlar (BSC/HVAC/AUX) hub üzerinden field uçlarından okunur.
import { request } from "./api.js";
import { resolveFieldId } from "./field.js";

/** Sorgu — zaman damgasını adım sınırına indirger (bucket hizalama). */
export function bucketTs(timestamp, stepSeconds) {
  const ms = Date.parse(timestamp);
  if (Number.isNaN(ms)) return null;
  return Math.floor(ms / 1000 / stepSeconds) * stepSeconds;
}

/**
 * Sorgu — tek seri geçmişi. `lineage` = `src/tsdb-lineage.js#lineage()` çıktısı:
 * `{ dev: { id, tier, db }, name }`. Hata yutulmaz; çağıran yakalar.
 */
export async function fetchSeries({ lineage, from, to, points }) {
  if (!lineage?.dev || !lineage.name) return [];
  if (lineage.dev.tier === "site") {
    const q = new URLSearchParams({
      deviceIds: lineage.dev.id,
      from,
      to,
      points: String(points),
      names: lineage.name,
    });
    const data = await request(`/api/unified/telemetry/history?${q}`);
    return ownRows(data?.telemetries, lineage.dev.id);
  }
  const fieldId = await resolveFieldId();
  if (!fieldId) return [];
  const q = new URLSearchParams({ from, to, points: String(points), containerIds: lineage.dev.db });
  q.set("names", lineage.name);
  const data = await request(
    `/api/fields/${encodeURIComponent(fieldId)}/telemetry/history?${q}`,
  );
  return ownRows(data?.[lineage.dev.db], lineage.dev.id);
}

/**
 * Sorgu — yalnız istenen cihazın satırları. Konteyner ucu isme göre döner; aynı isim
 * birden çok cihazda vardır (BSC-1/BSC-2, HVAC-1…8) ve karışırsa eğri yanlış olur.
 */
export function ownRows(rows, deviceId) {
  return (rows ?? []).filter((row) => row.deviceId === undefined || row.deviceId === deviceId);
}


/**
 * Sorgu — saha trend örnekleri (Site layout + Plant overview grafikleri).
 * Tek kaynak: konteyner downsampled telemetrisi (BSC SOC/sıcaklık/limitler +
 * PM5340 "Active Power Total" = konteyner fideri/POI ölçümü). Ağır PCS
 * sorguları YOK — site DB yükü düşük tutulur.
 * Veri yoksa boş dizi (sentetik üretilmez — K3).
 */
export async function fetchPlantSamples({ fieldId, containerIds, from, to, points = 240 }) {
  if (!fieldId || !containerIds?.length) return [];
  const names = [
    "BSC SOC",
    "Max Pack Temp",
    "Min Pack Temp",
    "Charge Power Limit",
    "Discharge Power Limit",
    "Active Power Total",
    "Frequency",
  ];
  const q = new URLSearchParams({
    from,
    to,
    points: String(points),
    containerIds: containerIds.join(","),
    names: names.join(","),
  });
  const containers = await request(
    `/api/fields/${encodeURIComponent(fieldId)}/telemetry/history?${q}`,
  ).catch(() => ({}));
  return aggregatePlantSamples(containers);
}

/** Sorgu — istasyon AUX analizörlerinin satırları (site veritabanı). */
async function fetchAuxRows({ deviceIds, name, from, to, points }) {
  if (!deviceIds?.length) return [];
  const q = new URLSearchParams({ deviceIds: deviceIds.join(","), from, to, points: String(points), names: name });
  const data = await request(`/api/unified/telemetry/history?${q}`).catch(() => null);
  return (data?.telemetries ?? []).filter((row) => deviceIds.includes(row.deviceId) && row.name === name);
}

/** Sorgu — AUX yük eğrisi: dakika → Σ istasyon AUX gücü (kW). */
export async function fetchAuxSamples({ deviceIds, from, to, points = 240 }) {
  return auxSamplesFromRows(await fetchAuxRows({ deviceIds, name: "Active Power Total", from, to, points }));
}

/** Sorgu — çiğ AUX satırları → [{ t, aux }] (cihaz başına kovadaki son değer; cihazlar toplanır). */
export function auxSamplesFromRows(rows) {
  const buckets = new Map();
  for (const row of rows ?? []) {
    const t = bucketTs(row.timestamp, 60);
    const value = Number(row.value);
    if (t == null || !Number.isFinite(value)) continue;
    if (!buckets.has(t)) buckets.set(t, new Map());
    buckets.get(t).set(row.deviceId, value);
  }
  return [...buckets].sort(([a], [b]) => a - b).map(([t, byDevice]) => ({ t, aux: [...byDevice.values()].reduce((x, v) => x + v, 0) }));
}

/** Sorgu — iki örnek listesini zaman kovasına göre birleştirir. */
export function mergeSamples(a, b) {
  const byT = new Map(a.map((x) => [x.t, x]));
  for (const x of b) byT.set(x.t, { ...byT.get(x.t), ...x });
  return [...byT.values()].sort((x, y) => x.t - y.t);
}

/**
 * Sorgu — kuyruk (tail) örneklerini mevcut geçmişe işler: aynı kova ezilir,
 * yeni kovalar eklenir, sonuç zaman sıralıdır. Tam pencereyi tazelemeden
 * grafiğin sağ ucunu güncel tutmak için kullanılır.
 */
export function mergeTail(base, tail) {
  return mergeSamples(base ?? [], tail ?? []);
}

/** Sorgu — gün başından beri AUX tüketimi (MWh; analizörün enerji sayacından). */
export async function fetchAuxEnergyToday({ deviceIds, from, to }) {
  return auxEnergyFromRows(await fetchAuxRows({ deviceIds, name: "Active Energy Delivered", from, to, points: 288 }));
}

/** Sorgu — sayaç artışlarının toplamı (MWh). Sayaç sıfırlanırsa o düşüş sayılmaz, sonrası sayılmaya devam eder. */
export function auxEnergyFromRows(rows) {
  const byDevice = new Map();
  for (const row of rows ?? []) {
    const t = Date.parse(row.timestamp);
    const value = Number(row.value);
    if (Number.isNaN(t) || !Number.isFinite(value)) continue;
    if (!byDevice.has(row.deviceId)) byDevice.set(row.deviceId, []);
    byDevice.get(row.deviceId).push({ t, value });
  }
  if (!byDevice.size) return undefined;
  let kwh = 0;
  for (const list of byDevice.values()) {
    list.sort((a, b) => a.t - b.t);
    for (let i = 1; i < list.length; i += 1) kwh += Math.max(0, list[i].value - list[i - 1].value);
  }
  return kwh / 1000;
}

/** Sorgu — çiğ satırları 1 m kovalara indirger (saf; test edilebilir). */
export function aggregatePlantSamples(containers) {
  const buckets = new Map();
  const at = (t) => {
    let b = buckets.get(t);
    if (!b) {
      b = { t, socs: [], hzs: [], tmax: undefined, tmin: undefined, p: 0, limDis: 0, limChg: 0 };
      buckets.set(t, b);
    }
    return b;
  };
  for (const rows of Object.values(containers ?? {})) {
    for (const row of rows ?? []) {
      const t = bucketTs(row.timestamp, 60);
      const value = Number(row.value);
      if (t == null || !Number.isFinite(value)) continue;
      const b = at(t);
      if (row.name === "BSC SOC") b.socs.push(value);
      else if (row.name === "Max Pack Temp") b.tmax = b.tmax === undefined ? value : Math.max(b.tmax, value);
      else if (row.name === "Min Pack Temp") b.tmin = b.tmin === undefined ? value : Math.min(b.tmin, value);
      else if (row.name === "Discharge Power Limit") b.limDis += value / 1000;
      else if (row.name === "Charge Power Limit") b.limChg += value / 1000;
      else if (row.name === "Active Power Total") b.p += value / 1000;
      else if (row.name === "Frequency") b.hzs.push(value);
    }
  }
  return [...buckets.values()]
    .sort((a, b) => a.t - b.t)
    .map((b) => ({
      t: b.t,
      socMin: b.socs.length ? Math.min(...b.socs) : undefined,
      socMax: b.socs.length ? Math.max(...b.socs) : undefined,
      socAvg: b.socs.length ? b.socs.reduce((x, y) => x + y, 0) / b.socs.length : undefined,
      tmax: b.tmax,
      tmin: b.tmin,
      // POI ve BESS aynı ölçüm noktası (konteyner fideri); etiketler ayrı çizilir.
      p: b.p,
      poi: b.p,
      bess: b.p,
      hz: b.hzs.length ? b.hzs.reduce((x, y) => x + y, 0) / b.hzs.length : undefined,
      limDis: b.limDis || undefined,
      limChg: -b.limChg || undefined,
    }));
}

/**
 * Sorgu — gün başından bu yana enerji (PM5340 kümülatif sayaç deltası).
 * `exp` = Active Energy Delivered, `imp` = Active Energy Received (kWh→MWh).
 * Sayaç sıfırlanırsa negatif delta 0'a kırpılır.
 */
export async function fetchEnergyToday({ fieldId, containerIds, from, to }) {
  if (!fieldId || !containerIds?.length) return { exp: undefined, imp: undefined };
  const q = new URLSearchParams({
    from,
    to,
    points: "40",
    containerIds: containerIds.join(","),
    names: "Active Energy Delivered,Active Energy Received",
  });
  const containers = await request(
    `/api/fields/${encodeURIComponent(fieldId)}/telemetry/history?${q}`,
  ).catch(() => ({}));
  return energyTodayFromContainers(containers);
}

/** Sorgu — sayaç satırlarından günlük delta (saf; test edilebilir). */
export function energyTodayFromContainers(containers) {
  let exp = 0;
  let imp = 0;
  let seen = false;
  for (const rows of Object.values(containers ?? {})) {
    for (const name of ["Active Energy Delivered", "Active Energy Received"]) {
      const values = (rows ?? [])
        .filter((r) => r.name === name)
        .map((r) => Number(r.value))
        .filter(Number.isFinite);
      if (!values.length) continue;
      seen = true;
      const delta = Math.max(0, values[values.length - 1] - values[0]) / 1000;
      if (name === "Active Energy Delivered") exp += delta;
      else imp += delta;
    }
  }
  return seen ? { exp, imp } : { exp: undefined, imp: undefined };
}

/**
 * Sorgu — PCS başına 4 saatlik geçmiş (Devices › PCS chart `p.h`).
 * Tek istekte tüm PCS'ler; kovalar 1 dk, değerler MW/Mvar/°C.
 */
export async function fetchPcsHistory({ pcsIds, from, to, points = 240 }) {
  if (!pcsIds?.length) return {};
  const q = new URLSearchParams({
    deviceIds: pcsIds.join(","),
    from,
    to,
    points: String(points),
    names: [
      "Grid Active Power",
      "Active Power Setpoint",
      "Grid Reactive Power",
      "IGBT Temp A1",
      "IGBT Temp B1",
      "IGBT Temp C1",
      "IGBT Temp A2",
      "Reactor Temperature 1",
      // PE PCSK 4390: IGBT yerine 4 güç modülünün en yüksek sıcaklığı.
      "Module 1 Max Temperature",
      "Module 2 Max Temperature",
      "Module 3 Max Temperature",
      "Module 4 Max Temperature",
    ].join(","),
  });
  const data = await request(`/api/unified/telemetry/history?${q}`).catch(() => null);
  return pcsHistoryFromRows(data?.telemetries ?? []);
}

/** Sorgu — çiğ PCS satırlarını cihaz → örnek listesine çevirir (saf). */
export function pcsHistoryFromRows(rows) {
  const byDevice = new Map();
  const bucket = (deviceId, t) => {
    let m = byDevice.get(deviceId);
    if (!m) byDevice.set(deviceId, (m = new Map()));
    let b = m.get(t);
    if (!b) m.set(t, (b = { t, p: undefined, sp: undefined, q: undefined, igbts: [], reactor: undefined }));
    return b;
  };
  for (const row of rows ?? []) {
    const deviceId = row?.deviceId;
    const t = bucketTs(row?.timestamp, 60);
    const value = Number(row?.value);
    if (typeof deviceId !== "string" || t == null || !Number.isFinite(value)) continue;
    const b = bucket(deviceId, t);
    switch (row.name) {
      case "Grid Active Power": b.p = value / 1000; break;
      case "Active Power Setpoint": b.sp = value / 1000; break;
      case "Grid Reactive Power": b.q = value / 1000; break;
      case "Reactor Temperature 1": b.reactor = value; break;
      default:
        if (/^(IGBT Temp [ABC][12]|Module [1-4] Max Temperature)$/.test(row.name)) b.igbts.push(value);
    }
  }
  const out = {};
  for (const [deviceId, m] of byDevice) {
    out[deviceId] = [...m.values()]
      .sort((a, b) => a.t - b.t)
      .map((b) => ({
        t: b.t,
        p: b.p,
        sp: b.sp,
        q: b.q,
        igbt: b.igbts.length ? Math.max(...b.igbts) : undefined,
        reactor: b.reactor,
      }));
  }
  return out;
}
