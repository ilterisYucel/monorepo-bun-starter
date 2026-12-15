import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { AutonomousPuller } from "./autonomous-puller";

/** AK-1.x — otonom çekici (SAHA-OTONOM-CEKICI SPEC). */
describe("AutonomousPuller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const connected = (ids: string[]) => () =>
    new Map(ids.map((id) => [id, "connected"] as const));

  it("AK-1.1 — UI oturumu olmadan connected peer'ları periyodik çeker", async () => {
    const calls: string[] = [];
    const puller = new AutonomousPuller(
      { intervalMs: 2000, tickMs: 500, parallel: 4 },
      {
        statuses: connected(["c-1", "c-2"]),
        latestQuery: async (id) => {
          calls.push(id);
          return [];
        },
      },
    );
    puller.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls.filter((id) => id === "c-1").length).toBeGreaterThanOrEqual(2);
    expect(calls.filter((id) => id === "c-2").length).toBeGreaterThanOrEqual(2);
    puller.stop();
  });

  it("AK-1.2 — uçuşta istek sayısı ≤ parallel (40 peer, 4 paralel)", async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `c-${i + 1}`);
    let started = 0;
    const puller = new AutonomousPuller(
      { intervalMs: 1000, tickMs: 100, parallel: 4 },
      {
        statuses: connected(ids),
        latestQuery: () => {
          started += 1;
          return new Promise<unknown>(() => undefined); // hiç bitmez
        },
      },
    );
    puller.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(puller.inFlightCount()).toBe(4);
    expect(started).toBe(4);
    puller.stop();
  });

  it("AK-1.3 — kadans: interval 2 sn, 10 sn'de peer başına ~5-6 çekim", async () => {
    const calls: Record<string, number> = { "c-1": 0 };
    const puller = new AutonomousPuller(
      { intervalMs: 2000, tickMs: 500, parallel: 4 },
      {
        statuses: connected(["c-1"]),
        latestQuery: async () => {
          calls["c-1"] = (calls["c-1"] ?? 0) + 1;
        },
      },
    );
    puller.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls["c-1"]).toBeGreaterThanOrEqual(5);
    expect(calls["c-1"]).toBeLessThanOrEqual(6);
    puller.stop();
  });

  it("AK-1.4 — hatalı/yavaş peer kuyruğu kilitlemez, sonuç raporlanır", async () => {
    const results: Array<{ id: string; ok: boolean }> = [];
    const calls: string[] = [];
    const puller = new AutonomousPuller(
      { intervalMs: 1000, tickMs: 100, parallel: 2 },
      {
        statuses: connected(["slow", "fast"]),
        latestQuery: (id) => {
          calls.push(id);
          return id === "slow" ? Promise.reject(new Error("timeout")) : Promise.resolve([]);
        },
        onResult: (id, ok) => results.push({ id, ok }),
      },
    );
    puller.start();
    await vi.advanceTimersByTimeAsync(1200);
    expect(results.some((r) => r.id === "slow" && r.ok === false)).toBe(true);
    expect(calls.filter((id) => id === "fast").length).toBeGreaterThanOrEqual(1);
    puller.stop();
  });

  it("bağlı olmayan (idle/stale) peer çekilmez", async () => {
    const calls: string[] = [];
    const puller = new AutonomousPuller(
      { intervalMs: 500, tickMs: 100 },
      {
        statuses: () => new Map([["c-1", "idle"], ["c-2", "stale"], ["c-3", "connected"]]),
        latestQuery: async (id) => {
          calls.push(id);
        },
      },
    );
    puller.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.every((id) => id === "c-3")).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    puller.stop();
  });
});

describe("AutonomousPuller — sınırlar ve yaşam döngüsü", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("interval/parallel sınırları uygulanır (interval<100→100, parallel<1→1)", async () => {
    const ids = ["c-1", "c-2", "c-3"];
    let calls = 0;
    const puller = new AutonomousPuller(
      { intervalMs: 10, parallel: 0, tickMs: 100 },
      {
        statuses: () => new Map(ids.map((id) => [id, "connected"] as const)),
        latestQuery: () => {
          calls += 1;
          return new Promise<unknown>(() => undefined);
        },
      },
    );
    puller.start();
    await vi.advanceTimersByTimeAsync(500);
    // parallel 1'e kırpıldı → aynı anda tek peer
    expect(puller.inFlightCount()).toBe(1);
    expect(calls).toBe(1);
    puller.stop();
  });

  it("stop() sonrası çekim durur; start() idempotenttir", async () => {
    let calls = 0;
    const puller = new AutonomousPuller(
      { intervalMs: 100, tickMs: 100 },
      {
        statuses: () => new Map([["c-1", "connected"]]),
        latestQuery: async () => {
          calls += 1;
        },
      },
    );
    puller.start();
    puller.start(); // ikinci start timer çoğaltmamalı
    await vi.advanceTimersByTimeAsync(350);
    const afterFirst = calls;
    expect(afterFirst).toBeGreaterThanOrEqual(2);
    expect(afterFirst).toBeLessThanOrEqual(5); // çift timer olsaydı ~2x olurdu
    puller.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(afterFirst);
  });

  it("lastPulledAt çekim sonrası dolar; uçuşta peer tekrar çekilmez", async () => {
    let resolvePull: (() => void) | undefined;
    let calls = 0;
    const puller = new AutonomousPuller(
      { intervalMs: 100, tickMs: 100, parallel: 4 },
      {
        statuses: () => new Map([["c-1", "connected"]]),
        latestQuery: () => {
          calls += 1;
          return new Promise<unknown>((resolve) => {
            resolvePull = () => resolve([]);
          });
        },
      },
    );
    puller.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toBe(1); // uçuşta → tekrar başlatılmaz
    expect(puller.lastPulledAt("c-1")).toBeUndefined(); // henüz bitmedi
    resolvePull?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(puller.lastPulledAt("c-1")).toBeTypeOf("number");
    puller.stop();
  });

  it("enjekte edilen zamanlayıcı fonksiyonları kullanılır", () => {
    const setFn = vi.fn(() => 42 as unknown as ReturnType<typeof setInterval>);
    const clearFn = vi.fn();
    const puller = new AutonomousPuller(
      { setIntervalFn: setFn, clearIntervalFn: clearFn },
      { statuses: () => new Map(), latestQuery: async () => [] },
    );
    puller.start();
    expect(setFn).toHaveBeenCalledTimes(1);
    puller.stop();
    expect(clearFn).toHaveBeenCalledWith(42);
  });

  it("onResult verilmezse hata yutulur ve çekim sürer", async () => {
    let calls = 0;
    const puller = new AutonomousPuller(
      { intervalMs: 100, tickMs: 100 },
      {
        statuses: () => new Map([["c-1", "connected"]]),
        latestQuery: async () => {
          calls += 1;
          throw new Error("boom");
        },
      },
    );
    puller.start();
    await vi.advanceTimersByTimeAsync(350);
    expect(calls).toBeGreaterThanOrEqual(2);
    puller.stop();
  });
});
