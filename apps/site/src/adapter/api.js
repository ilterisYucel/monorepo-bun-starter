// Adapter HTTP istemcisi — web-service REST çağrıları (relative /api).
// Görünüm kodu bu modülü bilmez; yalnız adapter katmanı kullanır (SPEC K2).
const TOKEN_KEY = "gdpms.accessToken";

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

/**
 * Sorgu — tek HTTP çağrısı; hata durumunda status'lu Error fırlatır.
 * `token: null` verilirse Authorization başlığı gönderilmez (login).
 *
 * 401 + geçerli token varken oturum düşmüştür: token silinir ve kayıtlı
 * `onUnauthorized` handler çağrılır (UI login diyaloğunu açar). Böylece token
 * süresi dolunca ekran sessizce takılı kalmaz.
 */
let unauthorizedHandler = null;
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === "function" ? handler : null;
}

export async function request(path, { method = "GET", body, headers = {}, token = getToken() } = {}) {
  const res = await fetch(path, {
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
    if (res.status === 401 && token) {
      setToken(null);
      try {
        unauthorizedHandler?.();
      } catch {
        // handler hatası isteği etkilemez
      }
    }
    const message = (data && typeof data === "object" && data.error) || `${res.status} ${res.statusText}`;
    const err = new Error(typeof message === "string" ? message : JSON.stringify(message));
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
