import { describe, it, expect } from "vitest";
import { PullHealth } from "./pull-health";

/** AK-1.5 — çekim sağlığı eşik/cooldown (SAHA-OTONOM-CEKICI SPEC). */
describe("PullHealth", () => {
  it("AK-1.5 — %50+ hata ve ≥20 örnek → uyarı; cooldown sonrası yeniden", () => {
    let now = 1_000_000;
    const health = new PullHealth({ now: () => now, alertCooldownMs: 60_000 });
    for (let i = 0; i < 10; i += 1) health.record(true);
    for (let i = 0; i < 10; i += 1) health.record(false);
    expect(health.shouldAlert()).toBe(true);
    health.reset();
    expect(health.shouldAlert()).toBe(false);
    expect(health.snapshot()).toMatchObject({ total: 0, failed: 0 });
    // cooldown içinde yeni pencere dolsa da uyarı yok
    for (let i = 0; i < 20; i += 1) health.record(false);
    expect(health.shouldAlert()).toBe(false);
    now += 60_001;
    expect(health.shouldAlert()).toBe(true);
  });

  it("örnek sayısı eşiğin altındayken uyarı yok", () => {
    const health = new PullHealth({ minSamples: 20 });
    for (let i = 0; i < 19; i += 1) health.record(false);
    expect(health.shouldAlert()).toBe(false);
    health.record(false);
    expect(health.shouldAlert()).toBe(true);
  });

  it("hata oranı eşiğin altındaysa uyarı yok", () => {
    const health = new PullHealth({ minSamples: 10, failureRateThreshold: 0.5 });
    for (let i = 0; i < 6; i += 1) health.record(true);
    for (let i = 0; i < 4; i += 1) health.record(false);
    expect(health.snapshot().failureRate).toBeCloseTo(0.4);
    expect(health.shouldAlert()).toBe(false);
  });
});
