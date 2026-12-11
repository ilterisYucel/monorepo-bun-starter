// Türetilmiş değerler istemcisi — `GET /api/fields/:fid/derived` (T-2 canlı mod).
import { request } from "./api.js";

/** Sorgu — istasyon anahtarına göre türetilmiş değerler (yoksa boş nesne). */
export async function getDerived(fieldId) {
  const data = await request(`/api/fields/${encodeURIComponent(fieldId)}/derived`);
  return data?.stations ?? {};
}
