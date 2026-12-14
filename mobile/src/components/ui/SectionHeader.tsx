import React from "react";
import { StyleProp, Text, View, ViewStyle } from "react-native";
import { colors, spacing, typography } from "../../theme";
import { createThemedStyles } from "../../hooks/useThemedStyles";

type SectionHeaderProps = {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  variant?: "page" | "section";
  style?: StyleProp<ViewStyle>;
};

export function SectionHeader({ title, subtitle, action, variant = "page", style }: SectionHeaderProps) {
  const styles = useStyles();
  return (
    <View style={[styles.header, style]}>
      <View style={styles.textGroup}>
        <Text style={[styles.title, variant === "section" && styles.sectionTitle]}>{title}</Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {action}
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: spacing.md,
    marginBottom: spacing.xl,
  },
  textGroup: { flexShrink: 1, minWidth: 0 },
  title: { ...typography.screenTitle, color: colors.ink, marginBottom: spacing.xs },
  sectionTitle: { ...typography.sectionTitle, letterSpacing: 0 },
  subtitle: { ...typography.subtitle, color: colors.muted },
}));
