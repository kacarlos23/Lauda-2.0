import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { syncApi } from "./syncApi";
import { useOfflineStore } from "./offlineStore";
import type { SyncConflictSummary } from "./contracts";

jest.mock("react-native", () => {
  const React = require("react");
  const create = (type: string) => ({ children, ...props }: any) => React.createElement(type, props, children);
  return {
    Platform: { OS: "web", select: (values: any) => values.web ?? values.default },
    StyleSheet: { create: (styles: any) => styles },
    Text: create("Text"),
    TouchableOpacity: create("TouchableOpacity"),
    View: create("View"),
  };
});

jest.mock("expo-router", () => {
  const React = require("react");
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      React.useEffect(() => effect(), [effect]);
    },
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  };
});

jest.mock("lucide-react-native", () => {
  const React = require("react");
  const Icon = (props: any) => React.createElement("Icon", props);
  return { AlertTriangle: Icon, ChevronRight: Icon, RefreshCw: Icon };
});

jest.mock("../../components/ui", () => {
  const React = require("react");
  const create = (type: string) => ({ children, ...props }: any) => React.createElement(type, props, children);
  return {
    Badge: create("Badge"),
    Button: create("Button"),
    Chip: create("Chip"),
    EmptyState: create("EmptyState"),
    ErrorBanner: create("ErrorBanner"),
    LoadingState: create("LoadingState"),
    Screen: create("Screen"),
  };
});

jest.mock("../../components/ui/patterns", () => ({
  uiPatterns: {
    pageTitle: {},
    subtitle: {},
    section: {},
  },
}));

jest.mock("./connectivity", () => ({
  readNavigatorOnline: jest.fn(() => true),
  isNetworkError: jest.fn(() => false),
}));

jest.mock("./syncApi", () => ({
  syncApi: {
    listConflicts: jest.fn(),
  },
}));

import ConflictsScreen from "../../../app/(tabs)/conflicts/index";

const originalConsoleError = console.error;
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function sampleConflict(status: SyncConflictSummary["status"] = "OPEN"): SyncConflictSummary {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    resourceType: "song",
    resourceId: "22222222-2222-4222-8222-222222222222",
    ministryId: null,
    commandType: "song.update",
    reason: "REVISION_MISMATCH",
    status,
    conflictRevision: 1,
    changedFields: ["title"],
    canResolve: true,
    canRecreate: false,
    author: { id: "user-1", name: "Ana" },
    resolvedBy: null,
    resolutionDecision: null,
    resolutionNote: null,
    resolvedAt: null,
    createdAt: "2026-12-10T10:00:00.000Z",
    updatedAt: "2026-12-10T10:00:00.000Z",
  };
}

describe("ConflictsScreen focus & filter fetch stability", () => {
  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      if (String(args[0]).includes("react-test-renderer is deprecated")) return;
      originalConsoleError(...args);
    });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    (syncApi.listConflicts as jest.Mock).mockResolvedValue([sampleConflict("OPEN")]);
    useOfflineStore.setState({
      conflicts: [],
      refreshLocalState: jest.fn().mockImplementation(async () => {
        useOfflineStore.setState({ conflicts: [sampleConflict("OPEN")] });
      }),
    });
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it("carrega conflitos exatamente uma vez ao focar e uma vez por troca de filtro mesmo quando refreshLocalState recria o array", async () => {
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<ConflictsScreen />);
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(syncApi.listConflicts).toHaveBeenCalledTimes(1);
    expect(syncApi.listConflicts).toHaveBeenLastCalledWith({ status: "OPEN", limit: 100 });

    (syncApi.listConflicts as jest.Mock).mockResolvedValueOnce([sampleConflict("RESOLVED_MERGE")]);
    const resolvedChip = renderer!.root.findByProps({ testID: "conflicts-filter-resolved" });
    await act(async () => {
      resolvedChip.props.onPress();
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(syncApi.listConflicts).toHaveBeenCalledTimes(2);
    expect(syncApi.listConflicts).toHaveBeenLastCalledWith({ status: "RESOLVED", limit: 100 });

    await act(async () => {
      renderer!.unmount();
    });
  });
});
