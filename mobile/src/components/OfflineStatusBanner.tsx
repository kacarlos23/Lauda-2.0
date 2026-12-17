import React from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import { AlertTriangle, CloudOff, Lock, RefreshCw } from "lucide-react-native";
import { useOfflineStore } from "../features/offline/offlineStore";
import { isSilentOfflinePlatform } from "../features/offline/platform";
import { requestFormNavigation } from "../navigation/formExitGuard";
import { nav } from "../navigation/routes";
import { useAuthStore } from "../store/authStore";
import { colors, iconSizes, radii, spacing, typography } from "../theme";
import { Button } from "./ui";
import { createThemedStyles } from "../hooks/useThemedStyles";

export function OfflineStatusBanner() {
  const styles = useStyles();
  const router = useRouter();
  const tenantId = useAuthStore((state) => state.user?.tenantId);
  const {
    status,
    isOnline,
    isSyncing,
    sessionLocked,
    quotaWarning,
    pendingCount,
    conflictCount,
    syncNow,
  } = useOfflineStore();

  if (!tenantId) return null;

  const silentNative = isSilentOfflinePlatform();
  const hasUrgentState = silentNative
    ? sessionLocked || quotaWarning || conflictCount > 0
    : !isOnline ||
      isSyncing ||
      pendingCount > 0 ||
      conflictCount > 0 ||
      sessionLocked ||
      quotaWarning ||
      status === "expired";

  if (!hasUrgentState) {
    return null;
  }

  let title = "Modo offline ativo";
  let subtitle = "Alterações serão salvas localmente neste aparelho.";
  let tone: "warning" | "danger" | "info" = "warning";
  let icon = <CloudOff color={colors.warningTextStrong} size={iconSizes.s18} />;

  if (sessionLocked) {
    tone = "danger";
    icon = <Lock color={colors.danger} size={iconSizes.s18} />;
    title = "Sessão expirada com alterações locais";
    subtitle = "Entre novamente para sincronizar os envios pendentes.";
  } else if (quotaWarning) {
    tone = "danger";
    icon = <AlertTriangle color={colors.danger} size={iconSizes.s18} />;
    title = "Espaço local limitado";
    subtitle = "Sincronize assim que possível para evitar falhas de armazenamento.";
  } else if (status === "expired") {
    tone = "warning";
    icon = <AlertTriangle color={colors.warningTextStrong} size={iconSizes.s18} />;
    title = "Janela offline expirada";
    subtitle = "Conecte-se à internet e toque em sincronizar para renovar os dados.";
  } else if (!isOnline) {
    tone = "warning";
    icon = <CloudOff color={colors.warningTextStrong} size={iconSizes.s18} />;
    title = "Sem conexão (modo offline)";
    subtitle =
      pendingCount > 0
        ? `${pendingCount} alteração(ões) aguardando conexão para envio.`
        : "Consultando e gravando dados no cache local.";
  } else if (isSyncing) {
    tone = "info";
    icon = <RefreshCw color={colors.info} size={iconSizes.s18} />;
    title = "Sincronizando alterações";
    subtitle =
      pendingCount > 0
        ? `Enviando ${pendingCount} alteração(ões) pendente(s)...`
        : "Atualizando base local com o servidor...";
  } else if (conflictCount > 0) {
    tone = "warning";
    icon = <AlertTriangle color={colors.warningTextStrong} size={iconSizes.s18} />;
    title = `${conflictCount} revisão(ões) pendente(s)`;
    subtitle = "Alterações simultâneas aguardam decisão antes da sincronização final.";
  } else if (pendingCount > 0) {
    tone = "info";
    icon = <RefreshCw color={colors.info} size={iconSizes.s18} />;
    title = `${pendingCount} alteração(ões) na fila`;
    subtitle = "Toque em sincronizar agora para enviar ao servidor.";
  }

  return (
    <View
      testID="offline-status-banner"
      style={[
        styles.banner,
        tone === "danger"
          ? styles.bannerDanger
          : tone === "info"
            ? styles.bannerInfo
            : styles.bannerWarning,
      ]}
    >
      <View style={styles.left}>
        {icon}
        <View style={styles.copy}>
          <Text
            style={[
              styles.title,
              tone === "danger"
                ? styles.titleDanger
                : tone === "info"
                  ? styles.titleInfo
                  : styles.titleWarning,
            ]}
          >
            {title}
          </Text>
          <Text style={styles.subtitle}>{subtitle}</Text>
        </View>
      </View>

      <View style={styles.actions}>
        {conflictCount > 0 ? (
          <Button
            title="Revisar"
            variant="secondary"
            size="sm"
            testID="offline-banner-conflicts-btn"
            onPress={() => requestFormNavigation(() => router.push(nav.conflicts))}
          />
        ) : null}
        {!silentNative && isOnline && !isSyncing && !sessionLocked && (pendingCount > 0 || status === "expired") ? (
          <Button
            title="Sincronizar"
            variant="secondary"
            size="sm"
            testID="offline-banner-sync-btn"
            onPress={() => void syncNow({ forceBootstrap: status === "expired" })}
          />
        ) : null}
      </View>
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  banner: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  bannerWarning: {
    backgroundColor: colors.warningSoft,
    borderBottomColor: colors.warningHighlight,
  },
  bannerDanger: {
    backgroundColor: colors.dangerSoft,
    borderBottomColor: colors.dangerOnDark,
  },
  bannerInfo: {
    backgroundColor: colors.infoSoft,
    borderBottomColor: colors.primarySoftBorder,
  },
  left: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flex: 1,
    minWidth: 200,
  },
  copy: { flex: 1 },
  title: { ...typography.label },
  titleWarning: { color: colors.warningTextStrong },
  titleDanger: { color: colors.danger },
  titleInfo: { color: colors.info },
  subtitle: { ...typography.metadata, color: colors.text },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
}));
