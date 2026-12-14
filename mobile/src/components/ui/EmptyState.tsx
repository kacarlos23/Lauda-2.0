import React from "react";
import { StyleProp, Text, View, ViewStyle } from "react-native";
import { colors, spacing, typography } from "../../theme";
import { createThemedStyles } from "../../hooks/useThemedStyles";

type EmptyStateProps = {
  title: string;
  description?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

export function EmptyState({ title, description, icon, action, style, testID }: EmptyStateProps) {
  const styles = useStyles();
  return (
    <View style={[styles.empty, style]} testID={testID}>
      {icon}
      <Text style={styles.title}>{title}</Text>
      {description ? <Text style={styles.description}>{description}</Text> : null}
      {action}
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  empty: {
    backgroundColor: colors.surface,
    paddingVertical: spacing.xxl,
    paddingHorizontal: spacing.lg,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: colors.line,
    alignItems: "flex-start",
    gap: spacing.sm,
  },
  title: { ...typography.sectionTitle, color: colors.ink },
  description: { ...typography.subtitle, color: colors.muted, maxWidth: 560 },
}));
