import React from "react";
import { StyleProp, View, ViewStyle } from "react-native";
import { colors, radii } from "../../theme";
import { createThemedStyles } from "../../hooks/useThemedStyles";

type SkeletonProps = {
  width?: number | `${number}%`;
  height?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

export function Skeleton({ width = "100%", height = 14, style, testID }: SkeletonProps) {
  const styles = useStyles();
  return <View style={[styles.skeleton, { width, height }, style]} testID={testID} />;
}

const useStyles = createThemedStyles(() => ({
  skeleton: {
    borderRadius: radii.sm,
    backgroundColor: colors.line,
    opacity: 0.68,
  },
}));
