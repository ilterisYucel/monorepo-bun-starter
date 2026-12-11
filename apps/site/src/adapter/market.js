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

/** Sorgu — 24 saati tam olan seri setinden gün nesnesi; eksikse null. */
export function buildMarketDay(maps, maxPrice) {
  const ptf = maps?.ptf, gip = maps?.gip_wap, smf = maps?.smf;
  if (!ptf || !gip || !smf) return null;
  if (ptf.size < REQUIRED_HOURS || gip.size < REQUIRED_HOURS || smf.size < REQUIRED_HOURS) return null;
  const hours = [];
  for (let h = 0; h < REQUIRED_HOURS; h++) {
    hours.push({
      h,
      ptf: Math.min(maxPrice, ptf.get(h)),
      gip: Math.min(maxPrice, gip.get(h)),
      smf: Math.min(maxPrice, smf.get(h)),
      dir: null,
      ptfVolMWh: null,
      gipVolMWh: null,
    });
  }
  return { dayIndex: null, source: "EPİAŞ Şeffaflık Platformu (external_series)", synthetic: false, hours };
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
