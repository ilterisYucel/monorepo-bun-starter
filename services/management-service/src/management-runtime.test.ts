import { describe, expect, it, vi } from "vitest";
import type { ManagementHost } from "@gd-monorepo/management-runtime";
import { CycleSnapshotStore } from "./cycle-snapshot-store";
import { ManagementRuntime, MemoryExtensionStateStore } from "./management-runtime";

function store() {
  const s = new CycleSnapshotStore({ maxAgeMs: 60_000, now: () => 1_000 });
  s.record("BSC-1", [
    {
      name: "BSC SOC",
      value: 55,
      unit: "%",
      description: "SOC",
      timestamp: "2026-12-03T10:00:00Z",
      deviceId: "BSC-1",
      tags: { canonical: "soc" },
    },
  ]);
  return s;
}

function actions() {
  return {
    command: vi.fn(async () => ({ success: true })),
    maneuver: vi.fn(async () => ({ ok: true })),
    operation: vi.fn(async () => ({ ok: true })),
    log: vi.fn(async () => undefined),
    notify: vi.fn(async () => undefined),
  };
}

function extension(id: string, hooks: Partial<{
  activate: (host: ManagementHost) => Promise<void>;
  rebuild: (host: ManagementHost) => Promise<void>;
  onRule: (host: ManagementHost) => Promise<void>;
  onControl: (host: ManagementHost, ms: number) => Promise<void>;
  onLifecycle: (host: ManagementHost) => Promise<void>;
}> = {}) {
  return {
    manifest: { id, sdkVersion: ">=0.1.0 <1.0.0", tiers: ["site" as const] },
    activate: hooks.activate ?? (async () => undefined),
    ...(hooks.rebuild ? { rebuild: hooks.rebuild } : {}),
    ...(hooks.onRule ? { onRule: hooks.onRule } : {}),
    ...(hooks.onControl ? { onControl: hooks.onControl } : {}),
    ...(hooks.onLifecycle ? { onLifecycle: hooks.onLifecycle } : {}),
  };
}

describe("ManagementRuntime — çevrim + izolasyon (K3/K10)", () => {
  it("start activate + rebuild çağırır", async () => {
    const activated: string[] = [];
    const rebuilt: string[] = [];
    const runtime = new ManagementRuntime({
      tier: "site",
      snapshotStore: store(),
      actions: actions(),
      extensions: [
        extension("a", {
          activate: async (h) => { activated.push(h.tier); },
          rebuild: async () => { rebuilt.push("a"); },
        }),
      ],
    });
    await runtime.start();
    expect(activated).toEqual(["site"]);
    expect(rebuilt).toEqual(["a"]);
  });

  it("runCycle hook'ları sayar ve hatayı izole eder", async () => {
    const runtime = new ManagementRuntime({
      tier: "site",
      snapshotStore: store(),
      actions: actions(),
      extensions: [
        extension("ok", {
          onRule: async () => undefined,
          onControl: async () => undefined,
        }),
        extension("boom", {
          onRule: async () => { throw new Error("x"); },
          onLifecycle: async () => undefined,
        }),
      ],
    });
    await runtime.start();
    const report = await runtime.runCycle();
    expect(report.rules).toBe(2);
    expect(report.controls).toBe(1);
    expect(report.lifecycles).toBe(1);
    expect(report.errors).toBe(1);
  });

  it("host snapshot canonical ve latest erişimi verir", async () => {
    let seen: unknown;
    let latest: unknown;
    let devices: unknown;
    const runtime = new ManagementRuntime({
      tier: "site",
      snapshotStore: store(),
      actions: actions(),
      extensions: [
        extension("a", {
          onControl: async (host) => {
            seen = host.snapshot.get("BSC-1", "soc");
            latest = host.snapshot.latest("BSC-1");
            devices = host.snapshot.devices();
          },
        }),
      ],
    });
    await runtime.start();
    await runtime.runCycle();
    expect(seen).toBe(55);
    expect((latest as Array<{ name: string }>)[0]?.name).toBe("BSC SOC");
    expect(devices).toEqual(["BSC-1"]);
  });

  it("host derived portu ve snapshot enumerasyonu sağlar", async () => {
    let derivedStore: unknown;
    const runtime = new ManagementRuntime({
      tier: "site",
      fieldId: "field-1",
      snapshotStore: store(),
      actions: actions(),
      extensions: [
        extension("a", {
          onControl: async (host) => {
            await host.derived.put("bess1", { poiMW: 5 });
            derivedStore = await host.derived.get("bess1");
            expect(host.snapshot.devices()).toContain("BSC-1");
          },
        }),
      ],
    });
    await runtime.start();
    await runtime.runCycle();
    expect(derivedStore).toEqual({ poiMW: 5 });
  });

  it("paramsProvider her çevrimde tazelenir", async () => {
    const seen: unknown[] = [];
    let counter = 0;
    const runtime = new ManagementRuntime({
      tier: "site",
      snapshotStore: store(),
      actions: actions(),
      paramsProvider: async () => ({ seq: counter++ }),
      extensions: [
        extension("a", {
          onControl: async (host) => {
            seen.push(host.params.seq);
          },
        }),
      ],
    });
    await runtime.start();
    await runtime.runCycle();
    await runtime.runCycle();
    // start() bir kez, her çevrim bir kez tazeler → çevrimlerde 1 ve 2 görülür.
    expect(seen).toEqual([1, 2]);
  });

  it("extraSnapshot container satırlarını kompozit kimlikle birleştirir", async () => {
    let seen: unknown;
    const extra = new Map([
      ["container-1:BSC-1", [{ name: "BSC SOC", value: 55, timestamp: "2026-12-03T10:00:00Z" }]],
    ]);
    const runtime = new ManagementRuntime({
      tier: "site",
      snapshotStore: store(),
      actions: actions(),
      extraSnapshot: () => extra,
      extensions: [
        extension("a", {
          onControl: async (host) => {
            seen = host.snapshot.get("container-1:BSC-1", "BSC SOC");
            expect(host.snapshot.devices()).toContain("container-1:BSC-1");
            expect(host.snapshot.latest("container-1:BSC-1")[0]?.name).toBe("BSC SOC");
          },
        }),
      ],
    });
    await runtime.start();
    await runtime.runCycle();
    expect(seen).toBe(55);
  });

  it("start paramsProvider ile tazeler (activate doğru params görür)", async () => {
    let seen: unknown;
    const runtime = new ManagementRuntime({
      tier: "site",
      snapshotStore: store(),
      actions: actions(),
      paramsProvider: async () => ({ gdPmsSite: { stations: [] } }),
      extensions: [
        extension("a", {
          activate: async (host) => {
            seen = host.params.gdPmsSite;
          },
        }),
      ],
    });
    await runtime.start();
    expect(seen).toEqual({ stations: [] });
  });

  it("activate başarısızsa sonraki çevrimde yeniden denenir", async () => {
    let attempts = 0;
    const runtime = new ManagementRuntime({
      tier: "site",
      snapshotStore: store(),
      actions: actions(),
      paramsProvider: async () => ({ ok: true }),
      extensions: [
        extension("a", {
          activate: async () => {
            attempts += 1;
            if (attempts === 1) throw new Error("params henüz yok");
          },
        }),
      ],
    });
    await runtime.start();
    await runtime.runCycle();
    expect(attempts).toBe(2);
  });

  it("start edilmeden runCycle boş rapor döner", async () => {
    const runtime = new ManagementRuntime({
      tier: "site",
      snapshotStore: store(),
      actions: actions(),
    });
    expect(await runtime.runCycle()).toEqual({
      rules: 0,
      controls: 0,
      lifecycles: 0,
      errors: 0,
    });
  });
});

describe("MemoryExtensionStateStore", () => {
  it("get/put/delete çalışır", async () => {
    const state = new MemoryExtensionStateStore();
    await state.put("k", { a: 1 });
    expect(await state.get("k")).toEqual({ a: 1 });
    await state.delete("k");
    expect(await state.get("k")).toBeUndefined();
  });
});
