import { describe, expect, it } from "vitest";
import { apiUrl } from "./api.js";

describe("apiUrl — document-relative yol (iframe/tünel uyumu)", () => {
  it("leading slash atılır → /containers/<cid>/ui/ altında doğru çözülür", () => {
    expect(apiUrl("/api/unified/alarms")).toBe("api/unified/alarms");
    expect(apiUrl("api/logs")).toBe("api/logs");
    expect(apiUrl("//api/x")).toBe("api/x");
    expect(apiUrl(undefined)).toBe("");
  });
});
