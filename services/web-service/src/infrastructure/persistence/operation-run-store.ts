// OperationRunStore — operation_runs kalıcılığı (PG adaptörü).
// Kaynak tasarım: KOMUT-MANEVRA-OPERASYON-MIMARISI.md §8.

import type { ISqlDatabase } from "@gd-monorepo/core";
import type {
  IOperationRunStore,
  OperationRunDraft,
  OperationRunRecord,
  OperationRunStatus,
  OperationStepUpdate,
} from "@gd-monorepo/platform-commands";

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS operation_runs (
    id           UUID PRIMARY KEY,
    kind         TEXT NOT NULL CHECK (kind IN ('maneuver', 'operation')),
    name         TEXT NOT NULL,
    trigger      TEXT NOT NULL,
    status       TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'rolled_back')),
    steps        JSONB NOT NULL,
    started_at   TIMESTAMPTZ NOT NULL,
    finished_at  TIMESTAMPTZ,
    created_by   TEXT NOT NULL,
    trace_id     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_operation_runs_started ON operation_runs (started_at DESC);
  CREATE INDEX IF NOT EXISTS idx_operation_runs_status ON operation_runs (status);
`;

const INSERT_RUN = `
  INSERT INTO operation_runs
    (id, kind, name, trigger, status, steps, started_at, created_by, trace_id)
  VALUES ($1, $2, $3, $4, 'running', $5, $6, $7, $8)
`;

const UPDATE_STATUS = `
  UPDATE operation_runs SET status = $2, finished_at = $3 WHERE id = $1
`;

const UPDATE_STEP = `
  UPDATE operation_runs
  SET steps = jsonb_set(steps, '{state}', (
    SELECT COALESCE(jsonb_agg(
      CASE WHEN (elem->>'index')::int = $2 THEN
        elem || jsonb_build_object('status', $3::text)
             || CASE WHEN $4::text IS NOT NULL THEN jsonb_build_object('detail', $4::text) ELSE '{}'::jsonb END
             || CASE WHEN $3::text = 'running' THEN jsonb_build_object('startedAt', now()::text)
                     WHEN $3::text IN ('done','failed','cancelled') THEN jsonb_build_object('finishedAt', now()::text)
                     ELSE '{}'::jsonb END
      ELSE elem END
    ), '[]'::jsonb)
    FROM jsonb_array_elements(steps->'state') AS elem
  ))
  WHERE id = $1 AND jsonb_typeof(steps->'state') = 'array'
`;

const SELECT_COLUMNS = `
  SELECT id, kind, name, trigger, status, steps, started_at, finished_at, created_by, trace_id
  FROM operation_runs
`;

interface RunRow {
  id: string;
  kind: "maneuver" | "operation";
  name: string;
  trigger: string;
  status: OperationRunRecord["status"];
  steps: unknown;
  started_at: string | Date;
  finished_at: string | Date | null;
  created_by: string;
  trace_id: string | null;
}

function mapRow(row: RunRow): OperationRunRecord {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    trigger: row.trigger,
    status: row.status,
    steps: row.steps,
    startedAt: new Date(row.started_at).toISOString(),
    finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null,
    createdBy: row.created_by,
    traceId: row.trace_id,
  };
}

/**
 * OperationRunStore — `operation_runs` PG adaptörü (§8).
 *
 * Sözleşme (test: operation-run-store.test.ts):
 * - `begin`: running satırı INSERT — hata THROW (fail-closed; yürütücü
 *   rejected'e düşer).
 * - `finish`: terminal durum UPDATE — hata THROW (çağıran best-effort).
 * - `findById` / `listRecent`: okuma sorguları; yoksa undefined / boş liste.
 * - `initialize`: DDL oluşturur (idempotent).
 */
export class OperationRunStore implements IOperationRunStore {
  constructor(private readonly db: ISqlDatabase) {}

  /** Komut — tabloyu oluşturur (idempotent). */
  async initialize(): Promise<void> {
    await this.db.execute(CREATE_TABLE);
    // T-7/FR-5: `cancelled` terminal durumu CHECK kısıtına eklenir (migrasyon).
    await this.db.execute(`
      ALTER TABLE operation_runs DROP CONSTRAINT IF EXISTS operation_runs_status_check;
      ALTER TABLE operation_runs ADD CONSTRAINT operation_runs_status_check
        CHECK (status IN ('running', 'completed', 'failed', 'rolled_back', 'cancelled'));
    `);
  }

  /** Komut — koşuyu running olarak yazar; hata → throw (fail-closed §8). */
  async begin(run: OperationRunDraft): Promise<void> {
    await this.db.execute(INSERT_RUN, [
      run.id,
      run.kind,
      run.name,
      run.trigger,
      JSON.stringify(run.steps),
      run.startedAt,
      run.createdBy,
      run.traceId ?? null,
    ]);
  }

  /** Komut — koşuyu terminal duruma taşır; hata → throw (best-effort çağıran). */
  async finish(
    id: string,
    status: OperationRunStatus,
    finishedAt: string,
  ): Promise<void> {
    await this.db.execute(UPDATE_STATUS, [id, status, finishedAt]);
  }

  /** Sorgu — tek koşu; yoksa undefined. */
  async findById(id: string): Promise<OperationRunRecord | undefined> {
    const row = await this.db.queryOne<RunRow>(`${SELECT_COLUMNS} WHERE id = $1`, [id]);
    if (!row) return undefined;
    return mapRow(row);
  }

  /** Sorgu — en yeni koşular (startedAt DESC); limit + opsiyonel filtre (T-7). */
  async listRecent(
    limit: number,
    filter: { kind?: string; status?: string; name?: string; offset?: number } = {},
  ): Promise<OperationRunRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter.kind) {
      params.push(filter.kind);
      where.push(`kind = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      where.push(`status = $${params.length}`);
    }
    if (filter.name) {
      params.push(filter.name);
      where.push(`name = $${params.length}`);
    }
    params.push(limit);
    const limitIndex = params.length;
    params.push(filter.offset ?? 0);
    const offsetIndex = params.length;
    const rows = await this.db.query<RunRow>(
      `${SELECT_COLUMNS} ${where.length ? `WHERE ${where.join(" AND ")} ` : ""}ORDER BY started_at DESC LIMIT $${limitIndex} OFFSET $${offsetIndex}`,
      params,
    );
    return rows.map(mapRow);
  }

  /**
   * Komut — canlı adım geçişi (sekans motoru FR-2). `steps.state[]` içinde
   * ilgili indeksi günceller; state dizisi yoksa (eski koşu) no-op.
   * Hata throw eder — çağıran best-effort davranır.
   */
  async updateStep(id: string, update: OperationStepUpdate): Promise<void> {
    await this.db.execute(UPDATE_STEP, [
      id,
      update.index,
      update.status,
      update.detail ?? null,
    ]);
  }
}
