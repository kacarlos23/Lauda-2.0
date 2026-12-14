import { Platform, StyleSheet } from "react-native";
import { useThemeStore } from "../store/themeStore";
import { applyNativeThemeTokens } from "../theme";
import { ColorMode, themePreviewEnabled } from "../tokens/colorModes";

const usesWebCssVars = Platform.OS === "web" && themePreviewEnabled;

function compileStyles<T extends StyleSheet.NamedStyles<T> | StyleSheet.NamedStyles<any>>(
  styles: T & StyleSheet.NamedStyles<any>
): T {
  return typeof StyleSheet?.create === "function" ? StyleSheet.create(styles) : styles;
}

export function useThemeMode(): ColorMode {
  const mode = useThemeStore((state) => state.mode);
  if (!usesWebCssVars) {
    applyNativeThemeTokens(mode);
  }
  return mode;
}

export function createThemedStyles<
  T extends StyleSheet.NamedStyles<T> | StyleSheet.NamedStyles<any>
>(factory: () => T & StyleSheet.NamedStyles<any>): () => T {
  if (usesWebCssVars) {
    const staticStyles = compileStyles(factory());
    return () => staticStyles;
  }

  let cachedMode: ColorMode | null = null;
  let cachedStyles: T | null = null;

  return function useThemedStyles(): T {
    const mode = useThemeStore((state) => state.mode);
    if (cachedMode !== mode || !cachedStyles) {
      applyNativeThemeTokens(mode);
      cachedStyles = compileStyles(factory());
      cachedMode = mode;
    }
    return cachedStyles;
  };
}
