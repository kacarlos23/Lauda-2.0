import {
  DEFAULT_SYNC_COLLECTIONS,
  type OfflineAccountMeta,
  type OfflineDatabase,
  type PendingOperationRecord,
  type StoredOfflineRecord,
  type SyncCollection,
  type SyncConflictSummary,
  type SyncRecordEnvelope,
} from "./contracts";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function recordKey(accountKey: string, collection: SyncCollection, id: string): string {
  return `${accountKey}\u0000${collection}\u0000${id}`;
}

function protectedResourceKeys(ops: PendingOperationRecord[]): Set<string> {
  const keys = new Set<string>();
  for (const op of ops) {
    if (op.status === "invalid") continue;
    keys.add(`${op.resourceType}::${op.resourceId}`);
    for (const touched of op.touchedKeys ?? []) {
      keys.add(touched);
    }
  }
  return keys;
}

export function createMemoryOfflineDatabase(): OfflineDatabase {
  const metaMap = new Map<string, OfflineAccountMeta>();
  const recordMap = new Map<string, StoredOfflineRecord>();
  const pendingMap = new Map<string, PendingOperationRecord[]>();
  const conflictMap = new Map<string, SyncConflictSummary[]>();
  let operationTail: Promise<void> = Promise.resolve();

  function enqueueOperation<T>(task: () => Promise<T>): Promise<T> {
    const next = operationTail.then(task, task);
    operationTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function createOperations(inTransaction: boolean, assertActive: () => void): OfflineDatabase {
    function withScope<T>(task: () => Promise<T>): Promise<T> {
      if (inTransaction) {
        assertActive();
        return task();
      }
      return enqueueOperation(task);
    }

    const dbHandle: OfflineDatabase = {
      driver: "memory",

      async getMeta(accountKey) {
        return withScope(async () => {
          const entry = metaMap.get(accountKey);
          return entry ? clone(entry) : null;
        });
      },

      async saveMeta(meta) {
        await withScope(async () => {
          metaMap.set(meta.accountKey, clone(meta));
        });
      },

      async listRecords(accountKey, collection) {
        return withScope(async () => {
          const results: StoredOfflineRecord[] = [];
          for (const item of recordMap.values()) {
            if (item.accountKey === accountKey && item.collection === collection) {
              results.push(clone(item));
            }
          }
          return results;
        });
      },

      async getRecord(accountKey, collection, id) {
        return withScope(async () => {
          const item = recordMap.get(recordKey(accountKey, collection, id));
          return item ? clone(item) : null;
        });
      },

      async applyEnvelopes(accountKey, envelopes, options) {
        await withScope(async () => {
          const ops = pendingMap.get(accountKey) ?? [];
          const protectedKeys = protectedResourceKeys(ops);

          if (options?.clearCollections?.length) {
            const toClear = new Set<SyncCollection>(options.clearCollections);
            for (const [key, entry] of Array.from(recordMap.entries())) {
              if (
                entry.accountKey === accountKey &&
                toClear.has(entry.collection) &&
                !protectedKeys.has(`${entry.collection}::${entry.id}`)
              ) {
                recordMap.delete(key);
              }
            }
          }

          const now = new Date().toISOString();
          for (const envelope of envelopes) {
            if (protectedKeys.has(`${envelope.collection}::${envelope.id}`)) {
              continue;
            }
            const key = recordKey(accountKey, envelope.collection, envelope.id);
            if (envelope.operation === "REMOVE" || !envelope.data) {
              recordMap.delete(key);
              continue;
            }
            recordMap.set(key, {
              accountKey,
              collection: envelope.collection,
              id: envelope.id,
              revision: envelope.revision,
              data: clone(envelope.data),
              updatedAt: now,
              pendingLocal: false,
            });
          }
        });
      },

      async upsertLocalRecord(record) {
        await withScope(async () => {
          recordMap.set(recordKey(record.accountKey, record.collection, record.id), clone(record));
        });
      },

      async deleteLocalRecord(accountKey, collection, id) {
        await withScope(async () => {
          recordMap.delete(recordKey(accountKey, collection, id));
        });
      },

      async listPendingOperations(accountKey) {
        return withScope(async () => {
          const list = pendingMap.get(accountKey) ?? [];
          return clone(list).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        });
      },

      async upsertPendingOperation(op) {
        await withScope(async () => {
          const list = pendingMap.get(op.accountKey) ?? [];
          const index = list.findIndex((item) => item.operationId === op.operationId);
          if (index >= 0) {
            list[index] = clone(op);
          } else {
            list.push(clone(op));
          }
          pendingMap.set(op.accountKey, list);
        });
      },

      async savePendingOperations(accountKey, ops) {
        await withScope(async () => {
          pendingMap.set(accountKey, clone(ops));
        });
      },

      async removePendingOperation(accountKey, operationId) {
        await withScope(async () => {
          const list = (pendingMap.get(accountKey) ?? []).filter((item) => item.operationId !== operationId);
          pendingMap.set(accountKey, list);
        });
      },

      async listConflicts(accountKey) {
        return withScope(async () => clone(conflictMap.get(accountKey) ?? []));
      },

      async replaceConflicts(accountKey, conflicts) {
        await withScope(async () => {
          conflictMap.set(accountKey, clone(conflicts));
        });
      },

      async getStats(accountKey) {
        return withScope(async () => {
          const recordCounts: Partial<Record<SyncCollection, number>> = {};
          for (const collection of DEFAULT_SYNC_COLLECTIONS) {
            recordCounts[collection] = 0;
          }
          for (const entry of recordMap.values()) {
            if (entry.accountKey === accountKey) {
              recordCounts[entry.collection] = (recordCounts[entry.collection] ?? 0) + 1;
            }
          }
          const pendingCount = (pendingMap.get(accountKey) ?? []).filter((op) => op.status !== "invalid").length;
          const conflictCount = (conflictMap.get(accountKey) ?? []).filter((c) => c.status === "OPEN").length;
          return { recordCounts, pendingCount, conflictCount };
        });
      },

      async clearAccount(accountKey) {
        await withScope(async () => {
          metaMap.delete(accountKey);
          pendingMap.delete(accountKey);
          conflictMap.delete(accountKey);
          for (const [key, entry] of Array.from(recordMap.entries())) {
            if (entry.accountKey === accountKey) {
              recordMap.delete(key);
            }
          }
        });
      },

      async clearAllAccountsExcept(activeAccountKey) {
        await withScope(async () => {
          for (const key of Array.from(metaMap.keys())) {
            if (key !== activeAccountKey) metaMap.delete(key);
          }
          for (const key of Array.from(pendingMap.keys())) {
            if (key !== activeAccountKey) pendingMap.delete(key);
          }
          for (const key of Array.from(conflictMap.keys())) {
            if (key !== activeAccountKey) conflictMap.delete(key);
          }
          for (const [key, entry] of Array.from(recordMap.entries())) {
            if (entry.accountKey !== activeAccountKey) {
              recordMap.delete(key);
            }
          }
        });
      },

      async runInTransaction<T>(fn: (tx: OfflineDatabase) => Promise<T>): Promise<T> {
        if (inTransaction) {
          assertActive();
          return fn(dbHandle);
        }
        return enqueueOperation(async () => {
          let active = true;
          const txDb = createOperations(true, () => {
            if (!active) {
              throw new Error("Transação offline em memória já foi finalizada.");
            }
          });
          try {
            return await fn(txDb);
          } finally {
            active = false;
          }
        });
      },
    };

    return dbHandle;
  }

  return createOperations(false, () => {});
}
