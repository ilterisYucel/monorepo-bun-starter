import { describe, expect, it } from "vitest";
import { buildMarketDay } from "./market.js";

const hours = () => new Map([...Array(24).keys()].map((h) => [h, 100 + h]));

describe("buildMarketDay — EPİAŞ seri seti (K9)", () => {
  it("üç seri 24 saati tam ise gerçek gün üretir", () => {
    const day = buildMarketDay({ ptf: hours(), gip_wap: hours(), smf: hours() }, 4500);
    expect(day).not.toBeNull();
    expect(day.synthetic).toBe(false);
    expect(day.hours).toHaveLength(24);
    expect(day.hours[3].ptf).toBe(103);
    expect(day.hours[0].dir).toBeNull();
  });

  it("maxPrice üstünü sınırlar", () => {
    const map = new Map([...Array(24).keys()].map((h) => [h, 9999]));
    const day = buildMarketDay({ ptf: map, gip_wap: map, smf: map }, 4500);
    expect(day.hours[0].ptf).toBe(4500);
  });

  it("yalnız PTF varsa gün üretilir; SMF/GİP eksik saatleri null kalır", () => {
    const day = buildMarketDay({ ptf: hours() }, 4500);
    expect(day).not.toBeNull();
    expect(day.synthetic).toBe(false);
    expect(day.hours[3].ptf).toBe(103);
    expect(day.hours[3].gip).toBeNull();
    expect(day.hours[3].smf).toBeNull();
  });

  it("kısmi SMF: yalnız yayınlanmış saatler dolu, sonrası null", () => {
    const smf = new Map([...Array(12).keys()].map((h) => [h, 300 + h]));
    const day = buildMarketDay({ ptf: hours(), gip_wap: hours(), smf }, 4500);
    expect(day.hours[11].smf).toBe(311);
    expect(day.hours[12].smf).toBeNull();
  });

  it("PTF'de hiç nokta yoksa null (sentetik sete düşer)", () => {
    expect(buildMarketDay({ ptf: new Map(), gip_wap: hours(), smf: hours() }, 4500)).toBeNull();
    expect(buildMarketDay({ gip_wap: hours(), smf: hours() }, 4500)).toBeNull();
  });
});
