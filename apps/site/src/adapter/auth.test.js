import { describe, expect, it } from "vitest";
import { uiRole } from "./auth.js";

describe("uiRole — backend rolü → UI rolü (SPEC K10)", () => {
  it("admin → Admin, developer → Developer (2026-12-25)", () => {
    expect(uiRole("admin")).toBe("Admin");
    expect(uiRole("developer")).toBe("Developer");
  });

  it("teknik → Engineer (komut + configure üst kümesi)", () => {
    expect(uiRole("teknik")).toBe("Engineer");
  });

  it("guest ve boss → Viewer (en dar yetki)", () => {
    expect(uiRole("guest")).toBe("Viewer");
    expect(uiRole("boss")).toBe("Viewer");
  });

  it("bilinmeyen/boş rol → Viewer (fail-closed)", () => {
    expect(uiRole("unknown")).toBe("Viewer");
    expect(uiRole(undefined)).toBe("Viewer");
    expect(uiRole(null)).toBe("Viewer");
  });

  it("büyük/küçük harf duyarsızdır", () => {
    expect(uiRole("ADMIN")).toBe("Admin");
    expect(uiRole("Teknik")).toBe("Engineer");
  });
});
