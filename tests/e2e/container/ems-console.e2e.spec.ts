import { expect, test, type Page } from "@playwright/test";

/**
 * E2E-C: konteyner EMS konsolu (apps/container) — canlı stack.
 *
 * Kapsam (KONTEYNER-EMS-UI-MIMARISI UC-4/AK-4.1-AK-4.2):
 * - Gerçek konteyner backend'i (container-1 web-service) ile Overview KPI'ları dolar.
 * - Sekmeler (Equipment/Devices/Control/Faults/History) hatasız açılır.
 * - Olay günlüğü backend koşularından beslenir (A2).
 * - Demo modu (?demo=1) sim ile aynen çalışır.
 */

// Konsol tek-dosya + canlı poll; ilk yükleme yavaş olabilir.
test.setTimeout(90_000);

const EMS_UI = process.env.EMS_UI_URL ?? "http://localhost:5081";
const API = process.env.EMS_API_URL ?? "http://localhost:5001";
const USER = process.env.E2E_CTR_USER ?? "admin";
const PASS = process.env.E2E_CTR_PASS ?? "password456";

async function tokenFor(page: Page): Promise<string> {
  const res = await page.request.post(`${API}/api/auth/login`, {
    data: { username: USER, password: PASS },
  });
  expect(res.ok(), `login ${API}`).toBeTruthy();
  const body = (await res.json()) as { accessToken?: string };
  expect(body.accessToken, "accessToken").toBeTruthy();
  return body.accessToken as string;
}

test("E2E-C: konteyner EMS konsolu canlı veriyle açılır", async ({ page }) => {
  const token = await tokenFor(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Konteyner konsolu KENDİ token anahtarını kullanır (site oturumu ezilmez).
  await page.addInitScript((t) => localStorage.setItem("gdems.accessToken", t), token);

  await page.goto(EMS_UI, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(4000);

  // Overview: KPI'lar gerçek telemetriden dolu; demo rozeti gizli.
  const kpis = await page.evaluate(() => document.getElementById("kpis")?.innerText ?? "");
  expect(kpis).toContain("SOC A");
  expect(kpis).toContain("BSC-A");
  expect(await page.evaluate(() => document.querySelector("span.demo")?.hidden ?? false)).toBe(true);

  // Sekmeler hatasız gezilir.
  for (const view of ["container", "devices", "control", "faults", "hist"]) {
    await page.evaluate((v) => document.querySelector(`button[data-view="${v}"]`)?.click(), view);
    await page.waitForTimeout(1200);
    const body = await page.evaluate(() => document.body.innerText);
    expect(body.length).toBeGreaterThan(400);
    await page.evaluate(() => document.querySelector('button[data-view="overview"]')?.click());
    await page.waitForTimeout(400);
  }
  expect(errors).toEqual([]);

  // Olay günlüğü backend koşularından beslenir (A2) — en az bir olay.
  const logText = await page.evaluate(() => document.getElementById("logCount")?.textContent ?? "");
  expect(logText).toMatch(/\d+ of \d+ events/);
  const logEntries = await page.evaluate(() => document.querySelectorAll("#log li").length);
  expect(logEntries).toBeGreaterThan(0);
});

test("E2E-C: ?demo=1 simülatörü korunur (gerileme yok)", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${EMS_UI}/?demo=1`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const kpis = await page.evaluate(() => document.getElementById("kpis")?.innerText ?? "");
  expect(kpis).toContain("SOC A");
  expect(errors).toEqual([]);
});
