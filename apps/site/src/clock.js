/**
 * Local wall-clock text of a time stamp. Live mode works with real epoch seconds, the demo simulation with seconds
 * since its day 0 (already local) – the two are told apart by size, so every screen and chart shows the same clock.
 */
const isEpoch = t => t > 1e9;

/** Query – seconds since local midnight. */
export function timeOfDay(t) {
  if (!isEpoch(t)) return ((t % 86400) + 86400) % 86400;
  const d = new Date(t * 1000);
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
}

/** Query – "HH:MM" in local time. */
export function hhmm(t) {
  const s = timeOfDay(t), p2 = v => String(v).padStart(2, '0');
  return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}`;
}
