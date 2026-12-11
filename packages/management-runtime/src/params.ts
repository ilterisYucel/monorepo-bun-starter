// Saha parametreleri — Redis anahtar şeması (tek kaynak).
// web-service PUT /api/site/params → Redis; management-service her çevrimde
// bu anahtardan okur (extension'lar güncel parametreyi görür).

export const SITE_PARAMS_KEY_PREFIX = "management:params:";

/** Sorgu — saha parametreleri anahtarı. */
export function siteParamsKey(fieldId: string): string {
  return `${SITE_PARAMS_KEY_PREFIX}${fieldId}`;
}
