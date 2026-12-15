import { test, expect, type Page } from "@playwright/test";
import { FIELD_UI, fieldId, loginUi, uiToken } from "./_site";

/**
 * FL-02 (Charge / Discharge) formu, Arbitraj seçimi ve MV hücre operasyon
 * modalı — ekran tıklamalı uçtan uca testler.
 *
 * Kapsam (canlı UI + backend):
 * - Dal (fider) seçimi: PE 1 PCS × 2 bank kompozisyonunda render çökmez;
 *   seçim özet/tahmin/gönderim kilidini doğru etkiler.
 * - Tüm FL-02 girdileri: yön, güç, Target SOC, End time (geçmiş/gelecek),
 *   Energy, Clear / All available — her birinin özet + beklenen sonuç etkisi.
 * - Arbitraj (MK-ARB): seçim site params'a yazılır, MK-ARB "Active" olur,
 *   sayfa yenilemesinde korunur, manual'a geri alınır.
 * - MV hücre (H04): manual gate → Operate MV Cell → interlock durumları →
 *   gerçek backend komutları (kesici aç, ES kapat/aç, kesici kapat) →
 *   telemetri pozisyonu doğrulanır (front → backend → saha → UI).
 * - FL-02 gönderimi: UI'dan Send + Confirm → site params program + backend
 *   operasyon koşusu (pms03_field_discharge) → temizlik (stop).
 */

test.describe.configure({ mode: "serial", timeout: 180_000 });

const SUMMARY = "#fSummary";
const SEND = '[data-run="chgdis"]';
const FEEDER = '[data-brsel="scope"]';

async function openOps(page: Page): Promise<void> {
  await loginUi(page);
  await page.locator("[data-proj]").first().click();
  await expect(page.getByRole("tab", { name: "Operations" })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("tab", { name: "Operations" }).click();
  await page.locator("[data-optab=chgdis]").click();
  await page.locator("[data-op=FL-02]").click();
  await expect(page.locator(SUMMARY)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(FEEDER).first()).toBeEnabled({ timeout: 30_000 });
}

async function openProject(page: Page): Promise<void> {
  await loginUi(page);
  await page.locator("[data-proj]").first().click();
  await expect(page.getByRole("tab", { name: "Operations" })).toBeVisible({ timeout: 20_000 });
}

test("FL-02: dal seçimi + Target SOC / End time / Energy / yön-güç tüm alanların etkisi", async ({
  page,
}) => {
  test.skip(!fieldId(), "FIELD_ID yok (stack ayakta mı?)");
  await openOps(page);

  const summary = page.locator(SUMMARY);
  const send = page.locator(SEND);
  const feeders = page.locator(FEEDER);
  await expect(feeders).toHaveCount(2);

  // 1) Dal seçimi (H04) — PE kompozisyonunda crash yok, seçim özete işler.
  const h04 = feeders.filter({ hasText: "H04" });
  await h04.click();
  await expect(h04).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-chip="scope"][data-n="1"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-chip="scope"][data-n="2"]')).toHaveAttribute("aria-pressed", "true");
  await expect(summary).toContainText("H04 ·");
  await expect(page.locator("#fDispatch")).toContainText("H04 · Feeder A");
  await expect(summary).not.toContainText("no branch selected");
  await expect(page.locator("#brLimits")).toContainText("Chargeable now");
  await expect(send).toBeEnabled();

  // 3) Yön — Charge / Discharge özet başlığını değiştirir.
  await page.locator('[data-dir="chg"]').click();
  await expect(summary).toContainText("Charge");
  await page.locator('[data-dir="dis"]').click();
  await expect(summary).toContainText("Discharge");

  // 2) Target SOC — şarj yönünde hedef, özet ve beklenen sonuca yansır.
  await page.locator('[data-dir="chg"]').click();
  await expect(summary).toContainText("Charge");
  await page.locator("#fTgt").fill("85");
  await expect(summary).toContainText("→ SOC 85");
  await expect(page.locator("#fExpect")).toContainText("max 85.0 %");

  // 4) Güç — özet + PCS dağıtım tablosu güncellenir.
  await page.locator("#fSp").fill("5");
  await expect(summary).toContainText("5.0 MW Σ PCS");
  await expect(page.locator("#fDispatch")).toContainText("5.00 MW ÷");

  // 5) End time — geçmiş saat engellenir, gelecek saat kabul edilir.
  await page.locator('[data-stopm="time"]').click();
  await expect(page.locator("#fEndT")).toBeVisible();
  await page.locator("#fEndDay").selectOption("0");
  await page.locator("#fEndT").fill("00:01");
  await expect(page.locator("#fExpect")).toContainText("End time must be after the start time");
  await expect(send).toBeDisabled();
  await page.locator("#fEndT").fill("23:59");
  await expect(page.locator("#fExpect")).not.toContainText("End time must be after the start time");
  await expect(summary).toContainText("until");
  await expect(send).toBeEnabled();

  // 6) Energy — MWh girdisi özet + beklenen sonuçta görünür.
  await page.locator('[data-stopm="energy"]').click();
  await expect(page.locator("#fMwh")).toBeVisible();
  await page.locator("#fMwh").fill("4");
  await expect(summary).toContainText("for 4.0 MWh");
  await expect(page.locator("#fExpect")).toContainText("requested 4.0 MWh");

  // 7) Target SOC'a dönüş — değer korunur.
  await page.locator('[data-stopm="soc"]').click();
  await expect(page.locator("#fTgt")).toHaveValue("85");

  // 8) Clear — seçim yokken özet "no branch selected", gönderim kilitli.
  await page.locator('[data-none="scope"]').click();
  await expect(summary).toContainText("no branch selected");
  await expect(send).toBeDisabled();
  await expect(send).toHaveAttribute("title", /select at least one branch/);

  // 9) All available — iki fider de seçilir, gönderim açılır.
  await page.locator('[data-all="scope"]').click();
  await expect(summary).toContainText("H04");
  await expect(summary).toContainText("H05");
  await expect(send).toBeEnabled();
});

test("MK-ARB: Arbitraj seçimi kalıcıdır (site params), MK-ARB Active gösterir", async ({
  page,
  request,
}) => {
  test.skip(!fieldId(), "FIELD_ID yok (stack ayakta mı?)");
  await openProject(page);
  await page.getByRole("tab", { name: "Operations" }).click();
  const token = await uiToken(request);

  const plantMode = async (): Promise<string | undefined> => {
    const res = await request.get(`${FIELD_UI}/api/site/params`, {
      headers: { authorization: `Bearer ${token}` },
    });
    return ((await res.json()) as { params?: { plantMode?: string } }).params?.plantMode;
  };

  await page.locator("[data-optab=market]").click();
  await page.locator("[data-op=MK-ARB]").click();
  await expect(page.locator("#mkState")).toContainText("Not active");

  // Charge-Discharge › Scenario: Arbitrage seçimi.
  await page.locator("[data-optab=chgdis]").click();
  await page.locator("[data-op=FL-02]").click();
  const arb = page.locator('[data-scen="arb"]');
  await expect(arb).toBeEnabled({ timeout: 20_000 });
  await arb.check();
  await expect(page.locator('[data-scen="arb"]')).toBeChecked();

  // Backend kalıcılığı (PUT /api/site/params).
  await expect.poll(plantMode, { timeout: 15_000 }).toBe("arb");

  // MK-ARB ekranı artık Active.
  await page.locator("[data-optab=market]").click();
  await page.locator("[data-op=MK-ARB]").click();
  await expect(page.locator("#mkState")).toContainText("Active");

  // Sayfa yenilemesi: seçim backend'ten geri yüklenir.
  await page.reload();
  await loginUi(page);
  await page.locator("[data-proj]").first().click();
  await page.getByRole("tab", { name: "Operations" }).click();
  await page.locator("[data-optab=market]").click();
  await page.locator("[data-op=MK-ARB]").click();
  await expect(page.locator("#mkState")).toContainText("Active", { timeout: 20_000 });

  // Temizlik: manual moda dön.
  await page.locator("[data-optab=chgdis]").click();
  await page.locator("[data-op=FL-02]").click();
  await page.locator('[data-scen="arb"]').uncheck();
  await expect.poll(plantMode, { timeout: 15_000 }).toBe("manual");
});

test("MV hücre: Operate MV Cell interlock'ları + gerçek backend komutları (H04 aç / ES / kapat)", async ({
  page,
  request,
}) => {
  test.skip(!fieldId(), "FIELD_ID yok (stack ayakta mı?)");
  await openProject(page);
  await page.getByRole("tab", { name: "Site layout" }).click();

  // H04 hücresini tek hat şemasından seç → detay paneli açılır.
  const cellH04 = page.locator('.nm-cellhit[data-cell="H04"]');
  await expect(cellH04).toBeVisible({ timeout: 20_000 });
  await cellH04.click();

  // Manual operation gate (komut ekranı kilidi).
  await page.locator('[data-mg="mv:H04"]').click();
  const gateDlg = page.locator("dialog.mg-dlg");
  await expect(gateDlg).toBeVisible();
  await gateDlg.locator('button[value="yes"]').click();

  await page.locator('[data-dlg="H04"]').click();
  const dlg = page.locator("#dlg");
  await expect(dlg).toBeVisible();

  // Başlangıç: kesici kapalı, ES açık → yalnız "Open breaker" etkin.
  await expect(dlg.locator('[data-dact="cb_open"]')).toBeEnabled();
  await expect(dlg.locator('[data-dact="cb_close"]')).toBeDisabled();
  await expect(dlg.locator('[data-dact="es_close"]')).toBeDisabled();
  await expect(dlg.locator('[data-dact="es_open"]')).toBeDisabled();
  await expect(dlg).toContainText("Interlock: breaker closed – open it first");

  // 1) Kesiciyi aç (backend komutu: H04_open).
  await dlg.locator('[data-dact="cb_open"]').click();
  await dlg.locator("[data-dok]").click();
  await expect(dlg.locator(".okmsg")).toContainText("Command executed.", { timeout: 25_000 });
  await expect(dlg.locator('[data-dact="es_close"]')).toBeEnabled({ timeout: 15_000 });
  await expect(dlg.locator('[data-dact="cb_open"]')).toBeDisabled();

  // 2) ES kapat (manual onay: H04_earth_close) → kesici kapatma interlock'u.
  await dlg.locator('[data-dact="es_close"]').click();
  await dlg.locator("[data-dok]").click();
  await expect(dlg.locator(".okmsg")).toContainText("Position confirmed.", { timeout: 25_000 });
  await expect(dlg.locator('[data-dact="cb_close"]')).toBeDisabled({ timeout: 15_000 });
  await expect(dlg).toContainText("Interlock: earthing switch closed – open it first");

  // 3) ES aç (H04_earth_open).
  await dlg.locator('[data-dact="es_open"]').click();
  await dlg.locator("[data-dok]").click();
  await expect(dlg.locator(".okmsg")).toContainText("Position confirmed.", { timeout: 25_000 });
  await expect(dlg.locator('[data-dact="cb_close"]')).toBeEnabled({ timeout: 15_000 });

  // 4) Kesiciyi kapat (H04_close) — başlangıç durumuna dön.
  await dlg.locator('[data-dact="cb_close"]').click();
  await dlg.locator("[data-dok]").click();
  await expect(dlg.locator(".okmsg")).toContainText("Command executed.", { timeout: 25_000 });
  await expect(dlg.locator('[data-dact="cb_open"]')).toBeEnabled({ timeout: 15_000 });

  // Saha telemetrisi: H04 Breaker = 1 (kapalı), H04 Earth = 0 (açık).
  const token = await uiToken(request);
  await expect
    .poll(
      async () => {
        const res = await request.get(`${FIELD_UI}/api/unified/telemetry/latest-per-name`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const rows =
          ((await res.json()) as { telemetries?: Array<{ deviceId?: string; name?: string; value?: unknown }> })
            .telemetries ?? [];
        const pick = (name: string): unknown =>
          rows.find((r) => r.deviceId === "DEMO-MV-1" && r.name === name)?.value;
        return `${pick("H04 Breaker")}:${pick("H04 Earth")}`;
      },
      { timeout: 15_000, interval: 1_000, message: "H04 pozisyonu eski haline dönmedi" },
    )
    .toBe("1:0");

  // Ünite RMU diyaloğu: H02 = MV ayırıcı (H02_open/H02_close) — artık tıklanabilir.
  await dlg.locator("#dlgClose").click();
  const unit1 = page.locator('.nm-unit[data-unit="1"]');
  await expect(unit1).toBeVisible({ timeout: 20_000 });
  await unit1.click();
  await page.locator('[data-mg="rmu:1"]').click();
  const gateDlg2 = page.locator("dialog.mg-dlg");
  await expect(gateDlg2).toBeVisible();
  await gateDlg2.locator('button[value="yes"]').click();
  await page.locator('[data-dlg="U1"]').click();
  const rmuDlg = page.locator("#dlg");
  await expect(rmuDlg).toBeVisible();
  await expect(rmuDlg.locator('[data-dact="h2_open"]')).toBeEnabled();
  await expect(rmuDlg.locator('[data-dact="h2_close"]')).toBeDisabled();
  await rmuDlg.locator('[data-dact="h2_open"]').click();
  await rmuDlg.locator("[data-dok]").click();
  await expect(rmuDlg.locator(".okmsg")).toContainText("Command executed.", { timeout: 25_000 });
  await expect(rmuDlg.locator('[data-dact="h2_close"]')).toBeEnabled({ timeout: 15_000 });
  await rmuDlg.locator('[data-dact="h2_close"]').click();
  await rmuDlg.locator("[data-dok]").click();
  await expect(rmuDlg.locator(".okmsg")).toContainText("Command executed.", { timeout: 25_000 });
  await expect(rmuDlg.locator('[data-dact="h2_open"]')).toBeEnabled({ timeout: 15_000 });
  await rmuDlg.locator("#dlgClose").click();

  // Temizlik: kesici açılırken grid'siz kalan PCS'ler fault'a düştü — kurtarma
  // operasyonu (FL-PMS-07 bci_recovery) ile sahaya normal duruma dönülür.
  const rec = await request.post(`${FIELD_UI}/api/operations/pms07_recovery/execute`, {
    headers: { authorization: `Bearer ${token}` },
    data: { params: {} },
  });
  expect(rec.ok()).toBeTruthy();
  await expect
    .poll(
      async () => {
        const res = await request.get(`${FIELD_UI}/api/operations/runs?limit=5`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const runs = ((await res.json()) as { runs?: Array<{ name: string; status: string }> }).runs ?? [];
        return runs.find((r) => r.name === "pms07_recovery")?.status;
      },
      { timeout: 60_000, interval: 2_000, message: "pms07_recovery tamamlanmadı" },
    )
    .toBe("completed");
});

test("FL-02 gönderimi: UI Send + Confirm → backend operasyon + program (uçtan uca)", async ({
  page,
  request,
}) => {
  test.skip(!fieldId(), "FIELD_ID yok (stack ayakta mı?)");
  await openOps(page);
  const token = await uiToken(request);

  // H04 seç + 1 MW, Discharge, SOC 55.
  await page.locator(FEEDER).filter({ hasText: "H04" }).click();
  await expect(page.locator(SUMMARY)).toContainText("H04 ·");
  await page.locator("#fSp").fill("1");
  await page.locator('[data-dir="dis"]').click();
  await page.locator("#fTgt").fill("55");

  const send = page.locator(SEND);
  await expect(send).toBeEnabled({ timeout: 20_000 });
  await send.click();
  await page.locator('#fConfirm [data-act="yes"]').click();
  await expect(page.locator("#fMsg")).toContainText("Command accepted.", { timeout: 60_000 });

  // Backend: program parametreleri + operasyon koşusu.
  await expect
    .poll(
      async () => {
        const res = await request.get(`${FIELD_UI}/api/site/params`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const p = (await res.json()) as { params?: { programActive?: boolean; programDir?: string } };
        return `${p.params?.programActive}:${p.params?.programDir}`;
      },
      { timeout: 15_000 },
    )
    .toBe("true:dis");

  interface RunRow { name: string; status: string }
  const runStatus = async (): Promise<string | undefined> => {
    const res = await request.get(`${FIELD_UI}/api/operations/runs?limit=5`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const runs = ((await res.json()) as { runs?: RunRow[] }).runs ?? [];
    const run = runs.find((r) => r.name === "pms03_field_discharge");
    return run?.status;
  };
  await expect.poll(runStatus, { timeout: 15_000 }).toBeDefined();
  await expect
    .poll(runStatus, { timeout: 90_000, interval: 2_000, message: "pms03_field_discharge tamamlanmadı" })
    .toMatch(/^(completed|failed|rolled_back|cancelled)$/);

  // Temizlik: programı kapat + saha stop.
  const cur = await request.get(`${FIELD_UI}/api/site/params`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const params = ((await cur.json()) as { params?: Record<string, unknown> }).params ?? {};
  await request.put(`${FIELD_UI}/api/site/params`, {
    headers: { authorization: `Bearer ${token}` },
    data: { ...params, programActive: false },
  });
  await request.post(`${FIELD_UI}/api/operations/pms02_field_stop/execute`, {
    headers: { authorization: `Bearer ${token}` },
    data: { params: {} },
  });
  // PCS'leri tekrar hazır duruma getir (BCI 84/76 = 1 → Inverter On).
  const prep = await request.post(`${FIELD_UI}/api/maneuvers/bci_prepare/execute`, {
    headers: { authorization: `Bearer ${token}` },
    data: {},
  });
  expect(prep.ok()).toBeTruthy();
  await expect
    .poll(
      async () => {
        const res = await request.get(`${FIELD_UI}/api/operations/runs?limit=8`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const runs = ((await res.json()) as { runs?: Array<{ name: string; status: string }> }).runs ?? [];
        return runs.find((r) => r.name === "bci_prepare")?.status;
      },
      { timeout: 60_000, interval: 2_000, message: "bci_prepare tamamlanmadı" },
    )
    .toBe("completed");
});
