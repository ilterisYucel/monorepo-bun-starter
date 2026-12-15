import { describe, expect, it } from "vitest";
import {
  alarmsForStation,
  alarmsToFaults,
  buildBank,
  buildFss,
  buildRacks,
  attachFaultHistory,
  buildHvac,
  buildLiveStationState,
  buildMvStation,
  buildPcs,
  contactOf,
  numberOf,
  valueOf,
} from "./snapshot.js";

const rows = (...pairs) =>
  pairs.map(([name, value]) => ({
    deviceId: "D-1",
    name,
    value,
    unit: "",
    timestamp: "2026-12-03T10:00:00Z",
  }));

describe("valueOf / numberOf / contactOf — yardımcılar", () => {
  it("isimle değer bulur; yoksa undefined", () => {
    const r = rows(["BSC SOC", 42]);
    expect(valueOf(r, "BSC SOC")).toBe(42);
    expect(valueOf(r, "yok")).toBeUndefined();
  });

  it("numberOf yalnız sonlu sayı döner", () => {
    const r = rows(["a", 3], ["b", "x"], ["c", true]);
    expect(numberOf(r, "a")).toBe(3);
    expect(numberOf(r, "b")).toBeUndefined();
    expect(numberOf(r, "c")).toBeUndefined();
  });

  it("contactOf 1/0 → kapalı/açık", () => {
    const r = rows(["c1", 1], ["c2", 0], ["c3", "x"]);
    expect(contactOf(r, "c1")).toBe("closed");
    expect(contactOf(r, "c2")).toBe("open");
    expect(contactOf(r, "c3")).toBeUndefined();
  });
});

describe("buildBank / buildPcs / buildHvac — cihaz eşleme", () => {
  it("BSC bankası: SOC/SOH/limit/durum", () => {
    const bank = buildBank(
      rows(
        ["BSC SOC", 55.5],
        ["BSC SOH", 97.1],
        ["BSC DC Voltage", 1310],
        ["BSC DC Current", 120],
        ["Charge Power Limit", 900],
        ["Discharge Power Limit", 850],
        ["Online Rack No", 8],
        ["BSC State", 3],
        ["Max Pack Temp", 24.2],
        ["Min Pack Temp", 18.4],
      ),
    );
    expect(bank).toEqual({
      soc: 55.5,
      soh: 97.1,
      vdc: 1310,
      idc: 120,
      tmax: 24.2,
      tmin: 18.4,
      tavg: undefined,
      chgLimit: 0.9,
      disLimit: 0.85,
      online: 8,
      bscState: 3,
      bscStateText: "Normal",
      cap: 1.732264,
      mwh: 0.96140652,
      recal: false,
      racks: [],
      rk: [],
      sec: [],
      hot: false,
      restSince: null,
    });
  });

  it("boş satır → null (veri yok)", () => {
    expect(buildBank([])).toBeNull();
    expect(buildPcs(undefined)).toBeNull();
    expect(buildHvac([])).toBeNull();
  });

  it("PCS ünitesi: IGBT/reaktör/hacim/izolasyon (V1.0 register'ları)", () => {
    const pcs = buildPcs(
      rows(
        ["PCS Operation Status", 2],
        ["IGBT Temp A1", 28.4],
        ["IGBT Temp B1", 30.1],
        ["IGBT Temp C1", 29.2],
        ["IGBT Temp A2", 31.7],
        ["Reactor Temperature 1", 36.8],
        ["Reactor Temperature 2", 37.1],
        ["Internal Cavity Temperature", 28.6],
        ["Grounding Insulation Impedance 1", 3200],
        ["Ambient Temperature", 23.2],
        ["Ambient Humidity", 45],
        ["Daily Discharge Amount", 41.5],
        ["Daily Charge Amount", 37.2],
      ),
    );
    expect(pcs.igbt).toEqual([28.4, 30.1, 29.2, 31.7]);
    expect(pcs.eDis).toBe(41.5);
    expect(pcs.eChg).toBe(37.2);
    expect(pcs.igbtC).toBe(31.7);
    expect(pcs.reactorT).toBe(36.8);
    expect(pcs.cavityT).toBe(28.6);
    expect(pcs.insulK).toBe(3200);
    expect(pcs.ambientC).toBe(23.2);
    expect(pcs.humidity).toBe(45);
  });

  it("PCS ünitesi: durum metni + güç", () => {
    const pcs = buildPcs(
      rows(
        ["PCS Operation Status", 2],
        ["Grid Active Power", -420],
        ["Battery Voltage", 1310],
        ["IGBT Temp A1", 41.2],
      ),
    );
    expect(pcs.stateText).toBe("Charging");
    expect(pcs.gridActivePower).toBe(-420);
    expect(pcs.igbtTemp).toBe(41.2);
  });

  it("HVAC ünitesi: durum + sıcaklıklar", () => {
    const hvac = buildHvac(
      rows(
        ["Equipment Status", 1],
        ["Supply Temp", 16.2],
        ["Current Temp", 21.5],
        ["Compressor Status", 1],
      ),
    );
    expect(hvac.status).toBe(1);
    expect(hvac.returnT).toBe(21.5);
    expect(hvac.compressor).toBe(1);
  });
});

describe("buildRacks / buildFss — canlı raf + yangın paneli", () => {
  it("raf blokları: konum çözümü, bus ofseti, alanlar", () => {
    const r = rows(
      ["Rack State R1", 9],
      ["Rack SOC R1", 55],
      ["Rack SOH R1", 98],
      ["Rack Cell Sum Voltage R1", 1360],
      ["Rack Current R1", 4],
      ["Rack Max Cell Voltage R1", 3.34],
      ["Rack Min Cell Voltage R1", 3.33],
      ["Rack Max Cell Location R1", 3841], // 0x0F01 → pack 15, cell 1
      ["Rack Min Cell Location R1", 514], // 0x0202 → pack 2, cell 2
      ["Rack Max Pack Temp R1", 25.4],
      ["Rack Min Pack Temp R1", 23.2],
      ["Rack Avg Pack Temp R1", 24.1],
      ["Rack Max Temp Location R1", 2308], // 0x0904 → pack 9, sensor 4
      ["Rack Min Temp Location R1", 769], // 0x0301 → pack 3, sensor 1
      ["Rack Max Diff Temp Pack R1", 1.3],
      ["Rack State R2", 9],
    );
    const a = buildRacks(r, "A");
    expect(a).toHaveLength(2);
    expect(a[0]).toMatchObject({
      no: 1,
      state: 9,
      soc: 55,
      soh: 98,
      v: 1360,
      i: 4,
      cvmax: 3.34,
      cvmin: 3.33,
      cvLoc: { max: { pack: 15, cell: 1 }, min: { pack: 2, cell: 2 } },
      tLoc: { max: 9, smax: 4, min: 3, smin: 1 },
      dTpack: 1.3,
    });
    expect(buildRacks(r, "B")[0].no).toBe(9);
  });

  it("FSS: birinci kademe → alarm, mod", () => {
    const f = buildFss(rows(["Released", 0], ["First Stage", 1], ["Second Stage", 0], ["Countdown", 42], ["Mode", 1]));
    expect(f).toMatchObject({ released: false, imminent: true, countdown: 42, status: "alarm", mode: "auto" });
    expect(buildFss([])).toBeNull();
  });
});

describe("attachFaultHistory — log_events → arıza zaman çizelgesi", () => {
  it("raisch/ack/resolved olaylarını deviceId ile eşler", () => {
    const faults = [
      {
        id: "PCS-7:PCS Fault Status",
        deviceId: "PCS-7",
        title: "PCS fault",
        detail: "PCS fault durumu",
        startedAt: "2026-12-04T12:45:00Z",
        ack: { by: "admin2", t: Date.parse("2026-12-04T12:47:00Z") / 1000 },
        resolved: false,
      },
    ];
    const logs = [
      {
        timestamp: "2026-12-04T12:47:10Z",
        message: "Alarm kabul edildi",
        details: '[audit/alarm_acknowledged] {"deviceId":"PCS-7","username":"admin2"}',
      },
      {
        timestamp: "2026-12-04T12:50:00Z",
        message: "Alarm cozuldu",
        details: '[audit/alarm_resolved] {"deviceId":"PCS-7","username":"admin2"}',
      },
      {
        timestamp: "2026-12-04T12:50:00Z",
        message: "Baska cihaz",
        details: '[audit/alarm_resolved] {"deviceId":"PCS-8"}',
      },
    ];
    const [f] = attachFaultHistory(faults, logs);
    expect(f.history.map((e) => e.ev)).toEqual(["raised", "ack", "ack", "resolved"]);
    expect(f.history.filter((e) => e.ev === "ack").map((e) => e.by)).toContain("admin2");
    expect(f.history.some((e) => e.txt === "Baska cihaz")).toBe(false);
  });
});

describe("buildMvStation — kesici/toprak", () => {
  it("kesici ve topraklama pozisyonlarını eşler", () => {
    const mv = buildMvStation(
      rows(
        ["H01 Breaker", 1],
        ["H02 Breaker", 0],
        ["H04 Breaker", 1],
        ["H05 Breaker", 1],
        ["H01 Earth", 0],
        ["H04 Earth", 0],
        ["H05 Earth", 0],
        ["Bus Voltage", 34.6],
        ["Frequency", 50.01],
      ),
    );
    expect(mv.H01).toBe("closed");
    expect(mv.H02).toBe("open");
    expect(mv.es).toEqual({ H01: "open", H04: "open", H05: "open" });
    expect(mv.busKv).toBe(34.6);
    expect(mv.hz).toBe(50.01);
  });
});

describe("alarmsToFaults — arıza eşleme", () => {
  it("aktif alarm → active fault; ack ve çözüm alanları taşınır", () => {
    const [fault] = alarmsToFaults([
      {
        deviceId: "BSC-1",
        alarmName: "Max Pack Temp",
        severity: "error",
        description: "Rack over-temperature",
        active: true,
        resolved: false,
        ackedBy: "operator",
        ackedAt: "2026-12-03T10:05:00Z",
        startedAt: "2026-12-03T10:00:00Z",
      },
    ]);
    expect(fault.id).toBe("BSC-1:Max Pack Temp");
    expect(fault.title).toBe("Rack over-temperature");
    expect(fault.sev).toBe("alarm");
    expect(fault.state).toBe("active");
    expect(fault.acked).toBe(true);
    expect(fault.ackedBy).toBe("operator");
  });

  it("kapanmış alarm → resolved fault", () => {
    const [fault] = alarmsToFaults([
      {
        deviceId: "HVAC-1",
        alarmName: "Low Temperature Alarm",
        severity: "warning",
        active: false,
        resolved: true,
        endedAt: "2026-12-03T11:00:00Z",
      },
    ]);
    expect(fault.state).toBe("resolved");
    expect(fault.sev).toBe("warn");
  });
});

describe("buildLiveStationState — istasyon eşleme", () => {
  const station = {
    key: "bess1",
    units: [1, 2],
    feeders: { A: { cell: "H04", units: [1] }, B: { cell: "H05", units: [2] } },
    pcs: ["PCS-1", "PCS-2", "PCS-3", "PCS-4"],
  };
  const data = {
    "container-1:BSC-1": rows(["BSC SOC", 55]),
    "container-1:BSC-2": rows(["BSC SOC", 57]),
    "container-2:BSC-1": rows(["BSC SOC", 60]),
    "container-2:BSC-2": rows(["BSC SOC", 62]),
    "PCS-1": rows(["PCS Operation Status", 1]),
    "PCS-2": rows(["PCS Operation Status", 2]),
    "PCS-3": rows(["PCS Operation Status", 3]),
    "PCS-4": rows(["PCS Operation Status", 1]),
    "container-1:HVAC-1": rows(["Equipment Status", 1]),
  };
  const rowsOf = (id) => data[id] ?? [];

  it("ünite bank/PCS/HVAC ve fider eşlemesi", () => {
    const state = buildLiveStationState({ station, derived: { ready: true }, alarms: [], rowsOf });
    expect(state.units).toHaveLength(2);
    expect(state.units[0].feeder).toBe("A");
    expect(state.units[0].banks.map((b) => b.soc)).toEqual([55, 57]);
    expect(state.units[0].pcs.map((p) => p.stateText)).toEqual(["Standby", "Charging"]);
    expect(state.units[1].pcs.map((p) => p.stateText)).toEqual(["Discharging", "Standby"]);
    expect(state.units[0].hvac).toHaveLength(1);
    expect(state.derived).toEqual({ ready: true });
  });

  it("veri olmayan cihaz listeye eklenmez", () => {
    const state = buildLiveStationState({
      station: { key: "bess1", units: [1], feeders: {}, pcs: [] },
      rowsOf: () => [],
    });
    expect(state.units[0].banks).toHaveLength(0);
    expect(state.units[0].pcs).toHaveLength(0);
    expect(state.units[0].hvac).toHaveLength(0);
  });

  it("RMU H02 pozisyonu MV ayırıcısından gelir (PCS AC şalteri değil)", () => {
    const data2 = {
      ...data,
      "DEMO-MV-1": rows(["H02 Breaker", 0], ["H04 Breaker", 1], ["H05 Breaker", 1]),
    };
    const state = buildLiveStationState({
      station: { ...station, mvDeviceId: "DEMO-MV-1" },
      rowsOf: (id) => data2[id] ?? [],
    });
    expect(state.units[0].rmu.H02).toBe("open");
    expect(state.units[0].rmu.H01).toBe("closed");
  });

  it("alarmlar fault şekline çevrilir", () => {
    const state = buildLiveStationState({
      station,
      alarms: [
        { deviceId: "BSC-1", alarmName: "Max Pack Temp", severity: "error", active: true, resolved: false },
      ],
      rowsOf,
    });
    expect(state.faults).toHaveLength(1);
    expect(state.faults[0].state).toBe("active");
  });
});

describe("alarmsForStation — alarmları istasyona göre ayırır", () => {
  const bess1 = { key: "bess1", units: [1, 2], pcs: ["PCS-1", "PCS-2", "PCS-3", "PCS-4"], mvDeviceId: "DEMO-MV-1" };
  const bess2 = { key: "bess2", units: [3, 4], pcs: ["PCS-5", "PCS-6", "PCS-7", "PCS-8"], mvDeviceId: "DEMO-MV-2" };
  const allStationDeviceIds = new Set([...bess1.pcs, bess1.mvDeviceId, ...bess2.pcs, bess2.mvDeviceId]);
  const alarms = [
    { deviceId: "PCS-1", alarmName: "PCS Fault Status" },
    { deviceId: "DEMO-MV-2", alarmName: "MV Alarm" },
    { deviceId: "container-3:BSC-1", alarmName: "BSC Alarm" },
    { deviceId: "SERVICE", alarmName: "Site Alarm" },
  ];

  it("yalnız istasyonun PCS/MV/konteyner alarmları kalır", () => {
    expect(alarmsForStation(alarms, bess1, { allStationDeviceIds }).map((a) => a.deviceId))
      .toEqual(["PCS-1"]);
    expect(alarmsForStation(alarms, bess2, { allStationDeviceIds }).map((a) => a.deviceId))
      .toEqual(["DEMO-MV-2", "container-3:BSC-1"]);
  });

  it("saha-geneli alarm yalnız ilk istasyonda kalır (rozet çift saymaz)", () => {
    expect(alarmsForStation(alarms, bess1, { allStationDeviceIds, includeUnmatched: true }).map((a) => a.deviceId))
      .toEqual(["PCS-1", "SERVICE"]);
    expect(alarmsForStation(alarms, bess2, { allStationDeviceIds, includeUnmatched: false }).map((a) => a.deviceId))
      .toEqual(["DEMO-MV-2", "container-3:BSC-1"]);
  });
});
