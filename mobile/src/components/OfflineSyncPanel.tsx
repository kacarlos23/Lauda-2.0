import React from "react";
import { Text, View } from "react-native";
import { useRouter } from "expo-router";
import { AlertTriangle, CloudDownload, HardDrive, RefreshCw } from "lucide-react-native";
import { useOfflineStore } from "../features/offline/offlineStore";
import { isSilentOfflinePlatform } from "../features/offline/platform";
import { requestFormNavigation } from "../navigation/formExitGuard";
import { nav } from "../navigation/routes";
import { useAuthStore } from "../store/authStore";
import { colors, iconSizes, radii, spacing, typography } from "../theme";
import { Badge, Button, type BadgeTone } from "./ui";
import { uiPatterns } from "./ui/patterns";
import { createThemedStyles } from "../hooks/useThemedStyles";

type OfflineSyncPanelProps = {
  variant?: "card" | "compact";
  testIDPrefix?: string;
};

const dateTimeFormatter = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function formatTimestamp(iso: string | null): string {
  if (!iso) return "Nunca preparado";
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? "Desconhecido" : dateTimeFormatter.format(parsed);
}

function statusBadgeInfo(params: {
  isPrepared: boolean;
  isOnline: boolean;
  isPreparing: boolean;
  isSyncing: boolean;
  sessionLocked: boolean;
  quotaWarning: boolean;
  conflictCount: number;
  pendingCount: number;
}): { label: string; tone: BadgeTone } {
  if (params.sessionLocked) return { label: "Sessão expirada", tone: "danger" };
  if (params.quotaWarning) return { label: "Espaço limitado", tone: "danger" };
  if (params.isPreparing) return { label: "Preparando...", tone: "info" };
  if (params.isSyncing) return { label: "Sincronizando...", tone: "info" };
  if (!params.isOnline) return { label: "Offline", tone: "warning" };
  if (params.conflictCount > 0) return { label: `${params.conflictCount} conflito(s)`, tone: "warning" };
  if (params.pendingCount > 0) return { label: `${params.pendingCount} pendente(s)`, tone: "info" };
  if (params.isPrepared) return { label: "Pronto offline", tone: "success" };
  return { label: "Não preparado", tone: "neutral" };
}

export function OfflineSyncPanel({
  variant = "card",
  testIDPrefix = "offline",
}: OfflineSyncPanelProps) {
  const styles = useStyles();
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const {
    isOnline,
    isPrepared,
    isPreparing,
    isSyncing,
    sessionLocked,
    quotaWarning,
    lastSyncAt,
    offlineExpiresAt,
    pendingCount,
    conflictCount,
    recordCounts,
    pendingOperations,
    lastError,
    prepareOffline,
    syncNow,
  } = useOfflineStore();

  if (isSilentOfflinePlatform() || !user?.tenantId) {
    return null;
  }

  const badge = statusBadgeInfo({
    isPrepared,
    isOnline,
    isPreparing,
    isSyncing,
    sessionLocked,
    quotaWarning,
    conflictCount,
    pendingCount,
  });

  const busy = isPreparing || isSyncing;
  const cachedSongs = recordCounts.song ?? 0;
  const cachedSchedules = recordCounts.schedule ?? 0;
  const issueOps = pendingOperations.filter((op) => op.status === "blocked" || op.status === "invalid");

  if (variant === "compact") {
    return (
      <View style={styles.compactCard} testID={`${testIDPrefix}-panel`}>
        <View style={styles.compactHeader}>
          <View style={styles.titleRow}>
            <HardDrive color={colors.primary} size={iconSizes.s18} strokeWidth={2.2} />
            <Text style={styles.compactTitle}>Modo offline</Text>
          </View>
          <Badge label={badge.label} tone={badge.tone} testID={`${testIDPrefix}-badge`} />
        </View>

        <Text style={styles.metaText}>
          {isPrepared
            ? `${cachedSongs} músicas · ${cachedSchedules} escalas · Atualizado em ${formatTimestamp(lastSyncAt)}`
            : "Prepare os dados enquanto estiver conectado para consultar cifras e escalas sem internet."}
        </Text>

        <View style={styles.actionsRow}>
          <Button
            title={isPrepared ? "Sincronizar" : "Preparar modo offline"}
            variant="secondary"
            size="sm"
            loading={busy}
            disabled={!isOnline || sessionLocked}
            testID={isPrepared ? `${testIDPrefix}-sync` : `${testIDPrefix}-prepare`}
            onPress={() => void (isPrepared ? syncNow() : prepareOffline())}
          />
          {conflictCount > 0 ? (
            <Button
              title={`Revisões (${conflictCount})`}
              variant="secondary"
              size="sm"
              testID={`${testIDPrefix}-conflicts`}
              onPress={() => requestFormNavigation(() => router.push(nav.conflicts))}
            />
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.card} testID={`${testIDPrefix}-panel`}>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <View style={styles.iconBox}>
            <HardDrive color={colors.primary} size={iconSizes.s22} strokeWidth={2.2} />
          </View>
          <View style={styles.copy}>
            <Text style={styles.title}>Modo offline e sincronização</Text>
            <Text style={styles.subtitle}>
              Armazene cifras, escalas e ordens de culto localmente para uso sem conexão.
            </Text>
          </View>
        </View>
        <Badge label={badge.label} tone={badge.tone} testID={`${testIDPrefix}-badge`} />
      </View>

      <View style={styles.statsGrid}>
        <View style={styles.statBox}>
          <Text style={styles.statLabel}>Última sincronização</Text>
          <Text style={styles.statValue}>{formatTimestamp(lastSyncAt)}</Text>
        </View>
        <View style={styles.statBox}>
          <Text style={styles.statLabel}>Validade offline</Text>
          <Text style={styles.statValue}>
            {offlineExpiresAt ? formatTimestamp(offlineExpiresAt) : "—"}
          </Text>
        </View>
        <View style={styles.statBox}>
          <Text style={styles.statLabel}>Cache local</Text>
          <Text style={styles.statValue}>{cachedSongs} músicas · {cachedSchedules} escalas</Text>
        </View>
        <View style={styles.statBox}>
          <Text style={styles.statLabel}>Fila / Revisões</Text>
          <Text style={styles.statValue}>{pendingCount} pendente(s) · {conflictCount} revisão(ões)</Text>
        </View>
      </View>

      {lastError ? (
        <View style={styles.alertBox}>
          <AlertTriangle color={colors.danger} size={iconSizes.s16} />
          <Text style={styles.alertText}>{lastError}</Text>
        </View>
      ) : null}

      {issueOps.length > 0 ? (
        <View style={styles.issueList}>
          {issueOps.slice(0, 3).map((op) => (
            <Text key={op.operationId} style={styles.issueText}>
              • {op.label}: {op.lastError ?? "Bloqueada na sincronização."}
            </Text>
          ))}
        </View>
      ) : null}

      <View style={styles.actionsRow}>
        <Button
          title={isPrepared ? "Atualizar base offline" : "Preparar modo offline"}
          icon={<CloudDownload size={iconSizes.s16} strokeWidth={2.3} />}
          variant="primary"
          size="sm"
          loading={isPreparing}
          disabled={!isOnline || isSyncing || sessionLocked}
          testID={`${testIDPrefix}-prepare`}
          onPress={() => void prepareOffline()}
        />
        <Button
          title="Sincronizar agora"
          icon={<RefreshCw size={iconSizes.s16} strokeWidth={2.3} />}
          variant="secondary"
          size="sm"
          loading={isSyncing}
          disabled={!isOnline || isPreparing || sessionLocked || (!isPrepared && pendingCount === 0)}
          testID={`${testIDPrefix}-sync`}
          onPress={() => void syncNow()}
        />
        <Button
          title={conflictCount > 0 ? `Revisões pendentes (${conflictCount})` : "Revisões pendentes"}
          variant="secondary"
          size="sm"
          testID={`${testIDPrefix}-conflicts`}
          onPress={() => requestFormNavigation(() => router.push(nav.conflicts))}
        />
      </View>
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  card: {
    ...uiPatterns.section,
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  compactCard: {
    ...uiPatterns.section,
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  headerRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  compactHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    flex: 1,
    minWidth: 220,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  iconBox: {
    width: 44,
    height: 44,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: { flex: 1 },
  title: { ...typography.cardTitle, color: colors.ink },
  compactTitle: { ...typography.label, color: colors.ink },
  subtitle: { ...typography.metadata, color: colors.text, marginTop: spacing.xxs },
  metaText: { ...typography.metadata, color: colors.muted },
  statsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  statBox: {
    flexGrow: 1,
    flexBasis: 160,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.line,
  },
  statLabel: { ...typography.metadata, color: colors.muted },
  statValue: { ...typography.label, color: colors.ink, marginTop: spacing.xxs },
  alertBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.dangerSoft,
  },
  alertText: { ...typography.metadata, color: colors.danger, flex: 1 },
  issueList: {
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.warningSoft,
    gap: spacing.xs,
  },
  issueText: { ...typography.metadata, color: colors.warningTextStrong },
  actionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.sm,
  },
}));
