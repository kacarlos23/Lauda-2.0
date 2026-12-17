import React from "react";
import { AppState, Platform } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import { createMemoryOfflineDatabase } from "../features/offline/database.memory";
import { setOfflineDatabaseForTests } from "../features/offline/database";
import { useOfflineStore } from "../features/offline/offlineStore";
import { useAuthStore } from "../store/authStore";
import type { PendingOperationRecord } from "../features/offline/contracts";
import { OfflineRuntime } from "./OfflineRuntime";

jest.mock("react-native", () => {
  const listeners = new Set<(state: string) => void>();
  return {
    Platform: { OS: "web" },
    AppState: {
      currentState: "active",
      addEventListener: jest.fn((_event: string, listener: (state: string) => void) => {
        listeners.add(listener);
        return { remove: jest.fn(() => listeners.delete(listener)) };
      }),
      __emitChange: (state: string) => {
        for (const listener of listeners) listener(state);
      },
      __clearListeners: () => listeners.clear(),
    },
  };
});

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("expo-constants", () => ({
  default: { expoConfig: { extra: {} } },
  expoConfig: { extra: {} },
}));

const mockLoadSongsSpy = jest.fn();
jest.mock("../store/musicStore", () => ({
  useMusicStore: {
    getState: () => ({
      lastFetchedAt: 1,
      songs: [],
      currentSong: null,
      currentSearch: "",
      currentPage: 1,
      currentFilters: {},
      loadSongs: mockLoadSongsSpy,
      loadSong: jest.fn(),
    }),
  },
}));

jest.mock("../services/api", () => ({
  api: {
    get: jest.fn(),
    post: jest.fn(),
    patch: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
  resolveApiBaseUrl: () => "https://api.laudaapp.com/api",
}));

jest.mock("expo-router", () => ({
  router: { replace: jest.fn(), push: jest.fn(), navigate: jest.fn() },
}));

jest.mock("../features/offline/connectivity", () => ({
  readNavigatorOnline: jest.fn(() => true),
  subscribeConnectivity: jest.fn(() => jest.fn()),
  isNetworkError: jest.fn(() => false),
  isTransientSyncError: jest.fn(() => false),
  isDefinitiveAuthError: jest.fn(() => false),
}));

jest.mock("../features/offline/syncCoordinator", () => ({
  prepareOfflineScope: jest.fn(),
  syncNow: jest.fn().mockResolvedValue({
    accountKey: "env::tenant-1::user-1",
    pulledCount: 0,
    appliedCount: 0,
    conflictCount: 0,
    blockedCount: 0,
    resetPerformed: false,
    quotaWarning: false,
    sessionLocked: false,
    transientFailure: true,
    errorMessage: null,
  }),
  publishSyncBroadcast: jest.fn(),
  subscribeSyncBroadcast: jest.fn(() => jest.fn()),
}));

const originalConsoleError = console.error;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makePendingOp(overrides: Partial<PendingOperationRecord>): PendingOperationRecord {
  return {
    accountKey: "https://api.laudaapp.com/api::tenant-1::user-1",
    operationId: "op-1",
    dependsOn: [],
    baseRevisions: {},
    command: { type: "artist.create", id: "artist-1", payload: { name: "Artista Teste" } },
    resourceType: "artist",
    resourceId: "artist-1",
    touchedKeys: ["artist::artist-1"],
    label: "Criar artista",
    createdAt: "2026-12-10T10:00:00.000Z",
    attempts: 0,
    nextRetryAt: null,
    status: "pending",
    lastError: null,
    conflictId: null,
    ...overrides,
  };
}

describe("OfflineRuntime auto-sync loop protection", () => {
  let mountedRenderer: TestRenderer.ReactTestRenderer | null = null;

  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes("react-test-renderer is deprecated")) return;
      originalConsoleError(...args);
    });
  });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    (Platform as { OS: string }).OS = "web";
    (AppState as unknown as { currentState: string; __clearListeners: () => void }).currentState = "active";
    (AppState as unknown as { __clearListeners: () => void }).__clearListeners();
    mountedRenderer = null;
    setOfflineDatabaseForTests(createMemoryOfflineDatabase());
    useOfflineStore.getState().reset();
    useAuthStore.setState({
      user: {
        id: "user-1",
        name: "Usuário",
        email: "user@example.com",
        role: "TENANT_ADMIN" as any,
        tenantId: "tenant-1",
      },
      accessToken: "token-123",
      token: "token-123",
    });
  });

  afterEach(async () => {
    if (mountedRenderer) {
      await act(async () => {
        mountedRenderer!.unmount();
      });
      mountedRenderer = null;
    }
    jest.useRealTimers();
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it("não dispara sync em loop quando apenas operações pending com dependência não satisfeita aguardam retry", async () => {
    const retryOp = makePendingOp({ operationId: "op-retry", status: "retry", attempts: 1 });
    const dependentPending = makePendingOp({
      operationId: "op-child",
      status: "pending",
      dependsOn: ["op-retry"],
    });

    const syncNowSpy = jest.fn().mockResolvedValue(null);
    useOfflineStore.setState({
      scope: { environment: "https://api.laudaapp.com/api", tenantId: "tenant-1", userId: "user-1" },
      accountKey: retryOp.accountKey,
      isOnline: true,
      isPrepared: false,
      isPreparing: false,
      isSyncing: false,
      sessionLocked: false,
      pendingOperations: [],
      pendingCount: 0,
      initializeForAccount: jest.fn().mockResolvedValue(undefined),
      refreshLocalState: jest.fn().mockResolvedValue(undefined),
      syncNow: syncNowSpy,
    });

    await act(async () => {
      mountedRenderer = TestRenderer.create(<OfflineRuntime />);
    });
    syncNowSpy.mockClear();

    await act(async () => {
      useOfflineStore.setState({
        pendingOperations: [retryOp, dependentPending],
        pendingCount: 2,
      });
    });

    await act(async () => {
      useOfflineStore.setState({ isSyncing: true });
    });
    await act(async () => {
      useOfflineStore.setState({ isSyncing: false });
    });

    expect(syncNowSpy).not.toHaveBeenCalled();
  });

  it("tenta sincronizar operação pending pronta apenas uma vez se ela permanecer pendente após sync", async () => {
    const readyPending = makePendingOp({ operationId: "op-ready", status: "pending", dependsOn: [] });
    const syncNowSpy = jest.fn().mockImplementation(async () => {
      useOfflineStore.setState({ isSyncing: true });
      useOfflineStore.setState({ isSyncing: false, pendingOperations: [readyPending], pendingCount: 1 });
      return {
        accountKey: readyPending.accountKey,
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
    });

    useOfflineStore.setState({
      scope: { environment: "https://api.laudaapp.com/api", tenantId: "tenant-1", userId: "user-1" },
      accountKey: readyPending.accountKey,
      isOnline: true,
      isPrepared: false,
      isPreparing: false,
      isSyncing: false,
      sessionLocked: false,
      pendingOperations: [],
      pendingCount: 0,
      initializeForAccount: jest.fn().mockResolvedValue(undefined),
      refreshLocalState: jest.fn().mockResolvedValue(undefined),
      syncNow: syncNowSpy,
    });

    await act(async () => {
      mountedRenderer = TestRenderer.create(<OfflineRuntime />);
    });
    syncNowSpy.mockClear();

    await act(async () => {
      useOfflineStore.setState({
        pendingOperations: [readyPending],
        pendingCount: 1,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(syncNowSpy).toHaveBeenCalledTimes(1);
  });
});

describe("OfflineRuntime silent mobile auto-sync", () => {
  let mountedRenderer: TestRenderer.ReactTestRenderer | null = null;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    (Platform as { OS: string }).OS = "android";
    (AppState as unknown as { currentState: string; __clearListeners: () => void }).currentState = "active";
    (AppState as unknown as { __clearListeners: () => void }).__clearListeners();
    mountedRenderer = null;
    setOfflineDatabaseForTests(createMemoryOfflineDatabase());
    useOfflineStore.getState().reset();
    useAuthStore.setState({
      user: {
        id: "user-1",
        name: "Usuário",
        email: "user@example.com",
        role: "TENANT_ADMIN" as any,
        tenantId: "tenant-1",
      },
      accessToken: "token-123",
      token: "token-123",
    });
  });

  afterEach(async () => {
    if (mountedRenderer) {
      await act(async () => {
        mountedRenderer!.unmount();
      });
      mountedRenderer = null;
    }
    (Platform as { OS: string }).OS = "web";
    jest.useRealTimers();
  });

  it("sincroniza automaticamente ao abrir no mobile nativo mesmo sem preparo prévio", async () => {
    const syncNowSpy = jest.fn().mockResolvedValue({
      accountKey: "https://api.laudaapp.com/api::tenant-1::user-1",
      pulledCount: 12,
      appliedCount: 0,
      conflictCount: 0,
      blockedCount: 0,
      resetPerformed: true,
      quotaWarning: false,
      sessionLocked: false,
      transientFailure: false,
      errorMessage: null,
    });
    mockLoadSongsSpy.mockClear();

    useOfflineStore.setState({
      scope: { environment: "https://api.laudaapp.com/api", tenantId: "tenant-1", userId: "user-1" },
      accountKey: "https://api.laudaapp.com/api::tenant-1::user-1",
      status: "idle",
      isOnline: true,
      isPrepared: false,
      isPreparing: false,
      isSyncing: false,
      sessionLocked: false,
      pendingOperations: [],
      pendingCount: 0,
      initializeForAccount: jest.fn().mockResolvedValue(undefined),
      refreshLocalState: jest.fn().mockResolvedValue(undefined),
      syncNow: syncNowSpy,
    });

    await act(async () => {
      mountedRenderer = TestRenderer.create(<OfflineRuntime />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(syncNowSpy).toHaveBeenCalledTimes(1);
    expect(mockLoadSongsSpy).not.toHaveBeenCalled();
  });

  it("força bootstrap automático quando a janela offline está expirada no mobile nativo", async () => {
    const syncNowSpy = jest.fn().mockResolvedValue({
      accountKey: "https://api.laudaapp.com/api::tenant-1::user-1",
      pulledCount: 2,
      appliedCount: 0,
      conflictCount: 0,
      blockedCount: 0,
      resetPerformed: true,
      quotaWarning: false,
      sessionLocked: false,
      transientFailure: false,
      errorMessage: null,
    });

    useOfflineStore.setState({
      scope: { environment: "https://api.laudaapp.com/api", tenantId: "tenant-1", userId: "user-1" },
      accountKey: "https://api.laudaapp.com/api::tenant-1::user-1",
      status: "expired",
      lastSyncAt: "2026-12-01T00:00:00.000Z",
      offlineExpiresAt: "2026-12-02T00:00:00.000Z",
      isOnline: true,
      isPrepared: true,
      isPreparing: false,
      isSyncing: false,
      sessionLocked: false,
      pendingOperations: [],
      pendingCount: 0,
      initializeForAccount: jest.fn().mockResolvedValue(undefined),
      refreshLocalState: jest.fn().mockResolvedValue(undefined),
      syncNow: syncNowSpy,
    });

    await act(async () => {
      mountedRenderer = TestRenderer.create(<OfflineRuntime />);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(syncNowSpy).toHaveBeenCalledWith({ forceBootstrap: true });
  });

  it("agenda retry automático via nextRetryAt e força flush imediato ao voltar ao foco", async () => {
    const retryOp = makePendingOp({
      operationId: "op-retry-1",
      status: "retry",
      attempts: 1,
      nextRetryAt: new Date(Date.now() + 5_000).toISOString(),
    });
    const syncNowSpy = jest.fn().mockResolvedValue({
      accountKey: retryOp.accountKey,
      pulledCount: 0,
      appliedCount: 1,
      conflictCount: 0,
      blockedCount: 0,
      resetPerformed: false,
      quotaWarning: false,
      sessionLocked: false,
      transientFailure: false,
      errorMessage: null,
    });

    useOfflineStore.setState({
      scope: { environment: "https://api.laudaapp.com/api", tenantId: "tenant-1", userId: "user-1" },
      accountKey: retryOp.accountKey,
      status: "ready",
      isOnline: true,
      isPrepared: true,
      isPreparing: false,
      isSyncing: false,
      sessionLocked: false,
      pendingOperations: [retryOp],
      pendingCount: 1,
      initializeForAccount: jest.fn().mockResolvedValue(undefined),
      refreshLocalState: jest.fn().mockResolvedValue(undefined),
      syncNow: syncNowSpy,
    });

    await act(async () => {
      mountedRenderer = TestRenderer.create(<OfflineRuntime />);
      await Promise.resolve();
      await Promise.resolve();
    });

    syncNowSpy.mockClear();

    await act(async () => {
      jest.advanceTimersByTime(5_000);
      await Promise.resolve();
    });
    expect(syncNowSpy).toHaveBeenCalledTimes(1);

    syncNowSpy.mockClear();
    await act(async () => {
      (AppState as unknown as { __emitChange: (state: string) => void }).__emitChange("active");
      await Promise.resolve();
    });
    expect(syncNowSpy).toHaveBeenCalledWith({ forceRetry: true });
  });
});
