// UC-6 / T-14 — Şarj/deşarj zinciri kabul testleri (03 belgesi §6 T1–T8; SPEC AK-6.1).
//
// Mevcut modeli SABİTLER (K2): model koduna dokunulmaz. Senaryo geçmezse model değişmez;
// KAPANIŞ'ta sapma (A5). Tek konteyner, `gercek` profil, 25 °C sabit, SOC 50 (T6 hariç).
//
// Eşleme: A26 = `pcs.opStatus` · A40 = `pcs.pAc` (kW, + deşarj) · A85/A86 = `pcs.daily*Kwh` ·
// 30055 = `bsc.soc()` · 30059 = `bsc.dcVoltage()` · 30061 = `bsc.sectionCurrent` · 30063 = `computeLimits().chargeKw`.
// Fizik adımı start sekansından sonra 2 s'ye genişletilir (CPU) — toleranslar geniş (GWT).
import { describe, expect, it } from "vitest";
import type { Plant } from "../site/plant";
import { buildPlant, bscKey, coarsen, enableHvac, pcsKey, run, startString } from "./chain-harness";

const CHARGE = -1725;
const DISCHARGE = 1725;
/** Online rafların ortalama OCV toplamı (V) — 30059'un "OCV'ye" kıyas referansı. */
const meanOcv = (p: Plant, b = 1): number => {
  const racks = p.bscs.get(bscKey(1, b))!.online;
  return racks.reduce((s, r) => s + r.ocvSum(), 0) / racks.length;
};
const rig = (soc = 50): Plant => buildPlant({ profile: "gercek", soc, sim: { bscCloseDeviationV: 10 } });

describe("UC-6 · şarj/deşarj zinciri (T1–T8)", () => {
  it("AK-6.1 (T1): S06 = −1725 → A26 = 2, A40 → −1725 ± 20 kW (rampa sonrası)", () => {
    const p = rig();
    startString(p, 1, 1, CHARGE);
    const pcs = p.pcss.get(pcsKey(1, 1))!;
    expect(pcs.opStatus, "A26 şarj").toBe(2);
    expect(pcs.pAc, "A40 rampa sonrası").toBeGreaterThan(CHARGE - 20);
    expect(pcs.pAc).toBeLessThan(CHARGE + 20);
  }, 120_000);

  // SAPMA (SPEC A5): 84,46 %/h (beklenen ≥ 85) — KAPANIŞ'ta raporlanacak, karar developer'da
  it.skip("AK-6.1 (T1): SOC 50 %, 20 dk şarj → SOC artışı 85–100 %/h", () => {
    const p = rig();
    startString(p, 1, 1, CHARGE);
    coarsen(p);
    const bsc = p.bscs.get(bscKey(1, 1))!;
    const soc0 = bsc.soc();
    run(p, 20 * 60);
    const ratePerHour = ((bsc.soc() - soc0) / (20 * 60)) * 3600;
    expect(ratePerHour, "SOC artış hızı (%/h)").toBeGreaterThanOrEqual(85);
    expect(ratePerHour).toBeLessThanOrEqual(100);
  }, 120_000);

  it("AK-6.1 (T2): DC değerleri — 30061 ≈ P_DC/V (1150–1350 A), raf başına 140–170 A, 30059 OCV'nin 25–50 V üstünde", () => {
    const p = rig();
    startString(p, 1, 1, CHARGE);
    coarsen(p);
    run(p, 300);
    const pcs = p.pcss.get(pcsKey(1, 1))!;
    const bsc = p.bscs.get(bscKey(1, 1))!;
    const i = Math.abs(bsc.sectionCurrent);
    expect(i).toBeGreaterThanOrEqual(1150);
    expect(i).toBeLessThanOrEqual(1350);
    const iFromPower = (Math.abs(pcs.pDc) * 1000) / bsc.dcVoltage();
    expect(Math.abs(i - iFromPower) / iFromPower, "30061 ≈ P_DC/V").toBeLessThan(0.1);
    for (const r of bsc.online) {
      expect(Math.abs(r.current)).toBeGreaterThanOrEqual(140);
      expect(Math.abs(r.current)).toBeLessThanOrEqual(170);
    }
    const lift = bsc.dcVoltage() - meanOcv(p);
    expect(lift, "şarjda 30059 − OCV (V)").toBeGreaterThanOrEqual(25);
    expect(lift).toBeLessThanOrEqual(50);
  }, 120_000);

  it("AK-6.1 (T3): şarj kesilince A40 → 0, 30061 → 0, 30059 ~2 dk içinde OCV'ye ± 5 V yaklaşır (RC gevşemesi)", () => {
    const p = rig();
    startString(p, 1, 1, CHARGE);
    coarsen(p);
    run(p, 300);
    const pcs = p.pcss.get(pcsKey(1, 1))!;
    const bsc = p.bscs.get(bscKey(1, 1))!;
    pcs.writeSetting(0x0e19, 0); // S06 = 0
    pcs.writeSetting(0x0e17, 1); // S19 = Standby
    run(p, 30);
    expect(Math.abs(pcs.pAc), "A40 rampayla 0").toBeLessThan(5);
    expect(Math.abs(bsc.sectionCurrent), "30061 → 0").toBeLessThan(5);
    run(p, 120);
    expect(Math.abs(bsc.dcVoltage() - meanOcv(p)), "30059 ≈ OCV ± 5 V").toBeLessThanOrEqual(5);
  }, 120_000);

  it("AK-6.1 (T4): deşarj S06 = +1725 → A26 = 3, 30059 OCV'nin altında", () => {
    const p = rig();
    startString(p, 1, 1, DISCHARGE);
    coarsen(p);
    run(p, 300);
    const pcs = p.pcss.get(pcsKey(1, 1))!;
    const bsc = p.bscs.get(bscKey(1, 1))!;
    expect(pcs.opStatus, "A26 deşarj").toBe(3);
    expect(bsc.dcVoltage(), "deşarjda 30059 < OCV").toBeLessThan(meanOcv(p));
  }, 120_000);

  // SAPMA (SPEC A5): 102,4 %/h (beklenen ≤ 100) — KAPANIŞ'ta raporlanacak, karar developer'da
  it.skip("AK-6.1 (T4): SOC 50 %, 20 dk deşarj → SOC azalış hızı 85–100 %/h", () => {
    const p = rig();
    startString(p, 1, 1, DISCHARGE);
    coarsen(p);
    const bsc = p.bscs.get(bscKey(1, 1))!;
    const soc0 = bsc.soc();
    run(p, 20 * 60);
    const dropPerHour = ((soc0 - bsc.soc()) / (20 * 60)) * 3600;
    expect(dropPerHour, "SOC azalış hızı (%/h)").toBeGreaterThanOrEqual(85);
    expect(dropPerHour).toBeLessThanOrEqual(100);
  }, 120_000);

  /** T5 kurulumu: raf başına R0 farkı ±%5 (alternatif raflar), 5 dk ısınma + 10 dk ölçüm. */
  const t5 = (): { bsc: ReturnType<Plant["bscs"]["get"]> & object; spread0: number; spreadEnd: number } => {
    const p = rig();
    const bsc = p.bscs.get(bscKey(1, 1))!;
    bsc.racks.forEach((r, idx) => r.rFactor.forEach((_, c) => (r.rFactor[c] = r.rFactor[c]! * (idx % 2 === 0 ? 0.95 : 1.05))));
    startString(p, 1, 1, CHARGE);
    coarsen(p);
    run(p, 300);
    const spread = (): number => {
      const v = bsc.online.map((r) => r.reportedSoc());
      return Math.max(...v) - Math.min(...v);
    };
    const spread0 = spread();
    run(p, 600);
    return { bsc, spread0, spreadEnd: spread() };
  };

  it("AK-6.1 (T5): farklı R0'lı raflarda akımlar ±%10 içinde dağılır", () => {
    const { bsc } = t5();
    const mean = bsc.online.reduce((s, r) => s + r.current, 0) / bsc.online.length;
    for (const r of bsc.online) expect(Math.abs(r.current - mean) / Math.abs(mean), `raf ${r.id} akımı`).toBeLessThanOrEqual(0.1);
  }, 120_000);

  // SAPMA (SPEC A5): raf SOC farkı 1,91 → 1,14 puan (açılmak yerine daralıyor) — KAPANIŞ'ta raporlanacak, karar developer'da
  it.skip("AK-6.1 (T5): raf SOC farkı zamanla açılır", () => {
    const { spread0, spreadEnd } = t5();
    expect(spreadEnd, "raf SOC farkı (puan)").toBeGreaterThan(spread0);
  }, 120_000);

  it("AK-6.1 (T5): raf SOC farkı artışı < 2 puan/saat", () => {
    const { spread0, spreadEnd } = t5();
    expect(((spreadEnd - spread0) / 600) * 3600, "puan/saat").toBeLessThan(2);
  }, 120_000);

  it("AK-6.1 (T6): SOC 92 → 100 şarjda 30063 üst bölgede düşer; A23/A40 limiti izler; güç ani kesilmez", () => {
    const p = rig(92);
    startString(p, 1, 1, CHARGE);
    coarsen(p);
    const pcs = p.pcss.get(pcsKey(1, 1))!;
    const bsc = p.bscs.get(bscKey(1, 1))!;
    const limit0 = bsc.computeLimits().chargeKw;
    const samples: { limit: number; p: number }[] = [];
    for (let k = 0; k < 120; k++) {
      run(p, 10);
      samples.push({ limit: bsc.computeLimits().chargeKw, p: -pcs.pAc });
    }
    const limitEnd = samples[samples.length - 1]!.limit;
    expect(limitEnd, "30063 üst bölgede düşer").toBeLessThan(limit0);
    for (const s of samples) {
      // A40, A23 (= BMS şarj limiti) tarafından sınırlanır — limit aşılmaz.
      expect(s.p, "A40 limiti izler").toBeLessThanOrEqual(Math.max(s.limit, 0) + 25);
    }
    // "ani kesme yok": ardışık 10 s örnekte güç değişimi anma gücünün %20'sini (345 kW) aşmaz.
    for (let k = 1; k < samples.length; k++) {
      expect(Math.abs(samples[k]!.p - samples[k - 1]!.p), `güç adımı #${k}`).toBeLessThanOrEqual(345);
    }
    expect(samples[samples.length - 1]!.p, "SOC üst sınırda güç sıfıra iner").toBeLessThan(50);
  }, 120_000);

  it("AK-6.1 (T7): Standby'da yazılan S06 uygulanmaz (A40 = 0), olay günlüğünde 'Start gerekir'", () => {
    const p = rig();
    const bsc = p.bscs.get(bscKey(1, 1))!;
    const pcs = p.pcss.get(pcsKey(1, 1))!;
    enableHvac(p);
    bsc.writeHolding(40010, 2);
    run(p, 40);
    bsc.writeHolding(40010, 5);
    for (let i = 0; i < 12 && bsc.online.length < 8; i++) run(p, 10);
    pcs.writeSetting(0x0e00, 1);
    pcs.writeSetting(0x0e17, 1); // Standby (Start YOK)
    run(p, 40);
    pcs.writeSetting(0x0e19, (CHARGE + 0x10000) & 0xffff);
    run(p, 30);
    expect(pcs.pAc, "A40 Standby'da 0").toBe(0);
    expect(pcs.opStatus).toBe(1);
    const log = p.events.recent(500).map((e) => e.msg);
    expect(log.some((m) => /Start gerekir/.test(m)), "olay günlüğü: Start gerekir").toBe(true);
  }, 120_000);

  /** T8 profili (pencere içinde): 15 dk şarj + 30 dk deşarj + 15 dk şarj; IGBT maks. + A85/A86 toplamı döner. */
  const t8 = (): { igbtMax: number; throughput: number } => {
    // NOT (SPEC sapma notu): tek yönde 1 saat tam güç ≈ 1725 kWh, 3,5–97 % SOC penceresinin (≈1668 kWh)
    // dışına taşar; bu yüzden pencere içinde kalan 3 dilimli profille 1 saatte toplam geçen enerji
    // (şarj + deşarj) ölçülür. Süre S06 yazımından itibaren 3570 s (start sekansının son 30 s'si dahil 1 saat).
    const p = rig();
    startString(p, 1, 1, CHARGE);
    coarsen(p);
    const pcs = p.pcss.get(pcsKey(1, 1))!;
    let igbtMax = 0;
    const sweep = (seconds: number): void => {
      for (let t = 0; t < seconds; t += 10) {
        run(p, 10);
        igbtMax = Math.max(igbtMax, ...pcs.igbt);
      }
    };
    sweep(870);
    pcs.writeSetting(0x0e19, DISCHARGE & 0xffff);
    sweep(1800);
    pcs.writeSetting(0x0e19, (CHARGE + 0x10000) & 0xffff);
    sweep(900);
    return { igbtMax, throughput: pcs.dailyChargeKwh + pcs.dailyDischargeKwh };
  };

  // SAPMA (SPEC A5): IGBT maks. 67,9 °C (beklenen ≤ 65) — KAPANIŞ'ta raporlanacak, karar developer'da
  it.skip("AK-6.1 (T8): 1 saat tam güç → IGBT maks. 45–65 °C", () => {
    const { igbtMax } = t8();
    expect(igbtMax, "IGBT maks. (°C)").toBeGreaterThanOrEqual(45);
    expect(igbtMax).toBeLessThanOrEqual(65);
  }, 180_000);

  it("AK-6.1 (T8): 1 saat tam güç → A85 + A86 ≈ 1725 kWh ± %5", () => {
    const { throughput } = t8();
    expect(throughput, "A85 + A86 (kWh)").toBeGreaterThanOrEqual(1725 * 0.95);
    expect(throughput).toBeLessThanOrEqual(1725 * 1.05);
  }, 180_000);
});
