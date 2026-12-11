// OperationExecutor — manevra/operasyon yürütücüsü (yerel adımlar, Faz B1).
// Kaynak tasarım: KOMUT-MANEVRA-OPERASYON-MIMARISI.md §3-§8.

import type {
  CommandStep,
  ManeuverRecord,
  OperationRecord,
  OperationStep,
} from "@gd-monorepo/shared-types";
import { ManeuverRegistry } from "./maneuver-registry";
import type {
  ICommandChannel,
  ICommandTargetResolver,
  IOperationRunStore,
  IRemoteCommandChannel,
  OperationRunDraft,
  OperationRunResult,
  OperationRunStatus,
  OperationStepOutcome,
  OperationStepState,
  OperationStepStatus,
  ResolvedCommandStep,
} from "./operation-executor-contracts";

/** Yürütme öncesi koşul değerlendirmesi sonucu (interlock vb.). */
export type OperationPreconditionVerdict =
  | { allowed: true }
  | { allowed: false; reason: string };

/**
 * Eklemeli ön koşul hook'u (SPEC UC-10/K10). Tanımsızsa yürütme davranışı
 * BİREBİR korunur (Open-Closed). Hook reddederse `rejected` döner ve koşu
 * kalıcılaştırılmaz.
 */
export type OperationPrecondition = (
  kind: "maneuver" | "operation",
  name: string,
  params: Record<string, unknown>,
) => Promise<OperationPreconditionVerdict> | OperationPreconditionVerdict;

/**
 * Yürütücünün audit'e bakan EN DAR yüzeyi.
 * Generic imzalı-log paketi yapısal olarak karşılar; platform/commands dış
 * pakete tip düzeyinde bağımlı DEĞİLDİR (paket ayrıştırma turu).
 */
export interface OperationAuditLogger {
  log(input: {
    level: "info" | "warn" | "error";
    category: "audit";
    eventCode: string;
    message: string;
    context?: Record<string, unknown>;
  }): Promise<void>;
}

/** OperationExecutor yapılandırması — tek obje (DI kuralı 3). */
export interface OperationExecutorConfig {
  registry: ManeuverRegistry;
  targets: ICommandTargetResolver;
  channel: ICommandChannel;
  runs: IOperationRunStore;
  /** Uzak adım kanalı (Faz C) — yoksa `system` adımı kademeli fail. */
  remoteChannel?: IRemoteCommandChannel;
  /** Eklemeli ön koşul hook'u (interlock) — yoksa davranış birebir (K10). */
  preconditions?: OperationPrecondition;
  logger?: OperationAuditLogger;
  /** Zaman kaynağı — deterministik test için enjekte edilir. */
  now?: () => Date;
  /** Koşu kimliği üretici — deterministik test için enjekte edilir. */
  generateId?: () => string;
}

/** Yürütme isteği seçenekleri (§5.1 grup kısıtı + §8 kalıcılık alanları). */
export interface ExecuteOptions {
  /** Grup kısıtı — seçici çözümleri bu listeyle KESİŞTİRİLİR (UI grup seçimi). */
  deviceIds?: string[];
  trigger?: string;
  createdBy?: string;
  traceId?: string;
  /**
   * §10 — UI "Zamanlı" kutusu: TÜM yerel ana adımlara uygulanır (kayıt
   * adımında kendi timer'ı yoksa); stop komutu varsayılan "stop".
   */
  timer?: { durationSeconds: number };
  /**
   * UC-13: uzak (`system`) adımlar ve rollback'leri bu konteyner hedefine
   * yönlendirilir (istasyon → konteyner çözümü ÇAĞIRANDA yapılır). Verilmezse
   * adımın kendi `system` değeri kullanılır (geriye dönük uyumlu).
   */
  remoteSystem?: string;
  /**
   * Uzak (tünel) adım için üst sınır (ms). Aşılırsa adım `remote_timeout` ile
   * BAŞARISIZ sayılır — yanıtı kaybolan/askıda kalan stream run'ı kilitli
   * bırakmasın. Varsayılan 120000; 0 = kapalı.
   */
  remoteTimeoutMs?: number;
}

/** Çözümlenmiş adım + sonucu. */
interface ResolvedStepResult {
  deviceIds: string[];
  outcomes: OperationStepOutcome[];
  success: boolean;
  timers: Array<{ deviceId: string; timer: NonNullable<CommandStep["timer"]> }>;
}

const DIVIDE_TOTAL = "{{divideTotal}}";

/** Aktif koşu kontrolü — iptal bayrağı + manuel onay bekleyicileri (FR-4/FR-5). */
interface RunControl {
  cancelled: boolean;
  confirmers: Map<number, () => void>;
}

/** Uzak (tünel) adım üst sınırı — askıda kalan stream run'ı kilitlemesin. */
const DEFAULT_REMOTE_TIMEOUT_MS = 120_000;

/**
 * OperationExecutor — manevra/operasyon adımlarını yürütür.
 *
 * Davranış sözleşmesi (test: operation-executor.test.ts, KOMUT §3-§8):
 * - Kayıt yok / şablon parametresi eksik → `rejected` (yürütme YOK).
 * - `runs.begin` FAIL-CLOSED: running satırı yazılamazsa yürütme REDDEDİLİR
 *   (rejected — çapraz sistem işlem kalıcılıksız çalışmaz, §8).
 * - Adım çözümleme (§5.1): `deviceTypes` → online+müsait hedefler;
 *   `deviceIds` müsaitlik filtresinden geçer; grup kısıtı her iki çözümü
 *   KESER; `deviceId` aynen (mevcut davranış). Çözüm boş → adım BAŞARISIZ.
 * - `{{divideTotal}}`: execute params'ındaki sayısal değer, çözülen adım
 *   sayısına eşit bölünür (floor). Diğer `{{param}}` şablonları kanalın
 *   (CommandJobBuilder) işidir.
 * - mode/onFailure: `stop` ilk hata kalanları ATLAR; `continue` devam eder
 *   (sonuç failed); `rollback` başarılı adımların kompanzasyonunu çalıştırır
 *   (best-effort, sequential'de ters sıra) — sonuç rolled_back.
 * - Timer (§10): adım BAŞARILIYSA `stopCommand` (varsayılan "stop") delay ile
 *   planlanır; planlama best-effort + audit (`timer_scheduled`/
 *   `timer_schedule_failed`).
 * - Uzak adım (`system`) — `remoteChannel` YOKSA `remote_channel_not_available`
 *   (kademeli bozulma); VARSA (Faz C) kanala delege edilir.
 * - `runs.finish` best-effort: throw → `operation_state_update_failed`
 *   audit'i; sonuç yine döner (§8).
 * - Audit olayları (category audit): operation_started/completed/failed/
 *   rolled_back, rollback_step_ok/failed, timer_scheduled/timer_schedule_failed,
 *   operation_state_update_failed.
 */
export class OperationExecutor {
  private readonly registry: ManeuverRegistry;
  private readonly targets: ICommandTargetResolver;
  private readonly channel: ICommandChannel;
  private readonly runs: IOperationRunStore;
  private readonly remoteChannel: IRemoteCommandChannel | undefined;
  private readonly preconditions: OperationPrecondition | undefined;
  private readonly logger: OperationAuditLogger | undefined;
  private readonly now: () => Date;
  private readonly generateId: () => string;
  /** Aktif koşular — iptal + manuel onay kanalı. */
  private readonly activeRuns = new Map<string, RunControl>();
  /** Aktif koşu kimlikleri — aynı isimde ikinci eşzamanlı koşuyu reddetmek için. */
  private readonly activeNames = new Set<string>();

  constructor(config: OperationExecutorConfig) {
    this.registry = config.registry;
    this.targets = config.targets;
    this.channel = config.channel;
    this.runs = config.runs;
    this.remoteChannel = config.remoteChannel;
    this.preconditions = config.preconditions;
    this.logger = config.logger;
    this.now = config.now ?? (() => new Date());
    this.generateId = config.generateId ?? (() => crypto.randomUUID());
  }

  /** Komut — aktif koşuyu iptal eder (FR-5). Aktif değilse false. */
  cancel(runId: string): boolean {
    const control = this.activeRuns.get(runId);
    if (!control) return false;
    control.cancelled = true;
    for (const resolve of control.confirmers.values()) resolve();
    control.confirmers.clear();
    return true;
  }

  /** Komut — `await_manual` adımı onaylar (FR-4). Bekleyen yoksa false. */
  confirmStep(runId: string, index: number): boolean {
    const control = this.activeRuns.get(runId);
    const resolve = control?.confirmers.get(index);
    if (!control || !resolve) return false;
    control.confirmers.delete(index);
    resolve();
    return true;
  }

  /** Manuel onay bekler; iptal edilirse false döner (FR-4/FR-5). */
  private waitConfirm(control: RunControl | undefined, index: number): Promise<boolean> {
    if (!control) return Promise.resolve(true);
    return new Promise((resolve) => {
      control.confirmers.set(index, () => resolve(!control.cancelled));
    });
  }

  /** Komut — manevra veya operasyonu yürütür, koşu sonucunu döner. */
  async execute(    kind: "maneuver" | "operation",
    name: string,
    params: Record<string, unknown> = {},
    options: ExecuteOptions = {},
  ): Promise<OperationRunResult> {
    const resolved = await this.registry.resolve(kind, name);
    if (resolved.isErr()) {
      const error = resolved.error();
      return this.rejected(
        name,
        kind,
        error.kind === "disabled" ? "disabled" : "not_found",
      );
    }
    const record = resolved.unwrap();
    if (!this.validateDivideTotal(record, params)) {
      return this.rejected(name, kind, "missing_param");
    }

    if (this.preconditions !== undefined) {
      let verdict: OperationPreconditionVerdict;
      try {
        verdict = await this.preconditions(kind, name, params);
      } catch {
        verdict = { allowed: false, reason: "precondition_error" };
      }
      if (!verdict.allowed) {
        await this.audit("operation_precondition_rejected", "warn", {
          name,
          kind,
          reason: verdict.reason,
        });
        return this.rejected(name, kind, verdict.reason);
      }
    }

    // Aynı isimli koşu zaten aktifse ikincisi REDDEDİLİR: otomasyon (kurtarma
    // kuralı) ile operatörün elle başlattığı koşu iç içe geçip aynı cihazlara
    // çakışan komut basmasın (ör. fl06_recovery kendi fault temizliğiyle
    // "fault çözüldü" kenarını yeniden üretir).
    const runKey = `${kind}:${name}`;
    if (this.activeNames.has(runKey)) {
      await this.audit("operation_duplicate_rejected", "warn", { kind, name });
      return this.rejected(name, kind, "already_running");
    }
    // Rezervasyon await'lerden ÖNCE eklenir — eşzamanlı ikinci istek yarışamaz;
    // tüm çıkış yolları (erken rejected dahil) dış finally'de serbest bırakır.
    this.activeNames.add(runKey);
    try {

    const runId = this.generateId();
    const startedAt = this.now().toISOString();
    const draft: OperationRunDraft = {
      id: runId,
      kind,
      name,
      trigger: options.trigger ?? "manual",
      createdBy: options.createdBy ?? "system",
      ...(options.traceId !== undefined ? { traceId: options.traceId } : undefined),
      startedAt,
      steps: {
        definition: record,
        params,
        state: this.initialStepStates(kind, record),
        // UC-13: uzak hedef (varsa) — koşuların istasyona göre ayrıştırılması için kalıcı.
        ...(options.remoteSystem !== undefined ? { remoteSystem: options.remoteSystem } : {}),
      },
    };

    try {
      await this.runs.begin(draft);
    } catch {
      return this.rejected(name, kind, "run_persist_failed");
    }
    await this.audit("operation_started", "info", {
      runId,
      kind,
      name,
      trigger: draft.trigger,
      createdBy: draft.createdBy,
    });

    const defaultTimer = options.timer
      ? { durationMs: options.timer.durationSeconds * 1000 }
      : undefined;

    const control: RunControl = { cancelled: false, confirmers: new Map() };
    this.activeRuns.set(runId, control);
    let result: {
      outcomes: OperationStepOutcome[];
      success: boolean;
      rolledBack: boolean;
      cancelled: boolean;
    };
    try {
      result = await this.runRecord(
        runId,
        kind,
        record,
        params,
        options.deviceIds,
        defaultTimer,
        options.remoteSystem,
        options.remoteTimeoutMs,
        control,
      );
    } finally {
      this.activeRuns.delete(runId);
    }
    const { outcomes, success, rolledBack, cancelled } = result;

    const status: OperationRunStatus = cancelled
      ? "cancelled"
      : rolledBack
        ? "rolled_back"
        : success
          ? "completed"
          : "failed";
    await this.audit(
      cancelled
        ? "operation_cancelled"
        : rolledBack
          ? "operation_rolled_back"
          : success
            ? "operation_completed"
            : "operation_failed",
      cancelled || rolledBack ? "warn" : success ? "info" : "error",
      { runId, kind, name },
    );

    await this.finishBestEffort(runId, status, outcomes);

    return { runId, kind, name, status, outcomes };
    } finally {
      this.activeNames.delete(runKey);
    }
  }

  // --------------------------------------------------------------------------
  // YÜRÜTME
  // --------------------------------------------------------------------------

  private async runRecord(
    runId: string,
    kind: "maneuver" | "operation",
    record: ManeuverRecord | OperationRecord,
    params: Record<string, unknown>,
    group: string[] | undefined,
    defaultTimer: { durationMs: number } | undefined,
    remoteSystem: string | undefined,
    remoteTimeoutMs: number | undefined,
    control: RunControl,
  ): Promise<{
    outcomes: OperationStepOutcome[];
    success: boolean;
    rolledBack: boolean;
    cancelled: boolean;
  }> {
    if (kind === "maneuver") {
      return this.runManeuver(
        record as ManeuverRecord,
        params,
        group,
        defaultTimer,
        runId,
        control,
      );
    }
    return this.runOperation(record as OperationRecord, params, group, defaultTimer, remoteSystem, remoteTimeoutMs, runId, control);
  }

  /** Manevra adım setini yürütür; onFailure rollback ise kompanzasyonu yapar. */
  private async runManeuver(
    record: ManeuverRecord,
    params: Record<string, unknown>,
    group: string[] | undefined,
    defaultTimer: { durationMs: number } | undefined = undefined,
    runId?: string,
    control?: RunControl,
  ): Promise<{
    outcomes: OperationStepOutcome[];
    success: boolean;
    rolledBack: boolean;
    cancelled: boolean;
  }> {
    const { outcomes, success, succeededTargets, cancelled } = await this.runStepList(
      record.steps,
      record.mode,
      record.onFailure ?? "stop",
      params,
      group,
      defaultTimer,
      runId,
      control,
    );

    let rolledBack = false;
    // İptal hatа değildir: rollback ÇALIŞMAZ (FR-5).
    if (!success && !cancelled && record.onFailure === "rollback") {
      rolledBack = true;
      await this.runRollbackSteps(record.rollbackSteps ?? [], succeededTargets, record.mode);
    }
    return { outcomes, success, rolledBack, cancelled };
  }

  /** Operasyon adımlarını yürütür; üst rollback listesini yönetir. */
  private async runOperation(
    record: OperationRecord,
    params: Record<string, unknown>,
    group: string[] | undefined,
    defaultTimer: { durationMs: number } | undefined,
    remoteSystem: string | undefined,
    remoteTimeoutMs: number | undefined,
    runId?: string,
    control?: RunControl,
  ): Promise<{
    outcomes: OperationStepOutcome[];
    success: boolean;
    rolledBack: boolean;
    cancelled: boolean;
  }> {
    const stepOutcomes: Array<{ ok: boolean; outcome: OperationStepOutcome }> = [];
    const runOne = async (step: OperationStep, index: number): Promise<void> => {
      if ("manual" in step && step.manual) {
        await this.reportStep(runId, index, "await_manual");
        const ok = await this.waitConfirm(control, index);
        if (!ok) {
          await this.reportStep(runId, index, "cancelled");
          stepOutcomes.push({
            ok: false,
            outcome: { stepIndex: index, success: false, reason: "cancelled" },
          });
          return;
        }
      }
      await this.reportStep(runId, index, "running");
      const outcome = await this.runOperationStep(step, index, params, group, defaultTimer, remoteSystem, remoteTimeoutMs);
      await this.reportStep(runId, index, outcome.success ? "done" : "failed", outcome.reason);
      stepOutcomes.push({ ok: outcome.success, outcome });
    };

    if (record.mode === "sequential") {
      await record.steps.reduce(async (prev, step, index) => {
        await prev;
        if (control?.cancelled) return;
        const stopped =
          stepOutcomes.some((r) => !r.ok) &&
          (record.onFailure ?? "stop") === "stop";
        if (stopped) return;
        await runOne(step, index);
      }, Promise.resolve());
    } else {
      await Promise.allSettled(record.steps.map((step, i) => runOne(step, i)));
    }

    // İptal edilen koşuda başlamamış adımlar `cancelled` işaretlenir (FR-5).
    if (control?.cancelled) {
      const seen = new Set(stepOutcomes.map((r) => r.outcome.stepIndex));
      await Promise.all(
        record.steps.map((_step, i) =>
          seen.has(i) ? Promise.resolve() : this.reportStep(runId, i, "cancelled"),
        ),
      );
    }

    const success = stepOutcomes.every((r) => r.ok);
    const cancelled = control?.cancelled === true;
    let rolledBack = false;
    if (!success && !cancelled && record.onFailure === "rollback") {
      rolledBack = true;
      await this.runOperationRollback(record, stepOutcomes, remoteSystem, remoteTimeoutMs);
    }
    return {
      outcomes: stepOutcomes.map((r) => r.outcome),
      success,
      rolledBack,
      cancelled,
    };
  }

  /** Tek operasyon adımı — yerel manevra / ham zincir / uzak (B1: fail). */
  private async runOperationStep(
    step: OperationStep,
    index: number,
    params: Record<string, unknown>,
    group: string[] | undefined,
    defaultTimer: { durationMs: number } | undefined,
    remoteSystem: string | undefined,
    remoteTimeoutMs: number | undefined,
  ): Promise<OperationStepOutcome> {
    if ("system" in step) {
      const result = await this.runRemoteStep(
        step.system,
        step.maneuver,
        step.params ?? params,
        defaultTimer !== undefined
          ? { durationSeconds: defaultTimer.durationMs / 1000 }
          : undefined,
        remoteSystem,
        remoteTimeoutMs,
      );
      return {
        stepIndex: index,
        // UC-13: gerçek yürütülen konteyner (override varsa o; outcome denetim izidir).
        system: remoteSystem ?? step.system,
        maneuver: step.maneuver,
        success: result.ok,
        ...(result.reason !== undefined ? { reason: result.reason } : {}),
      };
    }

    if ("maneuver" in step) {
      const resolved = await this.registry.resolve("maneuver", step.maneuver);
      if (resolved.isErr()) {
        return {
          stepIndex: index,
          maneuver: step.maneuver,
          success: false,
          reason: "maneuver_not_found",
        };
      }
      const maneuverParams = {
        ...params,
        ...(step.params ?? {}),
      };
      const { outcomes, success } = await this.runManeuver(
        resolved.unwrap() as ManeuverRecord,
        maneuverParams,
        group,
        defaultTimer,
      );
      return {
        stepIndex: index,
        maneuver: step.maneuver,
        success,
        ...(outcomes.some((o) => !o.success)
          ? { reason: outcomes.find((o) => !o.success)?.reason }
          : {}),
      };
    }

    // Ham komut zinciri
    const { outcomes, success } = await this.runStepList(
      step.commands,
      step.mode ?? "parallel",
      step.onFailure ?? "stop",
      { ...params, ...(step.params ?? {}) },
      group,
      defaultTimer,
    );
    return {
      stepIndex: index,
      success,
      ...(outcomes.some((o) => !o.success)
        ? { reason: outcomes.find((o) => !o.success)?.reason }
        : {}),
    };
  }

  /**
   * Adım listesini çözümler + yürütür (mode/onFailure). Dönüşte her adımın
   * çözümlenmiş hedefleri `succeededTargets`'ta (rollback girdisi — §5.1).
   */
  private async runStepList(
    steps: CommandStep[],
    mode: "parallel" | "sequential",
    onFailure: "stop" | "continue" | "rollback",
    params: Record<string, unknown>,
    group: string[] | undefined,
    defaultTimer: { durationMs: number } | undefined = undefined,
    runId?: string,
    control?: RunControl,
  ): Promise<{
    outcomes: OperationStepOutcome[];
    success: boolean;
    succeededTargets: string[];
    cancelled: boolean;
  }> {
    const resolvedPerStep = await Promise.all(
      steps.map((step) => this.resolveStep(step, params, group, defaultTimer)),
    );

    const outcomes: OperationStepOutcome[] = [];
    const succeededTargets: string[] = [];

    const executeStep = async (
      step: CommandStep,
      resolvedList: ResolvedCommandStep[],
      stepIndex: number,
    ): Promise<boolean> => {
      if (step.manual) {
        await this.reportStep(runId, stepIndex, "await_manual");
        const confirmed = await this.waitConfirm(control, stepIndex);
        if (!confirmed) {
          await this.reportStep(runId, stepIndex, "cancelled");
          outcomes.push({
            stepIndex,
            command: step.command,
            success: false,
            reason: "cancelled",
          });
          return false;
        }
      }
      await this.reportStep(runId, stepIndex, "running");
      if (resolvedList.length === 0) {
        outcomes.push({
          stepIndex,
          deviceId: undefined,
          command: step.command,
          success: false,
          reason: "no_available_targets",
        });
        await this.reportStep(runId, stepIndex, "failed", "no_available_targets");
        return false;
      }

      const runOne = async (resolved: ResolvedCommandStep): Promise<boolean> => {
        const result = await this.channel.execute(resolved);
        outcomes.push({
          stepIndex,
          deviceId: resolved.deviceId,
          command: resolved.command,
          success: result.success,
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
        });
        if (result.success) {
          succeededTargets.push(resolved.deviceId);
          await this.scheduleTimer(resolved);
        }
        return result.success;
      };

      const ok =
        mode === "parallel"
          ? (await Promise.allSettled(resolvedList.map(runOne))).every(
              (r) => r.status === "fulfilled" && r.value,
            )
          : await resolvedList.reduce(async (prev, resolved) => {
              const acc = await prev;
              const one = await runOne(resolved);
              return acc && one;
            }, Promise.resolve(true));
      const reason = outcomes.find((o) => o.stepIndex === stepIndex && !o.success)?.reason;
      await this.reportStep(runId, stepIndex, ok ? "done" : "failed", ok ? undefined : reason);
      return ok;
    };

    if (mode === "sequential") {
      const stopEarly = onFailure === "stop";
      // AGENTS async-loop kuralı: for...of + await YASAK — reduce zinciri.
      await steps.reduce(async (prev, step, stepIndex) => {
        const acc = await prev;
        if (acc.stop || control?.cancelled) return { stop: true };
        const ok = await executeStep(step, resolvedPerStep[stepIndex]!, stepIndex);
        return { stop: !ok && stopEarly };
      }, Promise.resolve({ stop: false }));
    } else {
      await Promise.allSettled(
        steps.map((step, stepIndex) =>
          executeStep(step, resolvedPerStep[stepIndex]!, stepIndex),
        ),
      );
    }

    // İptal edilen koşuda başlamamış adımlar `cancelled` işaretlenir (FR-5).
    if (control?.cancelled) {
      const started = new Set(outcomes.map((o) => o.stepIndex));
      await Promise.all(
        steps.map((_step, i) =>
          started.has(i) ? Promise.resolve() : this.reportStep(runId, i, "cancelled"),
        ),
      );
    }

    return {
      outcomes,
      success: outcomes.filter((o) => !o.success).length === 0,
      succeededTargets,
      cancelled: control?.cancelled === true,
    };
  }

  /** Koşu başında adım listesi — pending durumları (FR-1). */
  private initialStepStates(
    kind: "maneuver" | "operation",
    record: ManeuverRecord | OperationRecord,
  ): OperationStepState[] {
    if (kind === "maneuver") {
      return (record as ManeuverRecord).steps.map((step, index) => ({
        index,
        label: step.label ?? step.command ?? `step ${index + 1}`,
        status: "pending",
      }));
    }
    return (record as OperationRecord).steps.map((step, index) => {
      const label =
        "system" in step
          ? `${step.system} · ${step.maneuver}`
          : "maneuver" in step
            ? step.maneuver
            : (step.label ?? `commands ${index + 1}`);
      return { index, label, status: "pending" as const };
    });
  }

  /** Adım geçişini yaz — best-effort; durum kaybı koşuyu düşürmez. */
  private async reportStep(
    runId: string | undefined,
    index: number,
    status: OperationStepStatus,
    detail?: string,
  ): Promise<void> {
    if (!runId || typeof this.runs.updateStep !== "function") return;
    try {
      await this.runs.updateStep(runId, {
        index,
        status,
        ...(detail !== undefined ? { detail } : {}),
      });
    } catch {
      // best-effort: canlı durum yazımı yürütmeyi etkilemez
    }
  }

  // --------------------------------------------------------------------------
  // ROLLBACK
  // --------------------------------------------------------------------------

  /** Manevra kompanzasyon adımları — yalnızca başarılı hedefler, best-effort. */
  private async runRollbackSteps(
    rollbackSteps: CommandStep[],
    succeededTargets: string[],
    mode: "parallel" | "sequential",
  ): Promise<void> {
    const succeeded = new Set(succeededTargets);
    const ordered = mode === "sequential" ? [...rollbackSteps].reverse() : rollbackSteps;

    const runOne = async (step: CommandStep): Promise<void> => {
      const resolved = await this.resolveStep(step, {}, undefined);
      const targets = resolved
        .map((r) => r.deviceId)
        .filter((id) => succeeded.has(id));
      // AGENTS async-loop kuralı: for...of + await YASAK — reduce zinciri.
      await targets.reduce(async (prev, target) => {
        await prev;
        const result = await this.channel.execute({
          deviceId: target,
          command: step.command,
          ...(step.telemetries !== undefined ? { telemetries: step.telemetries } : {}),
          ...(step.params !== undefined ? { params: step.params } : {}),
        });
        if (result.success) {
          await this.audit("rollback_step_ok", "info", {
            deviceId: target,
            command: step.command,
          });
        } else {
          await this.audit("rollback_step_failed", "warn", {
            deviceId: target,
            command: step.command,
            reason: result.reason,
          });
        }
      }, Promise.resolve());
    };

    if (mode === "sequential") {
      await ordered.reduce(async (prev, step) => {
        await prev;
        await runOne(step);
      }, Promise.resolve());
    } else {
      await Promise.allSettled(ordered.map(runOne));
    }
  }

  /** Operasyon üst rollback listesi — ters sıra, yalnızca başarılı adımlar. */
  private async runOperationRollback(
    record: OperationRecord,
    stepOutcomes: Array<{ ok: boolean; outcome: OperationStepOutcome }>,
    remoteSystem: string | undefined,
    remoteTimeoutMs: number | undefined,
  ): Promise<void> {
    const rollbackSteps = record.rollback ?? [];
    const pairs = rollbackSteps
      .map((rb, i) => ({ rb, step: stepOutcomes[i] }))
      .reverse();

    await pairs.reduce(async (prev, { rb, step }) => {
      await prev;
      if (!step || !step.ok) return;

      if ("system" in rb) {
        const result = await this.runRemoteStep(
          rb.system,
          rb.maneuver,
          rb.params ?? {},
          undefined,
          remoteSystem,
          remoteTimeoutMs,
        );
        if (result.ok) {
          await this.audit("rollback_step_ok", "info", {
            system: rb.system,
            maneuver: rb.maneuver,
          });
        } else {
          await this.audit("rollback_step_failed", "warn", {
            system: rb.system,
            maneuver: rb.maneuver,
            reason: result.reason ?? "system_unreachable",
          });
        }
        return;
      }
      if ("maneuver" in rb) {
        const resolved = await this.registry.resolve("maneuver", rb.maneuver);
        if (resolved.isOk()) {
          const { success } = await this.runManeuver(
            resolved.unwrap() as ManeuverRecord,
            rb.params ?? {},
            undefined,
          );
          if (!success) {
            await this.audit("rollback_step_failed", "warn", {
              maneuver: rb.maneuver,
              reason: "rollback_failed",
            });
          }
        }
        return;
      }
      await this.runStepList(
        rb.commands,
        rb.mode ?? "parallel",
        rb.onFailure ?? "stop",
        rb.params ?? {},
        undefined,
      );
    }, Promise.resolve());
  }

  // --------------------------------------------------------------------------
  // ÇÖZÜMLEME + TIMER + KALICILIK
  // --------------------------------------------------------------------------

  /** CommandStep → ResolvedCommandStep[] (seçici çözümleme — §5.1). */
  private async resolveStep(
    step: CommandStep,
    params: Record<string, unknown>,
    group: string[] | undefined,
    defaultTimer: { durationMs: number } | undefined = undefined,
  ): Promise<ResolvedCommandStep[]> {
    let deviceIds: string[];
    if (step.deviceId !== undefined) {
      deviceIds = [step.deviceId];
    } else if (step.deviceIds !== undefined) {
      const available = await this.targets.filterAvailable(step.deviceIds);
      deviceIds = this.intersect(available, group);
    } else {
      const available = (
        await Promise.all(
          (step.deviceTypes ?? []).map((t) => this.targets.resolveAvailable(t)),
        )
      ).flat();
      deviceIds = this.intersect(this.unique(available), group);
    }

    const resolvedParams = this.applyDivideTotal(step.params, params, deviceIds.length);

    const effectiveTimer = step.timer ?? defaultTimer;
    return deviceIds.map((deviceId) => ({
      deviceId,
      ...(step.command !== undefined ? { command: step.command } : {}),
      ...(step.telemetries !== undefined ? { telemetries: step.telemetries } : {}),
      ...(resolvedParams !== undefined ? { params: resolvedParams } : {}),
      ...(effectiveTimer !== undefined ? { timer: effectiveTimer } : {}),
    }));
  }

  /** `{{divideTotal}}` şablonunu execute params değerine göre çözer (§5.1). */
  private applyDivideTotal(
    stepParams: Record<string, unknown> | undefined,
    executeParams: Record<string, unknown>,
    count: number,
  ): Record<string, unknown> | undefined {
    // Adımın kendi params'ı yoksa run-level params komut şablonlarına akar
    // ({{powerKw}} gibi) — aksi halde missing_param oluşur.
    if (!stepParams) return { ...executeParams };
    const resolved: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(stepParams)) {
      if (value === DIVIDE_TOTAL) {
        const total = executeParams[key];
        if (typeof total !== "number" || count === 0) {
          continue;
        }
        resolved[key] = Math.floor(total / count);
      } else {
        resolved[key] = value;
      }
    }
    return resolved;
  }

  /** divideTotal şablonu için gerekli param varlığını doğrular (rejected). */
  private validateDivideTotal(
    record: ManeuverRecord | OperationRecord,
    params: Record<string, unknown>,
  ): boolean {
    const stepParamsList: Array<Record<string, unknown> | undefined> = [];
    if ("steps" in record && "rollbackSteps" in record) {
      for (const step of record.steps) stepParamsList.push(step.params);
    } else {
      for (const step of (record as OperationRecord).steps) {
        if ("commands" in step) {
          for (const c of step.commands) stepParamsList.push(c.params);
        }
      }
    }
    for (const stepParams of stepParamsList) {
      for (const [key, value] of Object.entries(stepParams ?? {})) {
        if (value === DIVIDE_TOTAL && typeof params[key] !== "number") {
          return false;
        }
      }
    }
    return true;
  }

  /** Timer planlama — adım başarılıysa stopCommand delay ile (best-effort). */
  private async scheduleTimer(step: ResolvedCommandStep): Promise<void> {
    if (step.timer === undefined) return;
    const stopStep: ResolvedCommandStep = {
      deviceId: step.deviceId,
      command: step.timer.stopCommand ?? "stop",
    };
    try {
      await this.channel.schedule(stopStep, step.timer.durationMs);
      await this.audit("timer_scheduled", "info", {
        deviceId: step.deviceId,
        command: stopStep.command,
        durationMs: step.timer.durationMs,
      });
    } catch (err) {
      await this.audit("timer_schedule_failed", "error", {
        deviceId: step.deviceId,
        command: stopStep.command,
        reason: String(err),
      });
    }
  }

  /** finish best-effort — hata → operation_state_update_failed audit'i (§8). */
  private async finishBestEffort(
    runId: string,
    status: OperationRunStatus,
    outcomes: OperationStepOutcome[],
  ): Promise<void> {
    try {
      await this.runs.finish(runId, status, this.now().toISOString());
    } catch {
      await this.audit("operation_state_update_failed", "error", {
        runId,
        status,
        outcomeCount: outcomes.length,
      });
    }
  }

  /** Uzak adım — kanal YOKSA kademeli fail; VARSA delege eder (Faz C §6). */
  private async runRemoteStep(
    system: string,
    maneuver: string,
    params: Record<string, unknown>,
    timer?: { durationSeconds: number },
    override?: string,
    timeoutMs?: number,
  ): Promise<{ ok: boolean; reason?: string }> {
    if (!this.remoteChannel) {
      return { ok: false, reason: "remote_channel_not_available" };
    }
    // UC-13: istasyon → konteyner çözümü çağıranda; override varsa uzak adım o
    // konteynerin tünelinden yürür (config'teki `system` varsayılan kalır).
    const target = override ?? system;
    const limit = timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
    try {
      const call =
        timer !== undefined
          ? this.remoteChannel.execute(target, maneuver, params, timer)
          : this.remoteChannel.execute(target, maneuver, params);
      // Yanıt kaybolur/askıda kalırsa run kilitlenmesin — üst sınırla kapat.
      const result =
        limit > 0
          ? await Promise.race([
              call,
              new Promise<{ ok: boolean; reason: string }>((resolve) =>
                setTimeout(() => resolve({ ok: false, reason: "remote_timeout" }), limit),
              ),
            ])
          : await call;
      return result;
    } catch (err) {
      return { ok: false, reason: String(err) };
    }
  }

  private rejected(
    name: string,
    kind: "maneuver" | "operation",
    reason: string,
  ): OperationRunResult {
    return {
      runId: "",
      kind,
      name,
      status: "rejected",
      outcomes: [],
      reason,
    };
  }

  private intersect(list: string[], group: string[] | undefined): string[] {
    if (group === undefined) return list;
    const set = new Set(group);
    return list.filter((id) => set.has(id));
  }

  private unique(list: string[]): string[] {
    return [...new Set(list)];
  }

  private async audit(
    eventCode: string,
    level: "info" | "warn" | "error",
    context: Record<string, unknown>,
  ): Promise<void> {
    if (!this.logger) return;
    try {
      await this.logger.log({
        level,
        category: "audit",
        eventCode,
        message: eventCode,
        context,
      });
    } catch {
      // audit en iyi çabayla — yürütme akışı durmaz
    }
  }
}
