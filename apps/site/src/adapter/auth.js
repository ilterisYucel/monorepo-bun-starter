// Auth adapter — gerçek web-service kimlik doğrulaması (SPEC K4/K10).
// UI'ın 4 rolü backend rol modeline eşlenir; sunucu kararı esastır (UI kilidi
// yalnızca yansımadır). A1 açık kararı: `engineer` rolü backend'e eklendiğinde
// eşleme tablosu tek satırla güncellenir.
import { request, getToken, setToken } from "./api.js";

const UI_BY_BACKEND_ROLE = {
  admin: "Admin",
  developer: "Developer",   // 2026-12-25: Admin yetkileri + geliştirici araçları (Source, tünel)
  teknik: "Engineer",
  boss: "Viewer",
  guest: "Viewer",
};

/** Sorgu — backend rolü → UI rolü (bilinmeyen rol en dar yetkiye düşer). */
export function uiRole(backendRole) {
  return UI_BY_BACKEND_ROLE[String(backendRole ?? "").toLowerCase()] ?? "Viewer";
}

/** Komut — kullanıcı adı/parola ile giriş; başarıda UI kullanıcısını döner. */
export async function login(username, password) {
  const data = await request("/api/auth/login", {
    method: "POST",
    body: { username, password },
    token: null,
  });
  if (data && data.mfaRequired) {
    const err = new Error("MFA required — two-step login is not wired yet");
    err.code = "mfa_required";
    err.mfaToken = data.mfaToken;
    throw err;
  }
  setToken(data?.accessToken ?? null);
  const user = data?.user ?? {};
  return {
    name: user.username ?? username,
    role: uiRole(user.role),
    backendRole: user.role,
    user,
  };
}

/** Sorgu — mevcut oturumu hydrate eder; yoksa/geçersizse null. */
export async function session() {
  if (!getToken()) return null;
  try {
    const data = await request("/api/auth/session");
    const user = data?.user ?? null;
    if (!user) return null;
    return {
      name: user.username,
      role: uiRole(user.role),
      backendRole: user.role,
      user,
      tunnel: !!data?.tunnel,
    };
  } catch {
    return null;
  }
}

/** Komut — oturumu kapatır (sunucu best-effort, yerel token her durumda silinir). */
export async function logout() {
  try {
    if (getToken()) await request("/api/auth/logout", { method: "POST" });
  } catch {
    // sunucuya ulaşılamasa da yerel oturum kapanır
  }
  setToken(null);
}
