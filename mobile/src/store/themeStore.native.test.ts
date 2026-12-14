import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { THEME_STORAGE_KEY, darkColors, darkOverlays } from "../tokens/colorModes";

let mockSystemScheme: "light" | "dark" | null = "light";
let mockAppearanceOverride: "light" | "dark" | null = null;
const appearanceListeners = new Set<(event: { colorScheme: "light" | "dark" | null }) => void>();

const setColorSchemeMock = jest.fn((scheme: "light" | "dark" | null | undefined) => {
  mockAppearanceOverride = scheme ?? null;
});

const getColorSchemeMock = jest.fn(() => mockAppearanceOverride ?? mockSystemScheme);

const addChangeListenerMock = jest.fn(
  (listener: (event: { colorScheme: "light" | "dark" | null }) => void) => {
    appearanceListeners.add(listener);
    return {
      remove: jest.fn(() => {
        appearanceListeners.delete(listener);
      }),
    };
  },
);

const secureStoreMock = {
  getItem: jest.fn<string | null, [string]>(() => null),
  setItem: jest.fn<void, [string, string]>(),
  getItemAsync: jest.fn<Promise<string | null>, [string]>(async () => null),
  setItemAsync: jest.fn<Promise<void>, [string, string]>(async () => {}),
};

jest.mock("react-native", () => {
  const ReactActual = require("react");
  return {
    ActivityIndicator: (props: any) => ReactActual.createElement("ActivityIndicator", props),
    Appearance: {
      getColorScheme: () => getColorSchemeMock(),
      setColorScheme: (scheme: "light" | "dark" | null | undefined) => setColorSchemeMock(scheme),
      addChangeListener: (listener: (event: { colorScheme: "light" | "dark" | null }) => void) =>
        addChangeListenerMock(listener),
    },
    Platform: {
      OS: "android",
      select: (values: Record<string, any>) => values.android ?? values.default,
    },
    ScrollView: ({ children, ...props }: any) => ReactActual.createElement("ScrollView", props, children),
    StyleSheet: {
      create: (styles: any) => styles,
      flatten: (style: any) => (Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style),
    },
    Text: ({ children, ...props }: any) => ReactActual.createElement("Text", props, children),
    TouchableOpacity: ({ children, ...props }: any) => ReactActual.createElement("TouchableOpacity", props, children),
    View: ({ children, ...props }: any) => ReactActual.createElement("View", props, children),
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

jest.mock("expo-secure-store", () => secureStoreMock);

jest.mock("lucide-react-native", () => {
  const ReactActual = require("react");
  const makeIcon = (name: string) => (props: any) => ReactActual.createElement("Icon", { name, ...props });
  return {
    Monitor: makeIcon("Monitor"),
    Moon: makeIcon("Moon"),
    Sun: makeIcon("Sun"),
  };
});

jest.mock("react-native-safe-area-context", () => {
  const ReactActual = require("react");
  return {
    SafeAreaView: ({ children, ...props }: any) => ReactActual.createElement("SafeAreaView", props, children),
  };
});

jest.mock("@react-navigation/elements", () => ({}));

import * as sharedTheme from "../theme";
import { useThemeStore as sharedUseThemeStore } from "./themeStore";
import { createThemedStyles as sharedCreateThemedStyles } from "../hooks/useThemedStyles";
import { ThemeToggle, AppearancePreferences } from "../components/ThemeControls";
import { Button, Badge, Screen } from "../components/ui";

function flattenStyle(style: any): Record<string, any> {
  if (!style) return {};
  if (Array.isArray(style)) return Object.assign({}, ...style.filter(Boolean).map(flattenStyle));
  return style;
}

describe("native mobile dark mode", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSystemScheme = "light";
    mockAppearanceOverride = null;
    appearanceListeners.clear();
    secureStoreMock.getItem = jest.fn<string | null, [string]>(() => null);
    secureStoreMock.setItem = jest.fn<void, [string, string]>();
    secureStoreMock.getItemAsync = jest.fn<Promise<string | null>, [string]>(async () => null);
    secureStoreMock.setItemAsync = jest.fn<Promise<void>, [string, string]>(async () => {});
    sharedTheme.applyNativeThemeTokens("light");
    sharedUseThemeStore.setState({ preference: "system", mode: "light" });
  });

  it("initializes synchronously from saved dark preference and updates colors, overlays, and uiPatterns immediately", () => {
    secureStoreMock.getItem.mockReturnValue("dark");
    jest.isolateModules(() => {
      const theme = require("../theme") as typeof import("../theme");
      const { uiPatterns } = require("../components/ui/patterns") as typeof import("../components/ui/patterns");
      const { useThemeStore } = require("./themeStore") as typeof import("./themeStore");

      expect(useThemeStore.getState().preference).toBe("dark");
      expect(useThemeStore.getState().mode).toBe("dark");
      expect(theme.colors.background).toBe(darkColors.background);
      expect(theme.colors.surface).toBe(darkColors.surface);
      expect(theme.overlays.modal).toBe(darkOverlays.modal);
      expect(uiPatterns.section.backgroundColor).toBe(darkColors.surface);
      expect(setColorSchemeMock).toHaveBeenCalledWith("dark");
    });
  });

  it("follows system Appearance changes only when preference is system", () => {
    mockSystemScheme = "dark";
    jest.isolateModules(() => {
      const theme = require("../theme") as typeof import("../theme");
      const { useThemeStore } = require("./themeStore") as typeof import("./themeStore");

      const cleanup = useThemeStore.getState().initialize();
      expect(useThemeStore.getState().mode).toBe("dark");
      expect(theme.colors.background).toBe(darkColors.background);

      act(() => {
        mockSystemScheme = "light";
        for (const listener of appearanceListeners) listener({ colorScheme: "light" });
      });
      expect(useThemeStore.getState().mode).toBe("light");
      expect(theme.colors.background).toBe(theme.lightColors.background);

      useThemeStore.getState().setPreference("light");
      act(() => {
        mockSystemScheme = "dark";
        for (const listener of appearanceListeners) listener({ colorScheme: "dark" });
      });
      expect(useThemeStore.getState().mode).toBe("light");
      expect(theme.colors.background).toBe(theme.lightColors.background);

      cleanup();
      expect(appearanceListeners.size).toBe(0);
    });
  });

  it("switches light -> dark -> system, persists to SecureStore, and tolerates storage failures", () => {
    mockSystemScheme = "dark";
    jest.isolateModules(() => {
      const theme = require("../theme") as typeof import("../theme");
      const { uiPatterns } = require("../components/ui/patterns") as typeof import("../components/ui/patterns");
      const { useThemeStore } = require("./themeStore") as typeof import("./themeStore");

      useThemeStore.getState().setPreference("light");
      expect(useThemeStore.getState().mode).toBe("light");
      expect(setColorSchemeMock).toHaveBeenLastCalledWith("light");
      expect(secureStoreMock.setItem).toHaveBeenLastCalledWith(THEME_STORAGE_KEY, "light");

      useThemeStore.getState().setPreference("dark");
      expect(useThemeStore.getState().mode).toBe("dark");
      expect(theme.colors.surface).toBe(darkColors.surface);
      expect(theme.overlays.bottomEdgeFade).toBe(darkOverlays.bottomEdgeFade);
      expect(uiPatterns.surface.backgroundColor).toBe(darkColors.surface);
      expect(setColorSchemeMock).toHaveBeenLastCalledWith("dark");
      expect(secureStoreMock.setItem).toHaveBeenLastCalledWith(THEME_STORAGE_KEY, "dark");

      // Resetting to system clears override BEFORE reading OS colorScheme
      useThemeStore.getState().setPreference("system");
      expect(setColorSchemeMock).toHaveBeenLastCalledWith(null);
      expect(useThemeStore.getState().mode).toBe("dark");
      expect(secureStoreMock.setItem).toHaveBeenLastCalledWith(THEME_STORAGE_KEY, "system");

      secureStoreMock.setItem.mockImplementation(() => {
        throw new Error("SecureStore unavailable");
      });
      expect(() => useThemeStore.getState().setPreference("light")).not.toThrow();
      expect(useThemeStore.getState().mode).toBe("light");
    });
  });

  it("supports async-only SecureStore fallback without letting stale reads overwrite newer user choices", async () => {
    let resolveAsyncRead!: (value: string | null) => void;
    (secureStoreMock as any).getItem = undefined;
    (secureStoreMock as any).setItem = undefined;
    secureStoreMock.getItemAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAsyncRead = resolve;
        }),
    );

    let isolatedStore!: typeof import("./themeStore").useThemeStore;
    jest.isolateModules(() => {
      isolatedStore = (require("./themeStore") as typeof import("./themeStore")).useThemeStore;
    });

    const cleanup = isolatedStore.getState().initialize();
    isolatedStore.getState().setPreference("light");
    expect(secureStoreMock.setItemAsync).toHaveBeenCalledWith(THEME_STORAGE_KEY, "light");

    await act(async () => {
      resolveAsyncRead("dark");
      await Promise.resolve();
    });

    expect(isolatedStore.getState().preference).toBe("light");
    expect(isolatedStore.getState().mode).toBe("light");
    cleanup();
  });

  it("recomputes createThemedStyles per mode and caches the style object within the same mode", () => {
    const factory = jest.fn(() => ({
      box: { backgroundColor: sharedTheme.colors.surface, borderColor: sharedTheme.colors.line },
      backdrop: { backgroundColor: sharedTheme.overlays.modal },
    }));
    const useStyles = sharedCreateThemedStyles(factory);

    let capturedLight1: any;
    let capturedLight2: any;
    let capturedDark: any;

    function Probe({ slot }: { slot: "a" | "b" }) {
      const styles = useStyles();
      if (sharedUseThemeStore.getState().mode === "light") {
        if (slot === "a") capturedLight1 = styles;
        else capturedLight2 = styles;
      } else {
        capturedDark = styles;
      }
      return React.createElement("View", { style: styles.box });
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(Probe, { slot: "a" }));
    });
    expect(capturedLight1.box.backgroundColor).toBe(sharedTheme.lightColors.surface);
    expect(factory).toHaveBeenCalledTimes(1);

    act(() => {
      renderer.update(React.createElement(Probe, { slot: "b" }));
    });
    expect(capturedLight2).toBe(capturedLight1);
    expect(factory).toHaveBeenCalledTimes(1);

    act(() => {
      sharedUseThemeStore.getState().setPreference("dark");
    });
    expect(capturedDark.box.backgroundColor).toBe(darkColors.surface);
    expect(capturedDark.backdrop.backgroundColor).toBe(darkOverlays.modal);
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it("renders ThemeToggle, AppearancePreferences, Button, Badge, and Screen on Android and updates mounted styles", () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        React.createElement(
          Screen,
          {
            testID: "native-screen",
            children: [
              React.createElement(ThemeToggle, { key: "toggle" }),
              React.createElement(AppearancePreferences, { key: "prefs" }),
              React.createElement(Button, { key: "btn", title: "Salvar", onPress: () => {} }),
              React.createElement(Badge, { key: "badge", label: "Ativo", tone: "primary", testID: "native-badge" }),
            ],
          },
        ),
      );
    });

    const hostByTestId = (testID: string) =>
      renderer.root.findAllByProps({ testID }).find((node) => typeof node.type === "string")!;
    const screenNode = () => hostByTestId("native-screen");
    const prefsNode = () => hostByTestId("appearance-preferences");
    const badgeNode = () => hostByTestId("native-badge");
    const toggleNode = () => renderer.root.findByProps({ testID: "theme-toggle" });

    expect(flattenStyle(screenNode().props.style).backgroundColor).toBe(sharedTheme.lightColors.background);
    expect(flattenStyle(prefsNode().props.style).backgroundColor).toBe(sharedTheme.lightColors.surface);

    act(() => {
      toggleNode().props.onPress();
    });

    expect(flattenStyle(screenNode().props.style).backgroundColor).toBe(darkColors.background);
    expect(flattenStyle(prefsNode().props.style).backgroundColor).toBe(darkColors.surface);
    expect(flattenStyle(badgeNode().props.style).backgroundColor).toBe(darkColors.primarySoft);

    const systemOption = renderer.root.findByProps({ testID: "theme-option-system" });
    act(() => {
      systemOption.props.onPress();
    });
    expect(systemOption.props.accessibilityState).toEqual({ checked: true });
    expect(flattenStyle(screenNode().props.style).backgroundColor).toBe(sharedTheme.lightColors.background);
  });

  it("ensures all tracked mobile source files use createThemedStyles instead of static themed StyleSheet.create", () => {
    const mobileRoot = path.resolve(__dirname, "../..");
    const repoRoot = path.resolve(mobileRoot, "..");
    const ts = require("typescript") as typeof import("typescript");

    const trackedFiles = execFileSync("git", ["ls-files", "mobile/src", "mobile/app"], {
      cwd: repoRoot,
      encoding: "utf8",
    })
      .split(/\r?\n/)
      .filter(Boolean)
      .map((relative) => path.resolve(repoRoot, relative))
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.(test|spec)\./.test(file));

    const staticThemedStyleSheets: string[] = [];

    for (const file of trackedFiles) {
      const relative = path.relative(mobileRoot, file).replace(/\\/g, "/");
      if (relative === "src/components/ui/patterns.ts") continue;

      const source = fs.readFileSync(file, "utf8");
      const sourceFile = ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
        file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );

      const visit = (node: import("typescript").Node) => {
        if (ts.isCallExpression(node) && node.expression.getText(sourceFile) === "StyleSheet.create") {
          if (/\b(colors|overlays|uiPatterns)\./.test(node.getText(sourceFile))) {
            staticThemedStyleSheets.push(relative);
          }
        }
        ts.forEachChild(node, visit);
      };

      visit(sourceFile);
    }

    expect(staticThemedStyleSheets).toEqual([]);
  });
});
