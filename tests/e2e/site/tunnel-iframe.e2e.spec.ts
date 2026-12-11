import { expect, test } from "@playwright/test";

/**
 * E2E-T: Site layout → BESS kartı → "Open container console" → tünel iframe'i.
 *
 * Doğrular (KONTEYNER-EMS-UI-MIMARISI UC-3 + UX):
 * - Buton rack sıcaklıklarının altında görünür; tünel oturumu site web-service üzerinden açılır.
 * - Iframe TAM EKRAN overlay'de, konteyner EMS konsolu CANLI veriyle açılır.
 * - Kapatma: overlay butonu ve Esc; kapanınca iframe DOM'dan kalkar (polling durur).
 * - Tek konteyner: konsol açıkken diğer tünel butonları disabled.
 * - Site ve konteyner token anahtarları ayrıdır (gdpms vs gdems) — site oturumu bozulmaz.
 */

test.setTimeout(90_000);

const FIELD_UI = process.env.FIELD_UI_URL ?? "http://localhost:8088";
const SITE_API = process.env.SITE_API_URL ?? "http://localhost:5002";
const CONTAINER_API = process.env.CONTAINER_API_URL ?? "http://localhost:5001";
const SITE_USER = process.env.E2E_PMS_USER ?? "admin2";
const SITE_PASS = process.env.E2E_PMS_PASS ?? "admin123";
const CTR_USER = process.env.E2E_CTR_USER ?? "admin";
const CTR_PASS = process.env.E2E_CTR_PASS ?? "password456";

async function loginToken(request: import("@playwright/test").APIRequestContext, base: string, user: string, pass: string) {
  const res = await request.post(`${base}/api/auth/login`, { data: { username: user, password: pass } });
  expect(res.ok(), `login ${base}`).toBeTruthy();
  return ((await res.json()) as { accessToken: string }).accessToken;
}

test("E2E-T: BESS kartından tünel iframe'i TAM EKRAN açılır; tek konsol; Esc/buton kapatır", async ({ page, request }) => {
  const siteToken = await loginToken(request, SITE_API, SITE_USER, SITE_PASS);
  const ctrToken = await loginToken(request, CONTAINER_API, CTR_USER, CTR_PASS);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(({ site, ctr }) => {
    localStorage.setItem("gdpms.accessToken", site);
    localStorage.setItem("gdems.accessToken", ctr);
  }, { site: siteToken, ctr: ctrToken });

  await page.goto(FIELD_UI, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);
  await page.evaluate(() => document.querySelector("button.pcard")?.click());
  await page.waitForTimeout(1500);
  await page.evaluate(() => document.querySelector('button[data-view="site"]')?.click());
  await page.waitForTimeout(2500);

  // BESS#1'i seç → sağ kart (rack sıcaklıkları + tünel butonu).
  await page.evaluate(() => document.querySelector('.nm-unit[data-unit="1"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true })));
  await page.waitForTimeout(1200);
  const btn = page.locator('#detail [data-tunnel]');
  await expect(btn).toHaveCount(1);
  await btn.click();
  await page.waitForTimeout(6000);

  // Tam ekran overlay + doğru konteyner başlığı.
  const overlay = page.locator("#tunOverlay");
  await expect(overlay).toBeVisible();
  expect(await page.locator("#tunTitle").textContent()).toContain("container-1");
  expect(await page.evaluate(() => document.body.classList.contains("tun-open"))).toBe(true);

  const frame = page.frames().find((f) => f !== page.mainFrame() && f.url().includes("/peers/container-"));
  expect(frame, "tunnel iframe").toBeTruthy();
  const box = await page.locator("#tunBody iframe").boundingBox();
  const viewport = page.viewportSize()!;
  expect(box!.width).toBeGreaterThan(viewport.width * 0.95);
  expect(box!.height).toBeGreaterThan(viewport.height * 0.85);

  const kpis = await frame!.evaluate(() => document.getElementById("kpis")?.innerText ?? "");
  expect(kpis).toContain("SOC A");
  expect(kpis).toContain("BSC-A");

  // Tek konteyner: konsol açıkken tünel butonları disabled.
  expect(await page.locator('#detail [data-tunnel]').isDisabled()).toBe(true);

  // Token izolasyonu.
  const keys = await page.evaluate(() => ({
    site: localStorage.getItem("gdpms.accessToken"),
    ctr: localStorage.getItem("gdems.accessToken"),
  }));
  expect(keys.site).toBe(siteToken);
  expect(keys.ctr).toBe(ctrToken);
  expect(errors).toEqual([]);

  // Kapat (buton) → iframe DOM'dan kalkar, scroll kilidi açılır, buton yeniden aktif.
  await page.locator("#tunCloseBtn").click();
  await page.waitForTimeout(600);
  await expect(overlay).toBeHidden();
  expect(await page.evaluate(() => document.querySelectorAll("#tunBody iframe").length)).toBe(0);
  expect(await page.evaluate(() => document.body.classList.contains("tun-open"))).toBe(false);
  expect(await page.locator('#detail [data-tunnel]').isDisabled()).toBe(false);

  // Yeniden aç → Esc ile kapat.
  await page.locator('#detail [data-tunnel]').click();
  await page.waitForTimeout(2500);
  await expect(overlay).toBeVisible();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await expect(overlay).toBeHidden();
  expect(errors).toEqual([]);
});
