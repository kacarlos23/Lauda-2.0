import React from "react";
import { StyleProp, View, ViewProps, ViewStyle } from "react-native";
import { spacing } from "../../theme";
import { uiPatterns } from "./patterns";
import { createThemedStyles } from "../../hooks/useThemedStyles";

type CardProps = ViewProps & {
  children: React.ReactNode;
  padded?: boolean;
  style?: StyleProp<ViewStyle>;
};

export function Card({ children, padded = true, style, ...props }: CardProps) {
  const styles = useStyles();
  return (
    <View style={[styles.card, padded && styles.padded, style]} {...props}>
      {children}
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  card: {
    ...uiPatterns.surface,
  },
  padded: {
    padding: spacing.xl,
  },
}));
