import { useCallback } from "react";
import { BackHandler, Text, TouchableOpacity } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import type { Href } from "expo-router";
import { ArrowLeft } from "lucide-react-native";
import { goBackTo } from "../utils/navigation";
import { requestFormNavigation } from "../navigation/formExitGuard";
import {
  colors,
  controlSizes,
  fontSizes,
  fontWeights,
  iconSizes,
  radii,
  spacing,
} from "../theme";
import { createThemedStyles } from "../hooks/useThemedStyles";

type Props = {
  href: Href;
  label?: string;
  compact?: boolean;
};

export function AppBackButton({ href, label = "Voltar", compact = false }: Props) {
  const styles = useStyles();
  const router = useRouter();
  useFocusEffect(useCallback(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      requestFormNavigation(() => goBackTo(router, href));
      return true;
    });
    return () => subscription.remove();
  }, [href, router]));

  return (
    <TouchableOpacity
      style={[styles.button, compact && styles.compact]}
      onPress={() => requestFormNavigation(() => goBackTo(router, href))}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={compact ? "app-back-button-compact" : "app-back-button"}
    >
      <ArrowLeft color={colors.primary} size={compact ? iconSizes.s23 : iconSizes.s18} strokeWidth={2.4} />
      {!compact ? <Text style={styles.label}>{label}</Text> : null}
    </TouchableOpacity>
  );
}

const useStyles = createThemedStyles(() => ({
  button: { alignSelf: "flex-start", minHeight: controlSizes.medium, flexDirection: "row", alignItems: "center", gap: spacing.sm, backgroundColor: colors.primarySoft, borderRadius: radii.md, paddingHorizontal: spacing.md },
  compact: { width: 42, paddingHorizontal: 0, justifyContent: "center" },
  label: { color: colors.primary, fontSize: fontSizes.s15, fontWeight: fontWeights.extrabold },
}));
