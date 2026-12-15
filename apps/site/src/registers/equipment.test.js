import { describe, expect, it } from "vitest";
import { EQUIPMENT, PE_BCI_REGISTERS } from "./equipment.js";
import { FAMILIES, codeOf, findRegister, searchScope } from "../../demo/history-view.js";
import PE_BCI from "../../../../configs/pe-bci-pcs.json";

describe("ekipman başına register listesi", () => {
  it("her ekipmanda kod ve kimlik benzersizdir, ilk register listede vardır", () => {
    for (const [key, e] of Object.entries(EQUIPMENT)) {
      expect(new Set(e.regs.map((r) => r.code)).size, key).toBe(e.regs.length);
      expect(new Set(e.regs.map((r) => r.id)).size, key).toBe(e.regs.length);
      expect(e.regs.some((r) => r.id === e.first), key).toBe(true);
    }
  });
  it("PE PCS listesi BCI config'indeki her adresi içerir", () => {
    expect(new Set(PE_BCI_REGISTERS.map((r) => r.addr))).toEqual(new Set(PE_BCI.telemetry.map((t) => t.registerAddress)));
    expect(PE_BCI_REGISTERS.filter((r) => r.addr === 250).map((r) => r.code)).toEqual(["250", "250 kW"]);
  });
  it("PCS seçiliyken BSC register'ı bulunmaz", () => {
    expect(findRegister("30055", "pe", searchScope("pe"))).toBeNull();
    expect(findRegister("30055", "pcs", searchScope("pcs"))).toBeNull();
    expect(findRegister("30055", "bsc", searchScope("bsc")).fam).toBe("bsc");
  });
  it("listedeki her kod kendi register'ını açar", () => {
    for (const [key, e] of Object.entries(EQUIPMENT)) {
      for (const r of e.regs) expect(findRegister(codeOf(key, r), key, searchScope(key)).reg.id).toBe(r.id);
    }
  });
  it("BSC aramasında rack adresi de çözülür", () => {
    expect(findRegister("+58", "bsc", searchScope("bsc")).fam).toBe("rack");
    expect(FAMILIES.bsc.regs.length).toBeGreaterThan(0);
  });
  it("cihaz kimliği konteynere göre değişir", () => {
    expect(EQUIPMENT.pe.dev(3).id).toBe("PCS-5");
    expect(EQUIPMENT.dcsw.dev(2, "B")).toMatchObject({ id: "CB-2", db: "container-2" });
  });
});
