// SİMÜLATÖR SAHA KATMANI — kalibrasyon / FSS rampası / site JSON güçlendirme testleri (Aşama 3, mutasyon turu).
//
// Aşama 2 AK testlerinin dışında kalan sayısal sabitleri ve sınırları sabitler: frekans yürüyüşü formülü,
// IMD bant davranışı, FSS H₂ rampa hızı/sabitlenme/sıfırlama, site JSON doğrulaması ve istasyon AUX cihazı.
import { describe, expect, it } from "vitest";
import { ControlPanelIoSimulator } from "../../control-panel-io";
import { FssSimulator } from "../../fss";
import { INPUT as FSS } from "../../fss/register-map";
import { ImdSimulator } from "../../imd";
import { INPUT as IMD } from "../../imd/register-map";
import { Grid } from "../models/environment";
import { AUX_LOAD_KW, AUX_SIGNAL } from "../site/aux-ports";
import { expandSite, normalizeSiteSpec } from "../site/site-config";
import { Plant } from "../site/plant";
import { buildPlant, buildSpec, pipeNumber, repoRoot, run, startString } from "./chain-harness";

const ohm = (imd: ImdSimulator): number => imd.readInputRegister(IMD.INSULATION_RESISTANCE) * 0x10000 + imd.readInputRegister(IMD.INSULATION_RESISTANCE + 1);
const lel = (f: FssSimulator, det: 0 | 1 = 0): number => f.readInputRegister(det === 0 ? FSS.DET1_H2_LEL : FSS.DET2_H2_LEL);

describe("Grid frekans yürüyüşü (formül)", () => {
  const half = (): number => 0.5; // N = 0
  const top = (): number => 1; // N = +0,5

  it("AK-5.2: f += (50 − f)·min(1, dt/90) — dt/90 oranında ortalamaya döner, dt ≥ 90'da tam döner", () => {
    const g = new Grid();
    g.hz = 51;
    g.step(45, half);
    expect(g.hz).toBeCloseTo(50.5, 9);
    g.step(90, half);
    expect(g.hz).toBeCloseTo(50, 9);
    g.hz = 51;
    g.step(900, half);
    expect(g.hz, "dt/90 > 1 → 1'e kırpılır (aşım yok)").toBeCloseTo(50, 9);
  });

  it("AK-5.2: gürültü terimi N·0,012·√dt (N = +0,5): dt = 1 → +6 mHz, dt = 4 → +12 mHz", () => {
    const a = new Grid();
    a.step(1, top);
    expect(a.hz).toBeCloseTo(50.006, 9);
    const b = new Grid();
    b.step(4, top);
    expect(b.hz).toBeCloseTo(50 + (4 / 90) * 0 + 0.012, 9);
  });

  it("AK-5.2: override.hz merkezi değiştirir (yürüyüş override'a doğru çeker); gerilim override'ı frekanstan bağımsızdır", () => {
    const g = new Grid();
    g.override.hz = 49.5;
    g.step(90, half);
    expect(g.hz).toBeCloseTo(49.5, 9);
    const v = new Grid();
    v.override.vPu = 1.05;
    v.step(1, half);
    expect(v.vPu).toBeGreaterThan(1.04);
    expect(v.vPu).toBeLessThan(1.06);
    expect(v.hz, "frekans nominalde (N=0)").toBeCloseTo(50, 9);
  });

  it("AK-5.2: dt = 0 → frekans değişmez", () => {
    const g = new Grid();
    g.hz = 50.03;
    g.step(0, top);
    expect(g.hz).toBe(50.03);
  });
});

describe("IMD bant davranışı (healthyBandOhm)", () => {
  const band = { minOhm: 2_600_000, maxOhm: 3_500_000 };

  it("AK-5.1: bantlı IMD tick öncesi bant ortasında (3,05 MΩ); bantsız IMD tam 1 MΩ", () => {
    expect(ohm(new ImdSimulator({ deviceId: "I", healthyBandOhm: band }))).toBe(3_050_000);
    expect(ohm(new ImdSimulator({ deviceId: "I" }))).toBe(1_000_000);
  });

  it("AK-5.1: yürüyüş yavaştır (1 s adımda ≤ 16 kΩ) ve her zaman banttadır; gürültü vardır", () => {
    const imd = new ImdSimulator({ deviceId: "I", healthyBandOhm: band });
    let prev = ohm(imd);
    const seen = new Set<number>();
    for (let k = 0; k < 3000; k++) {
      imd.tick(1);
      const r = ohm(imd);
      expect(r).toBeGreaterThanOrEqual(band.minOhm);
      expect(r).toBeLessThanOrEqual(band.maxOhm);
      expect(Math.abs(r - prev), "yavaş gürültü").toBeLessThanOrEqual(16_000);
      seen.add(r);
      prev = r;
    }
    expect(seen.size).toBeGreaterThan(100);
  });

  it("AK-5.1: dar bant kırpar (min = max → sabit)", () => {
    const imd = new ImdSimulator({ deviceId: "I", healthyBandOhm: { minOhm: 3_000_000, maxOhm: 3_000_000 } });
    for (let k = 0; k < 50; k++) {
      imd.tick(10);
      expect(ohm(imd)).toBe(3_000_000);
    }
  });

  it("AK-5.1: ortalamaya dönüş — büyük dt'de bant ortasına yakın (gürültü ≤ 12 kΩ·√dt, kırpılı)", () => {
    const imd = new ImdSimulator({ deviceId: "I", healthyBandOhm: { minOhm: 2_000_000, maxOhm: 4_000_000 } });
    for (let k = 0; k < 4000; k++) imd.tick(1);
    // τ = 120 s: durağan std ≈ 12k·√(120/2)/√3 ≈ 54 kΩ → 5σ ≈ 270 kΩ
    expect(Math.abs(ohm(imd) - 3_000_000)).toBeLessThan(400_000);
  });

  it("AK-5.1: arıza kalkınca (setFault(false)) direnç bant ortasına döner ve ön uyarı/alarm temizlenir", () => {
    const imd = new ImdSimulator({ deviceId: "I", healthyBandOhm: band });
    imd.setFault(true);
    imd.tick(1);
    expect(imd.readInputRegister(IMD.ALARM)).toBe(4);
    imd.setFault(false);
    expect(ohm(imd)).toBe(3_050_000);
    expect(imd.readInputRegister(IMD.ALARM)).toBe(0);
    expect(imd.readInputRegister(IMD.PREWARNING)).toBe(0);
  });

  it("AK-5.1: bantlıyken ön uyarı enjeksiyonu (200 kΩ) tick'te korunur; alarm yok", () => {
    const imd = new ImdSimulator({ deviceId: "I", healthyBandOhm: band });
    imd.inject("warning");
    imd.tick(1);
    expect(ohm(imd)).toBe(200_000);
    expect(imd.readInputRegister(IMD.PREWARNING)).toBe(4);
    expect(imd.readInputRegister(IMD.ALARM)).toBe(0);
  });
});

describe("FSS H₂ rampası (hız / sabitlenme / sıfırlama)", () => {
  const fss = (): FssSimulator => new FssSimulator({ deviceId: "F", h2AlarmLEL: 10 });

  it("AK-4.3: rampa 0,25 %LEL/s — 4 s'de 1,0 %LEL, 40 s'de tam 10 %LEL (alarm eşiği) ve havalandırma açılır", () => {
    const f = fss();
    f.injectGasAlarm(0, true);
    f.tick(4);
    expect(lel(f)).toBe(10);
    for (let s = 0; s < 35; s++) f.tick(1);
    expect(lel(f), "39 s → 9,75 %LEL → register 98").toBe(98);
    expect(f.readInputRegister(FSS.VENTILATION), "39 s: alarm yok").toBe(0);
    f.tick(1);
    expect(lel(f)).toBe(100);
    expect(f.readInputRegister(FSS.VENTILATION)).toBe(1);
    expect(f.readInputRegister(FSS.EXTRACT_FAN)).toBe(1);
  });

  it("AK-4.3: 22 %LEL'de sabitlenir (220) — büyük dt tek adımda da aşmaz", () => {
    const f = fss();
    f.injectGasAlarm(0, true);
    f.tick(10_000);
    expect(lel(f)).toBe(220);
    f.tick(10_000);
    expect(lel(f)).toBe(220);
  });

  it("AK-4.3: dedektörler bağımsızdır; biri kapanınca diğeri alarmdaysa fan/havalandırma açık kalır", () => {
    const f = fss();
    f.injectGasAlarm(1, true);
    f.tick(60);
    expect(lel(f, 0), "dedektör 1 etkilenmez").toBe(0);
    expect(lel(f, 1)).toBe(150);
    f.injectGasAlarm(0, false);
    expect(f.readInputRegister(FSS.VENTILATION), "dedektör 2 hâlâ alarmda").toBe(1);
    f.injectGasAlarm(1, false);
    expect(lel(f, 1)).toBe(0);
    expect(f.readInputRegister(FSS.VENTILATION)).toBe(0);
    expect(f.readInputRegister(FSS.EXTRACT_FAN)).toBe(0);
  });

  it("AK-4.3: geçersiz dedektör indeksi no-op (hata yok)", () => {
    const f = fss();
    f.injectGasAlarm(-1, true);
    f.injectGasAlarm(2, true);
    f.tick(100);
    expect(lel(f, 0)).toBe(0);
    expect(lel(f, 1)).toBe(0);
  });

  it("AK-4.3: alarm yükselen kenarında fan açılır; sonradan elle kapatılan fan her tick'te yeniden açılmaz", () => {
    const f = fss();
    f.injectGasAlarm(0, true);
    f.tick(60);
    expect(f.readInputRegister(FSS.EXTRACT_FAN)).toBe(1);
    f.writeCoil(2, false); // COILS.EXTRACT_FAN
    f.tick(1);
    expect(f.readInputRegister(FSS.EXTRACT_FAN), "elle kapatma korunur").toBe(0);
  });

  it("AK-4.4: panel reset gaz enjeksiyonunu da sıfırlar (LEL 0'da kalır)", () => {
    const f = fss();
    f.injectGasAlarm(0, true);
    f.tick(60);
    f.writeCoil(0, true); // COILS.RESET
    f.tick(60);
    expect(lel(f)).toBe(0);
    expect(f.readInputRegister(FSS.VENTILATION)).toBe(0);
  });

  it("AK-4.3: varsayılan alarm eşiği 10 %LEL (h2AlarmLEL verilmeden)", () => {
    const f = new FssSimulator({ deviceId: "F" });
    f.injectGasAlarm(0, true);
    f.tick(39);
    expect(f.readInputRegister(FSS.VENTILATION)).toBe(0);
    f.tick(1);
    expect(f.readInputRegister(FSS.VENTILATION)).toBe(1);
  });
});

describe("CP-IO setFssState fire/firstStage (kısmi güncelleme)", () => {
  it("AK-4.2: yalnız verilen alan değişir; fire/firstStage verilmezse korunur", () => {
    const io = new ControlPanelIoSimulator({ deviceId: "IO" });
    io.setFssState({ fire: true, firstStage: true });
    io.setFssState({ fault: true });
    expect(io.readDiscreteInput(6)).toBe(true);
    expect(io.readDiscreteInput(7)).toBe(true);
    io.setFssState({ firstStage: false });
    expect(io.readDiscreteInput(6), "fire korunur").toBe(true);
    expect(io.readDiscreteInput(7)).toBe(false);
  });
});

describe("site JSON — kalibrasyon doğrulaması ve istasyon AUX cihazı", () => {
  const make = (sim: Record<string, unknown>) => normalizeSiteSpec({ name: "t", ...(buildSpec() as object), sim: { ...(buildSpec().sim as object), ...sim } } as never);

  it("AK-5.3: envelopeKwPerK ≤ 0 / sonsuz / NaN → açılış hatası; geçerli değer kabul", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => make({ thermal: { envelopeKwPerK: bad } }), String(bad)).toThrow(/envelopeKwPerK/);
    expect(() => make({ thermal: { envelopeKwPerK: 0.46 } })).not.toThrow();
  });

  it("AK-5.3: solarKw < 0 / sonsuz → açılış hatası; 0 geçerli", () => {
    for (const bad of [-0.1, Number.NaN, Number.POSITIVE_INFINITY]) expect(() => make({ thermal: { solarKw: bad } }), String(bad)).toThrow(/solarKw/);
    expect(() => make({ thermal: { solarKw: 0 } })).not.toThrow();
  });

  it("AK-5.3: solarKw = 0 → güneş kazancı 0 (alan verildi, varsayılan 1500 uygulanmaz)", () => {
    const p = buildPlant({ sim: { thermal: { solarKw: 0 } } });
    expect(p.weather.cfg.solarW).toBe(0);
  });

  it("AK-5.3: iki konteynerde zarf UA her konteynerde ayrı paylaştırılır (Σ UA = 460 W/K / konteyner)", () => {
    const p = buildPlant({ containers: 2, sim: { thermal: { envelopeKwPerK: 0.46 } } });
    for (const c of [1, 2]) {
      const zones = [...p.zones.entries()].filter(([k]) => k.startsWith(`C${c}.`)).map(([, z]) => z);
      expect(zones).toHaveLength(8);
      expect(zones.reduce((s, z) => s + z.ua, 0)).toBeCloseTo(460, 6);
    }
  });

  it("AK-5.3: HVAC'sız konteynerde tek zon tüm zarf UA'sını (460 W/K) alır; güneş kazancı tek zona yüklenir (1840 W)", () => {
    const spec = buildSpec({ sim: { thermal: { envelopeKwPerK: 0.46, solarKw: 1.84 } } });
    spec.containers.hvacPerContainer = 0;
    const p = new Plant(expandSite(spec, repoRoot));
    expect([...p.zones.keys()]).toEqual(["C1.ZON"]);
    expect(p.zones.get("C1.ZON")!.ua).toBeCloseTo(460, 6);
    expect(p.weather.cfg.solarW).toBeCloseTo(1840, 6);
  });

  it("AK-3.2: istasyon AUX cihazı — deviceId/ad/tip/saha kapsamı, port fieldPortBase+261 ve benzersiz; ikinci istasyon +262", () => {
    const spec = buildSpec({ stationAux: true });
    spec.mv.stations.push({ id: "DEMO-MV-2", incomer: ["H01"], feeders: {}, auxAnalyzer: true });
    const model = expandSite(spec, repoRoot);
    const fb = spec.network.fieldPortBase;
    const a1 = model.devices.find((d) => d.key === "DEMO-MV-1-AUX")!;
    const a2 = model.devices.find((d) => d.key === "DEMO-MV-2-AUX")!;
    expect(a1.deviceId).toBe("DEMO-MV-1-AUX");
    expect(a1.name).toBe("DEMO-MV-1 AUX Analizörü");
    expect(a1.scope).toBe("field");
    expect(a1.port).toBe(fb + 261);
    expect(a2.port).toBe(fb + 262);
    expect(a2.index).toBe(2);
    expect(a1.config.deviceId).toBe("DEMO-MV-1-AUX");
    expect(new Set(model.devices.flatMap((d) => [d.port, d.bmsPort, d.connector?.port]).filter((x) => x !== undefined)).size).toBe(
      model.devices.flatMap((d) => [d.port, d.bmsPort, d.connector?.port]).filter((x) => x !== undefined).length,
    );
  });

  it("AK-3.2: istasyon adı verilirse AUX cihaz adı istasyon adından türer", () => {
    const spec = buildSpec({ stationAux: true });
    spec.mv.stations[0]!.name = "Ana OG Köşk";
    const model = expandSite(spec, repoRoot);
    expect(model.devices.find((d) => d.key === "DEMO-MV-1-AUX")!.name).toBe("Ana OG Köşk AUX Analizörü");
  });
});

describe("Plant AUX yük sabitleri (GDESS AUX tablosu)", () => {
  it("AK-1.1: tüm raflar online → raf fanı = 16 × 0,0625 = 1,0 kW; kontrol 1,52; DC CB 0,132; HVAC beslemede ≥ 0", () => {
    const p = buildPlant();
    startString(p, 1, 1, 0);
    startString(p, 1, 2, 0);
    run(p, 20);
    expect(pipeNumber(p, AUX_SIGNAL.auxFanKw("C1"))).toBeCloseTo(16 * AUX_LOAD_KW.rackFanPerRack, 9);
    expect(AUX_LOAD_KW.rackFanPerRack * 16).toBeCloseTo(1.0, 9);
    expect(pipeNumber(p, AUX_SIGNAL.auxControlKw("C1"))).toBe(AUX_LOAD_KW.control);
    expect(pipeNumber(p, AUX_SIGNAL.auxDcCbKw("C1"))).toBe(AUX_LOAD_KW.dcCb);
    expect(pipeNumber(p, AUX_SIGNAL.auxKw("C1"))).toBeCloseTo(
      pipeNumber(p, AUX_SIGNAL.auxHvacKw("C1")) + 1.0 + AUX_LOAD_KW.control + AUX_LOAD_KW.dcCb,
      9,
    );
  }, 120_000);

  it("AK-1.1: tüm raflar offline → raf fanı = 16 × 0,0625 × 0,05 = 0,05 kW", () => {
    const p = buildPlant();
    run(p, 20);
    expect(pipeNumber(p, AUX_SIGNAL.auxFanKw("C1"))).toBeCloseTo(0.05, 9);
  }, 60_000);

  it("AK-1.3 (kenar): fidersiz konteyner (feeders boş) her zaman AUX enerjili; sinyal true", () => {
    const p = buildPlant({ feeders: {} });
    run(p, 10);
    expect(p.pipes.read(AUX_SIGNAL.auxEnergized("C1"))?.value).toBe(true);
  }, 60_000);
});

describe("Mutasyon turu — FSS yeniden enjeksiyon, IMD bantsız gürültü", () => {
  it("AK-4.3: alarm sürerken aynı dedektöre tekrar enjeksiyon LEL'i ve fan durumunu sıfırlamaz", () => {
    const f = new FssSimulator({ deviceId: "F", h2AlarmLEL: 10 });
    f.injectGasAlarm(0, true);
    f.tick(60);
    f.injectGasAlarm(0, true);
    expect(f.readInputRegister(FSS.DET1_H2_LEL)).toBe(150);
    expect(f.readInputRegister(FSS.VENTILATION)).toBe(1);
  });

  it("AK-5.1 (K3): bantsız IMD gürültüsü ± 50 kΩ'u doldurur (hızlı, tick başına bağımsız)", () => {
    const imd = new ImdSimulator({ deviceId: "I" });
    const v: number[] = [];
    for (let k = 0; k < 400; k++) {
      imd.tick(1);
      v.push(ohm(imd));
    }
    expect(Math.max(...v) - Math.min(...v)).toBeGreaterThan(80_000);
    expect(Math.abs(v.reduce((a, b) => a + b, 0) / v.length - 1_000_000)).toBeLessThan(15_000);
  });
});
