import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { FIELD_UI, fieldId, loginUi, uiToken } from "./_site";

/**
 * Arbitraj motoru (plant controller v1) — koşma testleri.
 *
 * - PTF kuralı (gün öncesi seriden) doğruyken PCS'e gerçek setpoint yazılır,
 *   kural ters çevrilince yön değişir, kural kapatılınca 0'a döner.
 * - SOC penceresi (reserveSoc / arbSocMax) setpoint'i bloklar.
 * - UI Market ekranı motorun durumunu gösterir (Active + BESS setpoint).
 */

test.describe.configure({ mode: "serial", timeout: 240_000 });

const SIM = process.env.SIM_LAB_URL || "http://localhost:8090";
const FIELD = process.env.FIELD_ID || fieldId();

interface Row { deviceId?: string; name?: string; value?: unknown }

async function resetBaseline(request: APIRequestContext): Promise<void> {
  await request.post(`${SIM}/api/scenario/save`, {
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
  await request.post(`${SIM}/api/scenario/start`, { data: { id: "e2e-baseline" } });
  await new Promise((resolve) => setTimeout(resolve, 3_000));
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

async function pcsPower(request: APIRequestContext, token: string, deviceId: string): Promise<number | undefined> {
  const res = await request.get(`${FIELD_UI}/api/unified/telemetry/latest-per-name`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const rows = ((await res.json()) as { telemetries?: Row[] }).telemetries ?? [];
  const row = rows.find((r) => r.deviceId === deviceId && r.name === "Grid Active Power");
  return typeof row?.value === "number" ? row.value : undefined;
}

interface PlantControlView { active?: boolean; mode?: string; dir?: string; mw?: number; rule?: string; reason?: string }

async function plantControl(
  request: APIRequestContext,
  token: string,
): Promise<PlantControlView | undefined> {
  const res = await request.get(`${FIELD_UI}/api/fields/${encodeURIComponent(FIELD)}/derived`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as {
    stations?: Record<string, { plantControl?: PlantControlView }>;
  };
  return Object.values(body.stations ?? {})[0]?.plantControl;
}

const BASE_PARAMS = {
  programActive: false,
  plantMode: "arb",
  plantArbMW: 1,
  plantArbSocMax: 90,
  plantReserveSoc: 3.5,
  plantPeakMW: 15,
  plantRulePtfOn: true,
  plantRulePtfOp: ">",
  plantRulePtfVal: 0,
  plantRulePtfAct: "dis",
  plantRulePtfMw: 1,
};

test("A1 — PTF kuralı: deşarj → şarj → 0 (gerçek PCS setpoint)", async ({ request }) => {
  test.skip(!FIELD, "FIELD_ID yok (stack ayakta mı?)");
  const token = await uiToken(request);
  await resetBaseline(request);
  await preparePlant(request, token);

  // Deşarj kuralı: PTF > 0 → 1 MW deşarj (gün öncesi PTF bugünün saatleri için dolu).
  await putParams(request, token, BASE_PARAMS);
  await expect
    .poll(() => pcsPower(request, token, "PCS-1"), {
      timeout: 45_000,
      interval: 2_000,
      message: "arbitraj deşarj setpoint'i PCS'e ulaşmadı",
    })
    .toBeGreaterThan(50);
  await expect
    .poll(async () => (await plantControl(request, token))?.rule, { timeout: 15_000, interval: 2_000 })
    .toBe("ptf");

  // Aynı kuralı şarja çevir → yön değişir.
  await putParams(request, token, { plantRulePtfAct: "chg" });
  await expect
    .poll(() => pcsPower(request, token, "PCS-1"), {
      timeout: 45_000,
      interval: 2_000,
      message: "şarj yönüne geçmedi",
    })
    .toBeLessThan(-50);

  // Kuralı kapat → setpoint 0.
  await putParams(request, token, { plantRulePtfOn: false });
  await expect
    .poll(() => pcsPower(request, token, "PCS-1"), {
      timeout: 45_000,
      interval: 2_000,
      message: "koşul kalkınca güç 0'a dönmedi",
    })
    .toBe(0);
  await expect
    .poll(async () => (await plantControl(request, token))?.active, { timeout: 15_000 })
    .toBe(false);

  await putParams(request, token, { plantMode: "manual" });
});

test("A2 — SOC penceresi: reserveSoc üstündeyken deşarj bloğu", async ({ request }) => {
  test.skip(!FIELD, "FIELD_ID yok (stack ayakta mı?)");
  const token = await uiToken(request);
  await resetBaseline(request);
  await preparePlant(request, token);

  // SOC ≈ 55; reserveSoc 60 → deşarj reddi (soc_reserve), güç 0 kalır.
  await putParams(request, token, {
    ...BASE_PARAMS,
    plantReserveSoc: 60,
  });
  await expect
    .poll(async () => (await plantControl(request, token))?.reason, {
      timeout: 30_000,
      interval: 2_000,
      message: "SOC rezerv kapısı devreye girmedi",
    })
    .toBe("soc_reserve");
  await expect
    .poll(() => pcsPower(request, token, "PCS-1"), { timeout: 20_000, interval: 2_000 })
    .toBe(0);

  await putParams(request, token, { plantMode: "manual", plantReserveSoc: 3.5 });
});

test("A3 — UI tam zincir: Scenario checkbox + Market kuralı → PCS setpoint", async ({
  page,
  request,
}) => {
  test.skip(!FIELD, "FIELD_ID yok (stack ayakta mı?)");
  const token = await uiToken(request);
  await resetBaseline(request);
  await preparePlant(request, token);

  await loginUi(page);
  await page.locator("[data-proj]").first().click();
  await expect(page.getByRole("tab", { name: "Operations" })).toBeVisible({ timeout: 20_000 });
  await page.getByRole("tab", { name: "Operations" }).click();

  // 1) Charge-Discharge: Scenario › Arbitrage seç.
  await page.locator("[data-optab=chgdis]").click();
  await page.locator("[data-op=FL-02]").click();
  const arb = page.locator('[data-scen="arb"]');
  await expect(arb).toBeEnabled({ timeout: 20_000 });
  await arb.check();
  await expect(arb).toBeChecked();

  // 2) Market ekranından PTF kuralı ekle: PTF > 0 → 1 MW deşarj.
  await page.locator("[data-optab=market]").click();
  await page.locator("[data-op=MK-ARB]").click();
  await page.locator('[data-ruleadd="ptf"]').click();
  const row = page.locator(".rule", { hasText: "PTF" }).first();
  await row.locator('input[data-rule$="|on"]').check();
  const valInput = row.locator('input[data-rule$="|val"]');
  await valInput.fill("0");
  await valInput.blur();
  const mwInput = row.locator('input[data-rule$="|mw"]');
  await mwInput.fill("1");
  await mwInput.blur();

  // 3) Motor kuralı uygular → PCS'te gerçek deşarj gücü.
  await expect
    .poll(() => pcsPower(request, token, "PCS-1"), {
      timeout: 60_000,
      interval: 2_000,
      message: "UI'dan kurulan arbitraj kuralı PCS'i sürmedi",
    })
    .toBeGreaterThan(50);

  // 4) Market ekranı Active + BESS setpoint gösterir.
  await expect(page.locator("#mkState")).toContainText("Active", { timeout: 20_000 });
  await expect(page.locator("#mkState")).toContainText("BESS setpoint", { timeout: 20_000 });

  // 5) Temizlik: senaryo kapat → motor gücü 0'lar.
  await page.locator("[data-optab=chgdis]").click();
  await page.locator("[data-op=FL-02]").click();
  await page.locator('[data-scen="arb"]').uncheck();
  await expect
    .poll(() => pcsPower(request, token, "PCS-1"), { timeout: 45_000, interval: 2_000 })
    .toBe(0);
});
