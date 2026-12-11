// Türetilmiş değerler — extension'ların çevrim başına yayınladığı "son durum"
// (POI, availability, readiness…). Anahtar şeması TEK YERDE tanımlıdır; hem
// management-service (yazım) hem web-service (okuma) bu şemayı kullanır.

/** Redis anahtar öneki — `management:derived:<fieldId>:<stationKey>`. */
export const DERIVED_KEY_PREFIX = "management:derived:";

/** Sorgu — türetilmiş değer anahtarı (tek kaynak). */
export function derivedKey(fieldId: string, stationKey: string): string {
  return `${DERIVED_KEY_PREFIX}${fieldId}:${stationKey}`;
}

/** Extension'ın yayınladığı serbest şekilli JSON (UI sözleşmesi ayrıca). */
export type DerivedPayload = Record<string, unknown>;

/** Port — türetilmiş değer yazma/okuma. */
export interface DerivedValueStore {
  put(fieldId: string, stationKey: string, payload: DerivedPayload): Promise<void>;
  get(fieldId: string, stationKey: string): Promise<DerivedPayload | undefined>;
}

/** Bellek-içi uygulama (test + Redis yokken kademeli bozulma). */
export class MemoryDerivedValueStore implements DerivedValueStore {
  private readonly map = new Map<string, DerivedPayload>();

  async put(fieldId: string, stationKey: string, payload: DerivedPayload): Promise<void> {
    this.map.set(derivedKey(fieldId, stationKey), payload);
  }

  async get(fieldId: string, stationKey: string): Promise<DerivedPayload | undefined> {
    return this.map.get(derivedKey(fieldId, stationKey));
  }
}
