import { Platform, StyleSheet } from "react-native";
import { colors, controlSizes, radii, registerNativeThemeSync, spacing, typography } from "../../theme";
import { themePreviewEnabled } from "../../tokens/colorModes";

function definePatterns<T extends StyleSheet.NamedStyles<T> | StyleSheet.NamedStyles<any>>(
  styles: T & StyleSheet.NamedStyles<any>
): T {
  return styles;
}

function buildUiPatterns() {
  return definePatterns({
    surface: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: radii.lg,
    },
    section: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: radii.lg,
      padding: spacing.xl,
    },
    dataCard: {
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: radii.lg,
      padding: spacing.lg,
      minHeight: 72,
    },
    listRow: {
      minHeight: 72,
      backgroundColor: colors.surface,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.lg,
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
    },
    fieldLabel: { ...typography.label, color: colors.text, marginBottom: spacing.sm },
    field: {
      minHeight: controlSizes.default,
      borderWidth: 1,
      borderColor: colors.lineStrong,
      borderRadius: radii.md,
      backgroundColor: colors.surface,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      ...typography.body,
      color: colors.ink,
    },
    readonlyField: {
      minHeight: controlSizes.default,
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: radii.md,
      backgroundColor: colors.surfaceMuted,
      paddingHorizontal: spacing.md,
      justifyContent: "center",
    },
    action: {
      minHeight: controlSizes.default,
      borderRadius: radii.md,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: spacing.sm,
    },
    primaryAction: { backgroundColor: colors.primary },
    secondaryAction: { backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.lineStrong },
    actionText: { ...typography.button },
    pageTitle: { ...typography.screenTitle, color: colors.ink },
    subtitle: { ...typography.subtitle, color: colors.muted },
    sectionTitle: { ...typography.sectionTitle, color: colors.ink },
    dataTitle: { ...typography.cardTitle, color: colors.ink },
    metadata: { ...typography.metadata, color: colors.muted },
  });
}

// Shared presentation rules. Screens add layout and spacing without redefining controls.
const usesWebCssVars = Platform.OS === "web" && themePreviewEnabled;
export const uiPatterns = usesWebCssVars && typeof StyleSheet?.create === "function"
  ? StyleSheet.create(buildUiPatterns())
  : buildUiPatterns();

if (!usesWebCssVars) {
  registerNativeThemeSync(() => {
    Object.assign(uiPatterns, buildUiPatterns());
  });
}
