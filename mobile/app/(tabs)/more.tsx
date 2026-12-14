import { uiPatterns } from "../../src/components/ui/patterns";
import React, { useMemo } from "react";
import { Text, TouchableOpacity, View } from "react-native";
import { useRouter } from "expo-router";
import { Compass, Settings2 } from "lucide-react-native";
import { Screen, SectionHeader } from "../../src/components/ui";
import { InstallAppPanel } from "../../src/features/install/InstallAppPanel";
import { OfflineSyncPanel } from "../../src/components/OfflineSyncPanel";
import { useOnboardingStore } from "../../src/features/onboarding/onboardingStore";
import { useAuthStore } from "../../src/store/authStore";
import { colors, controlSizes, iconSizes, radii, spacing, typography } from "../../src/theme";
import { formatRoleLabel } from "../../src/utils/permissions";
import { hrefForNavigationItem, navigationItemsFor } from "../../src/navigation/manifest";
import { nav } from "../../src/navigation/routes";
import { createThemedStyles } from "../../src/hooks/useThemedStyles";

export default function MoreScreen() {
  const styles = useStyles();
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const startReview = useOnboardingStore((state) => state.startReview);
  const shortcuts = useMemo(() => navigationItemsFor("mobile-more", user), [user]);

  const handleReviewTutorial = () => {
    startReview(user);
    router.push(nav.home);
  };

  return (
    <Screen scroll testID="more-screen">
      <View style={styles.header}>
        <Text style={styles.eyebrow}>Acesso</Text>
        <Text style={styles.title}>Mais recursos</Text>
        <Text style={styles.subtitle}>Atalhos mobile para telas administrativas e utilitárias.</Text>
        <View style={styles.rolePill}>
          <Settings2 color={colors.primary} size={iconSizes.s16} strokeWidth={2.4} />
          <Text style={styles.roleText}>{formatRoleLabel(user?.role)}</Text>
        </View>
      </View>

      <InstallAppPanel variant="card" testIDPrefix="more-install" />
      <OfflineSyncPanel variant="card" testIDPrefix="more-offline" />

      <View style={styles.section}>
        <SectionHeader title="Atalhos" subtitle="Tudo que existe no desktop e precisa ficar acessível no mobile." />
        <View style={styles.list}>
          {shortcuts.map((shortcut) => (
            <TouchableOpacity
              key={shortcut.id}
              style={styles.card}
              onPress={() => router.push(hrefForNavigationItem(shortcut))}
              accessibilityRole="button"
              accessibilityLabel={`Abrir ${shortcut.label}`}
            >
              <View style={styles.iconBox}>
                <shortcut.Icon color={colors.primary} size={iconSizes.s22} strokeWidth={2.4} />
              </View>
              <View style={styles.copy}>
                <Text style={styles.cardTitle}>{shortcut.label}</Text>
                <Text style={styles.cardDescription}>{shortcut.description}</Text>
              </View>
            </TouchableOpacity>
          ))}
          <TouchableOpacity
            style={styles.card}
            onPress={handleReviewTutorial}
            accessibilityRole="button"
            accessibilityLabel="Rever tutorial"
            testID="more-review-tutorial"
          >
            <View style={styles.iconBox}>
              <Compass color={colors.primary} size={iconSizes.s22} strokeWidth={2.4} />
            </View>
            <View style={styles.copy}>
              <Text style={styles.cardTitle}>Rever tutorial</Text>
              <Text style={styles.cardDescription}>
                Reveja as abas disponíveis e como vincular seu instrumento ou cargo.
              </Text>
            </View>
          </TouchableOpacity>
        </View>
      </View>
    </Screen>
  );
}

const useStyles = createThemedStyles(() => ({
  header: { marginBottom: spacing.xl },
  eyebrow: { ...typography.eyebrow, color: colors.accentText, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: spacing.xs },
  title: { ...uiPatterns.pageTitle, marginBottom: spacing.xs },
  subtitle: { ...uiPatterns.subtitle },
  rolePill: {
    marginTop: spacing.md,
    alignSelf: "flex-start",
    minHeight: 38,
    borderRadius: radii.pill,
    backgroundColor: colors.primarySoft,
    paddingHorizontal: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  roleText: { ...typography.label, color: colors.primaryDark },
  section: { gap: spacing.md },
  list: { ...uiPatterns.surface, overflow: "hidden" },
  card: { ...uiPatterns.listRow, flexDirection: "row", alignItems: "center", gap: spacing.md },
  iconBox: {
    width: controlSizes.default,
    height: controlSizes.default,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: { flex: 1, minWidth: 0 },
  cardTitle: { ...typography.cardTitle, color: colors.ink, marginBottom: spacing.xs },
  cardDescription: { ...typography.metadata, color: colors.text },
}));
