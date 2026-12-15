---
status: active
space: architecture
tags: [mimari, simulator, sim-lab, fizik, saha-katmani, spec]
review_date: 2026-11-24
---

# Simülatör Saha Katmanı — Mimarisi (SPEC)

> **İş akışı aşaması:** 1/4 — SPEC (CLAUDE.md "İş akışının Claude Code uyarlaması").
> **Durum:** ✅ Approved (2026-11-24, developer). A1: HVAC 10,2 kW site JSON kaynak notlu; A4: `gd1.site.json` DEĞİŞMEZ (varsayılan, ayrıca onay istenir).
> **Kaynak:** GD-PMS demosu davranışının (`demo/sim.js`) Sim-Lab'a taşınması — `03-simulator-fizik-spesifikasyonu.md` (24.11.2026) §4.7–§4.12, §5, §6.
> **İlişkili:** [SIMULATORS-MIMARISI.md](./SIMULATORS-MIMARISI.md), [SIMULATOR-MODEL-BIRLESTIRME-MIMARISI.md](./SIMULATOR-MODEL-BIRLESTIRME-MIMARISI.md) (K1/K4), [SIMULATOR-PIPE-MIMARISI.md](./SIMULATOR-PIPE-MIMARISI.md) (K1/K4/K6), `../simulators/FIZIKSEL-SAHA-SIMULATORU.md`.

## 1. Amaç ve Bağlam

**Sorun:** `physical/` BSC (raf, Thevenin, RC, paket termal), PCS (soft start, rampa, verim, derating), HVAC (MC90) ve PCS↔CB↔BSC akım bağını zaten PMS demosundan daha gerçekçi üretiyor. Buna karşılık PMS konsolunda görülen **saha ölçüm katmanı** simülatörde yok: OG sayacı (H03) ve istasyon büyüklükleri, konteyner AUX yükünün PM5340'a yansıması, istasyon AUX analizörü, FSS → kontrol paneli kuru kontak bağı. Parametreler (HVAC kapasitesi, zarf, güneş kazancı, şebeke frekansı, IMD bandı) GD saha verisine kalibre değil ve davranış, kabul testleriyle sabitlenmemiş.

**Çözüm:** Eksik katman **pipe/port sinyalleri** üzerinden eklenir (Pipe K1/K4): cihaz modelleri birbirini tanımaz, hesap tüketici tarafındaki port'ta yaşar. Mevcut fiziksel modeller yeniden yazılmaz; yalnızca kabul testleriyle sabitlenir.

| Katman | Kapsam |
|:-------|:-------|
| dahil | Konteyner AUX yük portu → PM5340; H03 sayacı + istasyon ölçümleri; istasyon AUX analizörü; FSS → CP-IO bağı + H₂ rampası; kalibrasyon (IMD bandı, şebeke frekansı, HVAC/zarf/güneş); mevcut zincir için kabul testleri |
| hariç | **EMS mantığı** (dağıtıcı, POI kapalı çevrim, dinlenme, %50 sıcak raf sınırı, kalibrasyon planlayıcı, izolasyon/recovery sekansları, arbitraj, HVAC senkron kontrolü); yeni BSC/PCS/HVAC modeli; kolaylık simülatörleri ve `uyumlu` profil sözleşmesi; konteyner RMU (H02/topraklama — harita yok); VIGI-DT1 gaz dedektörü RTU haritası; DC blok kalibrasyon register'ları; arayüz (ayrı iş); `03` belgesinin repo-dışı config düzeltmeleri (raf stride 200→150 vb.) |

## 2. Kararlar (ZORUNLU — kullanıcı onaylı, tarihli)

| Kod | Karar | Sonuç |
|:----|:------|:------|
| K1 | (2026-11-24, kullanıcı) Simülatör yalnız **cihaz fiziği ve cihaz protokolü** üretir; PMS demosundaki kontrol mantığı backend EMS'e aittir | §1 "hariç" listesi simülatöre girmez |
| K2 | Mevcut fiziksel modeller korunur (Model Birleştirme K1); PMS denklemleri yalnız monorepo'da karşılığı olmayan büyüklükler için referanstır | BSC/PCS/HVAC modeline kod değişikliği yok |
| K3 | Kolaylık simülatörlerine ve `uyumlu` profilin "anında uygula" sözleşmesine dokunulmaz (Birleştirme K3, Simulators K12) | Mevcut entegrasyon testleri regresyonsuz |
| K4 | Yeni cihazlar arası etkiler pipe/port sinyali olarak eklenir; hesap tüketici port'ta yaşar, pipe karar vermez | `Plant#physics` yeni hardcode kuplaj almaz |
| K5 | PCS işareti: şarj negatif, deşarj pozitif (Simulators K9); Plant içinde `iReq` + = şarj (mevcut) | H03 hesabı bu işarete göre |
| K6 | Gerçek register haritası verilmemiş yeni ölçümler (H03 sayaç) **SIM-ONLY** işaretlenir; gerçek cihaz adresi uydurulmaz | Harita gelince yalnız harita dosyası değişir |
| K7 | Kalibrasyon değerleri site JSON'da (veya adlandırılmış model sabitinde) kaynak notuyla tutulur | Kod içinde sihirli sayı yok |
| K8 | AUX hesabı sinyal tabanlıdır: AUX beslemesi yoksa (`aux.<konteyner>.energized=false`) PM5340 sıfırlanır ve HVAC'lar besleme kaybına düşer | Giriş (H01), AUX trafosu hücresi (H02, K10) veya dal (H04/H05) açılınca konteyner AUX'u kesilir |
| K9 | (2026-12-15, kullanıcı) H02 AUX trafosunun (400 kVA) 400 V panosundaki enerji analizörü **Schneider PM5340**'tır; register haritası konteyner PM5340'ı ile aynıdır (`configs/pm5340.json`) | `<istasyon>-AUX` cihazı, port `fieldPortBase + 260 + n`; K6 bu cihaz için geçersiz; PMS istasyon AUX değerlerini yalnız bu cihazdan okur |
| K10 | (2026-12-15, kullanıcı) Konteyner AUX'u H02 AUX trafosu panosundan beslenir: H02 açılınca istasyondaki tüm konteynerlerin AUX beslemesi kesilir | Konteyner PM5340 = 0, HVAC Fault; H02 açan izolasyon/bakım operasyonlarında klimalar da durur |

## 3. Mevcut Durum / Kök Nedenler

| Kod | Bulgu | Kanıt |
|:----|:------|:------|
| B1 | PM5340 plant'e bağlı değil; faz değerleri bağımsız rastgele, ölçüm enjekte API'si yok | `packages/simulators/src/energy-analyzer/simulator.ts#EnergyAnalyzerSimulator.tick` |
| B2 | OG köşk yalnız kesici/topraklama konumu, kV ve Hz üretir; sayaç büyüklüğü (P, Q, I, PF, enerji) yok | `packages/simulators/src/demo-mv-station/demo-mv-simulator.ts#DemoMvStationSimulator.readInputRegister` |
| B3 | HVAC elektrik gücü modelde hesaplanıyor ama hiçbir yere bağlı değil | `packages/simulators/src/physical/models/hvac-mc90.ts#Mc90Hvac` (`powerW`) |
| B4 | FSS geri sayım/boşalma sekansı cihazda var; CP-IO DI2–DI7'ye bağı ve H₂ rampası yok (gaz alarmı ani sıçrama) | `packages/simulators/src/fss/fss-simulator.ts#FssSimulator.tick` · `#injectGasAlarm` |
| B5 | IMD sağlıklı direnç 1 MΩ ± 50 kΩ; PCS tarafı 3200 kΩ sabit — saha normal bandı (2,6–3,5 MΩ) ile uyumsuz | `packages/simulators/src/imd/imd-simulator.ts#ImdSimulator.tick` · `packages/simulators/src/physical/site/aux-ports.ts#InsulationPort` |
| B6 | Şebeke frekansı τ 5 s gürültü; ortalamaya dönen yürüyüş modeli yok | `packages/simulators/src/physical/models/environment.ts#Grid` |
| B7 | HVAC 9 kW/2 kW (varsayım), zon UA 28 W/K, güneş 600 W/zon — GD hesap tablosuyla uyumsuz (≈10,2 kW; 0,46 kW/K konteyner; 1,84 kW konteyner) | `packages/simulators/src/physical/models/environment.ts#ThermalZone` · `#Weather` |
| B8 | Şarj/deşarj zinciri (SOC, DC gerilim/akım, limit daralması, PCS rampa, ısıl) kabul testiyle sabitlenmemiş; test yalnız `plant.test.ts` ve `ems-read-path.test.ts` | `packages/simulators/src/physical/site/plant.test.ts` |

## 4. Mimari

```text
Plant#physics (tick)
   │ publish (yayıncı)                         tüketici portlar (hesap burada)
   ├─ container.Cn.p.ac / aux bileşenleri ──► AuxLoadPort ──► PM5340 (konteyner AUX)
   ├─ HVAC powerW, rack yük, CP-IO kapı ────►        └──► aux.Cn.kw → StationAuxPort ──► İstasyon AUX analizörü
   ├─ pcs.<n>.p.ac / q / fider üyeliği ─────► StationMeterPort ──► DEMO-MV-1 (H03, fider, H01)
   └─ fss.<konteyner>.* ────────────────────► FssPanelPort ──► CP-IO DI2–DI7 / gaz dedektörü
```

- Portlar `physical/site/` altında `aux-ports.ts` deseniyle (`InsulationPort`, `DcMeterPort`) yazılır; sinyal yoksa cihaz kendi mock varsayılanlarıyla çalışır (bağımsız ünite, Pipe K2).
- Cihaz tarafında yalnız **ölçüm enjeksiyon yüzü** eklenir (`setMeasurements` benzeri komut); hesap cihaza girmez.

## 5. Purity Kuralları (ZORUNLU)

1. Cihaz modelleri birbirini tanımaz; yalnız pipe adlarıyla konuşur (Pipe K1).
2. Pipe/port karar vermez; yalnız ölçüm/sinyal taşır ve hesabı tüketici port'ta yapar. Kontrol kararı (dağıtıcı, kilitleme, izolasyon) simülatöre girmez (K1).
3. BSC/PCS/HVAC modeli bu SPEC'te değişmez (K2); kolaylık simülatörlerine dokunulmaz (K3).
4. SIM-ONLY adresler config/harita dosyasında `SIM-ONLY` etiketlidir; uydurma "gerçek" adres yoktur (K6).
5. Elegant Object: static method yok, `readonly`, komut/sorgu ayrımı, `*Manager/*Helper/*Utils` adı yok; port'lar `*Port` soneki taşır.
6. Kod referansı `#sembol`; satır numarası YASAKTIR.

## 6. Use Case'ler

### 6.1 UC-1 — Konteyner AUX Yükü → PM5340

**Status:** ✅ Approved (2026-11-24)

**Kapsam:**
- dahil: `AuxLoadPort` (HVAC `powerW` toplamı + raf fanları + kontrol/UPS + DC CB kontrolörleri + aydınlatma); PM5340'a ölçüm enjeksiyon yüzü; AUX besleme yoksa sıfırlama (K8)
- hariç: istasyon AUX analizörü (UC-3); HVAC'ın kendi modeli; PM5340 gerçek harita değişikliği

**Akış:**
1. Plant her tick'te konteyner bileşen yüklerini pipe'a yayınlar (`aux.Cn.*`).
2. `AuxLoadPort` yükleri toplar; Q = 0,32·P, V = 400 − 0,02·P(kW) + gürültü, I = S/(√3·V).
3. PM5340'a ölçüm olarak yazar (3059 P, 3067 Q, 3075 S, 3083 PF, 3009 I, 3025/3035 V, 3109 Hz, 2699 enerji).

**Gereksinimler (FR-x):**

| Kod | Gereksinim | Eşleşme |
|:----|:-----------|:--------|
| FR-1.1 | System MUST konteyner AUX aktif gücünü HVAC elektrik gücü + raf fanı + kontrol + DC CB + aydınlatma toplamı olarak hesaplamak | AK-1.1 |
| FR-1.2 | System MUST toplamı PM5340 ölçümlerine yansıtmak; sinyal yoksa PM5340 kendi mock davranışında kalmak | AK-1.2 |
| FR-1.3 | System MUST AUX beslemesi yokken PM5340 değerlerini sıfırlamak ve HVAC'ları 0x1000 = 3 (Fault) durumuna almak | AK-1.3 |
| FR-1.4 | System MUST aydınlatma yükünü yalnız CP-IO DI0 (batarya kapısı) açıkken eklemek | AK-1.4 |

**Kabul Senaryoları (GWT):**

1. **AK-1.1 — GIVEN** 8 HVAC soğutmada, PCS tam güçte **WHEN** AUX hesaplanır **THEN** toplam, bileşen toplamına ± %5 eşittir
2. **AK-1.2 — GIVEN** aux sinyalleri yayında **WHEN** PM5340 3059 okunur **THEN** değer AUX toplamına ± %5 eşittir; **GIVEN** sinyal yok **THEN** PM5340 mevcut mock değerini korur
3. **AK-1.3 — GIVEN** konteyner AUX enerjisiz (H02 açık dahil) **WHEN** PM5340 ve HVAC okunur **THEN** PM5340 değerleri 0, HVAC 0x1000 = 3
4. **AK-1.4 — GIVEN** CP-IO DI0 = 1 **WHEN** AUX hesaplanır **THEN** toplam aydınlatma 0,15 kW kadar artar

**Kabul Kriterleri:**

| Kod | Kriter | Kanıt | Durum |
|:----|:-------|:------|:------|
| AK-1.1 | AUX toplamı bileşen toplamıdır | unit | ⬜ |
| AK-1.2 | PM5340 3059 AUX toplamını yansıtır; sinyalsizken mock | unit | ⬜ |
| AK-1.3 | AUX yokken PM5340 sıfır, HVAC Fault | unit | ⬜ |
| AK-1.4 | Aydınlatma yalnız kapı açıkken | unit | ⬜ |

**T Görev Listesi:**
- [ ] T-1: `AuxLoadPort` + PM5340 ölçüm enjeksiyon yüzü + Plant yayınları
- [ ] T-2: UC-1 testleri (AK-1.1..1.4)

**Edge Cases:**

| Durum | Davranış |
|:------|:---------|
| Online raf yok | Raf fanı yükü × 0,05 |
| HVAC'lar besleme kaybında | HVAC yükü 0, kontrol yükü sürer |
| PM5340 yok (aux.pm5340 kapalı) | Port atlanır, hata yok |

**Involved Files:**

| Dosya | Rol / Değişiklik |
|:------|:-----------------|
| `packages/simulators/src/physical/site/aux-ports.ts` | `AuxLoadPort` (yeni) |
| `packages/simulators/src/energy-analyzer/simulator.ts` | ölçüm enjeksiyon yüzü |
| `packages/simulators/src/physical/site/plant.ts` | `physics` yayınları |

### 6.2 UC-2 — OG İstasyonu H03 Sayacı ve İstasyon Ölçümleri

**Status:** ✅ Approved (2026-11-24)

**Kapsam:**
- dahil: `StationMeterPort` — H03 P/Q/PF/I/kV/Hz/enerji (ihracat–ithalat), fider (H04/H05) gücü ve akımı, H01 akımı; OG köşk cihazına **SIM-ONLY** register'lar (K6)
- hariç: konteyner RMU (H02/topraklama); gerçek sayaç haritası; kontrol mantığı (POI düzeltmesi)

**Akış:**
1. Plant PCS AC güçlerini ve fider üyeliğini pipe'a yayınlar.
2. `StationMeterPort`: `P = Σ P_AC` ( Σ ≥ 0 → × 0,985; değilse ÷ 0,985 ) − (Σ AUX + 2,4 kW)/1000 MW.
3. `Q = 0,32 − 0,06·(enerjili grup oranı) − 1,4·(P/P_tesis)² + ΣQ(PCS)`; kV = 34,5 + 0,08 + 0,003·P + gürültü; faz akımı `I = √(P²+Q²)·10³/(√3·kV)`.
4. Fider gücü = Σ fider PCS × 0,992; ölçümler OG köşk SIM-ONLY register'ına yazılır.

**Gereksinimler (FR-x):**

| Kod | Gereksinim | Eşleşme |
|:----|:-----------|:--------|
| FR-2.1 | System MUST H03 aktif gücünü PCS toplamı, POI/fider kayıpları ve AUX'tan hesaplamak (şarjda ithalat, deşarjda ihracat) | AK-2.1 |
| FR-2.2 | System MUST H03 enerji sayaçlarını güç işaretine göre ihracat/ithalat olarak entegre etmek | AK-2.2 |
| FR-2.3 | System MUST fider gücünü yalnız o fidere bağlı PCS'lerden hesaplamak; enerjisiz dal fider değerini 0 yapmak | AK-2.3 |
| FR-2.4 | System MUST yeni OG ölçüm register'larını SIM-ONLY etiketiyle tanımlamak | AK-2.4 |

**Kabul Senaryoları (GWT):**

1. **AK-2.1 — GIVEN** 2 PCS × −1725 kW, AUX ~30 kW **WHEN** H03 okunur **THEN** P_H03 = −3450/0,985/1000 − 0,030 MW ± %1
2. **AK-2.2 — GIVEN** H03 P < 0 **WHEN** 1 sim-saat geçer **THEN** ithalat sayacı artar, ihracat sayacı sabit kalır
3. **AK-2.3 — GIVEN** H04 açık (dal A enerjisiz) **WHEN** fider değerleri okunur **THEN** H04 gücü/akımı 0, H05 etkilenmez
4. **AK-2.4 — GIVEN** OG köşk register haritası **WHEN** yeni noktalar listelenir **THEN** hepsi `SIM-ONLY` işaretlidir

**Kabul Kriterleri:**

| Kod | Kriter | Kanıt | Durum |
|:----|:-------|:------|:------|
| AK-2.1 | H03 P formülle ± %1 | unit | ⬜ |
| AK-2.2 | İhracat/ithalat entegrasyonu | unit | ⬜ |
| AK-2.3 | Dal izolasyonu fider ölçümüne yansır (Pipe K6) | unit | ⬜ |
| AK-2.4 | Yeni noktalar SIM-ONLY | unit | ⬜ |

**T Görev Listesi:**
- [ ] T-3: OG köşk SIM-ONLY ölçüm register'ları + yazım yüzü
- [ ] T-4: `StationMeterPort` + Plant yayınları
- [ ] T-5: UC-2 testleri (AK-2.1..2.4)

**Edge Cases:**

| Durum | Davranış |
|:------|:---------|
| Tüm PCS sıfır güç | P = −AUX, Q kablo şarjı ile hesaplanır, PF = 0'a bölünmez (P=Q=0 → PF 1) |
| Giriş H01 açık | Tüm ölçümler 0, kV 0 |
| Fider tanımsız | Uyarı olayı (mevcut `unwiredBranches` davranışı), varsayılan enerjili |

**Involved Files:**

| Dosya | Rol / Değişiklik |
|:------|:-----------------|
| `packages/simulators/src/physical/site/aux-ports.ts` | `StationMeterPort` (yeni) |
| `packages/simulators/src/demo-mv-station/register-map.ts` | SIM-ONLY ölçüm noktaları |
| `packages/simulators/src/demo-mv-station/demo-mv-simulator.ts` | ölçüm yazım yüzü |
| `packages/simulators/src/physical/site/plant.ts` | `physics` yayınları |

### 6.3 UC-3 — İstasyon AUX Analizörü

**Status:** ✅ Approved (2026-11-24)

**Kapsam:**
- dahil: istasyon başına bir `energy-analyzer` örneği; `StationAuxPort` — P = Σ konteyner AUX + 2,4 kW; Q, V, I, PF, Hz, enerji; PM5340 haritası (K9); EMS config üretimi (`<istasyon>-aux.json`) ve topolojide `auxDeviceId`
- hariç: AUX trafosu kapasite sınırı (400 kVA varsayım, hesapta sınır yok)

**Akış:**
1. UC-1'in `aux.Cn.kw` sinyalleri istasyon bazında toplanır.
2. `StationAuxPort` istasyon analizörüne ölçüm yazar; istasyon giriş hücresi (H01) veya AUX trafosu hücresi (H02) açıkken 0.

**Gereksinimler (FR-x):**

| Kod | Gereksinim | Eşleşme |
|:----|:-----------|:--------|
| FR-3.1 | System MUST istasyon AUX gücünü Σ konteyner AUX + 2,4 kW olarak hesaplamak | AK-3.1 |
| FR-3.2 | System MUST istasyon AUX analizörünü site JSON'da opsiyonel cihaz olarak, PM5340 haritasıyla üretmek | AK-3.2 |
| FR-3.3 | System MUST giriş hücresi (H01) veya AUX hücresi (H02) açıkken tüm istasyon AUX değerlerini 0 yapmak | AK-3.3 |

**Kabul Senaryoları (GWT):**

1. **AK-3.1 — GIVEN** 9 konteyner AUX yükü **WHEN** istasyon analizörü okunur **THEN** P = Σ AUX + 2,4 kW ± %2
2. **AK-3.2 — GIVEN** site JSON'da istasyon AUX açık **WHEN** site üretilir **THEN** cihaz listede konteyner PM5340'ı ile aynı register listesiyle yer alır; kapalıyken yoktur
3. **AK-3.3 — GIVEN** H01 veya H02 açık **WHEN** analizör okunur **THEN** P, Q, V, I = 0; H02 kapanınca yük geri gelir

**Kabul Kriterleri:**

| Kod | Kriter | Kanıt | Durum |
|:----|:-------|:------|:------|
| AK-3.1 | Σ AUX + 2,4 kW | unit | ✅ |
| AK-3.2 | Opsiyonel cihaz, PM5340 haritası | unit | ✅ |
| AK-3.3 | H01 veya H02 açıkken sıfır | unit | ✅ |

**T Görev Listesi:**
- [x] T-6: site JSON şeması + istasyon AUX cihazı + `StationAuxPort`
- [x] T-7: UC-3 testleri (AK-3.1..3.3)

**Edge Cases:**

| Durum | Davranış |
|:------|:---------|
| Konteyner AUX sinyali yok | O konteyner 0 sayılır, uyarı olayı |
| Mevcut site dosyaları (alan yok) | Davranış değişmez; cihaz üretilmez |

**Involved Files:**

| Dosya | Rol / Değişiklik |
|:------|:-----------------|
| `packages/simulators/src/physical/site/site-config.ts` | istasyon AUX seçeneği |
| `packages/simulators/src/physical/site/aux-ports.ts` | `StationAuxPort` |
| `packages/simulators/src/physical/site/ems-export.ts` | `<istasyon>-aux.json`, topolojide `auxDeviceId` |
| `apps/site/src/adapter/snapshot.js` | `buildStationAux` — PMS istasyon AUX durumu |
| `apps/sim-lab/sites/gd1.site.json` | opsiyonel alan (onayla) |

### 6.4 UC-4 — FSS → Kontrol Paneli Bağı ve H₂ Rampası

**Status:** ✅ Approved (2026-11-24)

**Kapsam:**
- dahil: mevcut `FssSimulator` sekansının **karakterizasyon testi**; `FssPanelPort` ile CP-IO DI2–DI7 (System OK, Fault, Discharged, 2nd stage, Fire, First stage) bağı; H₂ dedektörü LEL rampası (≥ 10 %LEL alarm, ~22 %LEL'de sabitleme)
- hariç: söndürücünün batarya üzerindeki fiziksel etkisi; HVAC'ı bekleme/kapatma kararı (EMS); VIGI-DT1 RTU haritası

**Akış:**
1. Mevcut sekansı (tek bölge → First stage; iki bölge → 2nd stage; 30 s geri sayım; boşalma) test ile sabitle.
2. `FssPanelPort` FSS durumunu CP-IO kuru kontaklarına yazar.
3. Gaz enjeksiyonu LEL'i ani değil rampayla yükseltir; alarmda havalandırma çıkışı devreye girer.

**Gereksinimler (FR-x):**

| Kod | Gereksinim | Eşleşme |
|:----|:-----------|:--------|
| FR-4.1 | System MUST iki bölge alarmında 30 s geri sayımdan sonra boşalma durumunu üretmek | AK-4.1 |
| FR-4.2 | System MUST FSS durumunu CP-IO DI2–DI7'ye yansıtmak | AK-4.2 |
| FR-4.3 | System MUST H₂ gaz konsantrasyonunu enjeksiyonda rampayla yükseltmek ve alarm eşiğinde havalandırmayı açmak | AK-4.3 |
| FR-4.4 | System MUST panel reset'te bölgeleri ve DI'leri başlangıç durumuna döndürmek | AK-4.4 |

**Kabul Senaryoları (GWT):**

1. **AK-4.1 — GIVEN** iki bölge alarmı **WHEN** 30 sim-saniye geçer **THEN** Discharged = 1
2. **AK-4.2 — GIVEN** iki bölge alarmı **WHEN** CP-IO okunur **THEN** DI7 (First stage) = 1 ve DI5 (2nd stage) = 1; 30 s sonra DI4 = 1
3. **AK-4.3 — GIVEN** gaz enjeksiyonu **WHEN** zaman ilerler **THEN** LEL rampayla artar, ≥ 10 %LEL'de alarm ve havalandırma açılır
4. **AK-4.4 — GIVEN** yangın sekansı sürerken **WHEN** panel reset yapılır **THEN** bölgeler normal, DI2 = 1, diğer DI'ler 0

**Kabul Kriterleri:**

| Kod | Kriter | Kanıt | Durum |
|:----|:-------|:------|:------|
| AK-4.1 | Geri sayım ve boşalma | unit | ⬜ |
| AK-4.2 | CP-IO DI2–DI7 bağı | unit | ⬜ |
| AK-4.3 | H₂ rampası ve alarm | unit | ⬜ |
| AK-4.4 | Reset | unit | ⬜ |

**T Görev Listesi:**
- [ ] T-8: FSS sekansı karakterizasyon testi (mevcut davranış)
- [ ] T-9: `FssPanelPort` + gaz rampası
- [ ] T-10: UC-4 testleri (AK-4.1..4.4)

**Edge Cases:**

| Durum | Davranış |
|:------|:---------|
| Panel `disabled`/`test` modu | Boşalma üretilmez, DI'ler mod bitine göre |
| Tek bölge alarmı | First stage = 1, geri sayım başlar, 2nd stage = 0 |

**Involved Files:**

| Dosya | Rol / Değişiklik |
|:------|:-----------------|
| `packages/simulators/src/fss/fss-simulator.ts` | gaz rampası |
| `packages/simulators/src/physical/site/aux-ports.ts` | `FssPanelPort` |
| `packages/simulators/src/control-panel-io/` | DI2–DI7 giriş yüzü (varsa) |

### 6.5 UC-5 — Kalibrasyon

**Status:** ✅ Approved (2026-11-24)

**Kapsam:**
- dahil: IMD normal bandı (2,6–3,5 MΩ yavaş gürültü; eşikler 225 kΩ / 150 kΩ **değişmez**); şebeke frekansı ortalamaya dönen yürüyüş (`f += (50−f)·min(1,dt/90) + N·0,012·√dt`); HVAC kapasite/ısıtıcı, konteyner zarf UA (0,46 kW/K, zonlara paylaştırılır), güneş kazancı (1,84 kW/konteyner) — site JSON `sim` alanlarında, kaynak notlu (K7)
- hariç: HVAC kapasitesinin üretici datasheet doğrulaması (V-7), hava ısıl kapasitesi (V-8) — açık kalır; model varsayılanları ve `uyumlu` profil değişmez

**Akış:**
1. Kalibrasyon değerleri site JSON `sim` bölümüne (kaynak notuyla) eklenir; alan yoksa mevcut varsayılan geçerli.
2. `Grid` frekans modeli ve IMD sağlıklı bandı yeni davranışa alınır (alan opt-in değil, kolaylık simülatörleri etkilenmeyecek şekilde yalnız fiziksel yol).

**Gereksinimler (FR-x):**

| Kod | Gereksinim | Eşleşme |
|:----|:-----------|:--------|
| FR-5.1 | System MUST fiziksel IMD yolunda normal direnci 2,6–3,5 MΩ bandında üretmek, uyarı/alarm eşiklerini korumak | AK-5.1 |
| FR-5.2 | System MUST şebeke frekansını ortalamaya dönen yürüyüşle üretmek (tipik sapma ±20–40 mHz) | AK-5.2 |
| FR-5.3 | System MUST HVAC kapasite, zarf UA ve güneş kazancını site JSON'dan okumak; alan yoksa mevcut varsayılanı kullanmak | AK-5.3 |

**Kabul Senaryoları (GWT):**

1. **AK-5.1 — GIVEN** sağlıklı DC bara **WHEN** IMD 8192 okunur **THEN** değer 2,6–3,5 MΩ içindedir; arıza enjeksiyonunda 150 kΩ altına düşer ve alarm basılır
2. **AK-5.2 — GIVEN** 1 sim-saat **WHEN** frekans örneklenir **THEN** ortalama 50 ± 0,02 Hz, standart sapma 20–40 mHz
3. **AK-5.3 — GIVEN** site JSON'da `hvac.coolingKw = 10.2` **WHEN** plant kurulur **THEN** HVAC bu kapasiteyle çalışır; **GIVEN** alan yok **THEN** 9 kW

**Kabul Kriterleri:**

| Kod | Kriter | Kanıt | Durum |
|:----|:-------|:------|:------|
| AK-5.1 | IMD bandı ve eşikler | unit | ⬜ |
| AK-5.2 | Frekans istatistiği | unit | ⬜ |
| AK-5.3 | Site JSON kalibrasyonu, geriye uyum | unit | ⬜ |

**T Görev Listesi:**
- [ ] T-11: IMD fiziksel yol bandı + frekans modeli
- [ ] T-12: site JSON `sim` kalibrasyon alanları (HVAC, UA, güneş)
- [ ] T-13: UC-5 testleri (AK-5.1..5.3)

**Edge Cases:**

| Durum | Davranış |
|:------|:---------|
| `gercek` profil | Frekans modeli aynı; zamanlama değişmez |
| Frekans override (konsol sapma senaryosu) | Override önceliklidir |

**Involved Files:**

| Dosya | Rol / Değişiklik |
|:------|:-----------------|
| `packages/simulators/src/physical/models/environment.ts` | `Grid` frekans, UA/güneş parametreleri |
| `packages/simulators/src/physical/site/site-config.ts` | `sim` kalibrasyon alanları |
| `packages/simulators/src/physical/site/aux-ports.ts` | IMD fiziksel bant |

### 6.6 UC-6 — Şarj/Deşarj Zinciri Kabul Testleri

**Status:** ✅ Approved (2026-11-24)

**Kapsam:**
- dahil: `03` belgesi §6 T1–T13 ve T17 senaryolarının `physical/**` altında Vitest olarak yazılması (tek konteyner, `gercek` profil, 25 °C sabit; geniş toleranslar); mevcut model geçiyorsa **koda dokunulmaz**
- hariç: T14–T16 (UC-2/UC-1/UC-4 testlerinin parçası); model değişikliği (kırmızı çıkarsa bulgu olarak raporlanır, düzeltme ayrı karar)

**Akış:**
1. Her senaryo için GIVEN/WHEN/THEN testi yazılır; mevcut model üzerinde koşulur.
2. Geçmeyen senaryo KAPANIŞ'ta sapma olarak raporlanır; SPEC içeriği build aşamasında değiştirilmez.

**Gereksinimler (FR-x):**

| Kod | Gereksinim | Eşleşme |
|:----|:-----------|:--------|
| FR-6.1 | System MUST şarj/deşarj zincirini (SOC hızı, DC gerilim/akım, RC gevşemesi, limit daralması, PCS rampa/ısıl) kabul testleriyle sabitlemek | AK-6.1 |
| FR-6.2 | System MUST CB açma, HVAC kapatma ve heartbeat kaybı davranışlarını testle sabitlemek | AK-6.2 |
| FR-6.3 | System MUST H04 açılınca yalnız o dalın PCS'lerinin şebekesiz kaldığını testle sabitlemek | AK-6.3 |

**Kabul Senaryoları (GWT):**

1. **AK-6.1 — GIVEN** SOC %50, S06 = −1725 kW, 20 dk **WHEN** zincir koşar **THEN** A26 = 2, A40 → −1725 ± 20 kW, SOC artışı 85–100 %/h, 30061 ≈ P_DC/V (1150–1350 A); şarj kesilince 30059 ~2 dk'da OCV'ye ± 5 V yaklaşır; SOC 92 → 100 % arasında limit daralır, ani kesme olmaz
2. **AK-6.2 — GIVEN** şarj sürerken **WHEN** CB açılır / HVAC 0x0202 = 2 yazılır / 40000 yazılmaz **THEN** 30061 → 0; zon ve raf sıcaklığı yükselir ve 0x1000 = 1; 10 s'de 30043 b0 alarmı, 20 s'de limitler 0
3. **AK-6.3 — GIVEN** iki dallı site **WHEN** H04 açılır **THEN** o dalın PCS'leri `grid.present = false`, diğer dal etkilenmez

**Kabul Kriterleri:**

| Kod | Kriter | Kanıt | Durum |
|:----|:-------|:------|:------|
| AK-6.1 | Şarj/deşarj zinciri (T1–T8) | unit | ⬜ |
| AK-6.2 | CB / HVAC / heartbeat (T9, T12, T13) | unit | ⬜ |
| AK-6.3 | Dal izolasyonu (T17) | unit | ⬜ |

**T Görev Listesi:**
- [ ] T-14: T1–T8 kabul testleri (zincir, ısıl, PCS)
- [ ] T-15: T9–T13 ve T17 kabul testleri (CB, HVAC, heartbeat, dal)

**Edge Cases:**

| Durum | Davranış |
|:------|:---------|
| Senaryo mevcut modelde kırmızı | Model değişmez; KAPANIŞ sapma + developer kararı |
| Tolerans aşımı sınırda | Tolerans SPEC'te sabit; gevşetme SPEC revizyonu ister |

**Involved Files:**

| Dosya | Rol / Değişiklik |
|:------|:-----------------|
| `packages/simulators/src/physical/conformance/` | yeni kabul test dosyaları |
| `packages/simulators/src/physical/site/plant.test.ts` | mevcut, değişmez |

## 7. Yaşam Döngüsü ve Hata Kategorileri

| Durum | Davranış |
|:------|:---------|
| Pipe sinyali yok | Port cihaza dokunmaz; cihaz mock varsayılanıyla çalışır |
| AUX beslemesi yok | PM5340/istasyon AUX 0, HVAC Fault (K8) |
| Giriş hücresi açık | OG ölçümleri 0 |
| Fider tanımsız | Uyarı olayı, varsayılan enerjili |
| Beklenmeyen port hatası | `DomainError`; tick durmaz, olay günlüğüne yazılır |
| Kalibrasyon alanı yok | Mevcut varsayılan geçerli |

## 8. Başarı Kriterleri (SC-x)

| Kod | Kriter | Ölçüm |
|:----|:-------|:------|
| SC-1 | H03, PM5340 ve istasyon AUX değerleri formülle ± toleransta (T14/T15 senaryoları) | `nx run simulators:test` |
| SC-2 | BSC/PCS/HVAC modeli ve kolaylık simülatörleri regresyonsuz | mevcut 288+ test yeşil |
| SC-3 | Mutasyon eşiği değişen dosyalarda ≥ %80 | `bun run test:mutation` |
| SC-4 | Yeni SIM-ONLY noktaların tümü etiketli | harita testi (AK-2.4) |

## 9. Aşama Eşlemesi (iş akışı)

| Aşama | Ürün |
|:------|:-----|
| 1. SPEC (Opus) | Bu doküman |
| 2. SÖZLEŞME + TEST (builder, Sonnet) | T-2, T-5, T-7, T-8, T-10, T-13, T-14, T-15 testleri + JSDoc sözleşmeleri (kırmızı) |
| 3. IMPL + MUTASYON (builder, Sonnet) | T-1, T-3, T-4, T-6, T-9, T-11, T-12 |
| 4. REVIEW (reviewer, Sonnet) | `SIMULATOR-SAHA-KATMANI-KAPANIS.md` |

## 10. Açık Kararlar

| # | Konu | Durum |
|:--|:-----|:------|
| A1 | HVAC soğutma kapasitesi/ısıtıcı gücü üretici datasheet doğrulaması (V-7) | Açık — site JSON'da kaynak notlu 10,2 kW |
| A2 | Hava ısıl kapasitesi (V-8) | Açık — mevcut 380 kJ/K/zon kalır |
| A3 | Konteyner RMU (H02/topraklama) register haritası | İleri iş — harita yok |
| A6 | H02 açılınca konteyner AUX beslemesi (HVAC, PM5340) de kesilsin mi? İzolasyon/bakım operasyonları H02'yi açıyor | Kapalı (2026-12-15): evet, kesilir (K10) |
| A4 | `apps/sim-lab/sites/gd1.site.json` yeni alanlarla güncellensin mi | Kapalı (2026-11-24): güncellenmez; test için ayrı site fixture kullanılır |
| A5 | UC-6 testlerinden biri kırmızı çıkarsa model düzeltmesi | Ayrı SPEC revizyonu + onay |

## 11. İleri İş (bu pakette YAPILMAZ — referans)

1. Sim-Lab arayüzünün cihaz listesi + register listesi odaklı yeniden düzeni (ayrı SPEC, `apps/sim-lab/public/`).
2. Konteyner RMU, VIGI-DT1 ve DC blok kalibrasyon register'ları — gerçek haritalar gelince.
3. Power Electronics PCS haritası geldiğinde `faces/wattox-face` yeniden eşlemesi.

## 12. T Görev Özeti

| T-1 | `AuxLoadPort` + PM5340 ölçüm enjeksiyon yüzü + Plant yayınları |
| T-2 | UC-1 testleri |
| T-3 | OG köşk SIM-ONLY ölçüm register'ları + yazım yüzü |
| T-4 | `StationMeterPort` + Plant yayınları |
| T-5 | UC-2 testleri |
| T-6 | Site JSON istasyon AUX seçeneği + `StationAuxPort` |
| T-7 | UC-3 testleri |
| T-8 | FSS sekansı karakterizasyon testi |
| T-9 | `FssPanelPort` + H₂ rampası |
| T-10 | UC-4 testleri |
| T-11 | IMD fiziksel bant + şebeke frekans modeli |
| T-12 | Site JSON `sim` kalibrasyon alanları |
| T-13 | UC-5 testleri |
| T-14 | T1–T8 kabul testleri |
| T-15 | T9–T13 ve T17 kabul testleri |
