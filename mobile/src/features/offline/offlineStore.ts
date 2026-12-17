import { create } from "zustand";
import {
  type OfflineAccountMeta,
  type OfflineModeStatus,
  type OfflineScopeKey,
  type PendingOperationRecord,
  type SyncCollection,
  type SyncConflictSummary,
  type SyncScopeConfig,
  toAccountKey,
} from "./contracts";
import { readNavigatorOnline } from "./connectivity";
import { getOfflineDatabase } from "./database";
import { prepareOfflineScope, publishSyncBroadcast, syncNow, type SyncCoordinatorResult } from "./syncCoordinator";

export function currentOfflineEnvironment(): string {
  try {
    const { resolveApiBaseUrl } = require("../../services/apiBaseUrl") as typeof import("../../services/apiBaseUrl");
    return resolveApiBaseUrl();
  } catch {
    return process.env.EXPO_PUBLIC_API_URL?.trim() || process.env.EXPO_PUBLIC_APP_ENV?.trim() || "default";
  }
}

export function buildOfflineScopeKey(tenantId?: string | null, userId?: string | null): OfflineScopeKey | null {
  if (!tenantId || !userId) return null;
  return {
    environment: currentOfflineEnvironment(),
    tenantId,
    userId,
  };
}

function isWindowExpired(offlineExpiresAt: string | null): boolean {
  if (!offlineExpiresAt) return false;
  const ts = new Date(offlineExpiresAt).getTime();
  return Number.isFinite(ts) && ts <= Date.now();
}

function deriveStatus(params: {
  scope: OfflineScopeKey | null;
  isOnline: boolean;
  isPreparing: boolean;
  isSyncing: boolean;
  meta: OfflineAccountMeta | null;
  pendingOperations: PendingOperationRecord[];
  conflicts: SyncConflictSummary[];
  lastError: string | null;
}): OfflineModeStatus {
  if (!params.scope) return "idle";
  if (params.meta?.sessionLocked) return "session_locked";
  if (params.isPreparing) return "preparing";
  if (params.isSyncing) return "syncing";
  if (params.meta?.lastSyncAt && isWindowExpired(params.meta.offlineExpiresAt)) return "expired";
  const openConflicts = params.conflicts.filter((c) => c.status === "OPEN").length;
  const hasBlockedOrInvalid = params.pendingOperations.some((op) => op.status === "blocked" || op.status === "invalid");
  if (!params.isOnline) return "offline";
  if (openConflicts > 0 || hasBlockedOrInvalid || params.meta?.quotaWarning) return "attention";
  if (params.lastError) return "error";
  if (params.meta?.lastSyncAt) return "ready";
  return "idle";
}

interface OfflineStoreState {
  scope: OfflineScopeKey | null;
  accountKey: string | null;
  status: OfflineModeStatus;
  isOnline: boolean;
  isPrepared: boolean;
  isPreparing: boolean;
  isSyncing: boolean;
  sessionLocked: boolean;
  lastSyncAt: string | null;
  offlineExpiresAt: string | null;
  storagePersistent: boolean;
  quotaWarning: boolean;
  pendingCount: number;
  conflictCount: number;
  recordCounts: Partial<Record<SyncCollection, number>>;
  pendingOperations: PendingOperationRecord[];
  conflicts: SyncConflictSummary[];
  lastError: string | null;
  lastResult: SyncCoordinatorResult | null;

  initializeForAccount: (scope: OfflineScopeKey | null) => Promise<void>;
  refreshLocalState: () => Promise<void>;
  prepareOffline: (requestedScope?: Partial<SyncScopeConfig>) => Promise<SyncCoordinatorResult | null>;
  syncNow: (options?: { forceBootstrap?: boolean; forceRetry?: boolean }) => Promise<SyncCoordinatorResult | null>;
  setOnline: (online: boolean) => void;
  markSessionLocked: (locked?: boolean) => Promise<void>;
  clearAccountData: (scope?: OfflineScopeKey | null) => Promise<void>;
  discardPendingOperation: (operationId: string) => Promise<void>;
  reset: () => void;
}

const initialState = {
  scope: null as OfflineScopeKey | null,
  accountKey: null as string | null,
  status: "idle" as OfflineModeStatus,
  isOnline: readNavigatorOnline(),
  isPrepared: false,
  isPreparing: false,
  isSyncing: false,
  sessionLocked: false,
  lastSyncAt: null as string | null,
  offlineExpiresAt: null as string | null,
  storagePersistent: false,
  quotaWarning: false,
  pendingCount: 0,
  conflictCount: 0,
  recordCounts: {} as Partial<Record<SyncCollection, number>>,
  pendingOperations: [] as PendingOperationRecord[],
  conflicts: [] as SyncConflictSummary[],
  lastError: null as string | null,
  lastResult: null as SyncCoordinatorResult | null,
};

export const useOfflineStore = create<OfflineStoreState>((set, get) => ({
  ...initialState,

  initializeForAccount: async (scope) => {
    if (!scope) {
      set({ ...initialState, isOnline: readNavigatorOnline() });
      return;
    }

    const accountKey = toAccountKey(scope);
    set({ scope, accountKey, lastError: null });
    await get().refreshLocalState();
  },

  refreshLocalState: async () => {
    const { scope, accountKey, isOnline, isPreparing, isSyncing, lastError } = get();
    if (!scope || !accountKey) return;

    const db = getOfflineDatabase();
    const [meta, pendingOperations, conflicts, stats] = await Promise.all([
      db.getMeta(accountKey),
      db.listPendingOperations(accountKey),
      db.listConflicts(accountKey),
      db.getStats(accountKey),
    ]);

    const status = deriveStatus({
      scope,
      isOnline,
      isPreparing,
      isSyncing,
      meta,
      pendingOperations,
      conflicts,
      lastError,
    });

    set({
      status,
      isPrepared: Boolean(meta?.lastSyncAt),
      sessionLocked: Boolean(meta?.sessionLocked),
      lastSyncAt: meta?.lastSyncAt ?? null,
      offlineExpiresAt: meta?.offlineExpiresAt ?? null,
      storagePersistent: Boolean(meta?.storagePersistent),
      quotaWarning: Boolean(meta?.quotaWarning),
      pendingCount: stats.pendingCount,
      conflictCount: stats.conflictCount,
      recordCounts: stats.recordCounts,
      pendingOperations,
      conflicts,
    });
  },

  prepareOffline: async (requestedScope) => {
    const { scope } = get();
    if (!scope) return null;

    set({ isPreparing: true, lastError: null, status: "preparing" });
    try {
      const result = await prepareOfflineScope(scope, requestedScope);
      set({
        isPreparing: false,
        lastResult: result,
        lastError: result.transientFailure ? null : result.errorMessage,
      });
      await get().refreshLocalState();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Não foi possível preparar o modo offline.";
      set({ isPreparing: false, lastError: message });
      await get().refreshLocalState();
      return null;
    }
  },

  syncNow: async (options) => {
    const { scope } = get();
    if (!scope) return null;

    set({ isSyncing: true, lastError: null, status: "syncing" });
    try {
      const result = await syncNow(scope, options);
      set({
        isSyncing: false,
        lastResult: result,
        lastError: result.transientFailure ? null : result.errorMessage,
      });
      await get().refreshLocalState();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Falha ao sincronizar alterações.";
      set({ isSyncing: false, lastError: message });
      await get().refreshLocalState();
      return null;
    }
  },

  setOnline: (online) => {
    set({ isOnline: online });
    const { scope, accountKey, isPrepared, isPreparing, isSyncing, lastError } = get();
    if (!scope || !accountKey) return;
    set({
      status: deriveStatus({
        scope,
        isOnline: online,
        isPreparing,
        isSyncing,
        meta: {
          accountKey,
          environment: scope.environment,
          tenantId: scope.tenantId,
          userId: scope.userId,
          cursor: isPrepared ? "cached" : null,
          lastSyncAt: get().lastSyncAt,
          offlineExpiresAt: get().offlineExpiresAt,
          scopeConfig: null,
          schemaVersion: 1,
          storagePersistent: get().storagePersistent,
          quotaWarning: get().quotaWarning,
          sessionLocked: get().sessionLocked,
        },
        pendingOperations: get().pendingOperations,
        conflicts: get().conflicts,
        lastError,
      }),
    });
  },

  markSessionLocked: async (locked = true) => {
    const { scope, accountKey } = get();
    if (!scope || !accountKey) return;
    const db = getOfflineDatabase();
    const existing = await db.getMeta(accountKey);
    if (existing) {
      await db.saveMeta({ ...existing, sessionLocked: locked });
    } else {
      await db.saveMeta({
        accountKey,
        environment: scope.environment,
        tenantId: scope.tenantId,
        userId: scope.userId,
        cursor: null,
        lastSyncAt: null,
        offlineExpiresAt: null,
        scopeConfig: null,
        schemaVersion: 1,
        storagePersistent: get().storagePersistent,
        quotaWarning: get().quotaWarning,
        sessionLocked: locked,
      });
    }
    set({ sessionLocked: locked });
    await get().refreshLocalState();
  },

  clearAccountData: async (explicitScope) => {
    const targetScope = explicitScope ?? get().scope;
    const targetKey = targetScope ? toAccountKey(targetScope) : get().accountKey;
    if (!targetKey) {
      set({ ...initialState, isOnline: get().isOnline });
      return;
    }
    const db = getOfflineDatabase();
    await db.clearAccount(targetKey);
    publishSyncBroadcast({
      type: "account-cleared",
      accountKey: targetKey,
      timestamp: new Date().toISOString(),
    });
    if (targetKey === get().accountKey) {
      set({ ...initialState, scope: get().scope, accountKey: targetKey, isOnline: get().isOnline });
    }
  },

  discardPendingOperation: async (operationId) => {
    const { accountKey } = get();
    if (!accountKey) return;
    const db = getOfflineDatabase();
    await db.removePendingOperation(accountKey, operationId);
    await get().refreshLocalState();
  },

  reset: () => {
    set({ ...initialState, isOnline: readNavigatorOnline() });
  },
}));
