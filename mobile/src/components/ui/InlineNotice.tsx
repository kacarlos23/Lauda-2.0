import React from "react";
import { StyleProp, StyleSheet, Text, View, ViewStyle } from "react-native";
import { colors, controlSizes, radii, spacing, typography } from "../../theme";
import { createThemedStyles } from "../../hooks/useThemedStyles";

type NoticeTone = "info" | "success" | "warning" | "danger";

type InlineNoticeProps = {
  title?: string;
  message: string;
  tone?: NoticeTone;
  action?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

export function InlineNotice({
  title,
  message,
  tone = "info",
  action,
  style,
  testID,
}: InlineNoticeProps) {
  const toneStyles = useToneStyles();
  const textToneStyles = useTextToneStyles();
  return (
    <View
      style={[styles.notice, toneStyles[tone], style]}
      accessibilityRole={tone === "danger" ? "alert" : undefined}
      testID={testID}
    >
      <View style={styles.copy}>
        {title ? <Text style={[styles.title, textToneStyles[tone]]}>{title}</Text> : null}
        <Text style={[styles.message, textToneStyles[tone]]}>{message}</Text>
      </View>
      {action}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    minHeight: controlSizes.default,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    borderLeftWidth: 3,
    borderRadius: radii.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  copy: { flex: 1 },
  title: { ...typography.label, marginBottom: spacing.xxs },
  message: { ...typography.metadata },
});

const useToneStyles = createThemedStyles(() => ({
  info: { backgroundColor: colors.infoSoft, borderLeftColor: colors.info },
  success: { backgroundColor: colors.successSoft, borderLeftColor: colors.success },
  warning: { backgroundColor: colors.warningSoft, borderLeftColor: colors.warning },
  danger: { backgroundColor: colors.dangerSoft, borderLeftColor: colors.danger },
}));

const useTextToneStyles = createThemedStyles(() => ({
  info: { color: colors.primaryDark },
  success: { color: colors.success },
  warning: { color: colors.warningTextStrong },
  danger: { color: colors.danger },
}));
