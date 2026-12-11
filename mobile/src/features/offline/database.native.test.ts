import type { OfflineAccountMeta, SyncCollection } from "./contracts";

jest.mock("expo-sqlite", () => ({
  openDatabaseAsync: jest.fn(),
}));

import * as SQLite from "expo-sqlite";
import { createNativeOfflineDatabase } from "./database.native";
import {
  enqueueOfflineArtistCreate,
  enqueueOfflineScheduleCreate,
  enqueueOfflineSongCreate,
  enqueueOfflineWorshipOrderSave,
} from "./offlineMutations";

type MockState = {
  userVersion: number;
  inTransaction: boolean;
  meta: Map<string, Record<string, unknown>>;
  records: Map<string, Record<string, unknown>>;
  pending: Map<string, Record<string, unknown>>;
  conflicts: Map<string, Record<string, unknown>>;
};

function createAsyncSqliteMock() {
  const state: MockState = {
    userVersion: 0,
    inTransaction: false,
    meta: new Map(),
    records: new Map(),
    pending: new Map(),
    conflicts: new Map(),
  };

  let inFlight = 0;
  let maxInFlight = 0;
  let exclusiveTxCalls = 0;
  let closeCalls = 0;
  const eventLog: string[] = [];

  async function enterNativeCall<T>(label: string, fn: () => T): Promise<T> {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    eventLog.push(label);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return fn();
    } finally {
      inFlight -= 1;
    }
  }

  function cloneRow<T extends Record<string, unknown>>(row: T): T {
    return { ...row };
  }

  function snapshotState() {
    return {
      userVersion: state.userVersion,
      meta: new Map(Array.from(state.meta.entries()).map(([k, v]) => [k, cloneRow(v)])),
      records: new Map(Array.from(state.records.entries()).map(([k, v]) => [k, cloneRow(v)])),
      pending: new Map(Array.from(state.pending.entries()).map(([k, v]) => [k, cloneRow(v)])),
      conflicts: new Map(Array.from(state.conflicts.entries()).map(([k, v]) => [k, cloneRow(v)])),
    };
  }

  let rollbackSnapshot: ReturnType<typeof snapshotState> | null = null;

  function restoreSnapshot() {
    if (!rollbackSnapshot) return;
    state.userVersion = rollbackSnapshot.userVersion;
    state.meta = rollbackSnapshot.meta;
    state.records = rollbackSnapshot.records;
    state.pending = rollbackSnapshot.pending;
    state.conflicts = rollbackSnapshot.conflicts;
    rollbackSnapshot = null;
  }

  function flatParams(params: unknown[]): unknown[] {
    if (params.length === 1 && Array.isArray(params[0])) {
      return params[0];
    }
    return params;
  }

  function recordKey(accountKey: unknown, collection: unknown, id: unknown): string {
    return `${String(accountKey)}::${String(collection)}::${String(id)}`;
  }

  function opKey(accountKey: unknown, operationId: unknown): string {
    return `${String(accountKey)}::${String(operationId)}`;
  }

  function conflictKey(accountKey: unknown, id: unknown): string {
    return `${String(accountKey)}::${String(id)}`;
  }

  function executeRun(source: string, args: unknown[]) {
    const sql = source.replace(/\s+/g, " ").trim();
    if (sql.startsWith("INSERT INTO offline_meta")) {
      const [
        accountKey,
        environment,
        tenantId,
        userId,
        cursor,
        lastSyncAt,
        offlineExpiresAt,
        scopeConfig,
        schemaVersion,
        storagePersistent,
        quotaWarning,
        sessionLocked,
      ] = args;
      state.meta.set(String(accountKey), {
        accountKey,
        environment,
        tenantId,
        userId,
        cursor,
        lastSyncAt,
        offlineExpiresAt,
        scopeConfig,
        schemaVersion,
        storagePersistent,
        quotaWarning,
        sessionLocked,
      });
      return { changes: 1, lastInsertRowId: 1 };
    }

    if (sql.startsWith("INSERT INTO offline_records")) {
      const [accountKey, collection, id, revision, data, updatedAt, pendingLocal] = args;
      state.records.set(recordKey(accountKey, collection, id), {
        accountKey,
        collection,
        id,
        revision,
        data,
        updatedAt,
        pendingLocal: pendingLocal ?? 0,
      });
      return { changes: 1, lastInsertRowId: 1 };
    }

    if (sql.startsWith("DELETE FROM offline_records WHERE accountKey = ? AND collection = ? AND id = ?")) {
      const [accountKey, collection, id] = args;
      state.records.delete(recordKey(accountKey, collection, id));
      return { changes: 1, lastInsertRowId: 0 };
    }

    if (sql.startsWith("INSERT INTO offline_pending_operations")) {
      const [accountKey, operationId, createdAt, status, payload] = args;
      state.pending.set(opKey(accountKey, operationId), {
        accountKey,
        operationId,
        createdAt,
        status,
        payload,
      });
      return { changes: 1, lastInsertRowId: 1 };
    }

    if (sql.startsWith("DELETE FROM offline_pending_operations WHERE accountKey = ? AND operationId = ?")) {
      state.pending.delete(opKey(args[0], args[1]));
      return { changes: 1, lastInsertRowId: 0 };
    }

    if (sql.startsWith("DELETE FROM offline_pending_operations WHERE accountKey = ?")) {
      for (const [k, v] of Array.from(state.pending.entries())) {
        if (v.accountKey === args[0]) state.pending.delete(k);
      }
      return { changes: 1, lastInsertRowId: 0 };
    }

    if (sql.startsWith("INSERT INTO offline_conflicts")) {
      const [accountKey, id, status, payload] = args;
      state.conflicts.set(conflictKey(accountKey, id), { accountKey, id, status, payload });
      return { changes: 1, lastInsertRowId: 1 };
    }

    if (sql.startsWith("DELETE FROM offline_conflicts WHERE accountKey = ?")) {
      for (const [k, v] of Array.from(state.conflicts.entries())) {
        if (v.accountKey === args[0]) state.conflicts.delete(k);
      }
      return { changes: 1, lastInsertRowId: 0 };
    }

    if (sql === "DELETE FROM offline_meta WHERE accountKey = ?") {
      state.meta.delete(String(args[0]));
      return { changes: 1, lastInsertRowId: 0 };
    }

    if (sql === "DELETE FROM offline_records WHERE accountKey = ?") {
      for (const [k, v] of Array.from(state.records.entries())) {
        if (v.accountKey === args[0]) state.records.delete(k);
      }
      return { changes: 1, lastInsertRowId: 0 };
    }

    if (sql === "DELETE FROM offline_meta") {
      state.meta.clear();
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql === "DELETE FROM offline_records") {
      state.records.clear();
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql === "DELETE FROM offline_pending_operations") {
      state.pending.clear();
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql === "DELETE FROM offline_conflicts") {
      state.conflicts.clear();
      return { changes: 1, lastInsertRowId: 0 };
    }

    if (sql === "DELETE FROM offline_meta WHERE accountKey != ?") {
      for (const k of Array.from(state.meta.keys())) {
        if (k !== args[0]) state.meta.delete(k);
      }
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql === "DELETE FROM offline_records WHERE accountKey != ?") {
      for (const [k, v] of Array.from(state.records.entries())) {
        if (v.accountKey !== args[0]) state.records.delete(k);
      }
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql === "DELETE FROM offline_pending_operations WHERE accountKey != ?") {
      for (const [k, v] of Array.from(state.pending.entries())) {
        if (v.accountKey !== args[0]) state.pending.delete(k);
      }
      return { changes: 1, lastInsertRowId: 0 };
    }
    if (sql === "DELETE FROM offline_conflicts WHERE accountKey != ?") {
      for (const [k, v] of Array.from(state.conflicts.entries())) {
        if (v.accountKey !== args[0]) state.conflicts.delete(k);
      }
      return { changes: 1, lastInsertRowId: 0 };
    }

    throw new Error(`Unsupported mock runAsync SQL: ${sql}`);
  }

  function executeAll(source: string, args: unknown[]): Record<string, unknown>[] {
    const sql = source.replace(/\s+/g, " ").trim();

    if (sql.startsWith("SELECT payload FROM offline_pending_operations WHERE accountKey = ?")) {
      return Array.from(state.pending.values())
        .filter((row) => row.accountKey === args[0])
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
        .map((row) => ({ payload: row.payload }));
    }

    if (sql === "SELECT * FROM offline_records WHERE accountKey = ? AND collection = ?") {
      return Array.from(state.records.values())
        .filter((row) => row.accountKey === args[0] && row.collection === args[1])
        .map(cloneRow);
    }

    if (sql === "SELECT id FROM offline_records WHERE accountKey = ? AND collection = ?") {
      return Array.from(state.records.values())
        .filter((row) => row.accountKey === args[0] && row.collection === args[1])
        .map((row) => ({ id: row.id }));
    }

    if (sql === "SELECT payload FROM offline_conflicts WHERE accountKey = ?") {
      return Array.from(state.conflicts.values())
        .filter((row) => row.accountKey === args[0])
        .map((row) => ({ payload: row.payload }));
    }

    if (sql.startsWith("SELECT collection, COUNT(*) as total FROM offline_records")) {
      const counts = new Map<string, number>();
      for (const row of state.records.values()) {
        if (row.accountKey !== args[0]) continue;
        const col = String(row.collection);
        counts.set(col, (counts.get(col) ?? 0) + 1);
      }
      return Array.from(counts.entries()).map(([collection, total]) => ({ collection, total }));
    }

    throw new Error(`Unsupported mock getAllAsync SQL: ${sql}`);
  }

  function executeFirst(source: string, args: unknown[]): Record<string, unknown> | null {
    const sql = source.replace(/\s+/g, " ").trim();

    if (sql === "PRAGMA user_version") {
      return { user_version: state.userVersion };
    }

    if (sql === "SELECT * FROM offline_meta WHERE accountKey = ?") {
      const row = state.meta.get(String(args[0]));
      return row ? cloneRow(row) : null;
    }

    if (sql === "SELECT * FROM offline_records WHERE accountKey = ? AND collection = ? AND id = ?") {
      const row = state.records.get(recordKey(args[0], args[1], args[2]));
      return row ? cloneRow(row) : null;
    }

    if (sql === "SELECT COUNT(*) as total FROM offline_pending_operations WHERE accountKey = ? AND status != 'invalid'") {
      let total = 0;
      for (const row of state.pending.values()) {
        if (row.accountKey === args[0] && row.status !== "invalid") total += 1;
      }
      return { total };
    }

    if (sql === "SELECT COUNT(*) as total FROM offline_conflicts WHERE accountKey = ? AND status = 'OPEN'") {
      let total = 0;
      for (const row of state.conflicts.values()) {
        if (row.accountKey === args[0] && row.status === "OPEN") total += 1;
      }
      return { total };
    }

    throw new Error(`Unsupported mock getFirstAsync SQL: ${sql}`);
  }

  const mockDb = {
    execAsync: jest.fn((source: string) =>
      enterNativeCall(`EXEC:${source.replace(/\s+/g, " ").trim().slice(0, 64)}`, () => {
        const sql = source.replace(/\s+/g, " ").trim();
        if (sql === "BEGIN IMMEDIATE") {
          if (state.inTransaction) throw new Error("Nested BEGIN IMMEDIATE");
          state.inTransaction = true;
          rollbackSnapshot = snapshotState();
          return;
        }
        if (sql === "COMMIT") {
          if (!state.inTransaction) throw new Error("COMMIT outside transaction");
          state.inTransaction = false;
          rollbackSnapshot = null;
          return;
        }
        if (sql === "ROLLBACK") {
          if (!state.inTransaction) throw new Error("ROLLBACK outside transaction");
          state.inTransaction = false;
          restoreSnapshot();
          return;
        }
        if (sql.includes("PRAGMA user_version = 1")) {
          state.userVersion = 1;
        }
      }),
    ),
    runAsync: jest.fn((source: string, ...params: unknown[]) =>
      enterNativeCall(`RUN:${source.replace(/\s+/g, " ").trim().slice(0, 48)}`, () =>
        executeRun(source, flatParams(params)),
      ),
    ),
    getAllAsync: jest.fn((source: string, ...params: unknown[]) =>
      enterNativeCall(`ALL:${source.replace(/\s+/g, " ").trim().slice(0, 48)}`, () =>
        executeAll(source, flatParams(params)),
      ),
    ),
    getFirstAsync: jest.fn((source: string, ...params: unknown[]) =>
      enterNativeCall(`FIRST:${source.replace(/\s+/g, " ").trim().slice(0, 48)}`, () =>
        executeFirst(source, flatParams(params)),
      ),
    ),
    withExclusiveTransactionAsync: jest.fn(async () => {
      exclusiveTxCalls += 1;
      throw new Error("withExclusiveTransactionAsync must not be used");
    }),
    closeAsync: jest.fn(async () => {
      closeCalls += 1;
    }),
  };

  return {
    mockDb,
    state,
    eventLog,
    metrics: () => ({
      maxInFlight,
      exclusiveTxCalls,
      closeCalls,
    }),
  };
}

function makeAccountMeta(accountKey: string): OfflineAccountMeta {
  return {
    accountKey,
    environment: "https://testes.laudaapp.com/api",
    tenantId: "tenant-1",
    userId: "user-1",
    cursor: "1",
    lastSyncAt: "2026-12-10T10:00:00.000Z",
    offlineExpiresAt: "2026-12-17T10:00:00.000Z",
    scopeConfig: {
      collections: ["artist", "song", "schedule"] as SyncCollection[],
      ministryIds: null,
      dateFrom: null,
      dateTo: null,
    },
    schemaVersion: 1,
    storagePersistent: true,
    quotaWarning: false,
    sessionLocked: false,
  };
}

describe("Native SQLite offline database serialization & crash regression", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("inicializa WAL/busy_timeout em conexão persistente sem usar withExclusiveTransactionAsync ou closeAsync", async () => {
    const mock = createAsyncSqliteMock();
    (SQLite.openDatabaseAsync as jest.Mock).mockResolvedValue(mock.mockDb);

    const db = createNativeOfflineDatabase();
    const meta = makeAccountMeta("acc-init");
    await db.saveMeta(meta);
    const loaded = await db.getMeta("acc-init");

    expect(loaded).toEqual(meta);
    expect(SQLite.openDatabaseAsync).toHaveBeenCalledTimes(1);
    expect(mock.metrics().exclusiveTxCalls).toBe(0);
    expect(mock.metrics().closeCalls).toBe(0);
    expect(mock.metrics().maxInFlight).toBe(1);
    expect(mock.eventLog).toContain("EXEC:PRAGMA journal_mode = WAL;");
    expect(mock.eventLog).toContain("EXEC:PRAGMA synchronous = NORMAL;");
    expect(mock.eventLog).toContain("EXEC:PRAGMA busy_timeout = 5000;");
  });

  it("serializa leituras e escritas concorrentes sem intercalação dentro de transações ou sobreposição nativa", async () => {
    const mock = createAsyncSqliteMock();
    (SQLite.openDatabaseAsync as jest.Mock).mockResolvedValue(mock.mockDb);

    const db = createNativeOfflineDatabase();
    const accountKey = "acc-storm";
    await db.saveMeta(makeAccountMeta(accountKey));

    await db.applyEnvelopes(accountKey, [
      {
        collection: "artist",
        id: "artist-1",
        operation: "UPSERT",
        revision: "1",
        data: { id: "artist-1", name: "Artista Base", imageUrl: null },
      },
    ]);

    const txStartIndex = mock.eventLog.length;

    const results = await Promise.all([
      enqueueOfflineSongCreate(
        accountKey,
        {
          title: "Nova Canção Offline",
          artistId: "artist-1",
          originalKey: "G",
          content: "[G]Verso de teste",
        },
        db,
      ),
      db.applyEnvelopes(accountKey, [
        {
          collection: "song",
          id: "song-remote-1",
          operation: "UPSERT",
          revision: "1",
          data: {
            id: "song-remote-1",
            title: "Canção Remota",
            artistId: "artist-1",
            artist: { id: "artist-1", name: "Artista Base", imageUrl: null },
            originalKey: "C",
            content: "[C]Coro",
            tags: [],
          },
        },
      ]),
      Promise.all([
        db.getMeta(accountKey),
        db.listPendingOperations(accountKey),
        db.listConflicts(accountKey),
        db.getStats(accountKey),
      ]),
      db.listRecords(accountKey, "song"),
      db.saveMeta({ ...makeAccountMeta(accountKey), cursor: "2" }),
    ]);

    expect(results[0].song.title).toBe("Nova Canção Offline");
    expect(mock.metrics().maxInFlight).toBe(1);
    expect(mock.metrics().exclusiveTxCalls).toBe(0);
    expect(mock.metrics().closeCalls).toBe(0);

    // Every transaction block in the log must be strictly balanced (never nested BEGIN IMMEDIATE)
    let depth = 0;
    for (const entry of mock.eventLog.slice(txStartIndex)) {
      if (entry === "EXEC:BEGIN IMMEDIATE") {
        expect(depth).toBe(0);
        depth += 1;
      } else if (entry === "EXEC:COMMIT" || entry === "EXEC:ROLLBACK") {
        expect(depth).toBe(1);
        depth -= 1;
      }
    }
    expect(depth).toBe(0);

    const statsAfter = await db.getStats(accountKey);
    expect(statsAfter.pendingCount).toBe(1);
    expect(statsAfter.recordCounts.song).toBe(2);
    expect((await db.getMeta(accountKey))?.cursor).toBe("2");
  });

  it("executa todas as mutações compostas com tx escopado sem deadlock no driver SQLite nativo", async () => {
    const mock = createAsyncSqliteMock();
    (SQLite.openDatabaseAsync as jest.Mock).mockResolvedValue(mock.mockDb);

    const db = createNativeOfflineDatabase();
    const accountKey = "acc-mutations";
    await db.saveMeta(makeAccountMeta(accountKey));

    await db.applyEnvelopes(accountKey, [
      {
        collection: "ministry",
        id: "min-1",
        operation: "UPSERT",
        revision: "1",
        data: { id: "min-1", name: "Louvor" },
      },
      {
        collection: "member",
        id: "user-1",
        operation: "UPSERT",
        revision: "1",
        data: { id: "user-1", name: "Carlos" },
      },
    ]);

    const { artist } = await enqueueOfflineArtistCreate(accountKey, { name: "Banda Local" }, db);
    const { song } = await enqueueOfflineSongCreate(
      accountKey,
      {
        title: "Hino Novo",
        artistId: artist.id,
        originalKey: "D",
        content: "[D]Santo",
      },
      db,
    );
    const { schedule } = await enqueueOfflineScheduleCreate(
      accountKey,
      "tenant-1",
      {
        title: "Culto Domingo",
        date: "2026-12-13T19:00:00.000Z",
        ministryId: "min-1",
        songIds: [song.id],
        assignments: [{ userId: "user-1", role: "Vocal" }],
      },
      db,
    );
    const { worshipOrder } = await enqueueOfflineWorshipOrderSave(
      accountKey,
      "2026-12-13",
      {
        morning: null,
        evening: {
          scheduleId: schedule.id,
          readings: [],
          songs: [{ songId: song.id, moment: "Louvor" }],
        },
      },
      db,
    );

    expect(worshipOrder.evening?.songs).toHaveLength(1);
    const pendingOps = await db.listPendingOperations(accountKey);
    expect(pendingOps).toHaveLength(4);
    expect(mock.metrics().maxInFlight).toBe(1);
  });

  it("faz ROLLBACK quando a transação falha, libera o lock e rejeita uso tardio de tx após término", async () => {
    const mock = createAsyncSqliteMock();
    (SQLite.openDatabaseAsync as jest.Mock).mockResolvedValue(mock.mockDb);

    const db = createNativeOfflineDatabase();
    const accountKey = "acc-rollback";
    await db.saveMeta(makeAccountMeta(accountKey));

    let escapedTx!: Parameters<Parameters<typeof db.runInTransaction>[0]>[0];

    await expect(
      db.runInTransaction(async (tx) => {
        escapedTx = tx;
        await tx.upsertLocalRecord({
          accountKey,
          collection: "song",
          id: "temp-song",
          revision: "1",
          data: { id: "temp-song", title: "Deve Reverter" },
          updatedAt: new Date().toISOString(),
          pendingLocal: true,
        });
        throw new Error("Falha simulada na transação");
      }),
    ).rejects.toThrow("Falha simulada na transação");

    expect(mock.eventLog).toContain("EXEC:ROLLBACK");
    expect(await db.getRecord(accountKey, "song", "temp-song")).toBeNull();
    await expect(escapedTx.listRecords(accountKey, "song")).rejects.toThrow("finalizada");

    // Lock must be free for subsequent writes/reads
    await db.saveMeta({ ...makeAccountMeta(accountKey), cursor: "99" });
    expect((await db.getMeta(accountKey))?.cursor).toBe("99");
  });
});
