// UC-4 / T-8 — FSS sekansı KARAKTERİZASYON testi (SPEC SIMULATOR-SAHA-KATMANI AK-4.1, AK-4.4).
//
// MEVCUT davranışı sabitler (model değişmez — Aşama 3'te de YEŞİL kalmalı): tek bölge → First stage;
// iki bölge → 2nd stage; 30 s geri sayım; boşalma; panel reset. Gaz rampası ve CP-IO bağı bu dosyanın
// konusu DEĞİLDİR (fss-panel-link.test.ts, fss-panel-port.test.ts).
import { describe, expect, it } from "vitest";
import { FssSimulator } from "./fss-simulator";
import { COILS, DISCRETE, INPUT, PANEL_STATUS, ZONE_STATE } from "./register-map";

/** Saniye saniye ilerletir (gerçek tick akışına yakın). */
const elapse = (fss: FssSimulator, seconds: number): void => {
  for (let s = 0; s < seconds; s++) fss.tick(1);
};
const twoZones = (): FssSimulator => {
  const fss = new FssSimulator({ deviceId: "FSS-1" }); // releaseDelayS = 30 (varsayılan)
  fss.injectZoneFire(0, true);
  fss.injectZoneFire(1, true);
  return fss;
};

describe("FssSimulator sekansı (karakterizasyon)", () => {
  it("AK-4.1: iki bölge alarmı → 1. aşama + 2. aşama; geri sayım 30 s'den başlar", () => {
    const fss = twoZones();
    expect(fss.readInputRegister(INPUT.FIRST_STAGE)).toBe(1);
    expect(fss.readInputRegister(INPUT.SECOND_STAGE)).toBe(1);
    expect(fss.readDiscreteInput(DISCRETE.SECOND_STAGE)).toBe(true);
    expect(fss.readInputRegister(INPUT.COUNTDOWN)).toBe(30);
    expect(fss.readInputRegister(INPUT.RELEASED)).toBe(0);
  });

  it("AK-4.1: 29 sim-saniyede henüz boşalma yok, geri sayım azalır", () => {
    const fss = twoZones();
    elapse(fss, 29);
    expect(fss.readInputRegister(INPUT.RELEASED)).toBe(0);
    expect(fss.readDiscreteInput(DISCRETE.DISCHARGED)).toBe(false);
    expect(fss.readInputRegister(INPUT.COUNTDOWN)).toBe(1);
  });

  it("AK-4.1: 30 sim-saniye geçince Discharged = 1 (boşalma), System OK düşer", () => {
    const fss = twoZones();
    elapse(fss, 30);
    expect(fss.readInputRegister(INPUT.RELEASED)).toBe(1);
    expect(fss.readDiscreteInput(DISCRETE.DISCHARGED)).toBe(true);
    expect(fss.readDiscreteInput(DISCRETE.SYSTEM_OK)).toBe(false);
    expect(fss.readInputRegister(INPUT.COUNTDOWN)).toBe(0);
    expect(fss.readInputRegister(INPUT.VENTS_OPEN)).toBe(1);
  });

  it("AK-4.1 (kenar): tek bölge alarmı → 1. aşama = 1, geri sayım başlar, 2. aşama = 0; süre dolunca yine boşalır", () => {
    const fss = new FssSimulator({ deviceId: "FSS-1" });
    fss.injectZoneFire(0, true);
    expect(fss.readInputRegister(INPUT.FIRST_STAGE)).toBe(1);
    expect(fss.readInputRegister(INPUT.SECOND_STAGE)).toBe(0);
    expect(fss.readDiscreteInput(DISCRETE.SECOND_STAGE)).toBe(false);
    elapse(fss, 30);
    expect(fss.readInputRegister(INPUT.RELEASED)).toBe(1);
  });

  it("AK-4.1 (kenar): manuel modda otomatik boşalma YOK (geri sayım durur)", () => {
    const fss = new FssSimulator({ deviceId: "FSS-1" });
    fss.writeCoil(COILS.MODE_MANUAL, true);
    twoZoneFire(fss);
    elapse(fss, 60);
    expect(fss.readInputRegister(INPUT.RELEASED)).toBe(0);
    expect(fss.readInputRegister(INPUT.COUNTDOWN)).toBe(30);
  });

  it("AK-4.4: panel reset → bölgeler normal, boşalma temizlenir, System OK = 1, diğer kuru kontaklar 0", () => {
    const fss = twoZones();
    elapse(fss, 30);
    fss.writeCoil(COILS.RESET, true);
    expect(fss.readInputRegister(INPUT.ZONE_1_STATE)).toBe(ZONE_STATE.NORMAL);
    expect(fss.readInputRegister(INPUT.ZONE_2_STATE)).toBe(ZONE_STATE.NORMAL);
    expect(fss.readInputRegister(INPUT.PANEL_STATUS)).toBe(PANEL_STATUS.NORMAL);
    expect(fss.readInputRegister(INPUT.FIRST_STAGE)).toBe(0);
    expect(fss.readInputRegister(INPUT.RELEASED)).toBe(0);
    expect(fss.readDiscreteInput(DISCRETE.SYSTEM_OK)).toBe(true);
    expect(fss.readDiscreteInput(DISCRETE.FAULT)).toBe(false);
    expect(fss.readDiscreteInput(DISCRETE.DISCHARGED)).toBe(false);
    expect(fss.readDiscreteInput(DISCRETE.SECOND_STAGE)).toBe(false);
  });
});

function twoZoneFire(fss: FssSimulator): void {
  fss.injectZoneFire(0, true);
  fss.injectZoneFire(1, true);
}
