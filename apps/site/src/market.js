/**
 * Turkish electricity market data (EPİAŞ Şeffaflık Platformu) – TL/MWh, hourly.
 *   GÖP (Gün Öncesi Piyasası, day-ahead)  → PTF  (Piyasa Takas Fiyatı, market clearing price)
 *   GİP (Gün İçi Piyasası, intraday)      → AOF  (Ağırlıklı Ortalama Fiyat, weighted average price)
 *   DGP (Dengeleme Güç Piyasası)          → SMF  (Sistem Marjinal Fiyatı) + "Sistem Yönü" (system direction):
 *                                            YAL = Yük Alma → energy deficit · YAT = Yük Atma → energy surplus · DENGEDE = balanced
 * Time logic (Europe/Istanbul – the console clock is Istanbul local time):
 *   PTF  day-ahead, published for the whole delivery day (D+1 published ~14:00 the day before)
 *   SMF / GİP AOF realized, published per delivery hour after the hour ends (SMF_PUBLISH_LAG_S) – later hours have no value yet
 *
 * Until the real API is connected this module returns a SYNTHETIC but plausible data set (October profile with solar dip at noon and an
 * evening peak capped at the maximum price limit). Replace `getMarketDay()` with the API call; the screen only needs the same shape:
 *   { date, source, synthetic, hours: [{ h, ptf, gip, smf, dir, gipVolMWh, ptfVolMWh }] }
 */
export const MARKET = {
  currency: 'TL/MWh',
  maxPrice: 4500,            // maximum price limit (azami uzlaştırma fiyat limiti) – 4,500 TL/MWh
  source: 'EPİAŞ Şeffaflık Platformu – API to be defined (synthetic data set)',
};

// average October weekday PTF profile, TL/MWh (hour 0…23)
const BASE = [3450, 3220, 3050, 2990, 2960, 3050, 3250, 3400, 3180, 2660, 2080, 1620, 1430, 1500, 1880, 2540, 3380, 4100, 4500, 4500, 4450, 4300, 3970, 3640];

/** Small deterministic PRNG so a given date always shows the same synthetic prices. */
function rng(seed) { let x = seed >>> 0 || 1; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 4294967296); }

/** EPİAŞ "Sistem Yönü" codes → screen text. */
export const SYS_DIR = {
  YAL: { code: 'YAL', tr: 'Yük Alma', en: 'Energy deficit' },
  YAT: { code: 'YAT', tr: 'Yük Atma', en: 'Energy surplus' },
  DENGEDE: { code: 'Balanced', tr: 'Dengede', en: 'Balanced' },
};
export const dirText = d => (d === 'DENGEDE' ? 'Balanced' : d ? `${d} · ${SYS_DIR[d]?.en ?? d}` : '—');
/** Realized SMF / GİP AOF of delivery hour h is assumed published 15 min after the hour ends (to be confirmed against the EPİAŞ API). */
export const SMF_PUBLISH_LAG_S = 15 * 60;
/** Sorgu — günün yerel saniyesi: LIVE'da epoch (s), demo'da sim saniyesi. */
export const localTod = t => {
  if (t > 1e9) { const d = new Date(t * 1000); return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds(); }
  return ((t % 86400) + 86400) % 86400;
};
/** Sorgu — teslim saati (0–23, yerel): LIVE epoch'ta yerel saate çevrilir. */
export const hourOf = t => (t > 1e9 ? new Date(t * 1000).getHours() : Math.floor((((t % 86400) + 86400) % 86400) / 3600));
/** Last delivery hour (0–23) of the day whose realized SMF is published at local time t (s); −1 = none yet. */
export const lastPublishedHour = t => Math.min(23, Math.floor((localTod(t) - SMF_PUBLISH_LAG_S) / 3600) - 1);
export const hourRange = h => `${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00`;
/** Synthetic "Sistem Yönü" per delivery hour – set explicitly, not derived from PTF vs SMF. Surplus around the solar noon, deficit in the evening peak. */
const MOCK_DIR = ['YAT', 'YAT', 'YAT', 'YAT', 'YAT', 'DENGEDE', 'YAL', 'YAL', 'YAL', 'DENGEDE', 'YAT', 'YAT', 'YAT', 'YAT', 'YAT', 'YAT', 'YAL', 'YAL', 'YAL', 'YAL', 'YAL', 'YAL', 'DENGEDE', 'YAT'];

import { primeMarket, cachedMarketDay } from './adapter/market.js';

export function getMarketDay(dayIndex = 0) {
  // LIVE modda çağıranlar epoch-gün sayısı geçer (floor(t/86400)); demo modda
  // 0,1,2… ofset. Epoch-gün ise bugüne göre ofsete çevir (cache anahtarı yerel
  // gün olduğu için yanlış ofset sentetik sete düşürüyordu).
  const now = new Date();
  const epochDay = Math.floor(now.getTime() / 86400000);
  const offset = dayIndex > 10000 ? dayIndex - epochDay : dayIndex;
  const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + offset);
  // Gerçek EPİAŞ serisi varsa (PTF dolu) onu kullan; yoksa demo seti.
  const real = typeof window !== 'undefined' ? cachedMarketDay(d, MARKET.maxPrice) : null;
  if (real) return real;
  const r = rng(20261007 + dayIndex * 7919);
  const level = 0.94 + r() * 0.12;               // day-to-day level
  const hours = BASE.map((b, h) => {
    const ptf = Math.min(MARKET.maxPrice, Math.round(b * level * (0.96 + r() * 0.08) / 5) * 5);
    const gip = Math.min(MARKET.maxPrice, Math.round(ptf * (0.95 + r() * 0.1)));
    r(); const dir = MOCK_DIR[h];   // EPİAŞ Sistem Yönü (explicit in the mock); the price follows the direction: deficit → SMF above PTF, surplus → below
    const smf = dir === 'YAL' ? Math.min(MARKET.maxPrice, Math.round(ptf * (1.03 + r() * 0.18))) : dir === 'YAT' ? Math.round(ptf * (0.62 + r() * 0.3)) : ptf;
    return { h, ptf, gip, smf, dir, ptfVolMWh: Math.round(28000 + 9000 * Math.sin(Math.PI * (h - 4) / 20) + r() * 2000), gipVolMWh: Math.round(1200 + r() * 1800) };
  });
  return { dayIndex: offset, source: MARKET.source, synthetic: true, hours };
}

/**
 * Simple arbitrage plan for the plant: charge in the `n` cheapest hours, discharge in the `n` most expensive later hours.
 * energyMWh = usable energy per cycle, eta = round-trip efficiency.
 */
export function arbitragePlan(day, { n = 2, energyMWh = 28.9, powerMW = 30, eta = 0.87 } = {}) {
  const hrs = day.hours.filter(x => x.ptf != null);
  if (hrs.length < 2) return { cheap: [], dear: [], buy: 0, sell: 0, energyMWh: 0, revenueTL: 0, spread: 0 };
  const cheap = hrs.slice().sort((a, b) => a.ptf - b.ptf).slice(0, n).map(x => x.h).sort((a, b) => a - b);
  const lastCheap = Math.max(...cheap);
  const dear = hrs.filter(x => x.h > lastCheap).sort((a, b) => b.ptf - a.ptf).slice(0, n).map(x => x.h).sort((a, b) => a - b);
  const e = Math.min(energyMWh, powerMW * n);
  const buy = cheap.reduce((a, h) => a + day.hours[h].ptf, 0) / cheap.length, sell = dear.length ? dear.reduce((a, h) => a + day.hours[h].ptf, 0) / dear.length : 0;
  return { cheap, dear, buy, sell, energyMWh: e, revenueTL: dear.length ? e * eta * sell - e * buy : 0, spread: sell - buy };
}
