// RedisDerivedValueStore — türetilmiş "son durum" değerlerinin deposu.
// Anahtar şeması `@gd-monorepo/management-runtime#derivedKey` ile TEK kaynak.
import { derivedKey } from "@gd-monorepo/management-runtime";
import type { DerivedPayload, DerivedValueStore } from "@gd-monorepo/management-runtime";
import type { RedisLikeClient } from "./redis-extension-state-store";

export class RedisDerivedValueStore implements DerivedValueStore {
  constructor(private readonly client: RedisLikeClient) {}

  async put(fieldId: string, stationKey: string, payload: DerivedPayload): Promise<void> {
    await this.client.set(derivedKey(fieldId, stationKey), JSON.stringify(payload));
  }

  async get(fieldId: string, stationKey: string): Promise<DerivedPayload | undefined> {
    const raw = await this.client.get(derivedKey(fieldId, stationKey));
    if (raw === null || raw === undefined) return undefined;
    try {
      return JSON.parse(raw) as DerivedPayload;
    } catch {
      return undefined;
    }
  }
}
