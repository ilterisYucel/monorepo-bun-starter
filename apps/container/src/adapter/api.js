// Adapter HTTP istemcisi — web-service REST çağrıları (document-relative).
// Görünüm kodu bu modülü bilmez; yalnız adapter katmanı kullanır (SPEC K2).
//
// EMBED (tünel) uyumu: konsol site içinde `/containers/<cid>/ui/` altında
// iframe'de servis edilir; mutlak `/api/...` çağrısı site API'sine giderdi.
// Bu yüzden tüm yollar **document-relative** çözülür (`api/...`); standalone
// `:5081/` altında da aynı şekilde doğru çalışır.
//
// Token anahtarı site konsolundan AYRIDIR: aynı origin'de (8088) localStorage
// paylaşıldığından `gdpms.accessToken` kullanmak site oturumunu ezerdi.
const TOKEN_KEY = "gdems.accessToken";
const REQUEST_TIMEOUT_MS = 30_000;

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // localStorage kapalı (private mode) — token yalnız bu oturumda yaşar.
  }
}

/** Sorgu — document-relative API yolu (leading slash atılır). */
export function apiUrl(path) {
  return String(path ?? "").replace(/^\/+/, "");
}

/**
 * Sorgu — tek HTTP çağrısı; hata durumunda status'lu Error fırlatır.
 * `token: null` verilirse Authorization başlığı gönderilmez (login).
 * 30 sn üst sınır: tünelde kaybolan yanıt stream slotunu süresiz tutmaz.
 */
export async function request(path, { method = "GET", body, headers = {}, token = getToken() } = {}) {
  const res = await fetch(apiUrl(path), {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const message = (data && typeof data === "object" && data.error) || `${res.status} ${res.statusText}`;
    const err = new Error(typeof message === "string" ? message : JSON.stringify(message));
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
