import { api } from "../../services/api";
import type {
  PendingOperationRecord,
  SyncBootstrapResponse,
  SyncChangesResponse,
  SyncCollection,
  SyncConflictDetail,
  SyncConflictSummary,
  SyncOperationServerResult,
} from "./contracts";

type ApiEnvelope<T> = { success: boolean; data: T };

export type SyncBootstrapRequest = {
  collections: SyncCollection[];
  ministryIds?: string[];
  dateFrom?: string;
  dateTo?: string;
  pageToken?: string;
  limit?: number;
};

export type SyncResolveConflictRequest = {
  resolutionId: string;
  expectedConflictRevision: number;
  expectedServerRevisions: Record<string, string>;
  decision: "keep_current" | "apply_proposal" | "apply_merge";
  mergedPayload?: Record<string, unknown>;
  recreateDeleted?: boolean;
  note?: string;
};

export const syncApi = {
  async bootstrap(input: SyncBootstrapRequest): Promise<SyncBootstrapResponse> {
    const response = await api.post<ApiEnvelope<SyncBootstrapResponse>>("/sync/bootstrap", input, {
      timeout: 30000,
    });
    return response.data.data;
  },

  async changes(cursor: string, limit = 100): Promise<SyncChangesResponse> {
    const response = await api.get<ApiEnvelope<SyncChangesResponse>>("/sync/changes", {
      params: { cursor, limit },
      timeout: 30000,
    });
    return response.data.data;
  },

  async pushOperations(operations: PendingOperationRecord[]): Promise<SyncOperationServerResult[]> {
    const response = await api.post<ApiEnvelope<{ results: SyncOperationServerResult[] }>>(
      "/sync/operations",
      {
        operations: operations.map((op) => ({
          operationId: op.operationId,
          dependsOn: op.dependsOn,
          baseRevisions: op.baseRevisions,
          ...(op.baseSnapshot ? { baseSnapshot: op.baseSnapshot } : {}),
          command: op.command,
        })),
      },
      { timeout: 30000 },
    );
    return response.data.data.results;
  },

  async listConflicts(params?: {
    status?: "OPEN" | "RESOLVED" | "ALL";
    resourceType?: string;
    limit?: number;
  }): Promise<SyncConflictSummary[]> {
    const response = await api.get<ApiEnvelope<{ items: SyncConflictSummary[] }>>("/sync/conflicts", {
      params,
    });
    return response.data.data.items;
  },

  async getConflict(conflictId: string): Promise<SyncConflictDetail> {
    const response = await api.get<ApiEnvelope<SyncConflictDetail>>(`/sync/conflicts/${conflictId}`);
    return response.data.data;
  },

  async resolveConflict(conflictId: string, payload: SyncResolveConflictRequest): Promise<SyncConflictDetail> {
    const response = await api.post<ApiEnvelope<SyncConflictDetail>>(
      `/sync/conflicts/${conflictId}/resolve`,
      payload,
      { timeout: 30000 },
    );
    return response.data.data;
  },
};
