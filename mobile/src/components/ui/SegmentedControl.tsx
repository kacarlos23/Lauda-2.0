import React from "react";
import { Text, TouchableOpacity, View } from "react-native";
import { colors, controlSizes, radii, spacing, typography } from "../../theme";
import { createThemedStyles } from "../../hooks/useThemedStyles";

type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  disabled?: boolean;
};

type SegmentedControlProps<T extends string> = {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  accessibilityLabel?: string;
};

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  accessibilityLabel = "Seletor",
}: SegmentedControlProps<T>) {
  const styles = useStyles();
  return (
    <View style={styles.control} accessibilityRole="tablist" accessibilityLabel={accessibilityLabel}>
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <TouchableOpacity
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected, disabled: option.disabled }}
            disabled={option.disabled}
            activeOpacity={0.74}
            style={[styles.option, selected && styles.optionSelected, option.disabled && styles.disabled]}
            onPress={() => onChange(option.value)}
          >
            <Text style={[styles.label, selected && styles.labelSelected]}>{option.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  control: {
    minHeight: controlSizes.default,
    flexDirection: "row",
    padding: spacing.xs,
    borderRadius: radii.lg,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.line,
  },
  option: {
    minHeight: 34,
    flex: 1,
    paddingHorizontal: spacing.md,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.sm,
  },
  optionSelected: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineStrong,
  },
  label: { ...typography.label, color: colors.muted },
  labelSelected: { color: colors.primaryDark },
  disabled: { opacity: 0.48 },
}));
