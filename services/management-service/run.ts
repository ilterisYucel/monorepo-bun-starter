import { RedisConnection } from "@gd-monorepo/core";
import type { ServiceTier } from "@gd-monorepo/core";
import { PlatformMessageQueue } from "@gd-monorepo/platform-messaging";
import {
  TamperLogger,
  ConsoleSink,
  resolveSigningKey,
} from "tamper-logger";
import type { ILogSink } from "tamper-logger";
import { isLogEventCode } from "@gd-monorepo/platform-logging";
import { loggerConfigForTier } from "@gd-monorepo/platform-logging";
import { CommandJobBuilder, DeviceConfigFileSource } from "@gd-monorepo/platform-commands";

import { RuleConfigLoader } from "./src/rule-config-loader";
import { CycleSnapshotStore } from "./src/cycle-snapshot-store";
import { RuleEvaluator } from "./src/rule-evaluator";
import { ActionExecutor } from "./src/action-executor";
import { HttpContainerCommandChannel } from "./src/container-command-channel";
import { HttpManeuverOperationChannel } from "./src/maneuver-operation-channel";
import { ManagementService } from "./src/management-service";
import { ManagementRuntime } from "./src/management-runtime";
import { HttpMarketSeriesSource } from "./src/market-series-source";
import { QueueActionPorts } from "./src/queue-action-ports";
import { RedisExtensionStateStore } from "./src/redis-extension-state-store";
import { RedisDerivedValueStore } from "./src/redis-derived-value-store";
import { GdPmsSiteExtension } from "@gd-monorepo/gd-pms-site";
import { GdEmsContainerExtension } from "@gd-monorepo/gd-ems-container";
import { loadRuntimeParams } from "./src/params-source";
import { ContainerTelemetrySource } from "./src/container-telemetry-source";

const DEFAULT_EVALUATION_INTERVAL_MS = 10_000;

/**
 * Management-service eventCode doğrulayıcısı — sözlük + kural bazlı dinamik
 * kodlar (`auto_rule_<kural-adı>`). Fail-closed: diğer her kod reddedilir.
 */
function isRuleEventCode(value: string): boolean {
  return isLogEventCode(value) || value.startsWith("auto_rule_");
}

/** Env + tier varsayılanlarından TamperLogger üretir (device-service deseni).
 *  `alertRules.eventCodes` = kural adlarından türetilen `auto_rule_<name>`
 *  kodları — notify aksiyonunun AlertNotifier'a yönlendirilmesini sağlar
 *  (Faz 6 T6.7 deseni). */
async function buildLogger(ruleNames: string[]): Promise<TamperLogger> {
  const tier: ServiceTier = (process.env.SERVICE_TIER ?? "container") as ServiceTier;
  const level = (process.env.LOG_LEVEL ?? "info") as "info";
  const filePath = process.env.LOG_FILE_PATH;
  const cfg = loggerConfigForTier(tier, {
    level,
    signingKeyPath: process.env.LOG_SIGNING_KEY_PATH ?? "/etc/gd-pms/log-signing.key",
    ...(filePath !== undefined ? { filePath } : undefined),
  });
  const signingKey = await resolveSigningKey(
    cfg.signingKeyPath,
    process.env.LOG_SIGNING_KEY,
  );
  const sinks: ILogSink[] = [];
  if (cfg.sinks.includes("console")) sinks.push(new ConsoleSink());
  return new TamperLogger({
    signingKey,
    service: "management-service",
    sinks,
    level: cfg.level,
    redactionKeys: cfg.redactionKeys,
    batchSize: cfg.batchSize,
    batchIntervalMs: cfg.batchIntervalMs,
    ringBufferSize: cfg.ringBufferSize,
    eventCodeValidator: isRuleEventCode,
    // MVP: bildirim sink'i console — SMTP/SMS adapter'leri Faz 6 deseninde
    // env ile bağlanacak (sink yapılandırması ileriki fazda).
    alertRules: {
      sinks: [new ConsoleSink()],
      eventCodes: ruleNames.map((name) => `auto_rule_${name}`),
      cooldownMs: 300_000,
    },
  });
}

async function main() {
  console.log("[run] Management Service baslatiliyor...");

  const rulesPath = process.env.MANAGEMENT_RULES_PATH ?? "config/rules.json";
  const deviceConfigDir =
    process.env.DEVICE_CONFIG_DIR ?? "../../deployment/v1/dev/container/device-configs";
  const evaluationIntervalMs = Number(
    process.env.MANAGEMENT_EVALUATION_INTERVAL_MS ??
      DEFAULT_EVALUATION_INTERVAL_MS,
  );
  const snapshotMaxAgeMs = evaluationIntervalMs * 3;

  console.log(`[run] Kurallar: ${rulesPath}`);
  console.log(`[run] Cihaz config: ${deviceConfigDir}`);
  console.log(`[run] Degerlendirme araligi: ${evaluationIntervalMs}ms`);

  // Fail-fast: kural dosyasi gecersizse servis ACILMAZ (MIMARISI §8).
  const loader = new RuleConfigLoader({ rulesPath, deviceConfigDir });
  const rules = loader.loadRules().rules;
  const catalog = loader.loadCatalog();
  console.log(`[run] ${rules.length} kural, ${catalog.resolveTargets(undefined).length} cihaz kayitli`);

  const redis = new RedisConnection({
    host: process.env.REDIS_HOST ?? "localhost",
    port: Number(process.env.REDIS_PORT ?? 6379),
    ...(process.env.REDIS_PASSWORD
      ? { password: process.env.REDIS_PASSWORD }
      : undefined),
  });
  const mq = new PlatformMessageQueue(redis);
  // Extension state store ham Redis istemcisini kullanır — bağlantı açık olmalı
  // (BullMQ kendi ioredis bağlantısını kurar; bu bağlantıya bağlı değildir).
  await redis.connect();

  const logger = await buildLogger(rules.map((r) => r.name));

  const source = new DeviceConfigFileSource(deviceConfigDir);
  const builder = new CommandJobBuilder({ source });

  const snapshotStore = new CycleSnapshotStore({
    maxAgeMs: snapshotMaxAgeMs,
  });
  const evaluator = new RuleEvaluator(catalog);

  // WS4 D4: konteyner komut kanalı — field web-service proxy rotası üzerinden.
  // Env yoksa kanal kurulmaz; container-command aksiyonu fail sonucuna düşer
  // (kademeli bozulma — lokal komut aksiyonları etkilenmez).
  const webServiceUrl = process.env.FIELD_WEB_SERVICE_URL;
  const fieldId = process.env.FIELD_ID;
  const internalToken = process.env.FIELD_INTERNAL_API_TOKEN;
  const containerCommands =
    webServiceUrl && fieldId
      ? new HttpContainerCommandChannel({
          baseUrl: webServiceUrl,
          fieldId,
          ...(internalToken ? { internalToken } : {}),
        })
      : undefined;
  if (containerCommands) {
    console.log(`[run] Konteyner komut kanali: ${webServiceUrl} (field ${fieldId})`);
  }

  // KURAL-MOTORU-V2 §3.2: manevra/operasyon delegasyon kanalı — aynı
  // web-service + iç token; yoksa aksiyon kademeli fail eder.
  const maneuverOperations = webServiceUrl
    ? new HttpManeuverOperationChannel({
        baseUrl: webServiceUrl,
        ...(internalToken ? { internalToken } : {}),
      })
    : undefined;
  if (maneuverOperations) {
    console.log(`[run] Manevra/operasyon kanali: ${webServiceUrl}`);
  }

  // Hub cache köprüsü: container (BSC/HVAC) satırları site runtime'ına
  // `container-1:BSC-1` kompozit kimliğiyle birleşir (yalnız site tier).
  const containerTelemetry =
    webServiceUrl !== undefined
      ? new ContainerTelemetrySource({
          baseUrl: webServiceUrl,
          ...(internalToken ? { internalToken } : {}),
        })
      : undefined;
  containerTelemetry?.start();

  const executor = new ActionExecutor({
    builder,
    mq,
    logger,
    ...(containerCommands ? { containerCommands } : {}),
    ...(maneuverOperations ? { maneuverOperations } : {}),
  });

  const service = new ManagementService({
    mq,
    rules,
    evaluator,
    executor,
    snapshotStore,
    evaluationIntervalMs,
    runtime: new ManagementRuntime({
      tier: (process.env.SERVICE_TIER ?? "container") as "container" | "site" | "boss",
      snapshotStore,
      actions: new QueueActionPorts({
        builder,
        mq,
        ...(maneuverOperations ? { maneuverOperations } : {}),
        logger,
      }),
      // A1 v1: kalıcı state Redis'te (rest timer, kalibrasyon sayaçları…).
      state: new RedisExtensionStateStore(redis.client()),
      // Türetilmiş değerler (POI/availability/readiness) — UI buradan okur.
      derived: new RedisDerivedValueStore(redis.client()),
      fieldId: process.env.FIELD_ID ?? "default",
      paramsProvider: () =>
        loadRuntimeParams(
          redis.client(),
          process.env.FIELD_ID ?? "default",
          process.env.SITE_PARAMS_PATH,
        ),
      // EPİAŞ piyasa serileri (arbitraj motoru) — web-service iç ucu üzerinden.
      ...(webServiceUrl !== undefined
        ? {
            market: new HttpMarketSeriesSource({
              baseUrl: webServiceUrl,
              ...(internalToken !== undefined ? { internalToken } : {}),
            }),
          }
        : {}),
      ...(containerTelemetry !== undefined
        ? { extraSnapshot: () => containerTelemetry.snapshot() }
        : {}),
      // Extension paketleri tier'a göre (SPEC K6).
      extensions:
        (process.env.SERVICE_TIER ?? "container") === "site"
          ? [new GdPmsSiteExtension()]
          : (process.env.SERVICE_TIER ?? "container") === "container"
            ? [new GdEmsContainerExtension()]
            : [],
      logger: {
        info: (message, context) => console.log(`[ext] ${message}`, context ?? ""),
        warn: (message, context) => console.warn(`[ext] ${message}`, context ?? ""),
        error: (message, context) => console.error(`[ext] ${message}`, context ?? ""),
      },
    }),
  });

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[run] ${signal} alindi, kapatiliyor...`);
    await service.stop();
    containerTelemetry?.stop();
    await logger.close();
    await redis.disconnect();
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  await service.start();
  console.log("[run] Hazir. MANAGEMENT job'lari bekleniyor...");
}

main().catch((err) => {
  console.error("[run] Kritik hata:", err);
  process.exit(1);
});
