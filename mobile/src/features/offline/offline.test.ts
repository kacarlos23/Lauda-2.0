jest.mock("react-native", () => ({
  Platform: { OS: "web" },
  AppState: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
}));

jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "cache/",
  getInfoAsync: jest.fn().mockResolvedValue({ exists: false }),
  readAsStringAsync: jest.fn(),
  writeAsStringAsync: jest.fn(),
  deleteAsync: jest.fn().mockResolvedValue(undefined),
  readDirectoryAsync: jest.fn().mockResolvedValue([]),
}));

jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), navigate: jest.fn() },
}));

jest.mock("../../services/api", () => ({
  api: {
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from "axios";
import { isDefinitiveAuthError, isNetworkError, isTransientSyncError } from "./connectivity";
import { toAccountKey, type OfflineScopeKey } from "./contracts";
import { resetOfflineDatabaseInstance, setOfflineDatabaseForTests } from "./database";
import { createMemoryOfflineDatabase } from "./database.memory";
import {
  getOfflineSong,
  queryOfflineMySchedules,
  queryOfflineSchedules,
  queryOfflineSongs,
} from "./localQueries";
import {
  enqueueOfflineArtistCreate,
  enqueueOfflineScheduleCreate,
  enqueueOfflineSongCreate,
  enqueueOfflineSongUpdate,
} from "./offlineMutations";
import { useOfflineStore } from "./offlineStore";
import { syncApi } from "./syncApi";
import { prepareOfflineScope, syncNow } from "./syncCoordinator";

const scopeA: OfflineScopeKey = {
  environment: "https://api-a.example.com/api",
  tenantId: "tenant-1",
  userId: "user-1",
};

const scopeOtherUser: OfflineScopeKey = {
  environment: "https://api-a.example.com/api",
  tenantId: "tenant-1",
  userId: "user-2",
};

const scopeOtherTenant: OfflineScopeKey = {
  environment: "https://api-a.example.com/api",
  tenantId: "tenant-2",
  userId: "user-1",
};

const scopeOtherEnv: OfflineScopeKey = {
  environment: "https://staging.example.com/api",
  tenantId: "tenant-1",
  userId: "user-1",
};

describe("Offline storage, local queries, queue & sync coordinator", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    resetOfflineDatabaseInstance();
    setOfflineDatabaseForTests(createMemoryOfflineDatabase());
    useOfflineStore.getState().reset();
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: true },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    resetOfflineDatabaseInstance();
  });

  it("isola completamente dados, pendências e conflitos por environment + tenantId + userId", async () => {
    const db = createMemoryOfflineDatabase();
    setOfflineDatabaseForTests(db);
    const keyA = toAccountKey(scopeA);
    const keyUserB = toAccountKey(scopeOtherUser);
    const keyTenantB = toAccountKey(scopeOtherTenant);
    const keyEnvB = toAccountKey(scopeOtherEnv);

    await db.applyEnvelopes(keyA, [
      {
        collection: "artist",
        id: "artist-a1",
        operation: "UPSERT",
        revision: "1",
        data: { id: "artist-a1", name: "Artista Exclusivo A", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
      },
      {
        collection: "song",
        id: "song-a1",
        operation: "UPSERT",
        revision: "1",
        data: {
          id: "song-a1",
          title: "Música Secreta A",
          artistId: "artist-a1",
          artist: { id: "artist-a1", name: "Artista Exclusivo A", imageUrl: null },
          originalKey: "G",
          content: "[G]Conteúdo A",
          tags: ["Adoração"],
          ministryIds: ["min-1"],
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      },
    ]);
    await enqueueOfflineArtistCreate(keyA, { name: "Artista Offline Pendente" }, db);

    expect((await queryOfflineSongs(db, keyA)).items).toHaveLength(1);
    expect((await queryOfflineSongs(db, keyUserB)).items).toHaveLength(0);
    expect((await queryOfflineSongs(db, keyTenantB)).items).toHaveLength(0);
    expect((await queryOfflineSongs(db, keyEnvB)).items).toHaveLength(0);

    expect((await db.getStats(keyA)).pendingCount).toBe(1);
    expect((await db.getStats(keyUserB)).pendingCount).toBe(0);
    expect((await db.getStats(keyTenantB)).pendingCount).toBe(0);
    expect((await db.getStats(keyEnvB)).pendingCount).toBe(0);

    await useOfflineStore.getState().initializeForAccount(scopeA);
    await useOfflineStore.getState().clearAccountData(scopeA);
    expect((await queryOfflineSongs(db, keyA)).items).toHaveLength(0);
    expect((await db.getStats(keyA)).pendingCount).toBe(0);
  });

  it("busca músicas offline com #tema, acentuação dobrada, ministério e escalas por período", async () => {
    const db = createMemoryOfflineDatabase();
    const key = toAccountKey(scopeA);

    await db.applyEnvelopes(key, [
      {
        collection: "artist",
        id: "art-1",
        operation: "UPSERT",
        revision: "1",
        data: { id: "art-1", name: "Aline Barros" },
      },
      {
        collection: "songTag",
        id: "tag-1",
        operation: "UPSERT",
        revision: "1",
        data: { id: "tag-1", name: "Comunhão/Santa Ceia" },
      },
      {
        collection: "song",
        id: "song-1",
        operation: "UPSERT",
        revision: "1",
        data: {
          id: "song-1",
          title: "Adoração Profunda",
          artistId: "art-1",
          artist: { id: "art-1", name: "Aline Barros", imageUrl: null },
          originalKey: "D",
          content: "[D]Santo é o Senhor",
          tags: ["Comunhão/Santa Ceia"],
          ministryIds: ["min-1"],
        },
      },
      {
        collection: "song",
        id: "song-2",
        operation: "UPSERT",
        revision: "1",
        data: {
          id: "song-2",
          title: "Cântico Sem Tema",
          artistId: "art-1",
          artist: { id: "art-1", name: "Aline Barros", imageUrl: null },
          originalKey: "C",
          content: "[C]Coro",
          tags: [],
          ministryIds: ["min-2"],
        },
      },
      {
        collection: "schedule",
        id: "sched-1",
        operation: "UPSERT",
        revision: "1",
        data: {
          id: "sched-1",
          title: "Culto Manhã",
          date: "2026-12-06T10:00:00.000Z",
          ministryId: "min-1",
          tenantId: "tenant-1",
          assignments: [
            { id: "asg-1", scheduleId: "sched-1", userId: "user-1", role: "Teclado", status: "PENDING", syncRevision: "1" },
          ],
          songs: [],
        },
      },
    ]);

    const accentRes = await queryOfflineSongs(db, key, { search: "adoracao" });
    expect(accentRes.items.map((s) => s.id)).toEqual(["song-1"]);

    const hashThemeRes = await queryOfflineSongs(db, key, { search: "#comunhao" });
    expect(hashThemeRes.items.map((s) => s.id)).toEqual(["song-1"]);

    const untaggedRes = await queryOfflineSongs(db, key, { untagged: true, includeTagCounts: true });
    expect(untaggedRes.items.map((s) => s.id)).toEqual(["song-2"]);
    expect(untaggedRes.tagCounts?.untaggedCount).toBe(1);

    const byMinistry = await queryOfflineSongs(db, key, { ministryId: "min-1" });
    expect(byMinistry.items.map((s) => s.id)).toEqual(["song-1"]);

    const scheds = await queryOfflineSchedules(db, key, { dateFrom: "2026-12-01", dateTo: "2026-12-10" });
    expect(scheds).toHaveLength(1);

    const myPending = await queryOfflineMySchedules(db, key, "user-1", { status: "PENDING" });
    expect(myPending).toHaveLength(1);
    expect(myPending[0].role).toBe("Teclado");
  });

  it("encadeia dependências offline, faz rebase de baseRevisions após aplicação em ondas e trata conflitos", async () => {
    const db = createMemoryOfflineDatabase();
    setOfflineDatabaseForTests(db);
    const key = toAccountKey(scopeA);

    await db.saveMeta({
      accountKey: key,
      environment: scopeA.environment,
      tenantId: scopeA.tenantId,
      userId: scopeA.userId,
      cursor: "cursor-1",
      lastSyncAt: "2026-11-30T10:00:00.000Z",
      offlineExpiresAt: "2026-12-14T10:00:00.000Z",
      scopeConfig: { collections: ["artist", "song", "schedule"], ministryIds: null, dateFrom: null, dateTo: null },
      schemaVersion: 1,
      storagePersistent: true,
      quotaWarning: false,
      sessionLocked: false,
    });

    // Chained offline writes: create artist -> create song -> update same song -> create schedule referencing song
    const { artist, operation: opArtist } = await enqueueOfflineArtistCreate(key, { name: "Banda Local" }, db);
    const { song, operation: opSong } = await enqueueOfflineSongCreate(
      key,
      {
        title: "Cântico Novo",
        artistId: artist.id,
        originalKey: "G",
        content: "[G]Verso 1",
      },
      db,
    );
    expect(opSong.dependsOn).toContain(opArtist.operationId);

    const { operation: opSongEdit } = await enqueueOfflineSongUpdate(
      key,
      song.id,
      { content: "[G]Verso 1\n[D]Verso 2 editado offline" },
      null,
      db,
    );
    expect(opSongEdit.dependsOn).toContain(opSong.operationId);

    const { operation: opSched } = await enqueueOfflineScheduleCreate(
      key,
      scopeA.tenantId,
      {
        title: "Escala Offline",
        date: "2026-12-20T18:00:00.000Z",
        ministryId: "min-1",
        songIds: [song.id],
        assignments: [],
      },
      db,
    );
    expect(opSched.dependsOn).toContain(opSongEdit.operationId);

    const cachedSong = await getOfflineSong(db, key, song.id);
    expect(cachedSong?.content).toContain("Verso 2 editado offline");

    // Verify applyEnvelopes does NOT clobber protected local pending song
    await db.applyEnvelopes(key, [
      {
        collection: "song",
        id: song.id,
        operation: "UPSERT",
        revision: "9",
        data: { ...cachedSong, content: "Overwrite bloqueado enquanto pendente" },
      },
    ]);
    expect((await getOfflineSong(db, key, song.id))?.content).toContain("Verso 2 editado offline");

    // Sync waves should push opArtist first, then opSong, then rebased opSongEdit, then opSched
    const pushSpy = jest.spyOn(syncApi, "pushOperations").mockImplementation(async (ops) => {
      return ops.map((op) => {
        if (op.operationId === opArtist.operationId) {
          return { status: "applied" as const, operationId: op.operationId, revisions: { [`artist:${artist.id}`]: "1" } };
        }
        if (op.operationId === opSong.operationId) {
          return { status: "applied" as const, operationId: op.operationId, revisions: { [`song:${song.id}`]: "1" } };
        }
        if (op.operationId === opSongEdit.operationId) {
          expect(op.baseRevisions[`song:${song.id}`]).toBe("1");
          return { status: "applied" as const, operationId: op.operationId, revisions: { [`song:${song.id}`]: "2" } };
        }
        return { status: "applied" as const, operationId: op.operationId, revisions: { [`schedule:${op.resourceId}`]: "1" } };
      });
    });

    jest.spyOn(syncApi, "changes").mockResolvedValue({
      resetRequired: false,
      items: [],
      hasMore: false,
      nextCursor: "cursor-2",
      offlineExpiresAt: "2026-12-15T10:00:00.000Z",
    });
    jest.spyOn(syncApi, "listConflicts").mockResolvedValue([]);

    const syncResult = await syncNow(scopeA, {}, db);
    expect(syncResult.appliedCount).toBe(4);
    expect(pushSpy.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(await db.listPendingOperations(key)).toHaveLength(0);
  });

  it("bloqueia operações filhas quando a operação pai gera conflito e re-executa bootstrap em scope_changed", async () => {
    const db = createMemoryOfflineDatabase();
    const key = toAccountKey(scopeA);

    await db.saveMeta({
      accountKey: key,
      environment: scopeA.environment,
      tenantId: scopeA.tenantId,
      userId: scopeA.userId,
      cursor: "cursor-1",
      lastSyncAt: "2026-11-30T10:00:00.000Z",
      offlineExpiresAt: "2026-12-14T10:00:00.000Z",
      scopeConfig: { collections: ["artist", "song"], ministryIds: null, dateFrom: null, dateTo: null },
      schemaVersion: 1,
      storagePersistent: true,
      quotaWarning: false,
      sessionLocked: false,
    });

    const { song, operation: opCreate } = await enqueueOfflineSongCreate(
      key,
      { title: "Conflito", artistId: "art-1", originalKey: "C", content: "[C]A" },
      db,
    );
    const { operation: opChild } = await enqueueOfflineSongUpdate(
      key,
      song.id,
      { title: "Edição Dependente" },
      null,
      db,
    );

    jest.spyOn(syncApi, "pushOperations").mockResolvedValueOnce([
      { status: "conflict", operationId: opCreate.operationId, conflictId: "conf-1" },
    ]);
    jest.spyOn(syncApi, "changes").mockResolvedValueOnce({
      resetRequired: true,
      reason: "scope_changed",
      approvedScope: { collections: ["artist", "song"], ministryIds: null, dateFrom: null, dateTo: null },
      items: [],
      hasMore: false,
      nextCursor: null,
      offlineExpiresAt: "2026-12-15T10:00:00.000Z",
    });
    jest.spyOn(syncApi, "bootstrap").mockResolvedValueOnce({
      resetRequired: false,
      approvedScope: { collections: ["artist", "song"], ministryIds: null, dateFrom: null, dateTo: null },
      items: [],
      hasMore: false,
      nextPageToken: null,
      cursor: "cursor-3",
      offlineExpiresAt: "2026-12-15T10:00:00.000Z",
    });
    jest.spyOn(syncApi, "listConflicts").mockResolvedValueOnce([
      {
        id: "conf-1",
        resourceType: "song",
        resourceId: song.id,
        ministryId: null,
        commandType: "song.create",
        reason: "UNIQUE_COLLISION",
        status: "OPEN",
        conflictRevision: 1,
        changedFields: ["title"],
        canResolve: true,
        canRecreate: false,
        author: { id: "user-1", name: "Autor" },
        resolvedBy: null,
        resolutionDecision: null,
        resolutionNote: null,
        resolvedAt: null,
        createdAt: "2026-11-30T10:00:00.000Z",
        updatedAt: "2026-11-30T10:00:00.000Z",
      },
    ]);

    const result = await syncNow(scopeA, {}, db);
    expect(result.resetPerformed).toBe(true);
    expect(result.conflictCount).toBe(1);

    const remainingPending = await db.listPendingOperations(key);
    expect(remainingPending).toHaveLength(1);
    expect(remainingPending[0].operationId).toBe(opChild.operationId);
    expect(remainingPending[0].status).toBe("blocked");
  });

  it("classifica erros de rede vs erros definitivos 401/403 e preserva fila sem deslogar em queda de rede", async () => {
    const reqConfig: InternalAxiosRequestConfig = { headers: new AxiosHeaders(), url: "/auth/refresh" };
    const netErr = new AxiosError("Network Error", "ERR_NETWORK", reqConfig);
    const authErr = new AxiosError("Unauthorized", "ERR_BAD_REQUEST", reqConfig, {}, {
      config: reqConfig,
      data: { error: "Token inválido" },
      headers: {},
      status: 401,
      statusText: "Unauthorized",
    });

    expect(isNetworkError(netErr)).toBe(true);
    expect(isTransientSyncError(netErr)).toBe(true);
    expect(isDefinitiveAuthError(netErr)).toBe(false);

    expect(isNetworkError(authErr)).toBe(false);
    expect(isDefinitiveAuthError(authErr)).toBe(true);

    // Prepare with offline store + verify prepareOfflineScope completes smoothly
    const db = createMemoryOfflineDatabase();
    jest.spyOn(syncApi, "bootstrap").mockResolvedValueOnce({
      resetRequired: false,
      approvedScope: { collections: ["song"], ministryIds: null, dateFrom: null, dateTo: null },
      items: [],
      hasMore: false,
      nextPageToken: null,
      cursor: "cursor-prep",
      offlineExpiresAt: "2026-12-14T10:00:00.000Z",
    });
    jest.spyOn(syncApi, "listConflicts").mockResolvedValueOnce([]);
    const prep = await prepareOfflineScope(scopeA, { collections: ["song"] }, db);
    expect(prep.sessionLocked).toBe(false);
    expect((await db.getMeta(toAccountKey(scopeA)))?.cursor).toBe("cursor-prep");
  });
});
