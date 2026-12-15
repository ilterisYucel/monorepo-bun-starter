import { describe, expect, it } from "vitest";
import { buildPePcs, isPeRows } from "./pcs-pe.js";
import { buildPcs, buildLiveStationState } from "./snapshot.js";

const rows = (...pairs) => pairs.map(([name, value]) => ({ deviceId: "PCS-1", name, value, unit: "", timestamp: "2026-12-14T10:00:00Z" }));

describe("PE PCSK 4390 + BCI — UI parçası (SPEC SIMULATOR-PE-BCI)", () => {
  it("3003 + 76 satırları PE olarak tanınır; Wattox satırları tanınmaz", () => {
    expect(isPeRows(rows(["Inverter Status", 12], ["Start System", 1]))).toBe(true);
    expect(isPeRows(rows(["PCS Operation Status", 2]))).toBe(false);
  });

  it("ON + negatif şebeke gücü → şarj; pMW işareti Wattox ile aynı (+ deşarj)", () => {
    const p = buildPePcs(rows(["Inverter Status", 12], ["Start System", 1], ["Grid Active Power", -300], ["Busbar 1 Current", -104], ["Busbar 2 Current", -104], ["Busbar 1 Power", -152], ["Busbar 2 Power", -152]));
    expect(p.kind).toBe("pe-bci");
    expect(p.state).toBe("chg");
    expect(p.stateText).toBe("Charging");
    expect(p.pMW).toBeCloseTo(-0.3);
    expect(p.dcCurrent).toBe(-208);
    expect(p.acBreaker).toBe("closed");
    expect(p.bus).toHaveLength(2);
  });

  it("ON + ~0 kW → stby; 17 → fault + F56 metni; 2 → stop / AC açık", () => {
    expect(buildPePcs(rows(["Inverter Status", 12], ["Start System", 1], ["Grid Active Power", 0])).state).toBe("stby");
    const f = buildPePcs(rows(["Inverter Status", 17], ["Start System", 1], ["Inverter Fault", 56]));
    expect(f.state).toBe("fault");
    expect(f.faultText).toMatch(/F56/);
    const off = buildPePcs(rows(["Inverter Status", 2], ["Start System", 0]));
    expect(off.state).toBe("stop");
    expect(off.acBreaker).toBe("open");
  });

  it("buildPcs PE satırlarını PE kurucusuna yönlendirir", () => {
    expect(buildPcs(rows(["Inverter Status", 9], ["Start System", 1])).kind).toBe("pe-bci");
    expect(buildPcs(rows(["PCS Operation Status", 2])).kind).toBeUndefined();
  });

  it("istasyon PCS listesi PCS-1/3 → ünite başına tek PE PCS", () => {
    const pe = rows(["Inverter Status", 12], ["Start System", 1], ["Grid Active Power", 100]);
    const st = buildLiveStationState({
      station: { units: [1, 2], pcs: ["PCS-1", "PCS-3"], feeders: { A: { cell: "H04", units: [1, 2] } } },
      alarms: [],
      rowsOf: (id) => (id.startsWith("PCS-") ? pe : []),
    });
    expect(st.units.map((u) => u.pcs.length)).toEqual([1, 1]);
    expect(st.units[0].pcs[0].kind).toBe("pe-bci");
    expect(st.units[0].pcs[0].state).toBe("dis");
  });
});
