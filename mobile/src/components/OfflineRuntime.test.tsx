import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { createMemoryOfflineDatabase } from "../features/offline/database.memory";
import { setOfflineDatabaseForTests } from "../features/offline/database";
import { useOfflineStore } from "../features/offline/offlineStore";
import { useAuthStore } from "../store/authStore";
import type { PendingOperationRecord } from "../features/offline/contracts";
import { OfflineRuntime } from "./OfflineRuntime";

jest.mock("react-native", () => ({
  Platform: { OS: "web" },
  AppState: {
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  },
}));

jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn().mockResolvedValue(null),
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("expo-constants", () => ({
  default: { expoConfig: { extra: {} } },
  expoConfig: { extra: {} },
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
