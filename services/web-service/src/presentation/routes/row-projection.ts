// Telemetri satırı alan projeksiyonu — UI dar alan seti isteyince
// (`?fields=deviceId,name,value,unit,timestamp`) yanıt yalnız o alanları
// taşır. `fields` verilmezse satırlar AYNEN döner (geriye uyumlu).

/** Projeksiyona izin verilen telemetri satırı alanları. */
export const TELEMETRY_FIELDS = [
  "deviceId",
  "name",
  "value",
  "unit",
  "timestamp",
  "tags",
  "description",
] as const;

const KNOWN_FIELDS = new Set<string>(TELEMETRY_FIELDS);

/**
 * Sorgu — `fields` query parametresini bilinen alanlardan oluşan kümeye çevirir.
 * Boş / bilinmeyen → undefined (tam yanıt).
 */
export function fieldProjection(raw: unknown): ReadonlySet<string> | undefined {
  if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
  const selected = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => KNOWN_FIELDS.has(part));
  return selected.length > 0 ? new Set(selected) : undefined;
}

/** Sorgu — tek satırı seçilen alanlara indirger (projeksiyon yoksa aynı satır). */
export function projectTelemetryRow<T extends Record<string, unknown>>(
  row: T,
  fields: ReadonlySet<string> | undefined,
): T | Partial<T> {
  if (fields === undefined) return row;
  const out: Record<string, unknown> = {};
  for (const key of fields) {
    if (Object.prototype.hasOwnProperty.call(row, key)) out[key] = row[key];
  }
  return out as Partial<T>;
}
