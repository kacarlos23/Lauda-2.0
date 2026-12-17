import {
  DEFAULT_SYNC_COLLECTIONS,
  type OfflineAccountMeta,
  type OfflineDatabase,
  OfflineQuotaExceededError,
  type OfflineScopeKey,
  type PendingOperationRecord,
  type SyncBootstrapResponse,
  type SyncConflictSummary,
  type SyncScopeConfig,
  toAccountKey,
} from "./contracts";
import { isDefinitiveAuthError, isTransientSyncError, readNavigatorOnline } from "./connectivity";
import { getOfflineDatabase, requestPersistentBrowserStorage } from "./database";
import { generateOfflineUuid } from "./uuid";

function getSyncApi() {
  return (require("./syncApi") as typeof import("./syncApi")).syncApi;
}

export const SYNC_BROADCAST_CHANNEL = "lauda-sync";
const LEASE_TTL_MS = 20_000;
const SCHEMA_VERSION = 1;

export type SyncCoordinatorResult = {
  accountKey: string;
  pulledCount: number;
  appliedCount: number;
  conflictCount: number;
  blockedCount: number;
  resetPerformed: boolean;
  quotaWarning: boolean;
  sessionLocked: boolean;
  transientFailure: boolean;
  errorMessage: string | null;
};

export type BroadcastSyncMessage = {
  type: "sync-updated" | "session-locked" | "account-cleared";
  accountKey: string;
  timestamp: string;
};

type SyncListener = (message: BroadcastSyncMessage) => void;

const listeners = new Set<SyncListener>();
const inFlightByAccount = new Map<string, Promise<SyncCoordinatorResult>>();

function getBroadcastChannel(): BroadcastChannel | null {
  try {
    if (typeof BroadcastChannel !== "undefined") {
      return new BroadcastChannel(SYNC_BROADCAST_CHANNEL);
    }
  } catch {
    // Ignore BroadcastChannel errors in restricted environments.
  }
  return null;
}

export function publishSyncBroadcast(message: BroadcastSyncMessage): void {
  const channel = getBroadcastChannel();
  if (channel) {
    try {
      channel.postMessage(message);
    } finally {
      channel.close();
    }
  }
  for (const listener of listeners) {
    try {
      listener(message);
    } catch {
      // Ignore individual subscriber errors.
    }
  }
}

export function subscribeSyncBroadcast(listener: SyncListener): () => void {
  listeners.add(listener);
  const channel = getBroadcastChannel();
  const handleChannelMessage = (event: MessageEvent<BroadcastSyncMessage>) => {
    if (event.data && typeof event.data.accountKey === "string") {
      listener(event.data);
    }
  };
  if (channel) {
    channel.addEventListener("message", handleChannelMessage);
  }
  return () => {
    listeners.delete(listener);
    if (channel) {
      channel.removeEventListener("message", handleChannelMessage);
      channel.close();
    }
  };
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors.
  }
  return null;
}

async function withCrossTabLock<T>(accountKey: string, task: () => Promise<T>): Promise<T> {
  if (
    typeof navigator !== "undefined" &&
    navigator.locks &&
    typeof navigator.locks.request === "function"
  ) {
    return navigator.locks.request(`lauda-sync:${accountKey}`, { mode: "exclusive" }, async () => task());
  }

  const storage = getSafeLocalStorage();
  if (!storage) {
    return task();
  }

  const leaseKey = `lauda_sync_lease:${accountKey}`;
  const owner = generateOfflineUuid();
  const deadline = Date.now() + LEASE_TTL_MS;

  while (Date.now() < deadline) {
    try {
      const raw = storage.getItem(leaseKey);
      const parsed = raw ? (JSON.parse(raw) as { owner: string; expiresAt: number }) : null;
      if (!parsed || parsed.expiresAt <= Date.now()) {
        storage.setItem(leaseKey, JSON.stringify({ owner, expiresAt: Date.now() + LEASE_TTL_MS }));
        const verify = storage.getItem(leaseKey);
        if (verify && (JSON.parse(verify) as { owner: string }).owner === owner) {
          break;
        }
      }
    } catch {
      return task();
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }

  try {
    return await task();
  } finally {
    try {
      const raw = storage.getItem(leaseKey);
      const parsed = raw ? (JSON.parse(raw) as { owner: string }) : null;
      if (parsed?.owner === owner) {
        storage.removeItem(leaseKey);
      }
    } catch {
      // Ignore lease cleanup errors.
    }
  }
}

export function defaultSyncScopeConfig(): SyncScopeConfig {
  return {
    collections: [...DEFAULT_SYNC_COLLECTIONS],
    ministryIds: null,
    dateFrom: null,
    dateTo: null,
  };
}

function createEmptyMeta(scope: OfflineScopeKey, persistent: boolean): OfflineAccountMeta {
  return {
    accountKey: toAccountKey(scope),
    environment: scope.environment,
    tenantId: scope.tenantId,
    userId: scope.userId,
    cursor: null,
    lastSyncAt: null,
    offlineExpiresAt: null,
    scopeConfig: defaultSyncScopeConfig(),
    schemaVersion: SCHEMA_VERSION,
    storagePersistent: persistent,
    quotaWarning: false,
    sessionLocked: false,
  };
}

function nextBackoffIso(attempts: number): string {
  const delayMs = Math.min(5 * 60_000, 2_000 * 2 ** Math.min(attempts, 6));
  return new Date(Date.now() + delayMs).toISOString();
}

function areDependenciesSatisfied(op: PendingOperationRecord, remainingById: Map<string, PendingOperationRecord>): boolean {
  return op.dependsOn.every((depId) => !remainingById.has(depId));
}

function rebaseDownstreamOperation(
  downstream: PendingOperationRecord,
  appliedOpId: string,
  appliedRevisions: Record<string, string>,
): PendingOperationRecord {
  const hadDependency = downstream.dependsOn.includes(appliedOpId);
  const nextDeps = downstream.dependsOn.filter((id) => id !== appliedOpId);
  const nextBaseRevisions = { ...downstream.baseRevisions };

  for (const [revKey, revVal] of Object.entries(appliedRevisions)) {
    const [kind, id] = revKey.split(":");
    const matchesTarget =
      Object.prototype.hasOwnProperty.call(nextBaseRevisions, revKey) ||
      (hadDependency && `${downstream.resourceType}:${downstream.resourceId}` === revKey) ||
      (hadDependency && kind && id && (downstream.touchedKeys ?? []).includes(`${kind}::${id}`));
    if (matchesTarget) {
      nextBaseRevisions[revKey] = revVal;
    }
  }

  return {
    ...downstream,
    dependsOn: nextDeps,
    baseRevisions: nextBaseRevisions,
    status: downstream.status === "blocked" && nextDeps.length === 0 ? "pending" : downstream.status,
  };
}

function propagateBlockedStatus(
  remaining: PendingOperationRecord[],
  failedOpId: string,
  reasonMessage: string,
): PendingOperationRecord[] {
  const blockedIds = new Set<string>([failedOpId]);
  let changed = true;
  let list = [...remaining];

  while (changed) {
    changed = false;
    list = list.map((op) => {
      if (op.status !== "blocked" && op.status !== "invalid" && op.dependsOn.some((dep) => blockedIds.has(dep))) {
        blockedIds.add(op.operationId);
        changed = true;
        return {
          ...op,
          status: "blocked",
          lastError: reasonMessage,
        };
      }
      return op;
    });
  }
  return list;
}

async function runFullBootstrap(
  db: OfflineDatabase,
  scope: OfflineScopeKey,
  meta: OfflineAccountMeta,
  requestedScope?: Partial<SyncScopeConfig>,
): Promise<{ meta: OfflineAccountMeta; pulledCount: number }> {
  const effectiveScope: SyncScopeConfig = {
    collections: requestedScope?.collections ?? meta.scopeConfig?.collections ?? [...DEFAULT_SYNC_COLLECTIONS],
    ministryIds: requestedScope?.ministryIds ?? meta.scopeConfig?.ministryIds ?? null,
    dateFrom: requestedScope?.dateFrom ?? meta.scopeConfig?.dateFrom ?? null,
    dateTo: requestedScope?.dateTo ?? meta.scopeConfig?.dateTo ?? null,
  };

  let pageToken: string | undefined;
  let isFirstPage = true;
  let pulledCount = 0;
  let finalResponse: SyncBootstrapResponse | null = null;
  let attempts = 0;

  while (true) {
    const response = await getSyncApi().bootstrap({
      collections: effectiveScope.collections,
      ...(effectiveScope.ministryIds?.length ? { ministryIds: effectiveScope.ministryIds } : {}),
      ...(effectiveScope.dateFrom ? { dateFrom: effectiveScope.dateFrom } : {}),
      ...(effectiveScope.dateTo ? { dateTo: effectiveScope.dateTo } : {}),
      ...(pageToken ? { pageToken } : {}),
      limit: 100,
    });

    if (response.resetRequired) {
      attempts += 1;
      if (attempts > 2) {
        throw new Error("O escopo de sincronização mudou continuamente durante o preparo.");
      }
      pageToken = undefined;
      isFirstPage = true;
      pulledCount = 0;
      continue;
    }

    await db.applyEnvelopes(meta.accountKey, response.items, {
      clearCollections: isFirstPage ? response.approvedScope.collections : undefined,
    });

    isFirstPage = false;
    pulledCount += response.items.length;
    finalResponse = response;

    if (!response.hasMore || !response.nextPageToken) {
      break;
    }
    pageToken = response.nextPageToken;
  }

  const nowIso = new Date().toISOString();
  const nextMeta: OfflineAccountMeta = {
    ...meta,
    cursor: finalResponse?.cursor ?? meta.cursor,
    lastSyncAt: nowIso,
    offlineExpiresAt: finalResponse?.offlineExpiresAt ?? meta.offlineExpiresAt,
    scopeConfig: finalResponse?.approvedScope ?? effectiveScope,
    quotaWarning: false,
    sessionLocked: false,
  };
  await db.saveMeta(nextMeta);
  return { meta: nextMeta, pulledCount };
}

async function flushPendingQueue(
  db: OfflineDatabase,
  accountKey: string,
  options: { forceRetry?: boolean } = {},
): Promise<{ appliedCount: number; conflictCount: number; blockedCount: number }> {
  let appliedCount = 0;
  let conflictCount = 0;
  let blockedCount = 0;
  const nowMs = Date.now();

  while (true) {
    let ops = await db.listPendingOperations(accountKey);
    const remainingById = new Map(ops.map((op) => [op.operationId, op]));
    const batch = ops
      .filter(
        (op) =>
          (op.status === "pending" ||
            (op.status === "retry" &&
              (options.forceRetry || !op.nextRetryAt || new Date(op.nextRetryAt).getTime() <= nowMs))) &&
          areDependenciesSatisfied(op, remainingById),
      )
      .slice(0, 25);

    if (batch.length === 0) {
      break;
    }

    const batchIds = new Set(batch.map((op) => op.operationId));
    await db.savePendingOperations(
      accountKey,
      ops.map((op) => (batchIds.has(op.operationId) ? { ...op, status: "syncing" } : op)),
    );

    const results = await getSyncApi().pushOperations(batch);
    const resultByOpId = new Map(results.map((res) => [res.operationId, res]));

    ops = await db.listPendingOperations(accountKey);
    let progressed = false;

    for (const batchOp of batch) {
      const result = resultByOpId.get(batchOp.operationId);
      if (!result) continue;

      if (result.status === "applied") {
        appliedCount += 1;
        progressed = true;
        ops = ops
          .filter((item) => item.operationId !== batchOp.operationId)
          .map((item) => rebaseDownstreamOperation(item, batchOp.operationId, result.revisions));
        continue;
      }

      if (result.status === "conflict") {
        conflictCount += 1;
        progressed = true;
        const removedId = batchOp.operationId;
        ops = propagateBlockedStatus(
          ops.filter((item) => item.operationId !== removedId),
          removedId,
          "Aguardando revisão de conflito de alteração anterior.",
        );
        continue;
      }

      if (result.status === "blocked") {
        blockedCount += 1;
        const message =
          result.code === "permission"
            ? "Alteração bloqueada: permissão insuficiente no momento da sincronização."
            : "Alteração aguardando resolução de item dependente.";
        ops = ops.map((item) =>
          item.operationId === batchOp.operationId ? { ...item, status: "blocked", lastError: message } : item,
        );
        ops = propagateBlockedStatus(ops, batchOp.operationId, message);
        continue;
      }

      if (result.status === "invalid") {
        ops = ops.map((item) =>
          item.operationId === batchOp.operationId
            ? { ...item, status: "invalid", lastError: `Alteração inválida (${result.code}).` }
            : item,
        );
        ops = propagateBlockedStatus(ops, batchOp.operationId, "Item dependente falhou na validação.");
        continue;
      }

      if (result.status === "retry") {
        const nextAttempts = batchOp.attempts + 1;
        ops = ops.map((item) =>
          item.operationId === batchOp.operationId
            ? {
                ...item,
                status: "retry",
                attempts: nextAttempts,
                nextRetryAt: nextBackoffIso(nextAttempts),
                lastError: "Servidor ocupado; nova tentativa agendada.",
              }
            : item,
        );
      }
    }

    await db.savePendingOperations(accountKey, ops);
    if (!progressed) {
      break;
    }
  }

  return { appliedCount, conflictCount, blockedCount };
}

async function pullIncrementalChanges(
  db: OfflineDatabase,
  scope: OfflineScopeKey,
  meta: OfflineAccountMeta,
): Promise<{ meta: OfflineAccountMeta; pulledCount: number; resetPerformed: boolean }> {
  if (!meta.cursor) {
    const bootstrapped = await runFullBootstrap(db, scope, meta);
    return { ...bootstrapped, resetPerformed: true };
  }

  let currentCursor = meta.cursor;
  let pulledCount = 0;
  let lastExpiresAt = meta.offlineExpiresAt;
  let lastScope = meta.scopeConfig;

  while (true) {
    const response = await getSyncApi().changes(currentCursor, 100);
    if (response.resetRequired) {
      const bootstrapped = await runFullBootstrap(db, scope, meta, response.approvedScope);
      return {
        meta: bootstrapped.meta,
        pulledCount: bootstrapped.pulledCount,
        resetPerformed: true,
      };
    }

    if (response.items.length > 0) {
      await db.applyEnvelopes(meta.accountKey, response.items);
      pulledCount += response.items.length;
    }

    if (response.nextCursor) {
      currentCursor = response.nextCursor;
    }
    lastExpiresAt = response.offlineExpiresAt;
    lastScope = response.approvedScope ?? lastScope;

    if (!response.hasMore) {
      break;
    }
  }

  const nextMeta: OfflineAccountMeta = {
    ...meta,
    cursor: currentCursor,
    lastSyncAt: new Date().toISOString(),
    offlineExpiresAt: lastExpiresAt,
    scopeConfig: lastScope,
    quotaWarning: false,
    sessionLocked: false,
  };
  await db.saveMeta(nextMeta);
  return { meta: nextMeta, pulledCount, resetPerformed: false };
}

async function refreshServerConflicts(
  db: OfflineDatabase,
  accountKey: string,
): Promise<SyncConflictSummary[]> {
  const conflicts = await getSyncApi().listConflicts({ status: "ALL", limit: 100 });
  await db.replaceConflicts(accountKey, conflicts);
  return conflicts;
}

export async function prepareOfflineScope(
  scope: OfflineScopeKey,
  requestedScope?: Partial<SyncScopeConfig>,
  db: OfflineDatabase = getOfflineDatabase(),
  options: { forceRetry?: boolean } = {},
): Promise<SyncCoordinatorResult> {
  const accountKey = toAccountKey(scope);
  const existingFlight = inFlightByAccount.get(accountKey);
  if (existingFlight) {
    return existingFlight;
  }

  const task = withCrossTabLock(accountKey, async (): Promise<SyncCoordinatorResult> => {
    const persistent = await requestPersistentBrowserStorage();
    const existingMeta = await db.getMeta(accountKey);
    const baseMeta = existingMeta ?? createEmptyMeta(scope, persistent);

    let pulledCount = 0;
    let appliedCount = 0;
    let conflictCount = 0;
    let blockedCount = 0;

    try {
      const flushed = await flushPendingQueue(db, accountKey, { forceRetry: options.forceRetry });
      appliedCount = flushed.appliedCount;
      conflictCount = flushed.conflictCount;
      blockedCount = flushed.blockedCount;

      const bootstrapped = await runFullBootstrap(
        db,
        scope,
        { ...baseMeta, storagePersistent: persistent },
        requestedScope,
      );
      pulledCount = bootstrapped.pulledCount;

      const conflicts = await refreshServerConflicts(db, accountKey);
      conflictCount = conflicts.filter((c) => c.status === "OPEN").length;

      publishSyncBroadcast({
        type: "sync-updated",
        accountKey,
        timestamp: new Date().toISOString(),
      });

      return {
        accountKey,
        pulledCount,
        appliedCount,
        conflictCount,
        blockedCount,
        resetPerformed: true,
        quotaWarning: false,
        sessionLocked: false,
        transientFailure: false,
        errorMessage: null,
      };
    } catch (error) {
      return handleCoordinatorError(db, baseMeta, error, appliedCount, pulledCount, blockedCount);
    }
  }).finally(() => {
    if (inFlightByAccount.get(accountKey) === task) {
      inFlightByAccount.delete(accountKey);
    }
  });

  inFlightByAccount.set(accountKey, task);
  return task;
}

export async function syncNow(
  scope: OfflineScopeKey,
  options: { forceBootstrap?: boolean; forceRetry?: boolean } = {},
  db: OfflineDatabase = getOfflineDatabase(),
): Promise<SyncCoordinatorResult> {
  if (options.forceBootstrap) {
    return prepareOfflineScope(scope, undefined, db, { forceRetry: options.forceRetry });
  }

  const accountKey = toAccountKey(scope);
  const existingFlight = inFlightByAccount.get(accountKey);
  if (existingFlight) {
    return existingFlight;
  }

  if (!readNavigatorOnline()) {
    return {
      accountKey,
      pulledCount: 0,
      appliedCount: 0,
      conflictCount: 0,
      blockedCount: 0,
      resetPerformed: false,
      quotaWarning: false,
      sessionLocked: false,
      transientFailure: true,
      errorMessage: null,
    };
  }

  const task = withCrossTabLock(accountKey, async (): Promise<SyncCoordinatorResult> => {
    const persistent = await requestPersistentBrowserStorage();
    const existingMeta = await db.getMeta(accountKey);
    const baseMeta = existingMeta ?? createEmptyMeta(scope, persistent);

    let pulledCount = 0;
    let appliedCount = 0;
    let blockedCount = 0;
    let resetPerformed = false;

    try {
      const flushed = await flushPendingQueue(db, accountKey, { forceRetry: options.forceRetry });
      appliedCount = flushed.appliedCount;
      blockedCount = flushed.blockedCount;

      const pulled = await pullIncrementalChanges(db, scope, {
        ...baseMeta,
        storagePersistent: persistent || baseMeta.storagePersistent,
      });
      pulledCount = pulled.pulledCount;
      resetPerformed = pulled.resetPerformed;

      const conflicts = await refreshServerConflicts(db, accountKey);
      const openConflicts = conflicts.filter((c) => c.status === "OPEN").length;

      publishSyncBroadcast({
        type: "sync-updated",
        accountKey,
        timestamp: new Date().toISOString(),
      });

      return {
        accountKey,
        pulledCount,
        appliedCount,
        conflictCount: openConflicts,
        blockedCount,
        resetPerformed,
        quotaWarning: false,
        sessionLocked: false,
        transientFailure: false,
        errorMessage: null,
      };
    } catch (error) {
      return handleCoordinatorError(db, baseMeta, error, appliedCount, pulledCount, blockedCount);
    }
  }).finally(() => {
    if (inFlightByAccount.get(accountKey) === task) {
      inFlightByAccount.delete(accountKey);
    }
  });

  inFlightByAccount.set(accountKey, task);
  return task;
}

async function handleCoordinatorError(
  db: OfflineDatabase,
  baseMeta: OfflineAccountMeta,
  error: unknown,
  appliedCount: number,
  pulledCount: number,
  blockedCount: number,
): Promise<SyncCoordinatorResult> {
  if (error instanceof OfflineQuotaExceededError) {
    await db.saveMeta({ ...baseMeta, quotaWarning: true }).catch(() => {});
    return {
      accountKey: baseMeta.accountKey,
      pulledCount,
      appliedCount,
      conflictCount: 0,
      blockedCount,
      resetPerformed: false,
      quotaWarning: true,
      sessionLocked: false,
      transientFailure: false,
      errorMessage: error.message,
    };
  }

  if (isDefinitiveAuthError(error)) {
    await db.saveMeta({ ...baseMeta, sessionLocked: true }).catch(() => {});
    publishSyncBroadcast({
      type: "session-locked",
      accountKey: baseMeta.accountKey,
      timestamp: new Date().toISOString(),
    });
    return {
      accountKey: baseMeta.accountKey,
      pulledCount,
      appliedCount,
      conflictCount: 0,
      blockedCount,
      resetPerformed: false,
      quotaWarning: baseMeta.quotaWarning,
      sessionLocked: true,
      transientFailure: false,
      errorMessage: "Sessão expirada. Entre novamente para sincronizar alterações pendentes.",
    };
  }

  if (isTransientSyncError(error)) {
    const ops = await db.listPendingOperations(baseMeta.accountKey);
    const updatedOps = ops.map((op) => {
      if (op.status !== "syncing") return op;
      const attempts = op.attempts + 1;
      return {
        ...op,
        status: "retry" as const,
        attempts,
        nextRetryAt: nextBackoffIso(attempts),
        lastError: "Sem conexão com o servidor; nova tentativa automática ao reconectar.",
      };
    });
    await db.savePendingOperations(baseMeta.accountKey, updatedOps).catch(() => {});

    return {
      accountKey: baseMeta.accountKey,
      pulledCount,
      appliedCount,
      conflictCount: 0,
      blockedCount,
      resetPerformed: false,
      quotaWarning: baseMeta.quotaWarning,
      sessionLocked: false,
      transientFailure: true,
      errorMessage: "Sem conexão para concluir a sincronização.",
    };
  }

  const ops = await db.listPendingOperations(baseMeta.accountKey);
  const resetSyncingOps = ops.map((op) =>
    op.status === "syncing"
      ? { ...op, status: "pending" as const }
      : op,
  );
  await db.savePendingOperations(baseMeta.accountKey, resetSyncingOps).catch(() => {});

  return {
    accountKey: baseMeta.accountKey,
    pulledCount,
    appliedCount,
    conflictCount: 0,
    blockedCount,
    resetPerformed: false,
    quotaWarning: baseMeta.quotaWarning,
    sessionLocked: false,
    transientFailure: false,
    errorMessage: error instanceof Error ? error.message : "Falha inesperada na sincronização offline.",
  };
}
