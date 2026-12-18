import { buildContainer, buildTamperLogger } from "./config/container";
import { buildTierLifecycles } from "./tiers/lifecycles";
import type { ServerDependencies } from "./presentation/server";
import { deviceConfigDir, serviceTier, siteFieldConfig } from "./config/default";
import { ensureSiteField } from "./infrastructure/persistence/site-field-seed";
import type { ConfigLoader } from "@gd-monorepo/shared-utils";
import { asValue } from "awilix";
import type { ISqlDatabase, ITimeseriesDatabase } from "@gd-monorepo/core";


async function retry<T>(
  label: string,
  fn: () => Promise<T>,
  maxAttempts = 10,
  delayMs = 3000,
): Promise<T> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt === maxAttempts) throw err;
      console.warn(
        `[run] ${label} basarisiz (${attempt}/${maxAttempts}), ${delayMs}ms sonra tekrar deneniyor...`,
      );
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw new Error("unreachable");
}

export async function main() {
  console.log("[run] Web Service baslatiliyor...");

  const container = buildContainer();
  const c = container.cradle as Record<string, unknown>;

  // Loggere bağlı OLMAYAN kaynaklar önce çözümlenir
  const config = c.config as ConfigLoader;
  const tier = serviceTier(config);
  // Field tier: FIELD_ID fail-fast kontrolü en başta (bağlantı kurulmadan).
  const siteField = siteFieldConfig(config, tier);
  const postgres = c.postgres as ISqlDatabase;
  const timescale = c.timescale as ITimeseriesDatabase;
  const userRepo = c.userRepo as any;
  const server = c.server as any;
  const seed = c.seed as any;
  const serverCfg = c.serverCfg as any;
  const authCfg = c.authCfg as any;
  const realtime = c.realtime as any;
  const redis = c.redis as any;
  const mvManager = c.mvManager as any;
  const mq = c.mq as any;
  const requestContext = c.requestContext as any;

  await retry("Postgres baglantisi", () => postgres.connect());
  await retry("Redis baglantisi", () => redis.connect());
  await userRepo.initialize(seed);

  // TamperLogger bootstrap — awilix v11 async factory'leri await'lemediği için
  // logger burada kurulur ve asValue ile kaydedilir (bkz. container.ts notu).
  const logger = await buildTamperLogger(config, postgres);
  container.register({ logger: asValue(logger) });

  const containerSessionAuthenticator = c.containerSessionAuthenticator as any;
  const hubConsumerClient = c.hubConsumerClient as any;
  const tierLifecycles = buildTierLifecycles(tier, {
    ...(c.containerProxy ? { containerProxy: c.containerProxy as any } : {}),
    ...(c.autonomousPuller ? { autonomousPuller: c.autonomousPuller as any } : {}),
    ...(c.autonomousAlarmPuller ? { autonomousAlarmPuller: c.autonomousAlarmPuller as any } : {}),
    ...(c.fieldEventCollector
      ? { fieldEventCollector: c.fieldEventCollector as any }
      : {}),
  });
  const hubTunnelConnection = c.hubConsumer
    ? { baseUrl: (c.hubConsumer as any).baseUrl, token: (c.hubConsumer as any).token }
    : undefined;
  const hubConsumerServiceId =
    c.hubConsumerClient && typeof c.config?.get === "function"
      ? (c.config as any).get("hub.containerServiceId")
      : undefined;

  const deps: ServerDependencies = {
    serverConfig: serverCfg,
    timescale,
    postgres,
    tokens: c.tokens as any,
    userRepo: c.userRepo as any,
    loginUseCase: c.loginUseCase as any,
    refreshTokenUseCase: c.refreshTokenUseCase as any,
    logoutUseCase: c.logoutUseCase as any,
    changePasswordUseCase: c.changePasswordUseCase as any,
    createUserUseCase: c.createUserUseCase as any,
    updateUserUseCase: c.updateUserUseCase as any,
    deleteUserUseCase: c.deleteUserUseCase as any,
    listUsersUseCase: c.listUsersUseCase as any,
    mfaLoginUseCase: c.mfaLoginUseCase as any,
    mfaEnrollUseCase: c.mfaEnrollUseCase as any,
    mfaRequiredRoles: authCfg.mfaRequiredRoles,
    realtime,
    redis,
    containerProxy: c.containerProxy as any,
    fieldContainers: c.fieldContainers as any,
    containerTelemetry: c.containerTelemetry as any,
    fieldEventCollector: c.fieldEventCollector as any,
    ...(c.containerAlarmMirror
      ? {
          containerAlarms: () =>
            (c.containerAlarmMirror as any).snapshot().map((alarm: any) => ({
              deviceId: alarm.compositeId,
              alarmName: alarm.alarmName,
              severity: alarm.severity ?? "warning",
              active: alarm.active,
              ...(alarm.startedAt !== undefined ? { startedAt: alarm.startedAt } : {}),
              ...(alarm.endedAt !== undefined ? { endedAt: alarm.endedAt } : {}),
              resolved: !alarm.active,
              lastChangedAt: alarm.endedAt ?? alarm.startedAt ?? new Date().toISOString(),
            })),
        }
      : {}),
    maneuverRegistry: c.maneuverRegistry as any,
    maneuverExecutor: c.maneuverExecutor as any,
    operationRunStore: c.operationRunStore as any,
    operationDefStore: c.operationDefStore as any,
    operationRequester: c.operationRequester as any,
    executeCommandUseCase: c.executeCommandUseCase as any,
    catalogUseCase: c.catalogUseCase as any,
    operationRunsUseCase: c.operationRunsUseCase as any,
    operationDefinitionsUseCase: c.operationDefinitionsUseCase as any,
    listFieldEvents: c.listFieldEvents as any,
    notifications: c.notifications as any,
    containerSessionAuthenticator,
    mvManager,
    mq,
    configDir: deviceConfigDir(config),
    logger,
    requestContext,
    hubConsumerClient,
    hubConsumerServiceId,
    hubTunnelConnection,
    siteFieldId: siteField?.fieldId,
  };

  // Mevcut tüm cihazlar için retention, compression ve CA politikaları —
  // server.start() sonrasında arka planda (health/startup bloklanmaz).
  // Container + site tier'da cihaz tablosu vardır; boss/field'da yok (tier guard).
  // Taze kurulumda web-service, device-service'in `devices` şemasını
  // oluşturmasından önce açılabilir — kısa aralıkla bekle (en fazla ~60 sn).
  const waitForDevices = async (): Promise<Array<{ id: string }>> => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        const devices = await postgres.query<{ id: string }>(
          "SELECT id FROM devices",
        );
        if (devices.length > 0 || attempt === 19) return devices;
      } catch {
        // `devices` tablosu henüz yok — device-service şemayı kurunca tekrar dene
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 3000));
    }
    return [];
  };

  const runPolicySweep = async (): Promise<void> => {
    if (tier !== "container" && tier !== "site") return;
    try {
      const devices = await waitForDevices();
      console.log(
        `[run] ${devices.length} cihaz icin retention + CA politikasi kontrol ediliyor...`,
      );
      const results = await Promise.allSettled(
        devices.map(async (d) => {
          try {
            await timescale.runRetention(d.id);
            const tableName = `device_${d.id.replace(/[^a-zA-Z0-9_]/g, "_")}`;
            await mvManager.ensureMaterializedViews(tableName);
          } catch (err) {
            console.warn(
              `[run] ${d.id} retention/CA hatasi:`,
              err instanceof Error ? err.message : String(err),
            );
            throw err;
          }
        }),
      );
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed > 0) {
        console.warn(`[run] ${failed}/${devices.length} cihaz politika/CA hatasi (detay yukarida)`);
      }
      console.log("[run] Retention + CA politikasi kontrolu tamamlandi.");
    } catch (err) {
      console.error("[run] Retention/CA kontrolu basarisiz (devam ediliyor):", err);
    }
  };

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[run] ${signal} alindi, kapatiliyor...`);
    await server.stop();
    await Promise.allSettled(tierLifecycles.map((lifecycle) => lifecycle.stop()));
    await mq.close();
    await timescale.close();
    await postgres.disconnect();
    await redis.disconnect();
    await logger.close();
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  await server.start(deps);
  void runPolicySweep();

  // Field tier: env'deki FIELD_ID için saha satırını seed et (ON CONFLICT
  // DO NOTHING) — elle POST /api/fields gerekmez. ensureSchema, server.start
  // sırasında fieldRoutes kaydıyla çalıştığı için tablo garantilidir.
  if (siteField) {
    await ensureSiteField(postgres, siteField);
    console.log(`[run] Saha kaydi hazir (${siteField.fieldId}).`);
  }

  try {
    await mq.registerWorkerFor("WS_BROADCAST", async (job: any) => {
      if (job.type === "WS_BROADCAST") {
        const byDevice = new Map<string, any[]>();

        for (const t of job.telemetries) {
          if (!byDevice.has(t.deviceId)) {
            byDevice.set(t.deviceId, []);
          }
          byDevice.get(t.deviceId)!.push(t);
        }

        await Promise.all(
          Array.from(byDevice).map(async ([deviceId, data]) => {
            await realtime.writeBatchToRingBuffer(deviceId, data);
            realtime.broadcast(deviceId, { type: "telemetry", deviceId, data });
          }),
        );
      }
    }, { concurrency: 20 });
    console.log("[run] BullMQ WS_BROADCAST worker kaydedildi.");
  } catch (err) {
    console.error("[run] BullMQ worker kaydi basarisiz:", err);
  }

  await Promise.all(tierLifecycles.map((lifecycle) => lifecycle.start()));
  // KOMUT-MANEVRA-OPERASYON §5.1 — hedef çözümleme: devices önbelleği
  // açılışta + periyodik tazelenir (device-service cihaz kayıtları).
  const deviceRegistry = c.deviceRegistry as any;
  if (deviceRegistry) {
    const refresh = () => {
      void deviceRegistry.refresh().catch((err: unknown) => {
        console.warn("[DeviceRegistry] tazeleme basarisiz", err);
      });
    };
    await refresh();
    const registryTimer = setInterval(refresh, 10_000);
    registryTimer.unref();
  }
  // P3: hub-servis consumer kanalı (field/boss tier) — relay + presence.

  console.log(`[run] Hazir (tier: ${tier}).`);
}
