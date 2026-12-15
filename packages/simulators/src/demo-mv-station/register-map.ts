// Demo MV istasyon simülatörü register haritası (SPEC UC-9 / T-37).
// Hücreler: H01/H02/H04/H05 kesici; toprak ayırıcıları H01/H04/H05.

/** INPUT_REGISTER — okunan telemetri (1=kapalı, 0=açık / ölçekli değerler). */
export const INPUT_REGS = {
  H01_BREAKER: 0,
  H02_BREAKER: 1,
  H04_BREAKER: 2,
  H05_BREAKER: 3,
  H01_EARTH: 4,
  H04_EARTH: 5,
  H05_EARTH: 6,
  KV_X10: 7,
  HZ_X100: 8,
} as const;

/** COIL — komut darbeleri (yazım). */
export const COILS = {
  H01_OPEN: 0,
  H01_CLOSE: 1,
  H02_OPEN: 2,
  H02_CLOSE: 3,
  H04_OPEN: 4,
  H04_CLOSE: 5,
  H05_OPEN: 6,
  H05_CLOSE: 7,
  H01_ES_OPEN: 8,
  H01_ES_CLOSE: 9,
  H04_ES_OPEN: 10,
  H04_ES_CLOSE: 11,
  H05_ES_OPEN: 12,
  H05_ES_CLOSE: 13,
} as const;

/**
 * OG köşk ölçüm noktası tanımı (SPEC SİMÜLATÖR SAHA KATMANI UC-2, K6).
 *
 * Sayaç (H03), fider ve H01 büyüklükleri için GERÇEK register haritası verilmemiştir (M2);
 * bu yüzden bu noktalar `origin: "SIM-ONLY"` etiketlidir ve adresleri uydurma "gerçek" adres
 * DEĞİLDİR — harita gelince yalnız bu dosya değişir. Kodlama: ham = round(değer × scale),
 * `signed` ise 16 bit two's complement; `words` 1 veya 2 (2 → BE kelime çifti).
 */
export interface MvRegisterPoint {
  /** Benzersiz ad (ör. "H03.P"). */
  readonly name: string;
  /** INPUT_REGISTER başlangıç adresi — mevcut `INPUT_REGS` (0..8) ile ÇAKIŞMAZ. */
  readonly address: number;
  readonly words: 1 | 2;
  readonly scale: number;
  readonly signed: boolean;
  readonly unit: string;
  /** Yeni noktaların TAMAMI "SIM-ONLY" — K6. */
  readonly origin: "SIM-ONLY";
}

/**
 * Yeni OG ölçüm noktaları (SIM-ONLY, K6) — adresler 100'den başlar; mevcut `INPUT_REGS` (0..8) ile çakışmaz.
 *
 * Zorunlu ad kümesi (FR-2.1..2.4): "H03.P", "H03.Q", "H03.PF", "H03.I", "H03.KV", "H03.HZ",
 * "H03.EXPORT_MWH", "H03.IMPORT_MWH", "H04.P", "H04.I", "H05.P", "H05.I", "H01.I".
 * Ölçekler: güç/enerji ×1000 (kW/kWh çözünürlüğü, 32 bit), akım ×10, kV/Hz ×100, PF ×1000.
 */
export const MV_MEASUREMENT_POINTS: readonly MvRegisterPoint[] = [
  { name: "H03.P", address: 100, words: 2, scale: 1000, signed: true, unit: "MW", origin: "SIM-ONLY" },
  { name: "H03.Q", address: 102, words: 2, scale: 1000, signed: true, unit: "MVAr", origin: "SIM-ONLY" },
  { name: "H03.PF", address: 104, words: 1, scale: 1000, signed: false, unit: "", origin: "SIM-ONLY" },
  { name: "H03.I", address: 105, words: 1, scale: 10, signed: false, unit: "A", origin: "SIM-ONLY" },
  { name: "H03.KV", address: 106, words: 1, scale: 100, signed: false, unit: "kV", origin: "SIM-ONLY" },
  { name: "H03.HZ", address: 107, words: 1, scale: 100, signed: false, unit: "Hz", origin: "SIM-ONLY" },
  { name: "H03.EXPORT_MWH", address: 108, words: 2, scale: 1000, signed: false, unit: "MWh", origin: "SIM-ONLY" },
  { name: "H03.IMPORT_MWH", address: 110, words: 2, scale: 1000, signed: false, unit: "MWh", origin: "SIM-ONLY" },
  { name: "H04.P", address: 112, words: 2, scale: 1000, signed: true, unit: "MW", origin: "SIM-ONLY" },
  { name: "H04.I", address: 114, words: 1, scale: 10, signed: false, unit: "A", origin: "SIM-ONLY" },
  { name: "H05.P", address: 115, words: 2, scale: 1000, signed: true, unit: "MW", origin: "SIM-ONLY" },
  { name: "H05.I", address: 117, words: 1, scale: 10, signed: false, unit: "A", origin: "SIM-ONLY" },
  { name: "H01.I", address: 118, words: 1, scale: 10, signed: false, unit: "A", origin: "SIM-ONLY" },
];
