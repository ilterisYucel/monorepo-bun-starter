import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { FIELD_UI, fieldId, loginUi, uiToken } from "./_site";

/**
 * KOŞMA testleri — FL-02 sınırları (SOC / zaman / enerji) gerçek backend
 * iş mantığıyla çalıştırılır ve sahadan (PCS telemetrisi) doğrulanır.
 *
 * Akış (UI tıklamalı → backend → saha):
 * - T1 SOC limiti: H05'e (BESS#3-4) şarj → sim advance ile hızlandır →
 *   management program supervisor hedefe ulaşınca PCS'leri Idle'a alır,
 *   derived program "completed" olur.
 * - T2 Zaman limiti: H05 deşarj, End time +2 dk → operasyon timer'ı (delayed
 *   stop) PCS'i durdurur, programStopAt programı kapatır.
 * - T3 Enerji limiti: H05 deşarj, 0.05 MWh @ 3 MW (~60 sn) → aynı mekanizma.
 * - T4 Stabilite: sahaya normal durum (4 PCS On, setpoint 0, program kapalı,
 *   plantMode manual, derived ready) → enerji takımı denemeye hazır.
 */

test.describe.configure({ mode: "serial", timeout: 300_000 });

const SIM = process.env.SIM_LAB_URL || "http://localhost:8090";
const FIELD = process.env.FIELD_ID || fieldId();

interface Row { deviceId?: string; name?: string; value?: unknown }

async function openOps(page: Page): Promise<void> {
  await loginUi(page);
  await page.locator("[data-proj]").first().click();
  await expect(page.getByRole("tab", { name: "Operations" })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("tab", { name: "Operations" }).click();
  await page.locator("[data-optab=chgdis]").click();
  await page.locator("[data-op=FL-02]").click();
  await expect(page.locator("#fSummary")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-brsel="scope"]').first()).toBeEnabled({ timeout: 30_000 });
}

async function latestRows(request: APIRequestContext, token: string): Promise<Row[]> {
  const res = await request.get(`${FIELD_UI}/api/unified/telemetry/latest-per-name`, {
    headers: { authorization: `Bearer ${token}` },
  });
  return ((await res.json()) as { telemetries?: Row[] }).telemetries ?? [];
}

async function pcsValue(
  request: APIRequestContext,
  token: string,
  deviceId: string,
  name: string,
): Promise<number | undefined> {
  const rows = await latestRows(request, token);
  const row = rows.find((r) => r.deviceId === deviceId && r.name === name);
  return typeof row?.value === "number" ? row.value : undefined;
}

/** BESS# biriminin ortalama BSC SOC'u (container-<n>:BSC-1/2). */
async function unitSoc(
  request: APIRequestContext,
  token: string,
  unit: number,
): Promise<number | undefined> {
  const res = await request.get(`${FIELD_UI}/api/fields/${encodeURIComponent(FIELD)}/containers`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as
    | Array<{ containerId?: string; latestTelemetry?: Row[] }>
    | { containers?: Array<{ containerId?: string; latestTelemetry?: Row[] }> };
  const list = Array.isArray(body) ? body : (body.containers ?? []);
  const rows = list.find((c) => c.containerId === `container-${unit}`)?.latestTelemetry ?? [];
  const socs = rows
    .filter((r) => (r.deviceId === "BSC-1" || r.deviceId === "BSC-2") && r.name === "BSC SOC")
    .map((r) => r.value)
    .filter((v): v is number => typeof v === "number");
  return socs.length > 0 ? socs.reduce((a, b) => a + b, 0) / socs.length : undefined;
}

interface ProgramView { active?: boolean; state?: string; dir?: string; targetSoc?: number }

async function programView(request: APIRequestContext, token: string): Promise<ProgramView | undefined> {
  const res = await request.get(`${FIELD_UI}/api/fields/${encodeURIComponent(FIELD)}/derived`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as { stations?: Record<string, { program?: ProgramView }> };
  const stations = body.stations ?? {};
  const first = Object.values(stations)[0];
  return first?.program;
}

async function putParams(
  request: APIRequestContext,
  token: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const cur = await request.get(`${FIELD_UI}/api/site/params`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const params = ((await cur.json()) as { params?: Record<string, unknown> }).params ?? {};
  await request.put(`${FIELD_UI}/api/site/params`, {
    headers: { authorization: `Bearer ${token}` },
    data: { ...params, ...patch },
  });
}

async function clearProgram(request: APIRequestContext, token: string): Promise<void> {
  await putParams(request, token, { programActive: false });
}

/** Sahayı bir sonraki koşuya hazırla: BCI start (84/76=1) + program kapat. */
async function preparePlant(request: APIRequestContext, token: string): Promise<void> {
  await clearProgram(request, token);
  // Senaryo tabanı sonrası device-service Modbus bağlantısı anlık kopabiliyor —
  // 4 PCS'in taze telemetrisi gelene kadar bekle, sonra bci_prepare (≤3 deneme).
  await expect
    .poll(
      async () => {
        const res = await request.get(`${FIELD_UI}/api/unified/telemetry/latest-per-name`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const rows = ((await res.json()) as { telemetries?: Array<{ deviceId?: string; name?: string; timestamp?: string }> })
          .telemetries ?? [];
        return rows.filter(
          (r) =>
            /^PCS-/.test(r.deviceId ?? "") &&
            r.name === "Inverter Status" &&
            Date.now() - Date.parse(r.timestamp ?? "") < 10_000,
        ).length;
      },
      { timeout: 60_000, interval: 2_000, message: "PCS telemetrisi tazelenmedi" },
    )
    .toBe(4);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const prep = await request.post(`${FIELD_UI}/api/maneuvers/bci_prepare/execute`, {
      headers: { authorization: `Bearer ${token}` },
      data: {},
    });
    if (prep.ok()) {
      try {
        await expect
          .poll(
            async () => {
              const res = await request.get(`${FIELD_UI}/api/operations/runs?limit=8`, {
                headers: { authorization: `Bearer ${token}` },
              });
              const runs = ((await res.json()) as { runs?: Array<{ name: string; status: string }> }).runs ?? [];
              return runs.find((r) => r.name === "bci_prepare")?.status;
            },
            { timeout: 120_000, interval: 3_000, message: "bci_prepare tamamlanmadı" },
          )
          .toBe("completed");
        return;
      } catch {
        // koşu başarısız — sonraki deneme
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 8_000));
  }
  throw new Error("bci_prepare 3 denemede tamamlanamadı");
}

/**
 * Deterministik saha ön koşulu: sim senaryo taban durumu (SOC 55 %, 22 °C) +
 * BCI start. Termal bant (19–25 °C) ve PCS/BSC durumu böylece bilinen olur.
 */
async function resetBaseline(request: APIRequestContext): Promise<void> {
  const saved = await request.post(`${SIM}/api/scenario/save`, {
    data: {
      scenario: {
        id: "e2e-baseline",
        name: "e2e baseline",
        speed: 1,
        baseline: { soc: 55, tempC: 22 },
        steps: [],
      },
    },
  });
  expect(saved.ok()).toBeTruthy();
  const started = await request.post(`${SIM}/api/scenario/start`, { data: { id: "e2e-baseline" } });
  expect(started.ok()).toBeTruthy();
  await new Promise((resolve) => setTimeout(resolve, 6_000));
}

/**
 * Komut — gönder + saha gücünü doğrula. Operasyon kabul edildiği hâlde
 * sahada Modbus/validasyon sarsıntısıyla rollback'e düşebiliyor (host yükü) —
 * koşu durumu kontrol edilip 2 kez yeniden denenir.
 */
async function ensureRunning(
  page: Page,
  request: APIRequestContext,
  token: string,
  deviceId: string,
  predicate: (value: number | undefined) => boolean,
  message: string,
): Promise<void> {
  const runStatus = async (): Promise<string | undefined> => {
    const res = await request.get(`${FIELD_UI}/api/operations/runs?limit=3`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const runs = ((await res.json()) as { runs?: Array<{ name: string; status: string }> }).runs ?? [];
    return runs.find((r) => r.name === "pms03_field_charge" || r.name === "pms03_field_discharge")
      ?.status;
  };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await sendAndConfirm(page);
    try {
      await expect
        .poll(
          async () => predicate(await pcsValue(request, token, deviceId, "Grid Active Power")),
          { timeout: 75_000, interval: 2_000, message },
        )
        .toBe(true);
      return;
    } catch (error) {
      const status = await runStatus();
      if (attempt >= 3 || (status !== "rolled_back" && status !== "failed")) throw error;
      await page.waitForTimeout(10_000);
    }
  }
}

async function selectFeeder(page: Page, cell: string): Promise<void> {
  const feeder = page.locator('[data-brsel="scope"]').filter({ hasText: cell });
  await feeder.click();
  await expect(feeder).toHaveAttribute("aria-pressed", "true");
}

async function sendAndConfirm(page: Page): Promise<void> {
  // Sahada anlık Modbus kopması (host yükü / sim advance) operasyonu
  // rollback'e düşürebilir — UI'dan 2 kez yeniden dene.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const send = page.locator('[data-run="chgdis"]');
    await expect(send).toBeEnabled({ timeout: 30_000 });
    await send.click();
    await page.locator('#fConfirm [data-act="yes"]').click();
    try {
      await expect(page.locator("#fMsg")).toContainText("Command accepted.", { timeout: 90_000 });
      return;
    } catch (error) {
      const message = await page.locator("#fMsg").innerText().catch(() => "");
      if (attempt >= 3 || !/Rejected/.test(message)) throw error;
      await page.waitForTimeout(8_000);
    }
  }
}

test("T1 — SOC limitli şarj: supervisor hedefe ulaşınca PCS'leri durdurur", async ({
  page,
  request,
}) => {
  test.skip(!FIELD, "FIELD_ID yok (stack ayakta mı?)");
  const token = await uiToken(request);
  await resetBaseline(request);
  await preparePlant(request, token);
  await openOps(page);

  // Container telemetrisi bci_prepare sonrası birkaç saniye gecikebilir.
  let soc: number | undefined;
  for (let i = 0; i < 20 && soc === undefined; i += 1) {
    soc = await unitSoc(request, token, 3);
    if (soc === undefined) await page.waitForTimeout(1_000);
  }
  expect(soc, "BESS#3 SOC telemetrisi gelmedi").toBeDefined();
  const target = Math.min(96, Math.round((soc! + 1.5) * 10) / 10);

  await selectFeeder(page, "H05");
  await page.locator('[data-dir="chg"]').click();
  await page.locator("#fSp").fill("2");
  await page.locator("#fTgt").fill(String(target));
  await expect(page.locator("#fSummary")).toContainText(`→ SOC ${target}`);

  // Saha: şarj yönü doğrulandı (Grid Active Power negatif).
  await ensureRunning(
    page,
    request,
    token,
    "PCS-5",
    (value) => (value ?? 0) < -50,
    "PCS-5 şarj yönüne geçmedi",
  );

  // Sim'i hızlandır: hedef SOC'ye hızla ulaş (0.5 sn adımlarla fizik).
  for (let i = 0; i < 4; i += 1) {
    await request.post(`${SIM}/api/sim`, { data: { advance: 600 } });
    const state = await programView(request, token);
    if (state?.state === "completed") break;
  }

  // Supervisor kapanışı: program completed + PCS setpoint 0.
  await expect
    .poll(async () => (await programView(request, token))?.state, {
      timeout: 120_000,
      interval: 3_000,
      message: "şarj programı tamamlanmadı",
    })
    .toBe("completed");
  await expect
    .poll(() => pcsValue(request, token, "PCS-5", "Active Power Setpoint"), {
      timeout: 30_000,
      interval: 2_000,
    })
    .toBe(0);

  // Aktif program kartı sayfa yenilemeden temizlenir (stale kart regresyonu).
  await expect(page.locator("#progCard")).toContainText("No active program", { timeout: 25_000 });

  const socAfter = await unitSoc(request, token, 3);
  expect(socAfter ?? 0).toBeGreaterThanOrEqual(target - 0.6);
  await preparePlant(request, token);
});

test("T2 — Zaman limiti: End time dolunca PCS durur ve program kapanır", async ({
  page,
  request,
}) => {
  test.skip(!FIELD, "FIELD_ID yok (stack ayakta mı?)");
  const token = await uiToken(request);
  await resetBaseline(request);
  await preparePlant(request, token);
  await openOps(page);

  await selectFeeder(page, "H05");
  await page.locator('[data-dir="dis"]').click();
  await page.locator("#fSp").fill("1");
  await page.locator('[data-stopm="time"]').click();
  await page.locator("#fEndDay").selectOption("0");
  const end = new Date(Date.now() + 2 * 60_000);
  const hhmm = `${String(end.getHours()).padStart(2, "0")}:${String(end.getMinutes()).padStart(2, "0")}`;
  await page.locator("#fEndT").fill(hhmm);
  await expect(page.locator("#fSummary")).toContainText("until");

  // Deşarj yönü sahada doğrulandı.
  await ensureRunning(
    page,
    request,
    token,
    "PCS-5",
    (value) => (value ?? 0) > 50,
    "PCS-5 deşarj yönüne geçmedi",
  );

  // Timer (delayed stop) + programStopAt: ~2 dk içinde setpoint 0 + completed.
  await expect
    .poll(() => pcsValue(request, token, "PCS-5", "Active Power Setpoint"), {
      timeout: 200_000,
      interval: 5_000,
      message: "zaman sınırı PCS'i durdurmadı",
    })
    .toBe(0);
  await expect
    .poll(async () => (await programView(request, token))?.state, {
      timeout: 60_000,
      interval: 3_000,
      message: "zaman sınırı programı kapatmadı",
    })
    .toBe("completed");
  // Aktif program kartı sayfa yenilemeden temizlenir.
  await expect(page.locator("#progCard")).toContainText("No active program", { timeout: 25_000 });
  await preparePlant(request, token);
});

test("T3 — Enerji limiti: 0.05 MWh @ 3 MW dolunca PCS durur", async ({ page, request }) => {
  test.skip(!FIELD, "FIELD_ID yok (stack ayakta mı?)");
  const token = await uiToken(request);
  await resetBaseline(request);
  await preparePlant(request, token);
  await openOps(page);

  await selectFeeder(page, "H05");
  await page.locator('[data-dir="dis"]').click();
  await page.locator("#fSp").fill("3");
  await page.locator('[data-stopm="energy"]').click();
  await page.locator("#fMwh").fill("0.05");
  await expect(page.locator("#fSummary")).toContainText("MWh");

  await ensureRunning(
    page,
    request,
    token,
    "PCS-5",
    (value) => (value ?? 0) > 50,
    "PCS-5 deşarj yönüne geçmedi",
  );

  // Enerji → süre (0.05 MWh / 3 MW ≈ 60 sn) → delayed stop.
  await expect
    .poll(() => pcsValue(request, token, "PCS-5", "Active Power Setpoint"), {
      timeout: 180_000,
      interval: 5_000,
      message: "enerji sınırı PCS'i durdurmadı",
    })
    .toBe(0);
  await expect
    .poll(async () => (await programView(request, token))?.state, {
      timeout: 60_000,
      interval: 3_000,
      message: "enerji sınırı programı kapatmadı",
    })
    .toBe("completed");
  await preparePlant(request, token);
});

test("T5 — End program butonu: program kapanır, kart temizlenir, PCS 0'a döner", async ({
  page,
  request,
}) => {
  test.skip(!FIELD, "FIELD_ID yok (stack ayakta mı?)");
  const token = await uiToken(request);
  await resetBaseline(request);
  await preparePlant(request, token);
  await openOps(page);

  await selectFeeder(page, "H05");
  await page.locator('[data-dir="dis"]').click();
  await page.locator("#fSp").fill("1");
  await page.locator("#fTgt").fill("50");
  // Ramp (PE 207/208): %/sn olarak setpoint öncesi PCS'e yazılır.
  await page.locator("#fRamp").fill("50");
  await ensureRunning(
    page,
    request,
    token,
    "PCS-5",
    (value) => (value ?? 0) > 50,
    "PCS-5 deşarj yönüne geçmedi",
  );
  await expect
    .poll(() => pcsValue(request, token, "PCS-5", "Ramp Rate Up"), {
      timeout: 30_000,
      interval: 2_000,
      message: "ramp PCS'e yazılmadı",
    })
    .toBe(50);
  await expect(page.locator("#progCard")).toContainText("Charge / Discharge", { timeout: 30_000 });

  // End program → program inactive + kart boş + PCS setpoint 0.
  await page.locator("#progStop").click();
  await expect(page.locator("#progCard")).toContainText("No active program", { timeout: 30_000 });
  await expect
    .poll(
      async () => {
        const res = await request.get(`${FIELD_UI}/api/site/params`, {
          headers: { authorization: `Bearer ${token}` },
        });
        return ((await res.json()) as { params?: { programActive?: boolean } }).params?.programActive;
      },
      { timeout: 20_000, interval: 2_000 },
    )
    .toBe(false);
  await expect
    .poll(() => pcsValue(request, token, "PCS-5", "Active Power Setpoint"), {
      timeout: 30_000,
      interval: 2_000,
    })
    .toBe(0);

  await preparePlant(request, token);
});

test("T6 — Rest time: kalıcılık + full deşarj sonrası dinlenme fazı", async ({
  page,
  request,
}) => {
  test.skip(!FIELD, "FIELD_ID yok (stack ayakta mı?)");
  const token = await uiToken(request);
  await resetBaseline(request);
  await preparePlant(request, token);
  await openOps(page);

  // UI: rest açık + 0.25 saat → site params'a kalıcı yazılır.
  await page.locator("#parRestOn").check();
  await page.locator("#parRest").fill("0.25");
  await expect
    .poll(
      async () => {
        const res = await request.get(`${FIELD_UI}/api/site/params`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const params = ((await res.json()) as { params?: Record<string, unknown> }).params ?? {};
        return `${params.restOn}:${params.restH}`;
      },
      { timeout: 20_000, interval: 2_000, message: "rest ayarları site params'a yazılmadı" },
    )
    .toBe("true:0.25");

  // Full deşarj (target = socMin) → supervisor durdurur, rest fazı başlar.
  await selectFeeder(page, "H05");
  await page.locator('[data-dir="dis"]').click();
  await page.locator("#fSp").fill("3");
  await page.locator("#fTgt").fill("3.5");
  await ensureRunning(
    page,
    request,
    token,
    "PCS-5",
    (value) => (value ?? 0) > 50,
    "PCS-5 deşarj yönüne geçmedi",
  );

  // SOC 55 → 3.5 deşarjı: güç BSC limitiyle daralarak tabana yaklaşır,
  // limit kapalı bandıyla birimler tamamlanır. Supervisor ~2 sn çevrimde
  // değerlendirir — ilerletme sonrası durumun yakalanması için poll gerekir.
  let state = await programView(request, token);
  for (let i = 0; i < 30 && state?.state !== "rest"; i += 1) {
    await request.post(`${SIM}/api/sim`, { data: { advance: 1000 } });
    if (i % 4 === 3) await page.waitForTimeout(2_000);
    state = await programView(request, token);
  }
  await expect
    .poll(async () => (await programView(request, token))?.state, {
      timeout: 60_000,
      interval: 2_000,
      message: "full deşarj sonrası rest fazı başlamadı",
    })
    .toBe("rest");

  // UI: Active program kartı dinlenme fazını gösterir (sayfa yenilemeden).
  await expect(page.locator("#progCard")).toContainText("Rest time", { timeout: 25_000 });

  // Temizlik: program kapat + rest durumunu sıfırla (Redis state store).
  await clearProgram(request, token);
  try {
    execFileSync("docker", ["exec", "test-site-redis", "redis-cli", "DEL", "management:ext:rest"]);
  } catch {
    // docker erişilemiyorsa rest, test sonrası doğal olarak süresini bekler.
  }
  await preparePlant(request, token);
});

test("T4 — Stabilite kapanışı: saha enerji takımına hazır bırakılır", async ({ page, request }) => {
  test.skip(!FIELD, "FIELD_ID yok (stack ayakta mı?)");
  const token = await uiToken(request);

  await putParams(request, token, { programActive: false, plantMode: "manual" });
  // Deterministik bitiş: taban durumu (SOC 55, 22 °C) + PCS On.
  await resetBaseline(request);
  await preparePlant(request, token);

  // 4 PCS On (12) + setpoint 0; derived program yok; saha ready.
  for (const pcs of ["PCS-1", "PCS-3", "PCS-5", "PCS-7"]) {
    await expect
      .poll(() => pcsValue(request, token, pcs, "Inverter Status"), {
        timeout: 60_000,
        interval: 2_000,
        message: `${pcs} On durumuna dönmedi`,
      })
      .toBe(12);
    await expect
      .poll(() => pcsValue(request, token, pcs, "Active Power Setpoint"), { timeout: 30_000, interval: 2_000 })
      .toBe(0);
  }
  await expect
    .poll(
      async () => {
        const res = await request.get(`${FIELD_UI}/api/fields/${encodeURIComponent(FIELD)}/derived`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const body = (await res.json()) as {
          stations?: Record<string, { ready?: boolean; program?: { active?: boolean } }>;
        };
        const station = Object.values(body.stations ?? {})[0];
        return `${station?.ready}:${station?.program?.active ?? false}`;
      },
      { timeout: 60_000, interval: 2_000, message: "saha ready durumuna dönmedi" },
    )
    .toBe("true:false");

  // UI kontrolü: Operations › Active program kartı boş.
  await openOps(page);
  await expect(page.locator("#progCard")).toContainText("No active program", { timeout: 20_000 });
});
