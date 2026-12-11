import { describe, expect, it } from "vitest";
import { buildEmsState, deviceKind, emsFaults, rowsByDevice } from "./ems.js";

const row = (deviceId, name, value, unit = "") => ({ deviceId, name, value, unit });

function bscRows(prefix, soc = 55, state = 3) {
  return [
    row(prefix, "BSC SOC", soc),
    row(prefix, "BSC SOH", 99),
    row(prefix, "BSC DC Voltage", 1360),
    row(prefix, "BSC DC Current", 10),
    row(prefix, "Max Pack Temp", 31.5),
    row(prefix, "Min Pack Temp", 28.2),
    row(prefix, "BSC State", state),
    row(prefix, "Online Rack No", 8),
    row(prefix, "Charge Power Limit", 1760),
    row(prefix, "Discharge Power Limit", 1760),
  ];
}

describe("rowsByDevice / deviceKind / emsFaults", () => {
  it("satırları deviceId'ye göre gruplar; bozuk satırı atlar", () => {
    const map = rowsByDevice([row("BSC-1", "BSC SOC", 1), { deviceId: "BSC-1" }, null]);
    expect(map["BSC-1"]).toHaveLength(1);
  });

  it("cihaz kimliğini fault türüne çevirir", () => {
    expect(deviceKind("BSC-1")).toBe("bsc");
    expect(deviceKind("HVAC-3")).toBe("hvac");
    expect(deviceKind("FSS-1")).toBe("fss");
    expect(deviceKind("PM5340-1")).toBe("aux");
  });

  it("alarmları konsol fault şekline çevirir (kind + unit)", () => {
    const faults = emsFaults([
      { deviceId: "HVAC-2", alarmName: "HVAC Alarm", active: true, severity: "error" },
    ]);
    expect(faults[0]).toMatchObject({ deviceId: "HVAC-2", kind: "hvac", unit: 1 });
  });
});

describe("buildEmsState — canlı telemetri → konsol state", () => {
  const rows = [
    ...bscRows("BSC-1", 55),
    ...bscRows("BSC-2", 57),
    row("HVAC-1", "Equipment Status", 2),
    row("PM5340-1", "Voltage L-N Avg", 231),
    row("PM5340-1", "Frequency", 50),
    row("PM5340-1", "Active Power Total", 12),
  ];

  it("bankalar, HVAC, AUX ve site durumu eşlenir", () => {
    const state = buildEmsState({ rows, alarms: [], logs: [], now: 1000 });
    const unit = state.units[0];
    expect(unit).toMatchObject({ n: 1, mode: "normal", feeder: "A" });
    expect(unit.banks.map((b) => b.id)).toEqual(["A", "B"]);
    expect(unit.banks[0].soc).toBe(55);
    expect(unit.banks[0].rk).toHaveLength(8);
    // Raf satırı yoksa iskelet (undefined) — "Rack temperatures" satırı 8 yuva bekler.
    expect(unit.banks[0].racks).toHaveLength(8);
    expect(unit.hvac).toHaveLength(8);
    expect(unit.hvac[0]).toMatchObject({ id: 1, section: 1, powered: true });
    // Yalnız HVAC-1 satırı geldi → diğer 7 yuva iskelet (veri yok).
    expect(unit.hvac[7]).toMatchObject({ id: 8, powered: false });
    expect(state.aux).toMatchObject({ live: true, v: 231, hz: 50, kW: 12 });
    expect(state.site.status).toBe("Ready");
    expect(state.clock).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it("raf telemetrisi geldiğinde racks SAYI dizisi olur (mimic bekler)", () => {
    const rackRows = Array.from({ length: 8 }, (_, r) => [
      row("BSC-1", `Rack State R${r + 1}`, 9),
      row("BSC-1", `Rack SOC R${r + 1}`, 55),
      row("BSC-1", `Rack Max Pack Temp R${r + 1}`, 31 + r / 10),
    ]).flat();
    const state = buildEmsState({ rows: [...bscRows("BSC-1"), ...rackRows, ...bscRows("BSC-2")], alarms: [], logs: [], now: 1 });
    const racks = state.units[0].banks[0].racks;
    expect(racks).toHaveLength(8);
    expect(racks.every((t) => typeof t === "number")).toBe(true);
    expect(state.units[0].banks[0].rk[0]).toMatchObject({ mc: true });
  });

  it("veri yokken İSKELET üretilir (2 banka + 8 HVAC); sentetik DEĞER yok", () => {
    const state = buildEmsState({ rows: [], alarms: [], logs: [], now: 1000 });
    const unit = state.units[0];
    expect(unit.banks.map((b) => b.id)).toEqual(["A", "B"]);
    expect(unit.banks[0].soc).toBeUndefined();
    expect(unit.banks[0].rk).toHaveLength(8);
    expect(unit.banks[0].rk[0].mc).toBe(false);
    expect(unit.hvac).toHaveLength(8);
    expect(unit.hvac[0].powered).toBe(false);
    expect(state.site.status).toBe("Stopped");
    expect(state.aux.live).toBe(false);
  });

  it("BSC Manual → maintenance modu; aktif BSC arızası → isolated", () => {
    const manual = buildEmsState({ rows: [...bscRows("BSC-1", 55, 5), ...bscRows("BSC-2", 55, 5)], alarms: [], logs: [], now: 1 });
    expect(manual.units[0].mode).toBe("maintenance");
    const faulted = buildEmsState({
      rows: [...bscRows("BSC-1", 55, 3), ...bscRows("BSC-2", 55, 3)],
      alarms: [{ deviceId: "BSC-1", alarmName: "BSC Fault", active: true, severity: "error" }],
      logs: [],
      now: 1,
    });
    expect(faulted.units[0].mode).toBe("isolated");
    expect(faulted.faults[0].kind).toBe("bsc");
  });

  it("koşu kayıtları olay günlüğüne düşer (A2)", () => {
    const state = buildEmsState({
      rows: [],
      alarms: [],
      logs: [],
      runs: [
        { name: "fl01_start", status: "completed", startedAt: "2026-12-07T10:00:00Z", createdBy: "admin" },
        { name: "bsc_stop", status: "failed", startedAt: "2026-12-07T10:05:00Z", createdBy: "system" },
      ],
      now: 1,
    });
    expect(state.log[0]).toMatchObject({ msg: "bsc_stop failed", sev: "alarm", by: "system" });
    expect(state.log[1]).toMatchObject({ msg: "fl01_start completed", sev: "info", by: "admin" });
  });

  it("loglar konsol satırına çevrilir (severity + mesaj)", () => {
    const state = buildEmsState({
      rows: [],
      alarms: [],
      logs: [
        { timestamp: "2026-12-07T10:00:00Z", level: "warn", message: "[run] test", service: "web-service" },
        { timestamp: "2026-12-07T10:01:00Z", level: "info", message: "ok", service: "device-service" },
      ],
      now: 1,
    });
    // En yeni önce (10:01 info → 10:00 warn).
    expect(state.log[0]).toMatchObject({ sev: "info", msg: "ok", by: "device-service" });
    expect(state.log[1]).toMatchObject({ sev: "warn", msg: "test", by: "web-service" });
  });
});
