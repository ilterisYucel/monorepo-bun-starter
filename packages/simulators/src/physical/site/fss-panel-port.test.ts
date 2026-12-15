// UC-4 / T-10 — FSS → kontrol paneli IO bağı (SPEC SIMULATOR-SAHA-KATMANI AK-4.2, AK-4.4).
//
// Katmanlar: (1) `FssPanelPort` birim testi (elle yayınlanan sinyaller, gerçek CP-IO); (2) Plant entegrasyonu.
// Aşama 2'de (iskelet) hedef AK testleri KIRMIZI, kontrol testleri YEŞİL.
import { describe, expect, it } from "vitest";
import { ControlPanelIoSimulator } from "../../control-panel-io";
import { DISCRETE as DI } from "../../control-panel-io/register-map";
import { FssSimulator } from "../../fss";
import { COILS as FSS_COILS, INPUT as FSS_INPUT } from "../../fss/register-map";
import { PipeSet } from "../link/pipe";
import { buildPlant, run } from "../conformance/chain-harness";
import { AUX_SIGNAL, FssPanelPort } from "./aux-ports";

const C = "C1";
const fssSignals = (v: Partial<Record<"fault" | "discharged" | "secondStage" | "fire" | "firstStage", boolean>>): PipeSet => {
  const pipes = new PipeSet();
  const all = { fault: false, discharged: false, secondStage: false, fire: false, firstStage: false, ...v };
  pipes.publish({ name: AUX_SIGNAL.fssFault(C), value: all.fault, tick: 0, source: "test" });
  pipes.publish({ name: AUX_SIGNAL.fssDischarged(C), value: all.discharged, tick: 0, source: "test" });
  pipes.publish({ name: AUX_SIGNAL.fssSecondStage(C), value: all.secondStage, tick: 0, source: "test" });
  pipes.publish({ name: AUX_SIGNAL.fssFire(C), value: all.fire, tick: 0, source: "test" });
  pipes.publish({ name: AUX_SIGNAL.fssFirstStage(C), value: all.firstStage, tick: 0, source: "test" });
  pipes.commit();
  return pipes;
};
const cpio = (): ControlPanelIoSimulator => new ControlPanelIoSimulator({ deviceId: "CONTROL-PANEL-IO-1" });

describe("FssPanelPort (birim)", () => {
  it("AK-4.2: iki bölge alarmı sinyali → DI7 (First stage) = 1, DI5 (2nd stage) = 1, DI6 (Fire) = 1; DI4 = 0, DI2 = 1", () => {
    const io = cpio();
    new FssPanelPort(fssSignals({ fire: true, firstStage: true, secondStage: true })).apply(io, C, 0);
    expect(io.readDiscreteInput(DI.FIRST_STAGE), "DI7").toBe(true);
    expect(io.readDiscreteInput(DI.FSS_2ND_STAGE), "DI5").toBe(true);
    expect(io.readDiscreteInput(DI.FIRE), "DI6").toBe(true);
    expect(io.readDiscreteInput(DI.FSS_DISCHARGED), "DI4").toBe(false);
    expect(io.readDiscreteInput(DI.FSS_SYSTEM_OK), "DI2").toBe(true);
  });

  it("AK-4.2: boşalma sinyali → DI4 (Discharged) = 1 ve DI2 (System OK) = 0", () => {
    const io = cpio();
    new FssPanelPort(fssSignals({ fire: true, firstStage: true, secondStage: true, discharged: true })).apply(io, C, 0);
    expect(io.readDiscreteInput(DI.FSS_DISCHARGED), "DI4").toBe(true);
    expect(io.readDiscreteInput(DI.FSS_SYSTEM_OK), "DI2").toBe(false);
  });

  it("AK-4.4: sinyaller sağlıklıya dönünce DI2 = 1, diğer kuru kontaklar 0 (önceki yangın durumu silinir)", () => {
    const io = cpio();
    new FssPanelPort(fssSignals({ fire: true, firstStage: true, secondStage: true, discharged: true })).apply(io, C, 0);
    expect(io.readDiscreteInput(DI.FIRST_STAGE), "ön koşul: DI7 yazılmış").toBe(true);
    new FssPanelPort(fssSignals({})).apply(io, C, 1);
    expect(io.readDiscreteInput(DI.FSS_SYSTEM_OK), "DI2").toBe(true);
    for (const [n, di] of Object.entries({ DI3: DI.FSS_FAULT, DI4: DI.FSS_DISCHARGED, DI5: DI.FSS_2ND_STAGE, DI6: DI.FIRE, DI7: DI.FIRST_STAGE })) {
      expect(io.readDiscreteInput(di), n).toBe(false);
    }
  });

  it("AK-4.2 (kontrol): sinyal yoksa CP-IO'ya dokunulmaz (sağlıklı başlangıç korunur)", () => {
    const io = cpio();
    new FssPanelPort(new PipeSet()).apply(io, C, 0);
    expect(io.readDiscreteInput(DI.FSS_SYSTEM_OK)).toBe(true);
    expect(io.readDiscreteInput(DI.FIRST_STAGE)).toBe(false);
    expect(io.readDiscreteInput(DI.FSS_2ND_STAGE)).toBe(false);
  });
});

describe("Plant: FSS → FssPanelPort → CP-IO DI2–DI7 (entegrasyon)", () => {
  const rig = () => {
    const p = buildPlant();
    run(p, 10);
    return {
      p,
      fss: p.legacySim<FssSimulator>(`${C}.FSS-1`)!,
      io: p.legacySim<ControlPanelIoSimulator>(`${C}.CONTROL-PANEL-IO-1`)!,
    };
  };

  it("AK-4.2: iki bölge alarmı → CP-IO DI7 = 1 ve DI5 = 1; 30 s sonra DI4 = 1", () => {
    const { p, fss, io } = rig();
    fss.injectZoneFire(0, true);
    fss.injectZoneFire(1, true);
    p.advance(3);
    expect(io.readDiscreteInput(DI.FIRST_STAGE), "DI7 First stage").toBe(true);
    expect(io.readDiscreteInput(DI.FSS_2ND_STAGE), "DI5 2nd stage").toBe(true);
    expect(io.readDiscreteInput(DI.FSS_DISCHARGED), "DI4 henüz boşalmadı").toBe(false);
    p.advance(30);
    expect(io.readDiscreteInput(DI.FSS_DISCHARGED), "DI4 Discharged (30 s sonra)").toBe(true);
    expect(io.readDiscreteInput(DI.FSS_SYSTEM_OK), "DI2 System OK düşer").toBe(false);
  }, 60_000);

  it("AK-4.2 (kenar): tek bölge alarmı → DI7 (First stage) = 1, DI6 (Fire) = 1, DI5 (2nd stage) = 0", () => {
    const { p, fss, io } = rig();
    fss.injectZoneFire(0, true);
    p.advance(3);
    expect(io.readDiscreteInput(DI.FIRST_STAGE), "DI7").toBe(true);
    expect(io.readDiscreteInput(DI.FIRE), "DI6").toBe(true);
    expect(io.readDiscreteInput(DI.FSS_2ND_STAGE), "DI5").toBe(false);
  }, 60_000);

  it("AK-4.4: yangın sekansı sürerken panel reset → bölgeler normal, DI2 = 1, diğer DI'ler 0", () => {
    const { p, fss, io } = rig();
    fss.injectZoneFire(0, true);
    fss.injectZoneFire(1, true);
    p.advance(35);
    expect(io.readDiscreteInput(DI.FIRST_STAGE), "ön koşul: DI7 yansıyor").toBe(true);
    expect(io.readDiscreteInput(DI.FSS_DISCHARGED), "ön koşul: DI4 yansıyor").toBe(true);
    fss.writeCoil(FSS_COILS.RESET, true);
    p.advance(3);
    expect(fss.readInputRegister(FSS_INPUT.ZONE_1_STATE)).toBe(0);
    expect(fss.readInputRegister(FSS_INPUT.ZONE_2_STATE)).toBe(0);
    expect(io.readDiscreteInput(DI.FSS_SYSTEM_OK), "DI2").toBe(true);
    for (const [n, di] of Object.entries({ DI3: DI.FSS_FAULT, DI4: DI.FSS_DISCHARGED, DI5: DI.FSS_2ND_STAGE, DI6: DI.FIRE, DI7: DI.FIRST_STAGE })) {
      expect(io.readDiscreteInput(di), n).toBe(false);
    }
  }, 60_000);
});
