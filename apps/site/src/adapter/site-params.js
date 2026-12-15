// Site parametreleri adapter'ı — `/api/site/params` (T-6).
// PUT yalnız admin/teknik; sunucu kararı esastır (UI kilidi yansımadır).
import { request } from "./api.js";

/** Sorgu — saha parametreleri (kayıt yoksa boş nesne). */
export async function getSiteParams() {
  const data = await request("/api/site/params");
  return data?.params ?? {};
}

/** Komut — parametre setini değiştirir; audit fail-closed sunucuda. */
export async function putSiteParams(params) {
  const data = await request("/api/site/params", { method: "PUT", body: params });
  return data?.params ?? {};
}

/**
 * Komut — FL-02 "SOC'a kadar" programını başlatır (düz runtime anahtarları;
 * site_params deposu yalnız boolean|number|string taşır).
 * `units` = BESS# (konteyner) numaraları — denetim birimi.
 */
export async function startProgram({
  dir,
  targetSoc,
  startedAt,
  stationKey,
  units,
  full,
  restOn,
  restH,
  stopAt,
}) {
  return patchSiteParams({
    programActive: true,
    programDir: dir === "chg" ? "chg" : "dis",
    programTargetSoc: targetSoc,
    programStartedAt: startedAt ?? Math.floor(Date.now() / 1000),
    programStation: stationKey ?? "",
    programUnits: (units ?? []).join(","),
    programFull: full === "max" || full === "min" ? full : "",
    programRestOn: restOn === true,
    programRestH: typeof restH === "number" ? restH : 0,
    // Zaman/enerji sınırı (epoch sn); yoksa 0 → extension süre kapısı kapalı.
    programStopAt: typeof stopAt === "number" && stopAt > 0 ? stopAt : 0,
  });
}

// Hızlı ardışık UI aksiyonları (mod + kural aynı anda) read-modify-write
// yarışına girer: ikinci GET ilk PUT'tan önce gelirse ilk alan ezilir.
// Tüm kısmi güncellemeler tek zincirde sıralanır (kayıp güncelleme yok).
let paramChain = Promise.resolve();

/** Komut — mevcut parametreleri koruyarak kısmi güncelleme (sıralı RMW). */
export function patchSiteParams(patch) {
  const run = paramChain.then(async () => {
    const current = await getSiteParams();
    return putSiteParams({ ...current, ...patch });
  });
  paramChain = run.catch(() => undefined);
  return run;
}

/** Komut — çalışan programı kapatır (operatör iptali / standby). */
export async function stopProgram() {
  return patchSiteParams({ programActive: false });
}
