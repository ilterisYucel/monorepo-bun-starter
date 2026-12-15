import { describe, expect, it } from "vitest";
import { hhmm, timeOfDay } from "../clock.js";

describe("clock — yerel saat gösterimi", () => {
  it("canlı epoch değerini UTC değil yerel saatle yazar", () => {
    const local = new Date(2026, 11, 15, 16, 29, 50);
    expect(hhmm(local.getTime() / 1000)).toBe("16:29");
    expect(timeOfDay(local.getTime() / 1000)).toBe(16 * 3600 + 29 * 60 + 50);
  });
  it("demo saniyesini olduğu gibi yazar (gün taşması dahil)", () => {
    expect(hhmm(86400 + 13 * 3600 + 5 * 60)).toBe("13:05");
    expect(hhmm(-3600)).toBe("23:00");
  });
});
