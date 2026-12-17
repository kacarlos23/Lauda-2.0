import React from "react";
import { Platform } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import { useOfflineStore } from "../features/offline/offlineStore";
import { withOfflineRead, withOfflineWrite } from "../features/offline/offlineFallback";
import { readNavigatorOnline } from "../features/offline/connectivity";
import { useAuthStore } from "../store/authStore";
import { OfflineStatusBanner } from "./OfflineStatusBanner";
import { OfflineSyncPanel } from "./OfflineSyncPanel";

jest.mock("react-native", () => {
  const React = require("react");
  const create = (type: string) => ({ children, ...props }: any) => React.createElement(type, props, children);
  return {
    Platform: {
      OS: "android",
      select: (values: any) => values.android ?? values.default,
    },
    StyleSheet: { create: (styles: any) => styles },
    Text: create("Text"),
    TouchableOpacity: create("TouchableOpacity"),
    View: create("View"),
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
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

jest.mock("lucide-react-native", () => {
  const React = require("react");
  const Icon = (props: any) => React.createElement("Icon", props);
  return {
    AlertTriangle: Icon,
    CloudDownload: Icon,
    CloudOff: Icon,
    HardDrive: Icon,
    Lock: Icon,
    RefreshCw: Icon,
  };
});

jest.mock("./ui", () => {
  const React = require("react");
  const create = (type: string) => ({ children, ...props }: any) => React.createElement(type, props, children);
  return {
    Badge: create("Badge"),
    Button: create("Button"),
  };
});

jest.mock("./ui/patterns", () => ({
  uiPatterns: {
    section: {},
  },
}));

jest.mock("../features/offline/connectivity", () => ({
  readNavigatorOnline: jest.fn(() => true),
  isNetworkError: jest.fn(() => false),
  isTransientSyncError: jest.fn(() => false),
  isDefinitiveAuthError: jest.fn(() => false),
  subscribeConnectivity: jest.fn(() => jest.fn()),
}));

const originalConsoleError = console.error;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe("Silent offline UX on native mobile vs web", () => {
  const renderers: TestRenderer.ReactTestRenderer[] = [];

  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes("react-test-renderer is deprecated")) return;
      originalConsoleError(...args);
    });
  });

  afterEach(async () => {
    while (renderers.length > 0) {
      const renderer = renderers.pop()!;
      await act(async () => {
        renderer.unmount();
      });
    }
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (Platform as { OS: string }).OS = "android";
    (readNavigatorOnline as jest.Mock).mockReturnValue(true);
    useAuthStore.setState({
      user: {
        id: "user-1",
        name: "Ana",
        email: "ana@example.com",
        role: "TENANT_ADMIN" as any,
        tenantId: "tenant-1",
      },
      accessToken: "token",
      token: "token",
    });
    useOfflineStore.setState({
      scope: { environment: "https://api.laudaapp.com/api", tenantId: "tenant-1", userId: "user-1" },
      accountKey: "https://api.laudaapp.com/api::tenant-1::user-1",
      status: "idle",
      isOnline: true,
      isPrepared: false,
      isPreparing: false,
      isSyncing: false,
      sessionLocked: false,
      quotaWarning: false,
      pendingCount: 0,
      conflictCount: 0,
      recordCounts: {},
      pendingOperations: [],
      conflicts: [],
      lastError: null,
      syncNow: jest.fn().mockResolvedValue(null),
    });
  });

  it("oculta OfflineSyncPanel no Android e iOS e mantém visível na Web", async () => {
    for (const os of ["android", "ios"] as const) {
      (Platform as { OS: string }).OS = os;
      let renderer!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = TestRenderer.create(<OfflineSyncPanel variant="card" />);
        renderers.push(renderer);
      });
      expect(renderer.toJSON()).toBeNull();
    }

    (Platform as { OS: string }).OS = "web";
    let webRenderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      webRenderer = TestRenderer.create(<OfflineSyncPanel variant="card" />);
      renderers.push(webRenderer);
    });
    expect(webRenderer.root.findByProps({ testID: "offline-panel" })).toBeTruthy();
  });

  it("oculta banner de offline, sincronização, pendências e expiração no mobile nativo", async () => {
    for (const patch of [
      { isOnline: false, pendingCount: 3 },
      { isSyncing: true, pendingCount: 1 },
      { isOnline: true, pendingCount: 2 },
      { isOnline: true, status: "expired" as const },
    ]) {
      let renderer!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        useOfflineStore.setState(patch);
        renderer = TestRenderer.create(<OfflineStatusBanner />);
        renderers.push(renderer);
      });
      expect(renderer.toJSON()).toBeNull();
    }
  });

  it("exibe apenas alertas críticos (conflitos, sessão expirada, espaço) sem botão de sync manual no mobile nativo", async () => {
    let conflictRenderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      useOfflineStore.setState({ conflictCount: 2, pendingCount: 1, isOnline: true });
      conflictRenderer = TestRenderer.create(<OfflineStatusBanner />);
      renderers.push(conflictRenderer);
    });
    expect(conflictRenderer.root.findByProps({ testID: "offline-banner-conflicts-btn" })).toBeTruthy();
    expect(conflictRenderer.root.findAllByProps({ testID: "offline-banner-sync-btn" })).toHaveLength(0);

    (Platform as { OS: string }).OS = "web";
    let webRenderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      webRenderer = TestRenderer.create(<OfflineStatusBanner />);
      renderers.push(webRenderer);
    });
    expect(webRenderer.root.findByProps({ testID: "offline-banner-conflicts-btn" })).toBeTruthy();
    expect(webRenderer.root.findByProps({ testID: "offline-banner-sync-btn" })).toBeTruthy();
  });

  it("withOfflineWrite dispara syncNow no mobile nativo mesmo antes de isPrepared e withOfflineRead usa mensagem automática", async () => {
    const syncSpy = jest.fn().mockResolvedValue(null);
    useOfflineStore.setState({ isPrepared: false, syncNow: syncSpy });

    await withOfflineWrite({
      runOnline: async () => "ok",
      runOffline: async () => "offline-ok",
    });
    expect(syncSpy).toHaveBeenCalledTimes(1);

    (readNavigatorOnline as jest.Mock).mockReturnValue(false);
    await expect(
      withOfflineRead({
        collection: "song",
        runOnline: async () => [],
        runOffline: async () => [],
      }),
    ).rejects.toThrow("Sem conexão no momento. Conecte-se à internet para sincronizar os dados automaticamente.");
  });
});
