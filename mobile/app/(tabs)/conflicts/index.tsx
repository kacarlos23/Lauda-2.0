import React, { useCallback, useRef, useState } from "react";
import { Text, TouchableOpacity, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { AlertTriangle, ChevronRight, RefreshCw } from "lucide-react-native";
import {
  Badge,
  Button,
  Chip,
  EmptyState,
  ErrorBanner,
  LoadingState,
  Screen,
  type BadgeTone,
} from "../../../src/components/ui";
import { uiPatterns } from "../../../src/components/ui/patterns";
import { isNetworkError, readNavigatorOnline } from "../../../src/features/offline/connectivity";
import type { SyncConflictReason, SyncConflictStatus, SyncConflictSummary } from "../../../src/features/offline/contracts";
import { useOfflineStore } from "../../../src/features/offline/offlineStore";
import { syncApi } from "../../../src/features/offline/syncApi";
import { nav } from "../../../src/navigation/routes";
import { colors, iconSizes, radii, spacing, typography } from "../../../src/theme";
import { createThemedStyles } from "../../../src/hooks/useThemedStyles";

type ConflictStatusFilter = "OPEN" | "RESOLVED" | "ALL";

const dateFormatter = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function resourceLabel(resourceType: string): string {
  const labels: Record<string, string> = {
    song: "Música / Cifra",
    artist: "Artista",
    schedule: "Escala",
    worshipOrder: "Ordem de Culto",
  };
  return labels[resourceType] ?? resourceType;
}

function reasonMeta(reason: SyncConflictReason): { label: string; tone: BadgeTone } {
  switch (reason) {
    case "TARGET_DELETED":
      return { label: "Item excluído no servidor", tone: "danger" };
    case "UNIQUE_COLLISION":
      return { label: "Conflito de duplicidade", tone: "warning" };
    default:
      return { label: "Alterado simultaneamente", tone: "warning" };
  }
}

function statusMeta(status: SyncConflictStatus): { label: string; tone: BadgeTone } {
  switch (status) {
    case "OPEN":
      return { label: "Pendente", tone: "warning" };
    case "RESOLVED_KEEP_CURRENT":
      return { label: "Versão atual mantida", tone: "info" };
    case "RESOLVED_APPLY_PROPOSAL":
      return { label: "Proposta aplicada", tone: "success" };
    case "RESOLVED_MERGE":
      return { label: "Mesclado", tone: "success" };
    case "DISMISSED":
      return { label: "Dispensado", tone: "neutral" };
  }
}

export default function ConflictsScreen() {
  const styles = useStyles();
  const router = useRouter();
  const refreshLocalState = useOfflineStore((state) => state.refreshLocalState);
  const [filter, setFilter] = useState<ConflictStatusFilter>("OPEN");
  const filterRef = useRef<ConflictStatusFilter>(filter);
  filterRef.current = filter;
  const [items, setItems] = useState<SyncConflictSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [usingCache, setUsingCache] = useState(false);

  const loadConflicts = useCallback(
    async (options?: { refresh?: boolean; targetFilter?: ConflictStatusFilter }) => {
      const activeFilter = options?.targetFilter ?? filterRef.current;
      if (options?.refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      try {
        if (!readNavigatorOnline()) {
          throw new Error("offline");
        }
        const rows = await syncApi.listConflicts({ status: activeFilter, limit: 100 });
        setItems(rows);
        setUsingCache(false);
        void refreshLocalState();
      } catch (err) {
        const cachedConflicts = useOfflineStore.getState().conflicts;
        if (cachedConflicts.length > 0 && (isNetworkError(err) || !readNavigatorOnline())) {
          const filtered = cachedConflicts.filter((entry) => {
            if (activeFilter === "ALL") return true;
            if (activeFilter === "OPEN") return entry.status === "OPEN";
            return entry.status !== "OPEN";
          });
          setItems(filtered);
          setUsingCache(true);
        } else {
          setError(
            readNavigatorOnline()
              ? err instanceof Error
                ? err.message
                : "Não foi possível carregar as revisões pendentes."
              : "Conecte-se à internet para consultar todas as revisões de conflitos.",
          );
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [refreshLocalState],
  );

  useFocusEffect(
    useCallback(() => {
      void loadConflicts();
    }, [loadConflicts]),
  );

  const handleFilterChange = (nextFilter: ConflictStatusFilter) => {
    filterRef.current = nextFilter;
    setFilter(nextFilter);
    void loadConflicts({ targetFilter: nextFilter });
  };

  return (
    <Screen scroll testID="conflicts-screen">
      <View style={styles.header}>
        <Text style={styles.eyebrow}>Sincronização offline</Text>
        <Text style={styles.title}>Revisões pendentes</Text>
        <Text style={styles.subtitle}>
          Compare edições feitas offline com o estado atual do servidor antes de concluir a sincronização.
        </Text>
      </View>

      <View style={styles.filterRow}>
        <Chip
          label="Abertas"
          active={filter === "OPEN"}
          onPress={() => handleFilterChange("OPEN")}
          testID="conflicts-filter-open"
        />
        <Chip
          label="Resolvidas"
          active={filter === "RESOLVED"}
          onPress={() => handleFilterChange("RESOLVED")}
          testID="conflicts-filter-resolved"
        />
        <Chip
          label="Todas"
          active={filter === "ALL"}
          onPress={() => handleFilterChange("ALL")}
          testID="conflicts-filter-all"
        />
        <Button
          title="Atualizar"
          icon={<RefreshCw size={iconSizes.s15} />}
          variant="secondary"
          size="sm"
          loading={refreshing}
          onPress={() => void loadConflicts({ refresh: true })}
          testID="conflicts-refresh-button"
        />
      </View>

      {usingCache ? (
        <View style={styles.cacheBanner}>
          <AlertTriangle color={colors.warningTextStrong} size={iconSizes.s16} />
          <Text style={styles.cacheBannerText}>
            Exibindo lista salva localmente. Conecte-se para enviar decisões de revisão.
          </Text>
        </View>
      ) : null}

      <ErrorBanner message={error} style={styles.errorBanner} />

      {loading && items.length === 0 ? (
        <LoadingState />
      ) : items.length === 0 ? (
        <EmptyState
          title="Nenhuma revisão nesta lista"
          description={
            filter === "OPEN"
              ? "Todas as alterações offline já estão em dia."
              : "Ainda não há conflitos registrados com este filtro."
          }
        />
      ) : (
        <View style={styles.list}>
          {items.map((item) => {
            const reason = reasonMeta(item.reason);
            const status = statusMeta(item.status);
            return (
              <TouchableOpacity
                key={item.id}
                style={styles.card}
                onPress={() => router.push(nav.conflictDetail(item.id))}
                accessibilityRole="button"
                accessibilityLabel={`Revisar conflito de ${resourceLabel(item.resourceType)}`}
                testID={`conflict-item-${item.id}`}
              >
                <View style={styles.cardMain}>
                  <View style={styles.badgeRow}>
                    <Badge label={resourceLabel(item.resourceType)} tone="primary" />
                    <Badge label={reason.label} tone={reason.tone} />
                    <Badge label={status.label} tone={status.tone} />
                  </View>

                  <Text style={styles.cardTitle}>
                    {item.changedFields.length > 0
                      ? `Campos afetados: ${item.changedFields.join(", ")}`
                      : `Comando: ${item.commandType}`}
                  </Text>

                  <Text style={styles.cardMeta}>
                    Autor: {item.author?.name ?? "Usuário"} · Criado em{" "}
                    {dateFormatter.format(new Date(item.createdAt))}
                    {!item.canResolve && item.status === "OPEN" ? " · Somente leitura" : ""}
                  </Text>
                </View>
                <ChevronRight color={colors.muted} size={iconSizes.s20} />
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </Screen>
  );
}

const useStyles = createThemedStyles(() => ({
  header: { marginBottom: spacing.lg, gap: spacing.xs },
  eyebrow: { ...typography.eyebrow, color: colors.accentText, textTransform: "uppercase" },
  title: { ...uiPatterns.pageTitle },
  subtitle: { ...uiPatterns.subtitle },
  filterRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  cacheBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.warningSoft,
    marginBottom: spacing.md,
  },
  cacheBannerText: { ...typography.metadata, color: colors.warningTextStrong, flex: 1 },
  errorBanner: { marginBottom: spacing.md },
  list: { gap: spacing.md },
  card: {
    ...uiPatterns.section,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  cardMain: { flex: 1, gap: spacing.xs },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  cardTitle: { ...typography.label, color: colors.ink },
  cardMeta: { ...typography.metadata, color: colors.muted },
}));
