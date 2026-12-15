import { asFunction } from "awilix";
import type { AwilixContainer } from "awilix";
import { serviceTier } from "../../config/default";
import { HubContainerView } from "./infrastructure/container-telemetry";
import { ContainerConnectionTelemetryPublisher } from "./infrastructure/container-telemetry";
import { AutonomousPuller } from "./infrastructure/container-telemetry";
import { PullHealth } from "./infrastructure/container-telemetry";
import { AlarmMirror } from "./infrastructure/alarms";
import { AlarmTransitionLogger } from "./infrastructure/alarms";
import { HubManeuverChannel } from "./infrastructure/hub-maneuver-channel";
import { GetFieldContainersUseCase } from "../../application/telemetry/get-field-containers-use-case";
import { GetContainerTelemetryUseCase } from "../../application/telemetry/get-container-telemetry-use-case";
import { ListFieldEventsUseCase } from "../../application/events/list-field-events-use-case";
import { LogEventFeed } from "../../infrastructure/persistence/log-event-feed";
import { DemoEarthingInterlock } from "../../infrastructure/interlock/demo-earthing-interlock";

/**
 * Site tier kompozisyonu (K5/K14).
 *
 * Konteyner görünümü (presence + TTL cache + hub relay), telemetri use-case'leri,
 * uzak manevra kanalı ve olay feed'i. Tier koşulları yalnız burada.
 */
export function registerSiteTier(container: AwilixContainer): void {
  container.register({
    containerProxy: asFunction(({ config, mq, hubConsumerClient }) => {
      const tier = serviceTier(config);
      if (tier !== "site" || !hubConsumerClient) return undefined;
      const view = new HubContainerView({
        peers: () => hubConsumerClient.peers(),
        access: (request) => hubConsumerClient.access(request),
        serviceId: config.get<string>("hub.containerServiceId"),
        latestCacheTtlMs: config.get<number>("tunnel.latestCacheTtlMs"),
      });
      // PPC sinyal kaynağı (R-07/FL-07): durum geçişi → synthetic MANAGEMENT.
      view.addObserver(new ContainerConnectionTelemetryPublisher(mq));
      return view;
    }).singleton(),

    fieldContainers: asFunction(({ containerProxy }) =>
      containerProxy ? new GetFieldContainersUseCase(containerProxy) : undefined,
    ).singleton(),    containerTelemetry: asFunction(({ containerProxy }) =>
      containerProxy ? new GetContainerTelemetryUseCase(containerProxy) : undefined,
    ).singleton(),

    /** Otonom çekici — YALNIZ site tier (UI oturumundan bağımsız cache tazeleme). */
    autonomousPuller: asFunction(({ config, containerProxy, logger }) => {
      if (serviceTier(config) !== "site" || !containerProxy) return undefined;
      const view = containerProxy as HubContainerView;
      const health = new PullHealth({});
      return new AutonomousPuller(
        {
          intervalMs: readIntEnv("HUB_PULL_INTERVAL_MS", 2_000, 500, 60_000),
          parallel: readIntEnv("HUB_PULL_PARALLEL", 4, 1, 32),
          tickMs: readIntEnv("HUB_PULL_TICK_MS", 500, 100, 5_000),
        },
        {
          statuses: () => view.connectionStatus(),
          latestQuery: (containerId) => view.latestQuery(containerId),
          onResult: (_containerId, ok) => {
            health.record(ok);
            if (!health.shouldAlert()) return;
            const snapshot = health.snapshot();
            health.reset();
            // Uyarı best-effort — çekim akışını kesmez.
            void logger
              .log({
                level: "warn",
                category: "app",
                eventCode: "pull_health",
                message: "Konteyner cekim sagligi esik altinda",
                context: { ...snapshot },
              })
              .catch(() => undefined);
          },
        },
      );
    }).singleton(),

    /** Konteyner alarm aynası (site tier) — composite kimlik + geçiş tespiti. */
    containerAlarmMirror: asFunction(({ config }) => {
      if (serviceTier(config) !== "site") return undefined;
      return new AlarmMirror();
    }).singleton(),

    /** Geçişlerin site zincirine yazımı (audit portu). */
    containerAlarmTransitionLogger: asFunction(({ config, auditLog }) => {
      if (serviceTier(config) !== "site") return undefined;
      return new AlarmTransitionLogger(auditLog);
    }).singleton(),

    /** Konteyner alarm çekicisi (site tier) — otonom çekici deseni. */
    autonomousAlarmPuller: asFunction(
      ({ config, containerProxy, containerAlarmMirror, containerAlarmTransitionLogger }) => {
        if (serviceTier(config) !== "site" || !containerProxy) return undefined;
        const view = containerProxy as HubContainerView;
        const mirror = containerAlarmMirror as AlarmMirror;
        const transitions = containerAlarmTransitionLogger as AlarmTransitionLogger;
        return new AutonomousPuller(
          {
            intervalMs: readIntEnv("HUB_ALARM_INTERVAL_MS", 5_000, 1_000, 60_000),
            parallel: readIntEnv("HUB_PULL_PARALLEL", 4, 1, 32),
            tickMs: 1_000,
          },
          {
            statuses: () => view.connectionStatus(),
            latestQuery: async (containerId) => {
              const alarms = await view.containerAlarms(containerId);
              // Çekim başarısızsa ayna GÜNCELLENMEZ (yanlış 'cleared' üretilmez).
              if (alarms === undefined) throw new Error("container alarm fetch failed");
              await transitions.record(mirror.update(containerId, alarms));
            },
          },
        );
      },
    ).singleton(),

    listFieldEvents: asFunction(({ config, postgres }) => {
      const tier = serviceTier(config);
      const fieldId = config.get<string | undefined>("site.fieldId");
      if (tier !== "site" || !fieldId) return undefined;
      return new ListFieldEventsUseCase(new LogEventFeed(postgres), fieldId);
    }).singleton(),

    // Site tier: I-1 toprak interlock (SPEC UC-10) — diğer tier'larda yok.
    fieldInterlock: asFunction(({ config, timescale }) => {
      if (serviceTier(config) !== "site") return undefined;
      return new DemoEarthingInterlock(timescale, {
        mvDeviceId: "DEMO-MV-1",
        earthingTelemetry: ["H04 Earth", "H05 Earth"],
      }).hook();
    }).singleton(),

    // Uzak adım kanalı — konteynerin KENDİ manevra yürütme rotasına gider.
    tunnelManeuverChannel: asFunction(({ config, hubConsumerClient, logger }) => {
      const tier = serviceTier(config);
      if (tier !== "site" || !hubConsumerClient) return undefined;
      return new HubManeuverChannel({
        client: hubConsumerClient,
        serviceId: config.get<string>("hub.containerServiceId"),
        logger,
      });
    }).singleton(),
  });
}

/** Sayısal env okuma — site tier çekici ayarları (geçersizse varsayılan). */
function readIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const parsed = raw === undefined ? Number.NaN : Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}
