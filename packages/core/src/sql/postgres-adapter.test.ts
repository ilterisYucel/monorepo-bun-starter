import { describe, it, expect, vi } from "vitest";

const state = vi.hoisted(() => ({
  lastPool: undefined as unknown as {
    handlers: Map<string, (error: Error) => void>;
    emit: (event: string, error: Error) => void;
    end: ReturnType<typeof vi.fn>;
  },
}));

vi.mock("pg", () => {
  class Pool {
    handlers = new Map<string, (error: Error) => void>();
    connect = vi.fn(async () => ({ release: vi.fn() }));
    end = vi.fn(async () => undefined);
    constructor() {
      state.lastPool = this as unknown as typeof state.lastPool;
    }
    on(event: string, callback: (error: Error) => void): this {
      this.handlers.set(event, callback);
      return this;
    }
    emit(event: string, error: Error): void {
      const handler = this.handlers.get(event);
      if (handler === undefined) throw error;
      handler(error);
    }
  }
  return { Pool };
});

import { PostgresAdapter } from "./postgres-adapter";

const CONFIG = {
  host: "localhost",
  port: 5432,
  user: "postgres",
  password: "x",
  database: "battery",
};

describe("PostgresAdapter — havuz hata dayanikliligi", () => {
  it("boşta bağlantı kesilmesi (Pool 'error') süreci çökertmez, loglar", async () => {
    const adapter = new PostgresAdapter(CONFIG);
    await adapter.connect();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() =>
      state.lastPool.emit(
        "error",
        new Error("terminating connection (57P01)"),
      ),
    ).not.toThrow();
    expect(spy).toHaveBeenCalledWith(
      "[PostgresAdapter] Havuz baglanti hatasi:",
      "terminating connection (57P01)",
    );
    spy.mockRestore();
    await adapter.disconnect();
  });
});
