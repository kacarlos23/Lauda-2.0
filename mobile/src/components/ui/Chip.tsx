import React from "react";
import { StyleProp, Text, TextStyle, TouchableOpacity, TouchableOpacityProps, ViewStyle } from "react-native";
import { colors, controlSizes, radii, spacing, typography } from "../../theme";
import { createThemedStyles } from "../../hooks/useThemedStyles";

type ChipProps = TouchableOpacityProps & {
  label: string;
  active?: boolean;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
};

export function Chip({ label, active = false, style, textStyle, accessibilityRole = "button", ...props }: ChipProps) {
  const styles = useStyles();
  return (
    <TouchableOpacity
      accessibilityRole={accessibilityRole}
      style={[styles.chip, active && styles.active, style]}
      {...props}
    >
      <Text style={[styles.text, active && styles.activeText, textStyle]}>{label}</Text>
    </TouchableOpacity>
  );
}

const useStyles = createThemedStyles(() => ({
  chip: {
    minHeight: controlSizes.compact,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: spacing.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
  active: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  text: { ...typography.label, color: colors.text },
  activeText: { color: colors.primary },
}));
