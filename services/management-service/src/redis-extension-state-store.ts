// RedisExtensionStateStore — extension durumunun kalıcı deposu (A1: v1).
// Anahtar aralığı: `management:ext:<key>`; değerler JSON olarak saklanır.
import type { ExtensionStateStore } from "@gd-monorepo/management-runtime";

/** Test edilebilirlik için dar Redis yüzeyi (node-redis ile uyumlu). */
export interface RedisLikeClient {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  del(key: string): Promise<number>;
}

export class RedisExtensionStateStore implements ExtensionStateStore {
  constructor(
    private readonly client: RedisLikeClient,
    private readonly prefix = "management:ext:",
  ) {}

  async get<T = unknown>(key: string): Promise<T | undefined> {
    const raw = await this.client.get(this.prefix + key);
    if (raw === null || raw === undefined) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      // Bozuk değer: durum kaybı olarak davran — extension yeniden inşa eder.
      return undefined;
    }
  }

  async put(key: string, value: unknown): Promise<void> {
    await this.client.set(this.prefix + key, JSON.stringify(value));
  }

  async delete(key: string): Promise<void> {
    await this.client.del(this.prefix + key);
  }
}
