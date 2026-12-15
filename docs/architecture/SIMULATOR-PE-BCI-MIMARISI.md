# SIMULATOR-PE-BCI — Power Electronics PCSK 4390 + BCI simülatörü (yeni PCS türü)

| Alan | Değer |
| :--- | :--- |
| Status | 🟡 Geliştirmede |
| Tarih | 2026-12-14 |
| Kapsam | `packages/simulators/src/physical` (model + yüz + saha), `configs/pe-bci-pcs.json`, `configs/maneuvers/site/*`, `apps/sim-lab/src/http/snapshot.ts`, `tools/test-stack.mjs` |
| Kaynaklar | PCSMAP01FI-BCI_Controller (Rev F, Ağustos 2025) · PMS-01 veri envanteri · PMS-02 operasyon ve manevralar (§0.5 K-BCI) · PMS-06 kalibrasyon · EMS-04 / EMS-05 |
| Not | Bu doküman sunucu-üstü canlı geliştirme kuralıyla (onay kapısız, SPEC notu düşerek) yazıldı. Tam SPEC-SABLONU dönüşümü açık karar A-5'tir. |

## Kararlar

| ID | Karar | Gerekçe |
| :--- | :--- | :--- |
| K-1 | Wattox korunur; PCS türü saha spec'inde `pcs.type: "wattox" \| "pe-bci"` ile seçilir (varsayılan `wattox`). | Developer kararı ("ikisi de kalsın"). Mevcut testler/e2e Wattox'a bağlı. |
| K-2 | `pe-bci`: konteyner başına **tek** PCSK FP4390K2; iki DC girişi var: bara 1 ← BSC-1, bara 2 ← BSC-2. `perContainer` 0 ya da 1 olabilir. | Proje topolojisi: 8 + 8 raf, iki bara, çift DC girişli 4390 kVA PCS. |
| K-3 | **K-BCI (PMS-02 §0.5):** BSC'yi BCI yönetir (40000 heartbeat + 40010 komutları). EMS/PMS BSC'ye komut yazmaz. BCI manevraları yalnızca DC kesiciyi (konteyner CB) ve BCI register'larını kullanır. | Saha mimarisi: her hareket PMS → BCI üzerinden yürür. |
| K-4 | Kimlik uyumu: konteyner c'nin PE PCS'i `PCS-(2c−1)` olur ("A" konumu). | `gd-pms-site#unitScope`, BESS#n'i PCS-(2n−1)/PCS-2n ile eşler. Extension'a dokunmadan doğru eşleşme sağlanır. Extension'da başka geliştiricinin commit'lenmemiş işi var. |
| K-5 | Setpoint işareti Wattox ile aynıdır: `Active Power Setpoint` mühendislik değerinde **+ = deşarj** (ölçek −0.439 kW/ham). BCI ham 77 değerinde + = şarj. | POI kontrolü (`gd-pms-site#applyPoiControl`) ve `charge`/`discharge` komut şablonları değişmeden çalışır. |
| K-6 | PMS uyumu için takma ad telemetriler eklenir: `PCS Operation Status` ← 3003, `Max Allowable Charging/Discharging Power` ← 250/251 (kW). | `computeStation` bu adları okur. |
| K-7 | PMS kararı (14.12.2026): Idle Mode (85) yazılmaz. Idle = 77 = 0 / 82 = 0, 76 = 1 kalır. 176/177 (Open/Close MV) kullanılmaz; yazılırsa uyumluluk uyarısı verilir ve değer 0'a döner. | PMS-02 §0.5. |
| K-8 | Test-stack'te tür seçimi `--pcs pe-bci` ya da `PCS_TYPE=pe-bci` ile yapılır. Varyant dosyaları değişmez; yalnızca aktif kopyalar yamalanır. | Diğer geliştiricilerin stack'i varsayılan Wattox'ta kalır. |

## Bileşenler

- `models/pcs-pe.ts#PePcsk` — invertör durum makinesi:
  - Akış: 0 PowerUp → INIT → 2 Off → precharge → DC ready → PRE_ON → 12 ON / 9 Ready. Diğer durumlar: 10 Wait, 13 Stop, 17 Fault.
  - Korumalar: F56 E-stop, F31 ada çalışma, F40 izolasyon, F11 aşırı yük, F21 DC aralık.
  - Fiziksel davranış: bara başına rampa, η eğrisi, sıcaklıkla derating (40 °C → 50 °C arası 4390 → 4075 kVA) ve modül termali.
- `models/bci.ts#BciController` — BCI AC:
  - Görevler: SCADA gözetimi (73 / 137), BSC heartbeat, başlatma ve durdurma sırası (76 → BSC Start/Close → 210 → invertör; 76 = 0 → 211 → OPEN_ALL/STOP), acil durdurma (2501), reset darbeleri (170, 421 + 100k), limitler (108/109, 116/117, 120/121) ve güç dağıtımı (SoC dengeli; Multi P 101 / 78 + m).
  - `chargeCurrentA(m)` → BSC isteği (+ = şarj).
- `faces/bci-face.ts#bciFace` — Modbus yüzü: 3123 + 5(m−1) bara ölçümleri, 3153–3161 şebeke, 3897 + 43n modüller, 8037 + 1000k BESS kopyaları, 419–423 + 100k ve 463 + 100k haberleşme. Ayrıca `bciWriteLimitGuard`.
- `site/site-config.ts#expandSite` — pe dalı: PCS-(2c−1), `buses`, BSC'lerde `busbar`; konnektör (BmsLink) yoktur.
- `site/plant.ts#Plant` — BCI her tick'te dizilerden önce adımlanır. BSC isteği `bci.chargeCurrentA(m)` değeridir. Ayrıca `bcis` haritası, totals ve izolasyon portu.
- `site/ems-export.ts` — `pe-bci-pcs` dosya adı, topology `pcs` listesi, `gridLink`.
- `scenarios/engine.ts` — taban durum ve `autostart` BCI'yı da yönetir.
- `configs/pe-bci-pcs.json` — 110 telemetri, 13 komut, 5 alarm.
- `configs/maneuvers/site/maneuvers.json` — `bci_*` manevraları.
- `configs/maneuvers/site/operations.json` — `pms0x_*` operasyonları.

## Manevra eşlemesi (PMS-02 / PMS-06)

| PMS akışı | Operasyon | Manevra | Register dizisi |
| :--- | :--- | :--- | :--- |
| FL-PMS-03 Şarj/Deşarj | `pms03_field_charge` / `pms03_field_discharge` | `bci_charge` / `bci_discharge` | CB kapat → 84 = 1 → 77/82 = 0 → 76 = 1 (doğrulama: 3003 ∈ {9, 12}) → 77 |
| FL-PMS-02 Stop | `pms02_field_stop` | `bci_stop` | 77/82 = 0 → 76 = 0 |
| FL-PMS-02 Idle | — | `bci_idle` | 77/82 = 0 |
| FL-PMS-05 Acil | `pms05_emergency_stop` | `bci_emergency_stop` | 2501 = 1 → RMU izolasyon |
| FL-PMS-06 Kalibrasyon | `pms06_calibration` + `pms06_calibration_rest` | `bci_calibration_charge` / `bci_calibration_rest` | 0.05 CP ≈ 178 kW (77 ≈ +4.1 %) → ort. hücre V > 3.342 V → 77 = 0 (10 dk) → SOC %97'ye kadar tekrar → balancing = 0 ve ΔV < 18.5 mV |
| FL-PMS-07 Kurtarma | `pms07_recovery` | `bci_recovery` | 2501 = 0 → 170 → 421/521 → 77/82 = 0 |

## Ölçek varsayımları (A-2)

| Büyüklük | Tip | Ölçek |
| :--- | :--- | :--- |
| Yüzde (77, 78–79, 82, 171–174, 180–183, 207/208, 250/251, 86) | INT16 / UINT16 | ×0.01 % |
| P / Q (kW / kVAr; 3123, 3159, 3160) | INT16 | ×1, + = deşarj / veriş |
| Akım (A; 3124, BESS kopyası) | INT16 | ×1, + = deşarj |
| Gerilim (V) | UINT16 | ×1 |
| Hücre gerilimi | UINT16 | ×0.001 V |
| Sıcaklık (BESS / ortam) | INT16 | ×0.1 °C; modül sıcaklıkları ×0.01 °C |
| Enerji (252 / 254) | UINT32 | kWh |

## Testler

`packages/simulators/src/physical/site/pe-bci.test.ts` (13 test):
- saha üretimi;
- 76 = 1 sırası;
- şarj/deşarj işareti;
- Multi P;
- Stop (±0.5 A × raf);
- 76 = 0 → kontaktörler açık;
- SCADA zaman aşımı;
- 2501 + Recovery;
- F31;
- 0.05 CP;
- BESS kopyaları;
- salt-okunur 0x02.

Paketin tamamı: 353/353 yeşil.

## Açık kararlar

| ID | Konu |
| :--- | :--- |
| A-1 | BESS comms adresi çelişkili: Overview sekmesinde 463 + 100(n−1), Maintenance sekmesinde 423 + 100n. İkisi de yayınlanır; proje ekiyle doğrulanmalı. |
| A-2 | Ölçekler web sunucusu tablolarından alınan varsayımlardır (yukarıdaki tablo). Proje ekine göre (§4.4) düzeltilecek. |
| A-3 | 3162 şebeke frekansı SIM-ONLY adrestir; gerçek adres PE'den gelecek. INV_FAULT kodlarından yalnız F56 kılavuzda var, diğerleri SIM-ONLY. |
| A-4 | 108/109 BESS akım limiti: kılavuz varsayılanı 600 A, simülasyondaki proje değeri 1700 A. |
| A-5 | Bu notun SPEC-SABLONU'na tam dönüşümü (FR / GWT / AK) ve KAPANIŞ dokümanı. |
| A-6 | `gd-pms-site` gerçek PE kimliklerine (PCS-c) geçerse `unitScope` türden bağımsız hale getirilmeli. Mimari öneri: istasyon config'inde `units: { n: { pcs: [...] } }` açık eşlemesi. |
| A-7 | Sim-lab arıza kataloğu (`faults/catalog.ts`) yalnız Wattox PCS arızalarını tanıyor. PE arızaları (F56/F31/F40/F11, SCADA kaybı) eklenmeli. |
