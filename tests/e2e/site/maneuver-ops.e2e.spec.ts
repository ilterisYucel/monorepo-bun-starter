import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Manevra + operasyon E2E — canlı test-stack (hedefli, küçük dosya).
 *
 * Kapsam (UI'sız, API + tek UI smoke):
 *  - Konteyner hazırlığı: 4 × `bsc_prepare` (Start → Normal bekle → Close)
 *  - Operasyon: `discharge` 100 kW (PCS-1/2) → PCS gücü > 0 → `pcs_standby` → 0
 *  - Operasyon: `maintenance_enter` / `maintenance_exit` (RMU H04/H05 toprak doğrulaması)
 *  - Manevra: konteyner `fl12_fss` → `bsc_recovery` (BSC Normal'e döner)
 *  - UI smoke: token enjeksiyonuyla Devices açılır, pageerror = 0
 *
 * Ön koşul: test-stack ayakta (`bun run test-stack:up`). Full suite değildir:
 *   bun x playwright test tests/e2e/site/maneuver-ops.e2e.spec.ts --project=site
 */

test.describe.configure({ mode: "serial", timeout: 900_000 });

const SITE = process.env.DEMO_FIELD_URL ?? "http://localhost:5002";
const UI = process.env.FIELD_UI_URL ?? "http://localhost:8088";
const CONTAINERS = (process.env.E2E_CONTAINERS ?? "5001,5502,5503,5504")
  .split(",")
  .map((p) => `http://localhost:${p.trim()}`);
const PMS_USER = process.env.E2E_PMS_USER ?? "admin2";
const PMS_PASS = process.env.E2E_PMS_PASS ?? "admin123";
const CTR_USER = process.env.E2E_CTR_USER ?? "admin";
const CTR_PASS = process.env.E2E_CTR_PASS ?? "password456";

async function json(request: APIRequestContext, url: string, init: Parameters<APIRequestContext["fetch"]>[1] = {}) {
  const res = await request.fetch(url, init);
  expect(res.ok(), `${init.method ?? "GET"} ${url} → ${res.status()}`).toBeTruthy();
  return (await res.json()) as Record<string, unknown>;
}

async function tokenFor(request: APIRequestContext, base: string, username: string, password: string) {
  const body = await json(request, `${base}/api/auth/login`, {
    method: "POST",
    data: { username, password },
  });
  const token = body.accessToken as string | undefined;
  expect(token, `login ${base}`).toBeTruthy();
  return token as string;
}

async function poll<T>(fn: () => Promise<T | undefined>, timeoutMs = 180_000, intervalMs = 2000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error("poll timeout");
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Health kapısı — sim/stack yeniden başladıysa hazır olana kadar bekle. */
async function waitHealthy(request: APIRequestContext, base: string, timeoutMs = 180_000) {
  await poll(async () => {
    const res = await request.get(`${base}/health`).catch(() => undefined);
    return res?.ok() ? true : undefined;
  }, timeoutMs, 1500);
}

async function runStatus(request: APIRequestContext, token: string, name: string) {
  const body = await json(request, `${SITE}/api/operations/runs?limit=20`, { headers: auth(token) });
  const run = (body.runs as Array<{ id: string; name: string; status: string }>).find((r) => r.name === name);
  return run;
}

async function latest(request: APIRequestContext, token: string, names: string, deviceIds?: string) {
  const q = new URLSearchParams({ names, ...(deviceIds ? { deviceIds } : {}) });
  const body = await json(request, `${SITE}/api/unified/telemetry/latest-per-name?${q}`, { headers: auth(token) });
  return body.telemetries as Array<{ deviceId: string; name: string; value: unknown }>;
}

test("E2E-M: manevra/operasyon zinciri canlı stack'te çalışır", async ({ request, page }) => {
  const site = await tokenFor(request, SITE, PMS_USER, PMS_PASS);

  // 0) Sağlık kapısı + konteyner hazırlığı (4 konteyner BSC Normal + contactors closed).
  await waitHealthy(request, SITE);
  for (const base of CONTAINERS) await waitHealthy(request, base);
  for (const base of CONTAINERS) {
    const token = await tokenFor(request, base, CTR_USER, CTR_PASS);
    // Önceki koşunun bıraktığı manual/bakım durumunu temizle (idempotent).
    await json(request, `${base}/api/maneuvers/fl10_maintenance_exit/execute`, {
      method: "POST",
      headers: auth(token),
      data: {},
    }).catch(() => undefined);
    let status = "";
    for (let attempt = 0; attempt < 3 && status !== "completed"; attempt += 1) {
      if (attempt > 0) await sleep(5000);
      try {
        const body = await json(request, `${base}/api/maneuvers/bsc_prepare/execute`, {
          method: "POST",
          headers: auth(token),
          data: {},
        });
        status = String(body.status);
      } catch {
        status = "";
      }
    }
    expect(status, `bsc_prepare ${base}`).toBe("completed");
  }

  // 1) Operasyon: discharge 100 kW (yalnız PCS-1/2) → güç akar → standby → 0.
  for (const deviceId of ["PCS-1", "PCS-2"]) {
    await json(request, `${SITE}/api/commands/execute`, {
      method: "POST",
      headers: auth(site),
      data: { deviceId, command: "fault_reset" },
    });
  }
  const exec = await json(request, `${SITE}/api/operations/discharge/execute`, {
    method: "POST",
    headers: auth(site),
    data: { params: { powerKw: 100 }, deviceIds: ["PCS-1", "PCS-2"] },
  });
  expect(["running", "completed"]).toContain(String(exec.status));
  const done = await poll(async () => {
    const run = await runStatus(request, site, "discharge");
    return run && ["completed", "failed", "rolled_back"].includes(run.status) ? run.status : undefined;
  });
  expect(done).toBe("completed");

  const flowing = await poll(async () => {
    const rows = await latest(request, site, "Grid Active Power", "PCS-1,PCS-2");
    const powers = rows.map((r) => Number(r.value));
    return powers.some((v) => Number.isFinite(v) && Math.abs(v) > 1) ? powers : undefined;
  }, 60_000);
  expect(flowing.length).toBeGreaterThan(0);

  const standby = await json(request, `${SITE}/api/maneuvers/pcs_standby/execute`, {
    method: "POST",
    headers: auth(site),
    data: { deviceIds: ["PCS-1", "PCS-2"] },
  });
  expect(standby.status).toBe("completed");
  await poll(async () => {
    const rows = await latest(request, site, "Grid Active Power", "PCS-1,PCS-2");
    return rows.every((r) => Math.abs(Number(r.value)) < 1) ? true : undefined;
  }, 60_000);

  // 2) Operasyon: bakım gir/çık — RMU H04/H05 toprağı kapanır, çıkışta açılır.
  const mvEarth = async () => {
    const rows = await latest(request, site, "H04 Earth,H05 Earth", "DEMO-MV-1");
    return rows.map((r) => Number(r.value));
  };
  await json(request, `${SITE}/api/commands/execute`, {
    method: "POST",
    headers: auth(site),
    data: { deviceId: "PCS-3", command: "fault_reset" },
  });
  // Emniyet: tüm PCS fault'sız olsun (bakım adımı tüm sahaya stop/standby yazar).
  for (let n = 1; n <= 8; n += 1) {
    await json(request, `${SITE}/api/commands/execute`, {
      method: "POST",
      headers: auth(site),
      data: { deviceId: `PCS-${n}`, command: "fault_reset" },
    });
  }
  await poll(async () => {
    const rows = await latest(request, site, "PCS Fault Status");
    return rows.every((r) => Number(r.value) === 0) ? true : undefined;
  }, 60_000);

  await json(request, `${SITE}/api/operations/maintenance_enter/execute`, {
    method: "POST",
    headers: auth(site),
    data: {},
  });
  const enterStatus = await poll(async () => {
    const run = await runStatus(request, site, "maintenance_enter");
    return run && ["completed", "failed", "rolled_back"].includes(run.status) ? run.status : undefined;
  }, 420_000);
  expect(enterStatus).toBe("completed");
  const earthed = await poll(async () => {
    const [h4, h5] = await mvEarth();
    return h4 === 1 && h5 === 1 ? true : undefined;
  }, 60_000);
  expect(earthed).toBe(true);

  await json(request, `${SITE}/api/operations/maintenance_exit/execute`, {
    method: "POST",
    headers: auth(site),
    data: {},
  });
  const exitStatus = await poll(async () => {
    const run = await runStatus(request, site, "maintenance_exit");
    return run && ["completed", "failed", "rolled_back"].includes(run.status) ? run.status : undefined;
  }, 420_000);
  expect(exitStatus).toBe("completed");
  await poll(async () => {
    const [h4, h5] = await mvEarth();
    return h4 === 0 && h5 === 0 ? true : undefined;
  }, 60_000);

  // 3) Manevra: konteyner FSS → BSC recovery (Normal'e döner).
  const ctr = await tokenFor(request, CONTAINERS[0], CTR_USER, CTR_PASS);
  const fss = await json(request, `${CONTAINERS[0]}/api/maneuvers/fl12_fss/execute`, {
    method: "POST",
    headers: auth(ctr),
    data: {},
  });
  expect(fss.status).toBe("completed");
  const recovery = await json(request, `${CONTAINERS[0]}/api/maneuvers/bsc_recovery/execute`, {
    method: "POST",
    headers: auth(ctr),
    data: {},
  });
  expect(recovery.status).toBe("completed");
  const state = await json(request, `${CONTAINERS[0]}/api/unified/telemetry/latest-per-name?names=BSC%20State`, {
    headers: auth(ctr),
  });
  const bscStates = (state.telemetries as Array<{ value: unknown }>).map((r) => Number(r.value));
  expect(bscStates.every((v) => v === 3)).toBe(true);

  // 4) UI smoke: token enjeksiyonu → proje → Devices; pageerror = 0.
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((t) => localStorage.setItem("gdpms.accessToken", t), site);
  await page.goto(UI, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  await page.locator("button.pcard").first().click({ timeout: 90_000 });
  await page.waitForSelector('button[data-view="devices"]', { state: "visible", timeout: 90_000 });
  await page.locator('button[data-view="devices"]').first().click({ force: true });
  await page.waitForTimeout(2500);
  expect(errors).toEqual([]);
});
