// UC-4 / T-10 — H₂ gaz rampası (AK-4.3) ve CP-IO yangın/1. aşama kuru kontakları (AK-4.2'nin cihaz yüzü).
// SPEC SIMULATOR-SAHA-KATMANI. Aşama 2'de AK-4.3 ve CP-IO fire/firstStage testleri KIRMIZI, kontroller YEŞİL.
//
// NOT (SPEC sapma notu): `fss-simulator.test.ts` içindeki mevcut "gaz alarmı → tahliye + havalandırma açılır" testi
// enjeksiyon ANINDA fan = 1 ve LEL = 15 bekler; AK-4.3 (rampa) bununla ÇELİŞİR — Aşama 3'te (T-9) o test
// rampaya uyarlanmalıdır (SPEC'e göre davranış değişiyor). Bu aşamada mevcut test DEĞİŞTİRİLMEDİ.
import { describe, expect, it } from "vitest";
import { ControlPanelIoSimulator } from "../control-panel-io";
import { DISCRETE as IO_DI } from "../control-panel-io/register-map";
import { FssSimulator } from "./fss-simulator";
import { INPUT } from "./register-map";

const lel = (fss: FssSimulator, det = 0): number => fss.readInputRegister(det === 0 ? INPUT.DET1_H2_LEL : INPUT.DET2_H2_LEL) / 10;
const ALARM = 10;

describe("H₂ gaz rampası (FssSimulator#injectGasAlarm)", () => {
  it("AK-4.3: enjeksiyon LEL'i anında sıçratmaz; alarm ve havalandırma henüz yok", () => {
    const fss = new FssSimulator({ deviceId: "FSS-1", h2AlarmLEL: ALARM });
    fss.injectGasAlarm(0, true);
    expect(lel(fss), "enjeksiyon anı LEL").toBeLessThan(ALARM);
    expect(fss.readInputRegister(INPUT.VENTILATION), "havalandırma").toBe(0);
    expect(fss.readInputRegister(INPUT.EXTRACT_FAN), "tahliye fanı").toBe(0);
  });

  it("AK-4.3: zaman ilerledikçe LEL monoton artar; ≥ 10 %LEL'de alarm ve havalandırma açılır", () => {
    const fss = new FssSimulator({ deviceId: "FSS-1", h2AlarmLEL: ALARM });
    fss.injectGasAlarm(0, true);
    let prev = lel(fss);
    expect(prev, "rampa başlangıcı eşiğin altında olmalı").toBeLessThan(ALARM);
    let crossedAt = -1;
    for (let s = 1; s <= 600; s++) {
      fss.tick(1);
      const now = lel(fss);
      expect(now, `LEL azalmamalı (t=${s})`).toBeGreaterThanOrEqual(prev - 1e-9);
      const alarm = now >= ALARM;
      expect(fss.readInputRegister(INPUT.VENTILATION), `havalandırma (t=${s})`).toBe(alarm ? 1 : 0);
      expect(fss.readInputRegister(INPUT.EXTRACT_FAN), `tahliye fanı (t=${s})`).toBe(alarm ? 1 : 0);
      if (alarm && crossedAt < 0) crossedAt = s;
      prev = now;
    }
    expect(crossedAt, "eşik 600 sn içinde aşılmalı (rampa, anlık değil)").toBeGreaterThan(1);
  });

  it("AK-4.3: LEL ~22 %LEL'de sabitlenir (21–23, son dakikada değişim ≤ 0,2)", () => {
    const fss = new FssSimulator({ deviceId: "FSS-1", h2AlarmLEL: ALARM });
    fss.injectGasAlarm(0, true);
    for (let s = 0; s < 1200; s++) fss.tick(1);
    const at1200 = lel(fss);
    for (let s = 0; s < 60; s++) fss.tick(1);
    expect(at1200, "sabitlenen LEL").toBeGreaterThanOrEqual(21);
    expect(at1200).toBeLessThanOrEqual(23);
    expect(Math.abs(lel(fss) - at1200), "sabit").toBeLessThanOrEqual(0.2);
  });

  it("AK-4.3 (kontrol): enjeksiyon kaldırılınca LEL 0'a döner, fan ve havalandırma kapanır", () => {
    const fss = new FssSimulator({ deviceId: "FSS-1", h2AlarmLEL: ALARM });
    fss.injectGasAlarm(0, true);
    for (let s = 0; s < 600; s++) fss.tick(1);
    fss.injectGasAlarm(0, false);
    expect(lel(fss)).toBe(0);
    expect(fss.readInputRegister(INPUT.VENTILATION)).toBe(0);
    expect(fss.readInputRegister(INPUT.EXTRACT_FAN)).toBe(0);
  });
});

describe("CP-IO FSS kuru kontakları (ControlPanelIoSimulator#setFssState)", () => {
  const cpio = (): ControlPanelIoSimulator => new ControlPanelIoSimulator({ deviceId: "CONTROL-PANEL-IO-1" });

  it("AK-4.2: setFssState({ fire, firstStage }) → DI6 (Fire) ve DI7 (First stage) = 1", () => {
    const io = cpio();
    io.setFssState({ fire: true, firstStage: true });
    expect(io.readDiscreteInput(IO_DI.FIRE), "DI6 Fire").toBe(true);
    expect(io.readDiscreteInput(IO_DI.FIRST_STAGE), "DI7 First stage").toBe(true);
    io.setFssState({ fire: false, firstStage: false });
    expect(io.readDiscreteInput(IO_DI.FIRE)).toBe(false);
    expect(io.readDiscreteInput(IO_DI.FIRST_STAGE)).toBe(false);
  });

  it("AK-4.2 (kontrol): mevcut alanlar — fault/discharged/secondStage → DI3/DI4/DI5; System OK = !fault && !discharged", () => {
    const io = cpio();
    expect(io.readDiscreteInput(IO_DI.FSS_SYSTEM_OK), "başlangıç DI2").toBe(true);
    io.setFssState({ secondStage: true, discharged: true });
    expect(io.readDiscreteInput(IO_DI.FSS_2ND_STAGE)).toBe(true);
    expect(io.readDiscreteInput(IO_DI.FSS_DISCHARGED)).toBe(true);
    expect(io.readDiscreteInput(IO_DI.FSS_SYSTEM_OK)).toBe(false);
    io.setFssState({ fault: true });
    expect(io.readDiscreteInput(IO_DI.FSS_FAULT)).toBe(true);
  });
});
