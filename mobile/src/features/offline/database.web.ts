import {
  DEFAULT_SYNC_COLLECTIONS,
  type OfflineAccountMeta,
  type OfflineDatabase,
  OfflineQuotaExceededError,
  type PendingOperationRecord,
  type StoredOfflineRecord,
  type SyncCollection,
  type SyncConflictSummary,
} from "./contracts";
import { createMemoryOfflineDatabase } from "./database.memory";

const DB_NAME = "lauda_offline_v1";
const DB_VERSION = 1;

const STORE_META = "meta";
const STORE_RECORDS = "records";
const STORE_PENDING = "pending_operations";
const STORE_CONFLICTS = "conflicts";

type StoredPendingRow = PendingOperationRecord & { key: string };
type StoredConflictRow = SyncConflictSummary & { key: string; accountKey: string };
type StoredRecordRow = StoredOfflineRecord & { key: string };

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: string; code?: number; message?: string };
  return (
    candidate.name === "QuotaExceededError" ||
    candidate.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    candidate.code === 22 ||
    candidate.code === 1014 ||
    (typeof candidate.message === "string" && candidate.message.toLowerCase().includes("quota"))
  );
}

function wrapDbError(error: unknown): Error {
  if (error instanceof OfflineQuotaExceededError) return error;
  if (isQuotaError(error)) return new OfflineQuotaExceededError();
  return error instanceof Error ? error : new Error("Falha ao acessar armazenamento local offline.");
}

function recordStorageKey(accountKey: string, collection: SyncCollection, id: string): string {
  return `${accountKey}::${collection}::${id}`;
}

function pendingStorageKey(accountKey: string, operationId: string): string {
  return `${accountKey}::${operationId}`;
}

function conflictStorageKey(accountKey: string, conflictId: string): string {
  return `${accountKey}::${conflictId}`;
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

function openIndexedDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "accountKey" });
      }
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        const records = db.createObjectStore(STORE_RECORDS, { keyPath: "key" });
        records.createIndex("by_account", "accountKey", { unique: false });
        records.createIndex("by_account_collection", ["accountKey", "collection"], { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_PENDING)) {
        const pending = db.createObjectStore(STORE_PENDING, { keyPath: "key" });
        pending.createIndex("by_account", "accountKey", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CONFLICTS)) {
        const conflicts = db.createObjectStore(STORE_CONFLICTS, { keyPath: "key" });
        conflicts.createIndex("by_account", "accountKey", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(wrapDbError(request.error));
    request.onblocked = () => reject(new Error("Banco offline aguardando fechamento de outra aba."));
  });
}

function idbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(wrapDbError(request.error));
  });
}

function awaitTx(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(wrapDbError(tx.error));
    tx.onerror = () => reject(wrapDbError(tx.error));
  });
}

export async function requestPersistentBrowserStorage(): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.persist === "function") {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore storage persistence errors on restricted browsers.
  }
  return false;
}

export function isIndexedDbAvailable(): boolean {
  return typeof window !== "undefined" && typeof window.indexedDB !== "undefined";
}

export function createWebOfflineDatabase(): OfflineDatabase {
  let dbPromise: Promise<IDBDatabase> | null = null;
  let operationTail: Promise<void> = Promise.resolve();

  async function getDb(): Promise<IDBDatabase> {
    if (!dbPromise) {
      dbPromise = openIndexedDb().catch((error) => {
        dbPromise = null;
        throw error;
      });
    }
    return dbPromise;
  }

  function enqueueOperation<T>(task: () => Promise<T>): Promise<T> {
    const next = operationTail.then(task, task);
    operationTail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function clearIndexKeys(store: IDBObjectStore, indexName: string, query: IDBValidKey | IDBKeyRange): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = store.index(indexName).getAllKeys(query);
      req.onsuccess = () => {
        for (const key of req.result) {
          store.delete(key);
        }
        resolve();
      };
      req.onerror = () => reject(wrapDbError(req.error));
    });
  }

  function createOperations(inTransaction: boolean, assertActive: () => void): OfflineDatabase {
    function withWriteScope<T>(task: () => Promise<T>): Promise<T> {
      if (inTransaction) {
        assertActive();
        return task();
      }
      return enqueueOperation(task);
    }

    function withReadScope<T>(task: () => Promise<T>): Promise<T> {
      if (inTransaction) {
        assertActive();
        return task();
      }
      return task();
    }

    const dbHandle: OfflineDatabase = {
      driver: "indexeddb",

      async getMeta(accountKey) {
        return withReadScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_META, "readonly");
          const result = await idbRequest(tx.objectStore(STORE_META).get(accountKey));
          return (result as OfflineAccountMeta | undefined) ?? null;
        });
      },

      async saveMeta(meta) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_META, "readwrite");
          tx.objectStore(STORE_META).put(meta);
          await awaitTx(tx);
        });
      },

      async listRecords(accountKey, collection) {
        return withReadScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_RECORDS, "readonly");
          const store = tx.objectStore(STORE_RECORDS);
          const rows = await idbRequest(
            store.index("by_account_collection").getAll(IDBKeyRange.only([accountKey, collection])),
          );
          return (rows as StoredRecordRow[]).map(({ key: _key, ...rest }) => rest);
        });
      },

      async getRecord(accountKey, collection, id) {
        return withReadScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_RECORDS, "readonly");
          const row = await idbRequest(
            tx.objectStore(STORE_RECORDS).get(recordStorageKey(accountKey, collection, id)),
          );
          if (!row) return null;
          const { key: _key, ...rest } = row as StoredRecordRow;
          return rest;
        });
      },

      async applyEnvelopes(accountKey, envelopes, options) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction([STORE_RECORDS, STORE_PENDING], "readwrite");
          const recordStore = tx.objectStore(STORE_RECORDS);
          const pendingStore = tx.objectStore(STORE_PENDING);

          const pendingRows = (await idbRequest(
            pendingStore.index("by_account").getAll(IDBKeyRange.only(accountKey)),
          )) as StoredPendingRow[];
          const protectedKeys = protectedResourceKeys(pendingRows);

          if (options?.clearCollections?.length) {
            for (const collection of options.clearCollections) {
              const existingRows = (await idbRequest(
                recordStore.index("by_account_collection").getAll(IDBKeyRange.only([accountKey, collection])),
              )) as StoredRecordRow[];
              for (const row of existingRows) {
                if (!protectedKeys.has(`${row.collection}::${row.id}`)) {
                  recordStore.delete(row.key);
                }
              }
            }
          }

          const now = new Date().toISOString();
          for (const envelope of envelopes) {
            if (protectedKeys.has(`${envelope.collection}::${envelope.id}`)) {
              continue;
            }
            const key = recordStorageKey(accountKey, envelope.collection, envelope.id);
            if (envelope.operation === "REMOVE" || !envelope.data) {
              recordStore.delete(key);
              continue;
            }
            const nextRow: StoredRecordRow = {
              key,
              accountKey,
              collection: envelope.collection,
              id: envelope.id,
              revision: envelope.revision,
              data: envelope.data,
              updatedAt: now,
              pendingLocal: false,
            };
            recordStore.put(nextRow);
          }

          await awaitTx(tx);
        });
      },

      async upsertLocalRecord(record) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_RECORDS, "readwrite");
          const row: StoredRecordRow = {
            ...record,
            key: recordStorageKey(record.accountKey, record.collection, record.id),
          };
          tx.objectStore(STORE_RECORDS).put(row);
          await awaitTx(tx);
        });
      },

      async deleteLocalRecord(accountKey, collection, id) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_RECORDS, "readwrite");
          tx.objectStore(STORE_RECORDS).delete(recordStorageKey(accountKey, collection, id));
          await awaitTx(tx);
        });
      },

      async listPendingOperations(accountKey) {
        return withReadScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_PENDING, "readonly");
          const rows = (await idbRequest(
            tx.objectStore(STORE_PENDING).index("by_account").getAll(IDBKeyRange.only(accountKey)),
          )) as StoredPendingRow[];
          return rows
            .map(({ key: _key, ...rest }) => rest)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        });
      },

      async upsertPendingOperation(op) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_PENDING, "readwrite");
          const row: StoredPendingRow = {
            ...op,
            key: pendingStorageKey(op.accountKey, op.operationId),
          };
          tx.objectStore(STORE_PENDING).put(row);
          await awaitTx(tx);
        });
      },

      async savePendingOperations(accountKey, ops) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_PENDING, "readwrite");
          const store = tx.objectStore(STORE_PENDING);
          await clearIndexKeys(store, "by_account", IDBKeyRange.only(accountKey));
          for (const op of ops) {
            const row: StoredPendingRow = {
              ...op,
              accountKey,
              key: pendingStorageKey(accountKey, op.operationId),
            };
            store.put(row);
          }
          await awaitTx(tx);
        });
      },

      async removePendingOperation(accountKey, operationId) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_PENDING, "readwrite");
          tx.objectStore(STORE_PENDING).delete(pendingStorageKey(accountKey, operationId));
          await awaitTx(tx);
        });
      },

      async listConflicts(accountKey) {
        return withReadScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_CONFLICTS, "readonly");
          const rows = (await idbRequest(
            tx.objectStore(STORE_CONFLICTS).index("by_account").getAll(IDBKeyRange.only(accountKey)),
          )) as StoredConflictRow[];
          return rows.map(({ key: _key, accountKey: _accountKey, ...rest }) => rest);
        });
      },

      async replaceConflicts(accountKey, conflicts) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction(STORE_CONFLICTS, "readwrite");
          const store = tx.objectStore(STORE_CONFLICTS);
          await clearIndexKeys(store, "by_account", IDBKeyRange.only(accountKey));
          for (const conflict of conflicts) {
            const row: StoredConflictRow = {
              ...conflict,
              accountKey,
              key: conflictStorageKey(accountKey, conflict.id),
            };
            store.put(row);
          }
          await awaitTx(tx);
        });
      },

      async getStats(accountKey) {
        return withReadScope(async () => {
          const db = await getDb();
          const tx = db.transaction([STORE_RECORDS, STORE_PENDING, STORE_CONFLICTS], "readonly");
          const recordCounts: Partial<Record<SyncCollection, number>> = {};
          for (const collection of DEFAULT_SYNC_COLLECTIONS) {
            recordCounts[collection] = 0;
          }
          const [records, pending, conflicts] = await Promise.all([
            idbRequest(tx.objectStore(STORE_RECORDS).index("by_account").getAll(IDBKeyRange.only(accountKey))),
            idbRequest(tx.objectStore(STORE_PENDING).index("by_account").getAll(IDBKeyRange.only(accountKey))),
            idbRequest(tx.objectStore(STORE_CONFLICTS).index("by_account").getAll(IDBKeyRange.only(accountKey))),
          ]);
          for (const row of records as StoredRecordRow[]) {
            recordCounts[row.collection] = (recordCounts[row.collection] ?? 0) + 1;
          }
          const pendingCount = (pending as StoredPendingRow[]).filter((op) => op.status !== "invalid").length;
          const conflictCount = (conflicts as StoredConflictRow[]).filter((c) => c.status === "OPEN").length;
          return { recordCounts, pendingCount, conflictCount };
        });
      },

      async clearAccount(accountKey) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction([STORE_META, STORE_RECORDS, STORE_PENDING, STORE_CONFLICTS], "readwrite");
          tx.objectStore(STORE_META).delete(accountKey);
          await Promise.all([
            clearIndexKeys(tx.objectStore(STORE_RECORDS), "by_account", IDBKeyRange.only(accountKey)),
            clearIndexKeys(tx.objectStore(STORE_PENDING), "by_account", IDBKeyRange.only(accountKey)),
            clearIndexKeys(tx.objectStore(STORE_CONFLICTS), "by_account", IDBKeyRange.only(accountKey)),
          ]);
          await awaitTx(tx);
        });
      },

      async clearAllAccountsExcept(activeAccountKey) {
        await withWriteScope(async () => {
          const db = await getDb();
          const tx = db.transaction([STORE_META, STORE_RECORDS, STORE_PENDING, STORE_CONFLICTS], "readwrite");
          const purgeStore = async (store: IDBObjectStore, extractAccountKey: (value: unknown) => string) => {
            const all = await idbRequest(store.getAll());
            for (const item of all) {
              if (extractAccountKey(item) !== activeAccountKey) {
                const keyPath = store.keyPath as string;
                store.delete((item as Record<string, IDBValidKey>)[keyPath]);
              }
            }
          };
          await Promise.all([
            purgeStore(tx.objectStore(STORE_META), (v) => (v as OfflineAccountMeta).accountKey),
            purgeStore(tx.objectStore(STORE_RECORDS), (v) => (v as StoredRecordRow).accountKey),
            purgeStore(tx.objectStore(STORE_PENDING), (v) => (v as StoredPendingRow).accountKey),
            purgeStore(tx.objectStore(STORE_CONFLICTS), (v) => (v as StoredConflictRow).accountKey),
          ]);
          await awaitTx(tx);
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
              throw new Error("Transação offline web já foi finalizada.");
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

let singletonDb: OfflineDatabase | null = null;

export function getOfflineDatabase(): OfflineDatabase {
  if (!singletonDb) {
    singletonDb = isIndexedDbAvailable() ? createWebOfflineDatabase() : createMemoryOfflineDatabase();
  }
  return singletonDb;
}

export function setOfflineDatabaseForTests(db: OfflineDatabase | null): void {
  singletonDb = db;
}

export function resetOfflineDatabaseInstance(): void {
  singletonDb = null;
}
