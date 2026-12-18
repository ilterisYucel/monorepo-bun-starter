---
status: active
space: analysis
tags: [analiz, telemetri, sıkıştırma, brotli, gzip, cbor, web-service]
---

# Veri Akışı Sıkıştırma Analizi

> Ölçüm tarihi: 2026-12-18 · Test-stack `1station` (1 site + 4 konteyner) ·
> kaynak: canlı HTTP ölçümleri (`curl` + admin/guest oturumu).

## 1. Mevcut durum

- `web-service` `@fastify/compress` eklentisini `{ global: true, threshold: 1024 }` ile kaydeder
  (`services/web-service/src/presentation/server.ts#registerPlugins`). Yanıtlar
  `Accept-Encoding`'e göre **gzip** ve **brotli (br)** olarak sıkıştırılıyor.
- Site UI nginx proxy'si (8088) sıkıştırılmış API yanıtlarını olduğu gibi geçirir
  (`content-encoding: br` doğrulandı).
- **Sorun:** nginx statik dosyaları sıkıştırmıyordu (`index.html` 1.11 MB ham).

### Ölçülen yanıt boyutları

| Uç | Raw | Gzip | Brotli |
| :-- | --: | --: | --: |
| `/api/fields/:id/containers` (8384 satır) | 1.94 MB | 104 KB | 75 KB |
| `/api/unified/telemetry/latest-per-name` (2714 satır) | 651 KB | 39 KB | 26 KB |
| `/api/unified/telemetry/latest` (filtresiz) | 48.5 MB | 2.45 MB | 1.43 MB |
| `/api/unified/telemetry/latest?deviceIds=PCS-1` | ~330 satır | — | — |
| `index.html` (nginx statik) | 1.11 MB (sıkıştırmasız) | 350 KB | 273 KB |
| `registers.json` (nginx statik) | 309 KB (sıkıştırmasız) | — | — |

## 2. `/api/unified/telemetry/latest` tüketici envanteri

48.5 MB'lık şekil yalnızca **filtresiz** çağrıda oluşur (`limit` varsayılanı 20000 ×
10 site cihazı). Repo içindeki çağrıların tamamı `deviceIds` filtresi taşır:

| Tüketici | Kullanım | Filtre |
| :-- | :-- | :-- |
| `tests/e2e/site/charge.e2e.spec.ts` | PCS gücü doğrulama poll'u | `deviceIds=PCS-1` |
| `tests/integration/web-service/stack/demo-maneuver.integration.test.ts` | `pcsPowerKw` | `deviceIds=PCS-1` |
| `tests/integration/web-service/helpers.ts#deviceRows` | cihaz son satırları | `deviceIds=<cihaz>` |
| `packages/ui/src/transports/HttpPollingTransport.stories.tsx` | Storybook mock'u | gerçek uç değil |

- Site/container UI (`apps/site`, `apps/container`) bu ucu **kullanmaz** — canlı veri
  `/api/unified/telemetry/latest-per-name` ve `/api/fields/:id/containers`
  üzerinden gelir; tarihsel grafikler `downsampled` uçlarını kullanır.
- Hub relay (`HubContainerView`), boss tier ve `tools/` bu ucu kullanmaz.
- Kardeş uç `/api/devices/:deviceId/latest` varsayılan `limit=1` — sorun yok.
- Tarihsel not: arşivdeki eski `apps/web` hook'ları (`useRacksData`, `useDashboardData`,
  `useChargeStatus`) bu ucu kullanıyordu (`docs/archived/session-ses_0d83.md`); o uygulama
  repo'dan kaldırıldı, mevcut `apps/site`/`apps/container` bu ucu kullanmıyor.

**Karar (2026-12-18):** Uç korunur, kod değişikliği yapılmaz (dış tüketici riski);
filtresiz çağrıda boyut sınırının olmaması bilinçli kabul edilen risk olarak kayıtlıdır.
Dış tüketici doğrulaması sonrası varsayılan limit/deprecation ayrı karar konusudur.

## 3. Uygulanan sıkıştırma iyileştirmeleri

- **P1 — Statik nginx:** `apps/site` ve `apps/container` build script'leri büyük statik
  dosyaların `.gz` kopyalarını üretir; nginx `gzip_static` + `gzip` ile ön-sıkıştırılmış
  dosyayı servis eder (ilk yükleme ~1.42 MB → ~300 KB).
- **P2 — İç taşıma:** `HubConsumerClient.access` / `json` ve management-service
  `ContainerTelemetrySource.refresh` istekleri `Accept-Encoding: gzip, br` gönderir;
  gövdeyi şeffafça açar (`decodeBody`). Konteyner telemetrisi hub üzerinden sıkıştırılmış
  taşınır.
- **P3 — `fields` projeksiyonu (geriye uyumlu):**
  `unified-routes.ts#/telemetry/latest-per-name` ve `field-routes.ts#/:fieldId/containers`
  opsiyonel `fields` query parametresi alır (`deviceId,name,value,unit,timestamp,tags,description`).
  Parametre verilmezse yanıt birebir eskisidir. Canlı UI (`apps/site`, `apps/container`
  `live.js`) `fields=deviceId,name,value,unit,timestamp` ister; satır başına `tags`
  (540 KB) + `description` (230 KB) düşer — `containers` 1.94 MB → ~0.86 MB raw.
  Yönetim tarafı `/api/internal/containers/telemetry` parametresiz çağırdığı için tam
  veri almaya devam eder.

## 4. CBOR / MessagePack bulgusu

- Repo kodunda **CBOR kullanımı yoktur** (git geçmişinde de yok). Görünen `msgpackr`
  yalnızca `.opencode` plugin bağımlılığıdır.
- Wire'da CBOR'un mevcut brotli üzerine kazancı sınırlıdır; asıl potansiyel kazanç
  **Redis/BullMQ iç taşımasındadır** (cihaz telemetri batch'leri saniyede çok kez
  büyük JSON gövdesi olarak kuyruğa giriyor). Ayrı SPEC + ölçümlü PoC konusudur; bu
  turda uygulanmadı.
