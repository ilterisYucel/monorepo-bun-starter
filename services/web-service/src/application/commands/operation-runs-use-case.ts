import type { IOperationRunStore } from "@gd-monorepo/platform-commands";

/** OperationRunsUseCase — koşu sorguları (UC-3 D3). */
export class OperationRunsUseCase {
  constructor(private readonly runs: IOperationRunStore) {}

  listRecent(limit = 20, filter?: { kind?: "maneuver" | "operation"; status?: "running" | "completed" | "failed" | "rolled_back"; name?: string; offset?: number }) {
    return this.runs.listRecent(limit, filter);
  }

  find(id: string) {
    return this.runs.findById(id);
  }
}
