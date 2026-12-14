import { useDockContentClearance } from "../../../../src/navigation/stagingDockClearance";
import { uiPatterns } from "../../../../src/components/ui/patterns";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, RefreshControl, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Redirect, useLocalSearchParams, useRouter } from "expo-router";
import { Plus, User as UserIcon } from "lucide-react-native";
import { ministryApi } from "../../../../src/services/ministryApi";
import { useAuthStore } from "../../../../src/store/authStore";
import { MemberStatus, MinistryMember } from "../../../../src/types";
import {
  colors,
  controlSizes,
  fontSizes,
  fontWeights,
  iconSizes,
  radii,
  screen,
  spacing,
} from "../../../../src/theme";
import { AppBackButton } from "../../../../src/components/AppBackButton";
import { Button, EmptyState, ErrorBanner, LoadingState, MemberStatusBadge, SearchField } from "../../../../src/components/ui";
import { can, canAccessMinistries } from "../../../../src/utils/permissions";
import { nav } from "../../../../src/navigation/routes";
import { createThemedStyles } from "../../../../src/hooks/useThemedStyles";

const statuses: Array<MemberStatus | "ALL"> = ["ALL", "ACTIVE", "INACTIVE"];

function statusLabel(status: string) {
  const labels: Record<string, string> = {
    ALL: "Todos",
    PENDING: "Vínculo pendente",
    ACTIVE: "Vinculado",
    INACTIVE: "Inativo",
  };
  return labels[status] ?? status;
}

export default function MinistryMembersScreen() {
  const styles = useStyles();
  const withDockClearance = useDockContentClearance();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuthStore();
  const [members, setMembers] = useState<MinistryMember[]>([]);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [status, setStatus] = useState<MemberStatus | "ALL">("ALL");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canOpenMinistries = canAccessMinistries(user);
  const requestIdRef = useRef(0);

  useEffect(() => {
    const normalized = search.trim();
    if (!normalized) {
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(normalized);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  const loadMembers = useCallback(
    async (nextPage = 1) => {
      if (!canOpenMinistries || !id) {
        setLoading(false);
        setRefreshing(false);
        return;
      }

      const requestId = ++requestIdRef.current;
      try {
        setError(null);
        const response = await ministryApi.listMembers(id, {
          search: debouncedSearch || undefined,
          status: status === "ALL" ? undefined : status,
          page: nextPage,
          limit: 20,
        });
        if (requestId !== requestIdRef.current) return;
        setMembers((current) => (nextPage === 1 ? response.items : [...current, ...response.items]));
        setPage(response.pagination.page);
        setTotalPages(response.pagination.totalPages);
      } catch (err) {
        if (requestId !== requestIdRef.current) return;
        setError(err instanceof Error ? err.message : "Não foi possível carregar membros.");
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [canOpenMinistries, id, debouncedSearch, status]
  );

  useEffect(() => {
    if (!canOpenMinistries) return;
    setLoading(true);
    void loadMembers(1);
  }, [canOpenMinistries, loadMembers]);

  if (!canOpenMinistries) {
    return <Redirect href={nav.home} />;
  }

  const handleRefresh = () => {
    setRefreshing(true);
    loadMembers(1);
  };

  return (
    <SafeAreaView style={styles.safe} edges={["left", "right"]}>
      <View style={styles.topBar}>
        <AppBackButton href={nav.ministryDetail(id)} compact />
        <Text style={styles.title}>Membros</Text>
        {can(user, "ministry:assign_members") ? (
          <TouchableOpacity
            onPress={() => router.push(nav.ministryAssign(id))}
            style={styles.iconBtn}
            accessibilityRole="button"
          >
            <Plus color={colors.primary} size={iconSizes.s22} />
          </TouchableOpacity>
        ) : null}
      </View>

      <FlatList
        data={members}
        keyExtractor={(item) => item.id}
        contentContainerStyle={withDockClearance(styles.list)}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} colors={[colors.primary]} />}
        ListHeaderComponent={
          <View style={styles.filters}>
            <SearchField
              value={search}
              onChangeText={setSearch}
              placeholder="Buscar por nome ou e-mail"
              accessibilityLabel="Buscar membros do ministério"
              containerStyle={styles.searchField}
            />
            <View style={styles.chips}>
              {statuses.map((item) => (
                <TouchableOpacity
                  key={item}
                  style={[styles.chip, status === item && styles.chipActive]}
                  onPress={() => setStatus(item)}
                  accessibilityRole="button"
                >
                  <Text style={[styles.chipText, status === item && styles.chipTextActive]}>{statusLabel(item)}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <ErrorBanner
              message={error}
              style={styles.errorText}
              action={<Button title="Tentar novamente" variant="secondary" onPress={() => loadMembers(1)} />}
            />
          </View>
        }
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={styles.avatar}>
              <UserIcon color={colors.primary} size={iconSizes.s20} />
            </View>
            <View style={styles.info}>
              <View style={styles.row}>
                <Text style={styles.name}>{item.user.name}</Text>
                <MemberStatusBadge status={item.status} label={statusLabel(item.status)} />
              </View>
              <Text style={styles.email}>{item.user.email}</Text>
              {item.role ? <Text style={styles.meta}>{item.role}</Text> : null}
              {item.skills.length ? <Text style={styles.skills}>{item.skills.join(", ")}</Text> : null}
              {item.isLeader ? <Text style={styles.leader}>Líder</Text> : null}
            </View>
          </View>
        )}
        ListEmptyComponent={
          loading ? (
            <LoadingState centered={false} message="Carregando membros..." style={styles.loader} />
          ) : (
            <EmptyState
              title="Nenhum membro encontrado"
              description="Ajuste os filtros ou vincule membros a este ministério."
              style={styles.emptyState}
            />
          )
        }
        onEndReached={() => {
          if (!loading && page < totalPages) loadMembers(page + 1);
        }}
        onEndReachedThreshold={0.4}
      />
    </SafeAreaView>
  );
}

const useStyles = createThemedStyles(() => ({
  safe: { flex: 1, backgroundColor: colors.background },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
  },
  iconBtn: { padding: spacing.sm },
  title: { ...uiPatterns.pageTitle },
  list: { padding: spacing.xl, paddingBottom: screen.contentBottomPadding },
  filters: { marginBottom: spacing.lg },
  searchField: { marginBottom: spacing.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    minHeight: controlSizes.compact,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    alignItems: "center",
    justifyContent: "center",
  },
  chipActive: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  chipText: { color: colors.text, fontSize: fontSizes.s13, fontWeight: fontWeights.extrabold },
  chipTextActive: { color: colors.primary },
  card: { ...uiPatterns.dataCard, flexDirection: "row", marginBottom: spacing.sm },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: radii.pill,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
    marginRight: spacing.md,
  },
  info: { flex: 1 },
  row: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: spacing.md },
  name: { flex: 1, color: colors.ink, fontSize: fontSizes.s16, fontWeight: fontWeights.extrabold },
  email: { color: colors.muted, fontSize: fontSizes.s13, marginTop: spacing.xxs },
  meta: { color: colors.text, fontSize: fontSizes.s14, fontWeight: fontWeights.bold, marginTop: spacing.xs },
  skills: { color: colors.text, fontSize: fontSizes.s13, marginTop: spacing.xs },
  badge: { color: colors.primary, fontSize: fontSizes.s11, fontWeight: fontWeights.extrabold, textTransform: "uppercase" },
  leader: { color: colors.primary, fontSize: fontSizes.s12, fontWeight: fontWeights.extrabold, marginTop: spacing.xs },
  loader: { marginTop: spacing.xl },
  emptyState: { marginTop: spacing.xl },
  emptyText: { color: colors.muted, textAlign: "center", marginTop: spacing.xl },
  errorText: { color: colors.danger, fontSize: fontSizes.s14, fontWeight: fontWeights.bold, marginTop: spacing.md },
}));
