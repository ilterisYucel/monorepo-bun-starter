import { describe, it, expect } from "vitest";
import { pcsBankGroups, pcsReady, pcsGroupCap, pcsGroupEnergy } from "./pcs-groups";

const wattoxUnit = {
  n: 1,
  banks: [
    { id: "A", online: 8, soc: 60, cap: 2.5, chgLimit: 1.0, disLimit: 0.8 },
    { id: "B", online: 8, soc: 70, cap: 2.5, chgLimit: 1.2, disLimit: 0.9 },
  ],
  pcs: [
    { id: "A", state: "stby", limited: false },
    { id: "B", state: "stby", limited: false },
  ],
};

const peUnit = {
  n: 1,
  banks: [
    { id: "A", online: 8, soc: 60, cap: 2.5, chgLimit: 1.0, disLimit: 0.8 },
    { id: "B", online: 8, soc: 70, cap: 2.5, chgLimit: 1.2, disLimit: 0.9 },
  ],
  pcs: [{ id: "A", state: "stby", limited: false }],
};

describe("pcsBankGroups — saha kompozisyonu", () => {
  it("Wattox: 2 PCS ↔ 2 banka bire bir eşleşir", () => {
    const groups = pcsBankGroups(wattoxUnit);
    expect(groups).toHaveLength(2);
    expect(groups[0].banks.map((b) => b.id)).toEqual(["A"]);
    expect(groups[1].banks.map((b) => b.id)).toEqual(["B"]);
  });

  it("PE BCI: 1 PCS ↔ 2 banka birlikte gruplanır", () => {
    const groups = pcsBankGroups(peUnit);
    expect(groups).toHaveLength(1);
    expect(groups[0].banks.map((b) => b.id)).toEqual(["A", "B"]);
  });

  it("pcs yoksa boş dizi (crash yok)", () => {
    expect(pcsBankGroups({ banks: peUnit.banks, pcs: [] })).toEqual([]);
    expect(pcsBankGroups({})).toEqual([]);
  });
});

describe("pcsReady / pcsGroupCap / pcsGroupEnergy", () => {
  it("fault/off/undefined durumda hazır değil; online banka şartı", () => {
    const [g] = pcsBankGroups(peUnit);
    expect(pcsReady(peUnit, g)).toBe(true);
    expect(pcsReady(peUnit, { ...g, pcs: { state: "fault" } })).toBe(false);
    expect(pcsReady(peUnit, { ...g, pcs: { state: "off" } })).toBe(false);
    expect(pcsReady(peUnit, { ...g, pcs: { state: undefined } })).toBe(true);
    expect(
      pcsReady(peUnit, { ...g, banks: [{ online: 0 }, { online: 0 }] }),
    ).toBe(false);
  });

  it("PE: tek PCS'in sınırı iki bankanın BSC limitleri toplamıyla min'lenir", () => {
    const [g] = pcsBankGroups(peUnit);
    expect(pcsGroupCap(g, 1.725, "chg")).toBeCloseTo(1.725); // 2.2 → PCS 1.725
    expect(pcsGroupCap({ ...g, banks: [{ online: 8, chgLimit: 0.4 }, { online: 0, chgLimit: 5 }] }, 1.725, "chg")).toBeCloseTo(0.4);
    expect(pcsGroupCap({ ...g, pcs: { limited: true } }, 1.725, "dis")).toBeCloseTo(1.725 / 2);
  });

  it("Wattox: her PCS kendi bankasının limitiyle sınırlı", () => {
    const [a, b] = pcsBankGroups(wattoxUnit);
    expect(pcsGroupCap(a, 1.725, "chg")).toBeCloseTo(1.0);
    expect(pcsGroupCap(b, 1.725, "dis")).toBeCloseTo(0.9);
  });

  it("PE: SOC ortalaması ve MWh toplamı iki bankayı kapsar", () => {
    const [g] = pcsBankGroups(peUnit);
    expect(pcsGroupEnergy(g)).toEqual({ soc: 65, mwh: 5 });
  });
});
