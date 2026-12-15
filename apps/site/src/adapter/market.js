// Market adapter — EPİAŞ serileri `external_series`'ten (SPEC K9).
// Veri tam değilse gerçek gün KULLANILMAZ (kısmi seri grafik bozar); çağıran
// sentetik demo setine düşer ve bunu `synthetic: true` ile bildirir.
import { request, getToken } from "./api.js";

const SERIES = ["ptf", "gip_wap", "smf"];
const REQUIRED_HOURS = 24;
const cache = new Map();
let primedAt = 0;

const dayKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Sorgu — gün nesnesi; OLAN VERİ GÖSTERİLİR (eksik saatler null).
 * PTF'de hiç nokta yoksa null (çağıran sentetik sete düşer). SMF/GİP yalnız
 * yayınlanmış saatlerde dolu olur; yayınlanmamış saatler boş kalır (asla 0).
 */
export function buildMarketDay(maps, maxPrice) {
  const ptf = maps?.ptf;
  if (!ptf || ptf.size === 0) return null;
  const gip = maps?.gip_wap;
  const smf = maps?.smf;
  const value = (map, h) =>
    map !== undefined && map.has(h) ? Math.min(maxPrice, map.get(h)) : null;
  const hours = [];
  for (let h = 0; h < REQUIRED_HOURS; h++) {
    hours.push({
      h,
      ptf: value(ptf, h),
      gip: value(gip, h),
      smf: value(smf, h),
      dir: null,
      ptfVolMWh: null,
      gipVolMWh: null,
    });
  }
  return {
    dayIndex: null,
    source: "EPİAŞ Şeffaflık Platformu (external_series)",
    synthetic: false,
    hours,
  };
}

/** Sorgu — önbellekteki gerçek gün (yoksa null). */
export function cachedMarketDay(date, maxPrice) {
  return buildMarketDay(cache.get(dayKey(date)), maxPrice);
}

/** Komut — son 36 saat / sonraki 36 saat EPİAŞ serilerini çeker (60 sn TTL). */
export async function primeMarket(now = new Date()) {
  if (Date.now() - primedAt < 60_000) return;
  if (!getToken()) return; // oturum yok — login sonrası tekrar çağrılır
  primedAt = Date.now();
  const from = new Date(now.getTime() - 36 * 3600e3).toISOString();
  const to = new Date(now.getTime() + 36 * 3600e3).toISOString();
  await Promise.allSettled(
    SERIES.map(async (series) => {
      const data = await request(
        `/api/unified/timeseries/external?source=epias&series=${series}&from=${from}&to=${to}&limit=2000`,
      );
      for (const point of data?.points ?? []) {
        const d = new Date(point.timestamp);
        const key = dayKey(d);
        const day = cache.get(key) ?? {};
        (day[series] ??= new Map()).set(d.getHours(), Number(point.value));
        cache.set(key, day);
      }
    }),
  );
}
