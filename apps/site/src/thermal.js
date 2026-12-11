/**
 * Rack thermal spread from the LGES JF1 cycle test (260317_JF1 Cycle Test Result v1.0, 1CP charge/discharge @ 25 °C).
 * 18 thermocouples per pack: 6 levels (TC1–3 bottom … TC16–18 top) × 3 positions.
 * Measured average temperatures over the cycle are used as the shape of the spread inside a rack:
 * the middle levels (TC7–TC12) run hottest, the top level coolest. Max deviation 3.52 °C (avg), 5.65 °C (peak) at 1CP without HVAC.
 */
export const JF1_TC_AVG = [28.71, 28.32, 27.51, 29.69, 29.63, 29.11, 30.25, 30.50, 30.19, 29.92, 30.16, 29.91, 28.94, 29.13, 28.73, 27.06, 27.13, 26.98];
export const JF1_TC_MAX = [44.80, 44.95, 42.55, 46.35, 47.05, 45.65, 46.65, 47.60, 46.75, 46.35, 47.35, 46.40, 45.00, 45.90, 44.55, 41.95, 43.45, 42.95];
export const JF1_TEST = { chargeMin: 62.11, dischargeMin: 57.04, powerKW: 13.122, chargedKWh: 13.603, dischargedKWh: 12.376, rte: 0.91, devAvgC: 3.52, devMaxC: 5.65, maxC: 47.6, avgC: 30.5 };

const lo = Math.min(...JF1_TC_AVG), hi = Math.max(...JF1_TC_AVG);
/** 0…1 shape per thermocouple (0 = coolest point, 1 = hottest). */
export const JF1_SHAPE = JF1_TC_AVG.map(t => (t - lo) / (hi - lo));
const mean = JF1_SHAPE.reduce((a, b) => a + b, 0) / JF1_SHAPE.length;

/**
 * Module temperatures for one rack: mean temperature + spread × shape.
 * spreadC = expected max–min inside the rack (JF1: 3.5 °C at 1CP without cooling; smaller at low power with HVAC airflow).
 */
export function moduleTemps(meanC, spreadC) { return JF1_SHAPE.map(s => meanC + (s - mean) * spreadC); }

/** Spread for a load level (0…1 of rated power) – scaled from the JF1 deviation, reduced by forced HVAC airflow. */
export const spreadFor = (loadPU, hvacAirflow = true) => 0.6 + JF1_TEST.devAvgC * loadPU * loadPU * (hvacAirflow ? 0.75 : 1);

/** JF1 level averages (6 levels, bottom → top, mean of the 3 TCs per level) – used as the intra-pack profile. */
export const JF1_LEVELS = [0, 1, 2, 3, 4, 5].map(l => (JF1_TC_AVG[l * 3] + JF1_TC_AVG[l * 3 + 1] + JF1_TC_AVG[l * 3 + 2]) / 3);

/**
 * Estimated pack temperatures for one rack (17 packs, bottom → top).
 * The BSC reports only rack max / min / avg pack temperature and their pack locations (30259–30263); the profile between them is an estimate:
 * a mild vertical gradient (warm air rises inside the rack) plus each pack's own JF1 spread on top of the rack mean.
 */
export function packTemps(meanC, spreadC, n = 17, seed = 1) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const v = (i / (n - 1) - 0.5) * 0.35 * spreadC;                         // vertical gradient
    const jit = (Math.sin((i + 1) * 12.9898 * seed) * 43758.5453 % 1) * 0.12 * spreadC;  // stable per-pack scatter
    out.push(meanC + v + jit);
  }
  return out;
}
