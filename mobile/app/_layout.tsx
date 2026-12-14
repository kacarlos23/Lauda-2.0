import { useEffect } from "react";
import { Platform, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { TestEnvironmentBanner } from "../src/components/TestEnvironmentBanner";
import { Stack, useSegments } from "expo-router";
import { useRouter } from "expo-router";
import { RouteMetadata } from "../src/components/RouteMetadata";
import { useAuthStore } from "../src/store/authStore";
import { GROUP_HREFS } from "../src/navigation/routes";
import { colors, motion, overlays } from "../src/theme";
import { ThemeRuntime } from "../src/components/ThemeControls";
import { useThemeMode } from "../src/hooks/useThemedStyles";
import { InstallRuntime } from "../src/features/install/InstallRuntime";

export default function RootLayout() {
  const mode = useThemeMode();
  const { user, isLoading, loadSession } = useAuthStore();
  const router = useRouter();
  const segments = useSegments();

  useEffect(() => {
    loadSession();
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web" || typeof document === "undefined") return;

    const styleId = "lauda-global-hover-styles";
    let style = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!style) {
      style = document.createElement("style");
      style.id = styleId;
      document.head.appendChild(style);
    }

    style.textContent = `
      :root {
        color-scheme: light;
        background: ${colors.background};
      }

      :root[data-color-mode="dark"] {
        color-scheme: dark;
      }

      body {
        background: ${colors.background};
      }

      * {
        box-sizing: border-box;
      }

      *:focus,
      *:focus-visible {
        outline: none !important;
      }

      ::selection {
        background: ${colors.accent};
        color: ${colors.inverse};
      }

      @media (hover: hover) and (pointer: fine) {
        [role="button"]:not([aria-disabled="true"]),
        [role="link"]:not([aria-disabled="true"]) {
          transition: filter ${motion.interactionMs}ms ease, background-color ${motion.interactionMs}ms ease, opacity ${motion.interactionMs}ms ease, transform ${motion.interactionMs}ms ease;
          cursor: pointer;
        }

        [role="button"]:not([aria-disabled="true"]):hover,
        [role="link"]:not([aria-disabled="true"]):hover {
          filter: brightness(0.94);
        }

        [role="button"]:not([aria-disabled="true"]):active,
        [role="link"]:not([aria-disabled="true"]):active {
          transform: translateY(1px);
        }

        [data-testid^="schedule-card-"]:hover:has([role="button"]:hover, [role="link"]:hover) {
          filter: none;
        }

        [data-testid^="schedule-card-"]:active:has([role="button"]:active, [role="link"]:active) {
          transform: none;
        }

        [data-testid="schedule-song-compact"] {
          transition: box-shadow ${motion.interactionMs}ms ease, transform ${motion.interactionMs}ms ease;
        }

        [data-testid="schedule-song-compact"]:has([role="link"]:hover) {
          box-shadow: 0 4px 12px ${overlays.songHoverShadow};
          transform: translateY(-2px);
        }
      }

      @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after {
          scroll-behavior: auto !important;
          transition-duration: ${motion.reducedMs}ms !important;
          animation-duration: ${motion.reducedMs}ms !important;
          animation-iteration-count: 1 !important;
        }
      }
    `;
  }, []);

  useEffect(() => {
    if (isLoading) return;

    const currentGroup = segments[0];
    const isAuthRoute = currentGroup === "(auth)";
    const isPublicInviteRoute = currentGroup === "convite";

    if (user && isAuthRoute) {
      router.replace(GROUP_HREFS.tabs);
    } else if (!user && !isAuthRoute && !isPublicInviteRoute) {
      router.replace(GROUP_HREFS.auth);
    }
  }, [user, isLoading, router, segments]);

  const content = (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <StatusBar style={mode === "dark" ? "light" : "dark"} translucent backgroundColor="transparent" />
      <InstallRuntime />
      <ThemeRuntime />
      <TestEnvironmentBanner />
      <RouteMetadata />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
        <Stack.Screen name="convite" />
        <Stack.Screen name="(auth)" />
        <Stack.Screen name="(tabs)" />
      </Stack>
    </View>
  );

  return typeof SafeAreaProvider === "function" ? (
    <SafeAreaProvider>{content}</SafeAreaProvider>
  ) : (
    content
  );
}
