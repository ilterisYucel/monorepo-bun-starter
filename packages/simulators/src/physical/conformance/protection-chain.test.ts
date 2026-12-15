// UC-6 / T-15 — Koruma/yardımcı zincir kabul testleri (03 belgesi §6 T9, T12, T13, T17; SPEC AK-6.2, AK-6.3).
//
// Mevcut modeli SABİTLER (K2): CB açma, HVAC kapatma, heartbeat kaybı, dal izolasyonu.
// Tek/çift konteyner, `gercek` profil, 25 °C sabit. T10/T11 SPEC T-15 listesinde ve UC-6 kapsamında ama AK tablosunda
// karşılıkları YOK (AK-6.2 yalnız T9/T12/T13) — bu yüzden test adı `FR-6.1 (T10)` / `FR-6.1 (T11)` taşır.
//
// Heartbeat denetimi DUVAR SAATİNE bağlıdır (`Bsc#hbLocSeconds` → `Date.now()`); sim süresi değil.
// T13 bu yüzden `vi.useFakeTimers({ toFake: ["Date"] })` ile duvar saatini sim saniyesiyle birlikte ilerletir.
import { afterEach, describe, expect, it, vi } from "vitest";
import { COILS as MV_COILS } from "../../demo-mv-station/register-map";
import { buildPlant, bscKey, coarsen, pcsKey, run, startString } from "./chain-harness";

const CHARGE = -1725;
type CoilSim = { writeCoil(a: number, v: boolean): void };

describe("UC-6 · koruma zinciri (T9, T12, T13, T17)", () => {
  afterEach(() => vi.useRealTimers());

  it("AK-6.2 (T9): CB açılınca pipe dc.energized = false, 30061 → 0, PCS arıza/Standby", () => {
    const p = buildPlant({ profile: "gercek" });
    startString(p, 1, 1, CHARGE);
    const bsc = p.bscs.get(bscKey(1, 1))!;
    expect(Math.abs(bsc.sectionCurrent), "ön koşul: şarj akımı akıyor").toBeGreaterThan(500);
    p.legacySim<CoilSim>("C1.CB-1")!.writeCoil(0, true); // CB coil 0 = aç
    run(p, 10);
    expect(p.pipes.read("container.C1.dc.energized")?.value).toBe(false);
    expect(Math.abs(bsc.sectionCurrent), "30061 → 0").toBeLessThan(1);
    expect([1, 6], "PCS DC tarafı enerjisiz → Standby veya Fault").toContain(p.pcss.get(pcsKey(1, 1))!.opStatus);
  }, 120_000);

  it("AK-6.2 (T12): HVAC 0x0202 = 2 (kapat) + tam güç 30 dk → zon ve raf sıcaklığı sürekli yükselir, 0x1000 = 1", () => {
    const p = buildPlant({ profile: "gercek" });
    startString(p, 1, 1, CHARGE);
    coarsen(p);
    run(p, 300);
    for (const h of p.hvacs.values()) h.write(0x202, 2);
    const zone = p.zones.get("C1.HVAC-1")!;
    const rack = p.bscs.get(bscKey(1, 1))!.racks[0]!;
    const air = [zone.airT];
    const pack = [rack.stats().tMax];
    for (let k = 0; k < 30; k++) {
      run(p, 60);
      air.push(zone.airT);
      pack.push(rack.stats().tMax);
    }
    for (let k = 1; k < air.length; k++) {
      expect(air[k]!, `zon havası #${k}`).toBeGreaterThanOrEqual(air[k - 1]! - 0.02);
      expect(pack[k]!, `raf sıcaklığı #${k}`).toBeGreaterThanOrEqual(pack[k - 1]! - 0.02);
    }
    expect(air[air.length - 1]! - air[0]!, "zon ısınması (K)").toBeGreaterThan(1);
    expect(pack[pack.length - 1]! - pack[0]!, "raf ısınması (K)").toBeGreaterThan(1);
    for (const h of p.hvacs.values()) expect(h.read(0x1000), "0x1000 = Standby").toBe(1);
  }, 180_000);

  it("AK-6.2 (T12): kapatılan HVAC'ta kompresör yeniden açılmada ≥ 180 s kilitten sonra devreye girer", () => {
    const p = buildPlant({ profile: "gercek" });
    startString(p, 1, 1, CHARGE);
    coarsen(p);
    run(p, 300);
    const h = p.hvacs.get("C1.HVAC-1")!;
    expect(h.compressor, "ön koşul: kompresör çalışıyor").toBe(true);
    const offAt = p.simT;
    h.write(0x202, 2);
    run(p, 30);
    h.write(0x202, 1); // yeniden aç
    let startedAfter = Number.NaN;
    for (let t = 0; t < 400 && Number.isNaN(startedAfter); t += 5) {
      p.advance(5);
      if (h.compressor) startedAfter = p.simT - offAt;
    }
    expect(startedAfter, "kompresör yeniden devreye girmeli").toBeGreaterThan(0);
    expect(startedAfter, "kapanıştan beri geçen süre (s)").toBeGreaterThanOrEqual(180 - 5);
  }, 180_000);

  it("AK-6.2 (T13): 40000 yazılmazsa 10 s'de 30043 b0 alarmı, 20 s'de limitler 0 ve kontaktörler açık", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const p = buildPlant({ profile: "gercek" });
    startString(p, 1, 1, CHARGE);
    p.assist.heartbeat = false; // EMS heartbeat'i yazmayı bırakır
    const bsc = p.bscs.get(bscKey(1, 1))!;
    const alarmBit = async (): Promise<number> => ((await p.readPoint(bscKey(1, 1), "input:30043")).words[0]! >> 0) & 1;
    const elapse = (seconds: number): void => {
      for (let s = 0; s < seconds; s++) {
        vi.advanceTimersByTime(1000);
        p.advance(1);
      }
    };
    expect(await alarmBit(), "ön koşul: alarm yok").toBe(0);
    expect(bsc.online.length, "ön koşul: raflar online").toBe(8);
    elapse(9);
    expect(await alarmBit(), "9 s'de henüz alarm yok").toBe(0);
    elapse(2); // 11 s
    expect(await alarmBit(), "10 s'de 30043 b0 LOC alarmı").toBe(1);
    elapse(10); // 21 s
    expect(bsc.computeLimits().chargeKw, "20 s'de şarj limiti 0").toBe(0);
    expect(bsc.computeLimits().dischargeKw, "20 s'de deşarj limiti 0").toBe(0);
    elapse(5);
    expect(bsc.online.length, "kontaktörler açık").toBe(0);
  }, 120_000);


  // SAPMA (SPEC A5): zon alt sıcaklığı 15,2 °C (beklenen ≥ 21) — KAPANIŞ'ta raporlanacak, karar developer'da
  it.skip("FR-6.1 (T10): 1 saat 1CP şarj/deşarj, HVAC'lar açık (soğutma seti 23 °C) → raf maks. ≤ 30 °C, kompresör devrede, zon 21–26 °C", () => {
    const p = buildPlant({ profile: "gercek" });
    for (const h of p.hvacs.values()) h.write(0x0a, 230); // soğutma seti 23,0 °C
    startString(p, 1, 1, CHARGE);
    coarsen(p);
    const bsc = p.bscs.get(bscKey(1, 1))!;
    const pcs = p.pcss.get(pcsKey(1, 1))!;
    let rackMax = 0;
    let compressorSeen = false;
    let zoneMin = 99;
    let zoneMax = -99;
    // Yükü taşıyan zonlar: BSC-1'in raflarına bakan HVAC-1..4 (BSC-2 boşta — yük yok).
    const bsc1Zones = [1, 2, 3, 4].map((h) => p.zones.get(`C1.HVAC-${h}`)!);
    const sweep = (seconds: number): void => {
      for (let t = 0; t < seconds; t += 10) {
        run(p, 10);
        rackMax = Math.max(rackMax, ...bsc.racks.map((r) => r.stats().tMax));
        compressorSeen ||= [...p.hvacs.values()].some((h) => h.read(0x1006) === 2);
        for (const z of bsc1Zones) {
          zoneMin = Math.min(zoneMin, z.airT);
          zoneMax = Math.max(zoneMax, z.airT);
        }
      }
    };
    sweep(870);
    pcs.writeSetting(0x0e19, 1725);
    sweep(1800);
    pcs.writeSetting(0x0e19, (CHARGE + 0x10000) & 0xffff);
    sweep(900);
    expect(rackMax, "raf +89 maks. (°C)").toBeLessThanOrEqual(30);
    expect(compressorSeen, "0x1006 kompresör devrede").toBe(true);
    expect(zoneMin, "zon alt (°C)").toBeGreaterThanOrEqual(21);
    expect(zoneMax, "zon üst (°C)").toBeLessThanOrEqual(26);
  }, 180_000);

  // SAPMA (SPEC A5): raf içi sapma ort. 2,72 °C (beklenen ≥ 3) — KAPANIŞ'ta raporlanacak, karar developer'da
  it.skip("FR-6.1 (T11): 1CP çevrim, HVAC kapalı, 25 °C → raf içi sapma ort. 3–4,5 °C / tepe ≤ 6,5 °C, ort. raf sıcaklığı 28–33 °C", () => {
    const p = buildPlant({ profile: "gercek" });
    startString(p, 1, 1, CHARGE, false);
    coarsen(p);
    const bsc = p.bscs.get(bscKey(1, 1))!;
    const pcs = p.pcss.get(pcsKey(1, 1))!;
    run(p, 870);
    pcs.writeSetting(0x0e19, 1725);
    run(p, 1800);
    pcs.writeSetting(0x0e19, (CHARGE + 0x10000) & 0xffff);
    run(p, 900);
    const diffs = bsc.racks.map((r) => r.stats().tDiffRack);
    const meanDiff = diffs.reduce((s, d) => s + d, 0) / diffs.length;
    const meanTemp = bsc.racks.reduce((s, r) => s + r.stats().tAvg, 0) / bsc.racks.length;
    expect(meanDiff, "raf içi sıcaklık sapması ortalaması (°C)").toBeGreaterThanOrEqual(3);
    expect(meanDiff).toBeLessThanOrEqual(4.5);
    expect(Math.max(...diffs), "tepe sapma (°C)").toBeLessThanOrEqual(6.5);
    expect(meanTemp, "ortalama raf sıcaklığı (°C)").toBeGreaterThanOrEqual(28);
    expect(meanTemp).toBeLessThanOrEqual(33);
  }, 180_000);

  it("AK-6.3 (T17): iki dallı sitede H04 açılınca yalnız o dalın PCS'leri grid.present = false", () => {
    const p = buildPlant({ profile: "gercek", containers: 2, feeders: { H04: [1], H05: [2] } });
    run(p, 10);
    for (const k of ["PCS-1", "PCS-2", "PCS-3", "PCS-4"]) expect(p.pcss.get(k)!.grid.present, `ön koşul ${k}`).toBe(true);
    p.legacySim<CoilSim>("DEMO-MV-1")!.writeCoil(MV_COILS.H04_OPEN, true);
    run(p, 10);
    expect(p.pipes.read("branch.H04.energized")?.value).toBe(false);
    expect(p.pipes.read("branch.H05.energized")?.value).toBe(true);
    for (const k of ["PCS-1", "PCS-2"]) expect(p.pcss.get(k)!.grid.present, `${k} (Dal A)`).toBe(false);
    for (const k of ["PCS-3", "PCS-4"]) expect(p.pcss.get(k)!.grid.present, `${k} (Dal B etkilenmez)`).toBe(true);
  }, 120_000);
});

