// Saha kimliği çözümü — tünel yolu önekinden (/fields/<fid>/ui/) ya da
// oturumdaki fieldIds'ten. Backend değişikliği gerektirmez (SPEC K13).
import { session } from "./auth.js";
import { request, getToken } from "./api.js";

let cached = null;

/** Sorgu — tünel yolu önekinden saha kimliği (yoksa null). */
export function fieldIdFromPath(pathname) {
  const m = /\/fields\/([^/]+)\/ui(?:\/|$)/.exec(String(pathname ?? ""));
  return m ? m[1] : null;
}

/** Sorgu — saha kimliği: URL öneki → oturumdaki fieldIds → `/api/site/info`. */
export async function resolveFieldId() {
  if (cached) return cached;
  const fromPath = fieldIdFromPath(globalThis.location?.pathname ?? "");
  if (fromPath) return (cached = fromPath);
  if (!getToken()) return null; // oturum yok — login sonrası çözülür (401 gürültüsü yok)
  const s = await session().catch(() => null);
  const fromUser = s?.user?.fieldIds?.[0];
  if (fromUser) return (cached = fromUser);
  try {
    const info = await request("/api/site/info");
    if (typeof info?.fieldId === "string" && info.fieldId.length > 0) {
      return (cached = info.fieldId);
    }
  } catch {
    // oturum yok / uç yok — fieldId çözülemedi
  }
  return null;
}
