import React from "react";
import { Text, View } from "react-native";
import { colors, fontSizes, fontWeights, radii, shadow, spacing, zIndices } from "../../theme";
import { createThemedStyles } from "../../hooks/useThemedStyles";

export type FeedbackTone = "success" | "warning" | "error";

export function FeedbackToast({ message, tone = "success" }: { message: string; tone?: FeedbackTone }) {
  const styles = useStyles();
  return (
    <View
      pointerEvents="none"
      style={[styles.toast, tone === "warning" && styles.warning, tone === "error" && styles.error]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="feedback-toast"
    >
      <Text style={[styles.text, tone === "error" && styles.errorText]}>{message}</Text>
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  toast: {
    position: "absolute",
    zIndex: zIndices.toast,
    top: spacing.lg,
    right: spacing.xl,
    left: spacing.xl,
    maxWidth: 520,
    alignSelf: "center",
    borderRadius: radii.md,
    backgroundColor: colors.brandPanel,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    ...shadow,
  },
  warning: { backgroundColor: colors.warningToast },
  error: { backgroundColor: colors.danger },
  text: { color: colors.inverse, fontSize: fontSizes.s13, fontWeight: fontWeights.extrabold, textAlign: "center" },
  errorText: { color: colors.surface },
}));
