import * as SQLite from "expo-sqlite";
import {
  DEFAULT_SYNC_COLLECTIONS,
  type OfflineAccountMeta,
  type OfflineDatabase,
  type PendingOperationRecord,
  type StoredOfflineRecord,
  type SyncCollection,
  type SyncConflictSummary,
} from "./contracts";

const SQLITE_DB_NAME = "lauda_offline_v1.db";
const SCHEMA_VERSION = 1;

type NativeExecutor = Pick<
  SQLite.SQLiteDatabase,
  "execAsync" | "runAsync" | "getFirstAsync" | "getAllAsync"
>;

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

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function requestPersistentBrowserStorage(): Promise<boolean> {
  return true;
}

export function createNativeOfflineDatabase(): OfflineDatabase {
  let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;
  let activeExecutor: NativeExecutor | null = null;
  let mutex: Promise<void> = Promise.resolve();
  let lockDepth = 0;

  async function initDb(): Promise<SQLite.SQLiteDatabase> {
    const db = await SQLite.openDatabaseAsync(SQLITE_DB_NAME);
    await db.execAsync("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    const versionRow = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
    const currentVersion = versionRow?.user_version ?? 0;

    if (currentVersion < SCHEMA_VERSION) {
      await db.withExclusiveTransactionAsync(async (txn) => {
        await txn.execAsync(`
          CREATE TABLE IF NOT EXISTS offline_meta (
            accountKey TEXT PRIMARY KEY NOT NULL,
            environment TEXT NOT NULL,
            tenantId TEXT NOT NULL,
            userId TEXT NOT NULL,
            cursor TEXT,
            lastSyncAt TEXT,
            offlineExpiresAt TEXT,
            scopeConfig TEXT,
            schemaVersion INTEGER NOT NULL,
            storagePersistent INTEGER NOT NULL DEFAULT 1,
            quotaWarning INTEGER NOT NULL DEFAULT 0,
            sessionLocked INTEGER NOT NULL DEFAULT 0
          );

          CREATE TABLE IF NOT EXISTS offline_records (
            accountKey TEXT NOT NULL,
            collection TEXT NOT NULL,
            id TEXT NOT NULL,
            revision TEXT NOT NULL,
            data TEXT NOT NULL,
            updatedAt TEXT NOT NULL,
            pendingLocal INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (accountKey, collection, id)
          );
          CREATE INDEX IF NOT EXISTS idx_offline_records_account_col ON offline_records (accountKey, collection);

          CREATE TABLE IF NOT EXISTS offline_pending_operations (
            accountKey TEXT NOT NULL,
            operationId TEXT NOT NULL,
            createdAt TEXT NOT NULL,
            status TEXT NOT NULL,
            payload TEXT NOT NULL,
            PRIMARY KEY (accountKey, operationId)
          );
          CREATE INDEX IF NOT EXISTS idx_offline_pending_account ON offline_pending_operations (accountKey, createdAt);

          CREATE TABLE IF NOT EXISTS offline_conflicts (
            accountKey TEXT NOT NULL,
            id TEXT NOT NULL,
            status TEXT NOT NULL,
            payload TEXT NOT NULL,
            PRIMARY KEY (accountKey, id)
          );
          CREATE INDEX IF NOT EXISTS idx_offline_conflicts_account ON offline_conflicts (accountKey);

          PRAGMA user_version = 1;
        `);
      });
    }

    return db;
  }

  async function getDb(): Promise<SQLite.SQLiteDatabase> {
    if (!dbPromise) {
      dbPromise = initDb().catch((error) => {
        dbPromise = null;
        throw error;
      });
    }
    return dbPromise;
  }

  async function serializeWrite<T>(fn: (executor: NativeExecutor) => Promise<T>): Promise<T> {
    if (lockDepth > 0 && activeExecutor) {
      return fn(activeExecutor);
    }

    const previous = mutex;
    let release!: () => void;
    mutex = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;

    const db = await getDb();
    let result!: T;
    lockDepth += 1;
    try {
      await db.withExclusiveTransactionAsync(async (txn) => {
        activeExecutor = txn;
        try {
          result = await fn(txn);
        } finally {
          activeExecutor = null;
        }
      });
      return result;
    } finally {
      lockDepth -= 1;
      release();
    }
  }

  async function getExecutor(): Promise<NativeExecutor> {
    if (activeExecutor) return activeExecutor;
    return getDb();
  }

  async function listPendingWithExecutor(executor: NativeExecutor, accountKey: string): Promise<PendingOperationRecord[]> {
    const rows = await executor.getAllAsync<{ payload: string }>(
      "SELECT payload FROM offline_pending_operations WHERE accountKey = ? ORDER BY createdAt ASC",
      accountKey,
    );
    return rows.map((row) => safeJsonParse<PendingOperationRecord>(row.payload, {} as PendingOperationRecord));
  }

  return {
    driver: "native-sqlite",

    async getMeta(accountKey) {
      const executor = await getExecutor();
      const row = await executor.getFirstAsync<{
        accountKey: string;
        environment: string;
        tenantId: string;
        userId: string;
        cursor: string | null;
        lastSyncAt: string | null;
        offlineExpiresAt: string | null;
        scopeConfig: string | null;
        schemaVersion: number;
        storagePersistent: number;
        quotaWarning: number;
        sessionLocked: number;
      }>("SELECT * FROM offline_meta WHERE accountKey = ?", accountKey);

      if (!row) return null;
      return {
        accountKey: row.accountKey,
        environment: row.environment,
        tenantId: row.tenantId,
        userId: row.userId,
        cursor: row.cursor,
        lastSyncAt: row.lastSyncAt,
        offlineExpiresAt: row.offlineExpiresAt,
        scopeConfig: safeJsonParse(row.scopeConfig, null),
        schemaVersion: row.schemaVersion,
        storagePersistent: Boolean(row.storagePersistent),
        quotaWarning: Boolean(row.quotaWarning),
        sessionLocked: Boolean(row.sessionLocked),
      };
    },

    async saveMeta(meta: OfflineAccountMeta) {
      await serializeWrite(async (tx) => {
        await tx.runAsync(
          `INSERT INTO offline_meta (
            accountKey, environment, tenantId, userId, cursor, lastSyncAt, offlineExpiresAt,
            scopeConfig, schemaVersion, storagePersistent, quotaWarning, sessionLocked
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(accountKey) DO UPDATE SET
            environment = excluded.environment,
            tenantId = excluded.tenantId,
            userId = excluded.userId,
            cursor = excluded.cursor,
            lastSyncAt = excluded.lastSyncAt,
            offlineExpiresAt = excluded.offlineExpiresAt,
            scopeConfig = excluded.scopeConfig,
            schemaVersion = excluded.schemaVersion,
            storagePersistent = excluded.storagePersistent,
            quotaWarning = excluded.quotaWarning,
            sessionLocked = excluded.sessionLocked`,
          meta.accountKey,
          meta.environment,
          meta.tenantId,
          meta.userId,
          meta.cursor,
          meta.lastSyncAt,
          meta.offlineExpiresAt,
          meta.scopeConfig ? JSON.stringify(meta.scopeConfig) : null,
          meta.schemaVersion,
          meta.storagePersistent ? 1 : 0,
          meta.quotaWarning ? 1 : 0,
          meta.sessionLocked ? 1 : 0,
        );
      });
    },

    async listRecords(accountKey, collection) {
      const executor = await getExecutor();
      const rows = await executor.getAllAsync<{
        accountKey: string;
        collection: SyncCollection;
        id: string;
        revision: string;
        data: string;
        updatedAt: string;
        pendingLocal: number;
      }>("SELECT * FROM offline_records WHERE accountKey = ? AND collection = ?", accountKey, collection);

      return rows.map((row) => ({
        accountKey: row.accountKey,
        collection: row.collection,
        id: row.id,
        revision: row.revision,
        data: safeJsonParse<Record<string, unknown>>(row.data, {}),
        updatedAt: row.updatedAt,
        pendingLocal: Boolean(row.pendingLocal),
      }));
    },

    async getRecord(accountKey, collection, id) {
      const executor = await getExecutor();
      const row = await executor.getFirstAsync<{
        accountKey: string;
        collection: SyncCollection;
        id: string;
        revision: string;
        data: string;
        updatedAt: string;
        pendingLocal: number;
      }>("SELECT * FROM offline_records WHERE accountKey = ? AND collection = ? AND id = ?", accountKey, collection, id);

      if (!row) return null;
      return {
        accountKey: row.accountKey,
        collection: row.collection,
        id: row.id,
        revision: row.revision,
        data: safeJsonParse<Record<string, unknown>>(row.data, {}),
        updatedAt: row.updatedAt,
        pendingLocal: Boolean(row.pendingLocal),
      };
    },

    async applyEnvelopes(accountKey, envelopes, options) {
      await serializeWrite(async (tx) => {
        const ops = await listPendingWithExecutor(tx, accountKey);
        const protectedKeys = protectedResourceKeys(ops);

        if (options?.clearCollections?.length) {
          for (const collection of options.clearCollections) {
            const existing = await tx.getAllAsync<{ id: string }>(
              "SELECT id FROM offline_records WHERE accountKey = ? AND collection = ?",
              accountKey,
              collection,
            );
            for (const row of existing) {
              if (!protectedKeys.has(`${collection}::${row.id}`)) {
                await tx.runAsync(
                  "DELETE FROM offline_records WHERE accountKey = ? AND collection = ? AND id = ?",
                  accountKey,
                  collection,
                  row.id,
                );
              }
            }
          }
        }

        const now = new Date().toISOString();
        for (const envelope of envelopes) {
          if (protectedKeys.has(`${envelope.collection}::${envelope.id}`)) {
            continue;
          }
          if (envelope.operation === "REMOVE" || !envelope.data) {
            await tx.runAsync(
              "DELETE FROM offline_records WHERE accountKey = ? AND collection = ? AND id = ?",
              accountKey,
              envelope.collection,
              envelope.id,
            );
            continue;
          }
          await tx.runAsync(
            `INSERT INTO offline_records (accountKey, collection, id, revision, data, updatedAt, pendingLocal)
             VALUES (?, ?, ?, ?, ?, ?, 0)
             ON CONFLICT(accountKey, collection, id) DO UPDATE SET
               revision = excluded.revision,
               data = excluded.data,
               updatedAt = excluded.updatedAt,
               pendingLocal = 0`,
            accountKey,
            envelope.collection,
            envelope.id,
            envelope.revision,
            JSON.stringify(envelope.data),
            now,
          );
        }
      });
    },

    async upsertLocalRecord(record: StoredOfflineRecord) {
      await serializeWrite(async (tx) => {
        await tx.runAsync(
          `INSERT INTO offline_records (accountKey, collection, id, revision, data, updatedAt, pendingLocal)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(accountKey, collection, id) DO UPDATE SET
             revision = excluded.revision,
             data = excluded.data,
             updatedAt = excluded.updatedAt,
             pendingLocal = excluded.pendingLocal`,
          record.accountKey,
          record.collection,
          record.id,
          record.revision,
          JSON.stringify(record.data),
          record.updatedAt,
          record.pendingLocal ? 1 : 0,
        );
      });
    },

    async deleteLocalRecord(accountKey, collection, id) {
      await serializeWrite(async (tx) => {
        await tx.runAsync(
          "DELETE FROM offline_records WHERE accountKey = ? AND collection = ? AND id = ?",
          accountKey,
          collection,
          id,
        );
      });
    },

    async listPendingOperations(accountKey) {
      const executor = await getExecutor();
      return listPendingWithExecutor(executor, accountKey);
    },

    async upsertPendingOperation(op) {
      await serializeWrite(async (tx) => {
        await tx.runAsync(
          `INSERT INTO offline_pending_operations (accountKey, operationId, createdAt, status, payload)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(accountKey, operationId) DO UPDATE SET
             createdAt = excluded.createdAt,
             status = excluded.status,
             payload = excluded.payload`,
          op.accountKey,
          op.operationId,
          op.createdAt,
          op.status,
          JSON.stringify(op),
        );
      });
    },

    async savePendingOperations(accountKey, ops) {
      await serializeWrite(async (tx) => {
        await tx.runAsync("DELETE FROM offline_pending_operations WHERE accountKey = ?", accountKey);
        for (const op of ops) {
          await tx.runAsync(
            `INSERT INTO offline_pending_operations (accountKey, operationId, createdAt, status, payload)
             VALUES (?, ?, ?, ?, ?)`,
            accountKey,
            op.operationId,
            op.createdAt,
            op.status,
            JSON.stringify({ ...op, accountKey }),
          );
        }
      });
    },

    async removePendingOperation(accountKey, operationId) {
      await serializeWrite(async (tx) => {
        await tx.runAsync(
          "DELETE FROM offline_pending_operations WHERE accountKey = ? AND operationId = ?",
          accountKey,
          operationId,
        );
      });
    },

    async listConflicts(accountKey) {
      const executor = await getExecutor();
      const rows = await executor.getAllAsync<{ payload: string }>(
        "SELECT payload FROM offline_conflicts WHERE accountKey = ?",
        accountKey,
      );
      return rows.map((row) => safeJsonParse<SyncConflictSummary>(row.payload, {} as SyncConflictSummary));
    },

    async replaceConflicts(accountKey, conflicts) {
      await serializeWrite(async (tx) => {
        await tx.runAsync("DELETE FROM offline_conflicts WHERE accountKey = ?", accountKey);
        for (const conflict of conflicts) {
          await tx.runAsync(
            "INSERT INTO offline_conflicts (accountKey, id, status, payload) VALUES (?, ?, ?, ?)",
            accountKey,
            conflict.id,
            conflict.status,
            JSON.stringify(conflict),
          );
        }
      });
    },

    async getStats(accountKey) {
      const executor = await getExecutor();
      const recordCounts: Partial<Record<SyncCollection, number>> = {};
      for (const collection of DEFAULT_SYNC_COLLECTIONS) {
        recordCounts[collection] = 0;
      }

      const countRows = await executor.getAllAsync<{ collection: SyncCollection; total: number }>(
        "SELECT collection, COUNT(*) as total FROM offline_records WHERE accountKey = ? GROUP BY collection",
        accountKey,
      );
      for (const row of countRows) {
        recordCounts[row.collection] = Number(row.total ?? 0);
      }

      const pendingRow = await executor.getFirstAsync<{ total: number }>(
        "SELECT COUNT(*) as total FROM offline_pending_operations WHERE accountKey = ? AND status != 'invalid'",
        accountKey,
      );
      const conflictRow = await executor.getFirstAsync<{ total: number }>(
        "SELECT COUNT(*) as total FROM offline_conflicts WHERE accountKey = ? AND status = 'OPEN'",
        accountKey,
      );

      return {
        recordCounts,
        pendingCount: Number(pendingRow?.total ?? 0),
        conflictCount: Number(conflictRow?.total ?? 0),
      };
    },

    async clearAccount(accountKey) {
      await serializeWrite(async (tx) => {
        await tx.runAsync("DELETE FROM offline_meta WHERE accountKey = ?", accountKey);
        await tx.runAsync("DELETE FROM offline_records WHERE accountKey = ?", accountKey);
        await tx.runAsync("DELETE FROM offline_pending_operations WHERE accountKey = ?", accountKey);
        await tx.runAsync("DELETE FROM offline_conflicts WHERE accountKey = ?", accountKey);
      });
    },

    async clearAllAccountsExcept(activeAccountKey) {
      await serializeWrite(async (tx) => {
        if (!activeAccountKey) {
          await tx.execAsync(`
            DELETE FROM offline_meta;
            DELETE FROM offline_records;
            DELETE FROM offline_pending_operations;
            DELETE FROM offline_conflicts;
          `);
          return;
        }
        await tx.runAsync("DELETE FROM offline_meta WHERE accountKey != ?", activeAccountKey);
        await tx.runAsync("DELETE FROM offline_records WHERE accountKey != ?", activeAccountKey);
        await tx.runAsync("DELETE FROM offline_pending_operations WHERE accountKey != ?", activeAccountKey);
        await tx.runAsync("DELETE FROM offline_conflicts WHERE accountKey != ?", activeAccountKey);
      });
    },

    async runInTransaction(fn) {
      return serializeWrite(async () => fn());
    },
  };
}

let singletonDb: OfflineDatabase | null = null;

export function getOfflineDatabase(): OfflineDatabase {
  if (!singletonDb) {
    singletonDb = createNativeOfflineDatabase();
  }
  return singletonDb;
}

export function setOfflineDatabaseForTests(db: OfflineDatabase | null): void {
  singletonDb = db;
}

export function resetOfflineDatabaseInstance(): void {
  singletonDb = null;
}
