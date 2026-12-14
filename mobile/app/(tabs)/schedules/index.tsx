import { useDockContentClearance } from "../../../src/navigation/stagingDockClearance";
import { uiPatterns } from "../../../src/components/ui/patterns";
import { InputControl as TextInput } from "../../../src/components/ui/InputControl";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, FlatList, Modal, Platform, RefreshControl, Text, TouchableOpacity, View } from "react-native";
import { type Href, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { CalendarClock, Plus } from "lucide-react-native";
import { ScheduleCard } from "../../../src/components/schedules/ScheduleCard";
import { musicService } from "../../../src/services/musicService";
import { scheduleService } from "../../../src/services/scheduleService";
import { useAuthStore } from "../../../src/store/authStore";
import { useScheduleStore } from "../../../src/store/scheduleStore";
import { Schedule, ScheduleAssignment } from "../../../src/types";
import { AppInput, Button, Card, Chip, EmptyState, ErrorBanner, FilterButton, FilterPanel, FilterSection, LoadingState, Screen, SectionHeader } from "../../../src/components/ui";
import {
  colors,
  controlSizes,
  fontSizes,
  fontWeights,
  iconSizes,
  lineHeights,
  overlays,
  radii,
  radiusValues,
  screen,
  spacing,
  typography,
} from "../../../src/theme";
import { NO_MINISTRY, emptyScheduleFilters, filterSchedules, hasActiveFilters, ScheduleListFilters, uniqueScheduleMinistries } from "../../../src/utils/listFilters";
import { canManageMusic } from "../../../src/utils/musicPermissions";
import { useResponsiveLayout } from "../../../src/hooks/useResponsiveLayout";
import {
  canAssignScheduleMembers,
  canCreateSchedule,
  canDeleteSchedule,
  canEditSchedule,
  canViewScheduleAdminList,
  canViewScheduleReports,
} from "../../../src/utils/schedulePermissions";
import { nav } from "../../../src/navigation/routes";
import { participationDetails, worshipDateKey } from "../../../src/utils/worshipOrder";
import { createThemedStyles } from "../../../src/hooks/useThemedStyles";

const monthTitle = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" });
const selectedDateTitle = new Intl.DateTimeFormat("pt-BR", {
  weekday: "long",
  day: "2-digit",
  month: "long",
});

function dateKey(value: Date | string) {
  const date = typeof value === "string" ? new Date(value) : value;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function buildCalendarDays(reference: Date) {
  const first = new Date(reference.getFullYear(), reference.getMonth(), 1);
  const last = new Date(reference.getFullYear(), reference.getMonth() + 1, 0);
  const days: Date[] = [];
  for (let day = 1; day <= last.getDate(); day += 1) {
    days.push(new Date(reference.getFullYear(), reference.getMonth(), day));
  }
  return { firstPadding: first.getDay(), days };
}

function newScheduleHref(date: string) {
  return { pathname: nav.scheduleNew, params: { date } } as const;
}

export default function SchedulesScreen() {
  const styles = useStyles();
  const withDockClearance = useDockContentClearance();
  const router = useRouter();
  const routeParams = useLocalSearchParams<{ date?: string | string[]; scheduleId?: string | string[] }>();
  const routeDate = Array.isArray(routeParams.date) ? routeParams.date[0] : routeParams.date;
  const highlightedScheduleId = Array.isArray(routeParams.scheduleId) ? routeParams.scheduleId[0] : routeParams.scheduleId;
  const { isDesktop, isMobile } = useResponsiveLayout();
  const { tenant, user } = useAuthStore();
  const { allSchedules, schedules: myAssignments, loadedRange, loading, refreshing, error, loadSchedules, loadMySchedules, updateScheduleStatus, createSchedule, resolveSubstitution } = useScheduleStore();
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [exportingSongsId, setExportingSongsId] = useState<string | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [declineAssignment, setDeclineAssignment] = useState<ScheduleAssignment | null>(null);
  const [declineReason, setDeclineReason] = useState("");
  const [requestSubstitute, setRequestSubstitute] = useState(false);
  const initialRouteDate = routeDate && /^\d{4}-\d{2}-\d{2}$/.test(routeDate) ? new Date(`${routeDate}T12:00:00`) : new Date();
  const [selectedDate, setSelectedDate] = useState(() => dateKey(initialRouteDate));
  const [month, setMonth] = useState(() => initialRouteDate);
  const [filters, setFilters] = useState<ScheduleListFilters>(emptyScheduleFilters);
  const [draftFilters, setDraftFilters] = useState<ScheduleListFilters>(emptyScheduleFilters);
  const [showFilters, setShowFilters] = useState(false);
  const canManage = canViewScheduleAdminList(user) || canEditSchedule(user);
  const canCreateSchedules = canCreateSchedule(user);
  const canExportReports = canViewScheduleReports(user);
  const canExportSongs = canManageMusic(user, "song:view");
  const defaultRange = useMemo(() => {
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth(), 1);
    const to = new Date(now.getFullYear(), now.getMonth() + 3, 0);
    return { dateFrom: dateKey(from), dateTo: dateKey(to), limit: 120 };
  }, []);

  const visibleRange = useMemo(() => {
    const windowFrom = dateKey(new Date(month.getFullYear(), month.getMonth() - 1, 1));
    const windowTo = dateKey(new Date(month.getFullYear(), month.getMonth() + 2, 0));
    const baseFrom = loadedRange?.dateFrom ?? defaultRange.dateFrom;
    const baseTo = loadedRange?.dateTo ?? defaultRange.dateTo;
    return {
      dateFrom: windowFrom < baseFrom ? windowFrom : baseFrom,
      dateTo: windowTo > baseTo ? windowTo : baseTo,
      limit: 120,
    };
  }, [defaultRange.dateFrom, defaultRange.dateTo, loadedRange?.dateFrom, loadedRange?.dateTo, month]);

  const visibleRangeRef = useRef(visibleRange);
  visibleRangeRef.current = visibleRange;
  const allSchedulesCountRef = useRef(allSchedules.length);
  allSchedulesCountRef.current = allSchedules.length;
  const myAssignmentsCountRef = useRef(myAssignments.length);
  myAssignmentsCountRef.current = myAssignments.length;

  useEffect(() => {
    if (!routeDate || !/^\d{4}-\d{2}-\d{2}$/.test(routeDate)) return;
    const target = new Date(`${routeDate}T12:00:00`);
    setSelectedDate(routeDate);
    setMonth(target);
  }, [routeDate]);

  useEffect(() => {
    if (!loadedRange) return;
    const monthStart = dateKey(new Date(month.getFullYear(), month.getMonth(), 1));
    const monthEnd = dateKey(new Date(month.getFullYear(), month.getMonth() + 1, 0));
    if (monthStart >= loadedRange.dateFrom && monthEnd <= loadedRange.dateTo) return;
    if (canManage) {
      void loadSchedules({ refresh: true, params: visibleRangeRef.current });
    }
    void loadMySchedules({ refresh: true, params: visibleRangeRef.current });
  }, [canManage, loadMySchedules, loadSchedules, loadedRange, month]);

  useFocusEffect(useCallback(() => {
    const range = visibleRangeRef.current;
    if (canManage) {
      void loadSchedules({ refresh: allSchedulesCountRef.current > 0, params: range });
    }
    void loadMySchedules({ refresh: myAssignmentsCountRef.current > 0, params: range });
  }, [canManage, loadMySchedules, loadSchedules]));

  const handleRefresh = useCallback(async () => {
    await Promise.all([
      canManage ? loadSchedules({ refresh: true, params: visibleRange }) : Promise.resolve(),
      loadMySchedules({ refresh: true, params: visibleRange }),
    ]);
  }, [canManage, loadMySchedules, loadSchedules, visibleRange]);

  const handleStatus = async (item: ScheduleAssignment, status: "ACCEPTED" | "DECLINED", options?: { declineReason?: string; requestSubstitute?: boolean }) => {
    setUpdatingId(item.id);
    try {
      await updateScheduleStatus(item.scheduleId, item.id, status, options);
    } finally {
      setUpdatingId(null);
    }
  };

  const submitDecline = async () => {
    if (!declineAssignment) return;
    const assignment = declineAssignment;
    setDeclineAssignment(null);
    await handleStatus(assignment, "DECLINED", {
      declineReason: declineReason.trim() || undefined,
      requestSubstitute,
    });
    setDeclineReason("");
    setRequestSubstitute(false);
  };

  const exportReport = async (schedule: Schedule) => {
    setExportingId(schedule.id);
    try {
      const date = new Date(schedule.date).toISOString().slice(0, 10);
      await scheduleService.exportScheduleReport(schedule.id, `Escala - ${schedule.title} - ${date}.pdf`);
    } catch (reason) {
      Alert.alert("Erro", reason instanceof Error ? reason.message : "Não foi possível gerar o relatório da escala.");
    } finally {
      setExportingId(null);
    }
  };

  const exportSongs = async (schedule: Schedule) => {
    const songIds = [...(schedule.songs ?? [])]
      .sort((first, second) => first.order - second.order)
      .map((entry) => entry.songId);
    if (!songIds.length) return;
    if (songIds.length > 50) {
      Alert.alert("Limite de cifras", "É possível exportar até 50 músicas por PDF.");
      return;
    }
    setExportingSongsId(schedule.id);
    try {
      const date = new Date(schedule.date).toISOString().slice(0, 10);
      await musicService.exportSongs(songIds, `Cifras - ${schedule.title} - ${date}.pdf`);
    } catch (reason) {
      Alert.alert("Erro", reason instanceof Error ? reason.message : "Não foi possível exportar as cifras da escala.");
    } finally {
      setExportingSongsId(null);
    }
  };

  const duplicateSchedule = async (schedule: Schedule) => {
    if (!canCreateSchedules) return;
    setDuplicatingId(schedule.id);
    try {
      await createSchedule({
        title: `Copia de ${schedule.title}`,
        date: schedule.date,
        comments: schedule.comments ?? null,
        ministryId: schedule.ministryId,
        songIds: [...(schedule.songs ?? [])].sort((a, b) => a.order - b.order).map((entry) => entry.songId),
        songDetails: [...(schedule.songs ?? [])].sort((a, b) => a.order - b.order).map(participationDetails),
        assignments: (schedule.assignments ?? []).map((assignment) => ({ userId: assignment.userId, role: assignment.role })),
      });
    } catch (reason) {
      Alert.alert("Erro", reason instanceof Error ? reason.message : "Não foi possível duplicar a escala.");
    } finally {
      setDuplicatingId(null);
    }
  };

  const assignmentByScheduleId = useMemo(() => {
    const map = new Map<string, ScheduleAssignment>();
    myAssignments.forEach((assignment) => map.set(assignment.scheduleId, assignment));
    return map;
  }, [myAssignments]);

  const visibleSchedules = useMemo(
    () => canManage ? allSchedules : myAssignments.map((assignment) => assignment.schedule as Schedule),
    [allSchedules, canManage, myAssignments]
  );
  const filteredSchedules = useMemo(
    () => filterSchedules(visibleSchedules, filters, new Map([...assignmentByScheduleId].map(([id, assignment]) => [id, assignment.status]))),
    [assignmentByScheduleId, filters, visibleSchedules]
  );
  const activeFilters = hasActiveFilters(filters);
  const canApplyFilters = hasActiveFilters(draftFilters);
  const ministryFilterOptions = uniqueScheduleMinistries(visibleSchedules);

  const schedulesByDay = useMemo(() => {
    const map = new Map<string, Schedule[]>();
    filteredSchedules.forEach((schedule) => {
      const key = dateKey(schedule.date);
      map.set(key, [...(map.get(key) ?? []), schedule]);
    });
    return map;
  }, [filteredSchedules]);

  const selectedSchedules = useMemo(
    () => [...(schedulesByDay.get(selectedDate) ?? [])].sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()),
    [schedulesByDay, selectedDate]
  );
  const calendar = useMemo(() => buildCalendarDays(month), [month]);
  const calendarWeeks = useMemo(() => {
    const cells: Array<Date | null> = [
      ...Array(calendar.firstPadding).fill(null),
      ...calendar.days,
    ];
    while (cells.length % 7 !== 0) {
      cells.push(null);
    }
    const weeks: Array<Array<Date | null>> = [];
    for (let index = 0; index < cells.length; index += 7) {
      weeks.push(cells.slice(index, index + 7));
    }
    return weeks;
  }, [calendar]);
  const todayKey = dateKey(new Date());

  const openFilters = () => {
    setDraftFilters(filters);
    setShowFilters(true);
  };

  const clearFilters = () => {
    setFilters(emptyScheduleFilters);
    setDraftFilters(emptyScheduleFilters);
    setShowFilters(false);
  };

  const applyFilters = () => {
    if (!hasActiveFilters(draftFilters)) return;
    setFilters(draftFilters);
    setShowFilters(false);
  };

  const renderSchedule = (item: Schedule) => {
    const assignment = assignmentByScheduleId.get(item.id);
    return (
      <ScheduleCard
        key={item.id}
        schedule={item}
        assignment={assignment}
        canManage={canEditSchedule(user) || canDeleteSchedule(user) || canAssignScheduleMembers(user)}
        updating={updatingId === assignment?.id}
        exporting={exportingId === item.id}
        exportingSongs={exportingSongsId === item.id}
        duplicating={duplicatingId === item.id}
        onEdit={canEditSchedule(user) ? () => router.push(nav.scheduleEdit(item.id)) : undefined}
        onDuplicate={() => void duplicateSchedule(item)}
        onExport={canExportReports ? () => void exportReport(item) : undefined}
        onWorshipOrder={canExportReports && canViewScheduleAdminList(user) ? () => router.push({ pathname: nav.worshipOrder, params: { date: worshipDateKey(item.date) } }) : undefined}
        onExportSongs={canExportSongs && item.songs?.length ? () => void exportSongs(item) : undefined}
        onAccept={assignment ? () => void handleStatus(assignment, "ACCEPTED") : undefined}
        onDecline={assignment ? () => setDeclineAssignment(assignment) : undefined}
        onRequestSubstitute={assignment ? () => {
          setRequestSubstitute(true);
          setDeclineAssignment(assignment);
        } : undefined}
        onResolveSubstitution={(target) => void resolveSubstitution(item.id, target.id, "Resolvido manualmente")}
        onOpenSong={canExportSongs ? (songId) => router.push(nav.songDetail(songId)) : undefined}
        highlighted={highlightedScheduleId === item.id}
      />
    );
  };

  const emptyScheduleState = (
    <EmptyState
      icon={<CalendarClock color={colors.primary} size={iconSizes.s28} strokeWidth={2.3} />}
      title={activeFilters ? "Nenhuma escala encontrada" : "Nenhuma escala neste dia"}
      description={activeFilters ? "Ajuste ou limpe os filtros para ver outras escalas." : "Selecione outro dia no calendário ou crie uma nova escala."}
      style={isDesktop ? styles.agendaEmpty : undefined}
      action={canCreateSchedules ? (
        activeFilters ? (
          <Button title="Limpar filtros" variant="secondary" onPress={clearFilters} accessibilityLabel="Limpar filtros de escalas" />
        ) : (
          <Button
            title="Criar escala"
            size="lg"
            onPress={() => router.push(newScheduleHref(selectedDate))}
            accessibilityLabel="Criar escala"
          />
        )
      ) : null}
    />
  );

  const calendarPanel = (
    <Card style={[styles.calendarCard, isDesktop && styles.calendarCardDesktop]} testID="schedule-calendar-panel">
      <View style={styles.monthRow}>
        <TouchableOpacity
          onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
          accessibilityRole="button"
          accessibilityLabel="Exibir mês anterior"
        >
          <Text style={styles.monthNav}>‹</Text>
        </TouchableOpacity>
        <Text style={styles.monthTitle}>{monthTitle.format(month)}</Text>
        <TouchableOpacity
          onPress={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
          accessibilityRole="button"
          accessibilityLabel="Exibir próximo mês"
        >
          <Text style={styles.monthNav}>›</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.weekRow}>
        {["D", "S", "T", "Q", "Q", "S", "S"].map((label, index) => <Text key={`${label}-${index}`} style={styles.weekLabel}>{label}</Text>)}
      </View>
      <View style={styles.dayGrid}>
        {calendarWeeks.map((week, weekIndex) => (
          <View key={`week-${weekIndex}`} style={styles.weekGridRow}>
            {week.map((day, dayIndex) => {
              if (!day) {
                return <View key={`pad-${weekIndex}-${dayIndex}`} style={styles.dayCell} />;
              }
              const key = dateKey(day);
              const hasSchedule = schedulesByDay.has(key);
              const selected = key === selectedDate;
              const today = key === todayKey;
              return (
                <TouchableOpacity
                  key={key}
                  style={[styles.dayCell, today && styles.todayCell, selected && styles.selectedCell]}
                  onPress={() => setSelectedDate(key)}
                  accessibilityRole="button"
                  accessibilityLabel={`Selecionar ${selectedDateTitle.format(day)}`}
                  accessibilityState={{ selected }}
                >
                  <Text style={[styles.dayText, selected && styles.selectedDayText]}>{day.getDate()}</Text>
                  {hasSchedule ? <View style={[styles.dot, selected && styles.selectedDot]} /> : null}
                </TouchableOpacity>
              );
            })}
          </View>
        ))}
      </View>
      <View style={styles.calendarLegend}>
        <View style={styles.legendItem}>
          <View style={styles.legendScheduleDot} />
          <Text style={styles.legendText}>Dia com escala</Text>
        </View>
        <View style={styles.legendItem}>
          <View style={styles.legendToday} />
          <Text style={styles.legendText}>Hoje</Text>
        </View>
      </View>
    </Card>
  );

  return (
    <Screen padded={false} maxWidth={null}>
      <Modal visible={Boolean(declineAssignment)} transparent animationType="fade" onRequestClose={() => setDeclineAssignment(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Recusar escala</Text>
            <Text style={styles.modalText}>Informe um motivo opcional e escolha se deseja solicitar substituto.</Text>
            <TextInput
              style={styles.reasonInput}
              value={declineReason}
              onChangeText={setDeclineReason}
              placeholder="Motivo da recusa"
              placeholderTextColor={colors.muted}
              multiline
              textAlignVertical="top"
              accessibilityLabel="Motivo da recusa"
            />
            <TouchableOpacity style={styles.checkRow} onPress={() => setRequestSubstitute((current) => !current)} accessibilityRole="checkbox" accessibilityLabel="Solicitar substituto">
              <View style={[styles.checkbox, requestSubstitute && styles.checkboxActive]} />
              <Text style={styles.checkText}>Solicitar substituto</Text>
            </TouchableOpacity>
            <View style={styles.modalActions}>
              <Button title="Cancelar" variant="secondary" onPress={() => setDeclineAssignment(null)} accessibilityLabel="Cancelar recusa" />
              <Button title="Recusar" onPress={() => void submitDecline()} accessibilityLabel="Confirmar recusa" />
            </View>
          </View>
        </View>
      </Modal>
      <FilterPanel
        visible={showFilters}
        title="Filtrar escalas"
        canApply={canApplyFilters}
        onApply={applyFilters}
        onClose={() => setShowFilters(false)}
        onClear={activeFilters || canApplyFilters ? clearFilters : undefined}
      >
        <AppInput
          label="Palavra-chave geral"
          value={draftFilters.query ?? ""}
          onChangeText={(query) => setDraftFilters((current) => ({ ...current, query }))}
          placeholder="Escala, ministério, música ou membro"
          accessibilityLabel="Buscar escalas"
        />
        <FilterSection title="Ministério">
          <Chip label="Sem ministério" active={draftFilters.ministryId === NO_MINISTRY} onPress={() => setDraftFilters((current) => ({ ...current, ministryId: NO_MINISTRY }))} />
          {ministryFilterOptions.map((ministry) => (
            <Chip key={ministry.id} label={ministry.name} active={draftFilters.ministryId === ministry.id} onPress={() => setDraftFilters((current) => ({ ...current, ministryId: ministry.id }))} />
          ))}
        </FilterSection>
        <FilterSection title="Status">
          <Chip label="Pendente" active={draftFilters.status === "PENDING"} onPress={() => setDraftFilters((current) => ({ ...current, status: "PENDING" }))} />
          <Chip label="Aceita" active={draftFilters.status === "ACCEPTED"} onPress={() => setDraftFilters((current) => ({ ...current, status: "ACCEPTED" }))} />
          <Chip label="Recusada" active={draftFilters.status === "DECLINED"} onPress={() => setDraftFilters((current) => ({ ...current, status: "DECLINED" }))} />
        </FilterSection>
        <FilterSection title="Período">
          <AppInput
            label="Data inicial"
            value={draftFilters.dateFrom ?? ""}
            onChangeText={(dateFrom) => setDraftFilters((current) => ({ ...current, dateFrom }))}
            placeholder="AAAA-MM-DD"
            accessibilityLabel="Filtrar escalas por data inicial"
          />
          <AppInput
            label="Data final"
            value={draftFilters.dateTo ?? ""}
            onChangeText={(dateTo) => setDraftFilters((current) => ({ ...current, dateTo }))}
            placeholder="AAAA-MM-DD"
            accessibilityLabel="Filtrar escalas por data final"
          />
        </FilterSection>
      </FilterPanel>
      <FlatList
        style={styles.flatList}
        data={isDesktop ? [] : selectedSchedules}
        keyExtractor={(item) => item.id}
        contentContainerStyle={withDockClearance([styles.list, isMobile && styles.listMobile])}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} colors={[colors.primary]} progressBackgroundColor={colors.surface} tintColor={colors.primary} />}
        ListHeaderComponent={
          <View>
            <SectionHeader
              title="Escalas"
              subtitle={`Igreja atual: ${tenant?.name ?? "Não identificada"}`}
              action={
                <View style={styles.headerActions}>
                  <FilterButton active={activeFilters} onPress={openFilters} accessibilityLabel="Abrir filtros de escalas" />
                  {canViewScheduleAdminList(user) ? <Button title="Gerar Ordem de Culto" variant="secondary" style={styles.worshipButton}
                    onPress={() => router.push({ pathname: nav.worshipOrder, params: { date: selectedDate } })} /> : null}
                  {canCreateSchedules ? <Button
                    title="Nova Escala"
                    icon={<Plus color={colors.surface} size={iconSizes.s18} />}
                    size="lg"
                    style={styles.newButton}
                    onPress={() => router.push(newScheduleHref(selectedDate))}
                    accessibilityLabel="Criar nova escala"
                  /> : null}
                </View>
              }
            />
            {activeFilters ? <Button title="Limpar filtros" variant="ghost" size="sm" style={styles.clearFiltersButton} onPress={clearFilters} accessibilityLabel="Limpar filtros de escalas" /> : null}
            <ErrorBanner
              message={error}
              style={styles.errorText}
              action={error ? (
                <Button
                  title="Tentar novamente"
                  variant="secondary"
                  size="sm"
                  style={styles.retryButton}
                  onPress={() => void handleRefresh()}
                  accessibilityLabel="Tentar carregar escalas novamente"
                />
              ) : null}
            />
            {isDesktop ? (
              <View style={styles.desktopColumns} testID="schedules-layout">
                <View style={styles.calendarColumn}>{calendarPanel}</View>
                <View style={styles.agendaPanel} testID="schedule-agenda-panel">
                  <View style={styles.agendaHeader}>
                    <Text style={styles.agendaEyebrow}>{selectedDateTitle.format(new Date(`${selectedDate}T12:00:00`))}</Text>
                    <View style={styles.agendaTitleRow}>
                      <Text style={[styles.sectionTitle, styles.agendaTitle]}>Agenda do dia</Text>
                      <Text style={styles.agendaCount}>
                        {selectedSchedules.length} {selectedSchedules.length === 1 ? "escala" : "escalas"}
                      </Text>
                    </View>
                  </View>
                  {loading && !visibleSchedules.length ? <LoadingState centered={false} style={styles.inlineLoading} /> : null}
                  {!loading && selectedSchedules.length === 0 ? emptyScheduleState : null}
                  {selectedSchedules.map(renderSchedule)}
                </View>
              </View>
            ) : (
              <>
                {calendarPanel}
                <Text style={styles.sectionTitle}>Escalas do dia</Text>
                {loading && !visibleSchedules.length ? <LoadingState centered={false} style={styles.inlineLoading} /> : null}
              </>
            )}
          </View>
        }
        ListEmptyComponent={isDesktop ? null : emptyScheduleState}
        renderItem={({ item }) => renderSchedule(item)}
      />
    </Screen>
  );
}

const useStyles = createThemedStyles(() => ({
  flatList: { flex: 1 },
  list: { width: "100%", maxWidth: screen.listMaxWidth, alignSelf: "center", padding: spacing.xl, paddingBottom: screen.contentBottomPadding },
  listMobile: { paddingHorizontal: spacing.md, paddingTop: spacing.md },
  newButton: { paddingHorizontal: spacing.md },
  worshipButton: { paddingHorizontal: spacing.md, backgroundColor: colors.primarySoft, borderWidth: 0 },
  headerActions: { flexDirection: "row", gap: spacing.sm, alignItems: "center", flexWrap: "wrap" },
  errorText: { marginBottom: spacing.sm },
  retryButton: { alignSelf: "flex-start", marginBottom: spacing.md },
  clearFiltersButton: { alignSelf: "flex-start" },
  calendarCard: { padding: spacing.lg, marginBottom: spacing.lg },
  calendarCardDesktop: { marginBottom: 0 },
  desktopColumns: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xl,
    marginTop: spacing.md,
  },
  calendarColumn: { flex: 1.25, minWidth: 0 },
  agendaPanel: {
    flex: 1,
    minWidth: 0,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.lg,
    overflow: "hidden",
  },
  agendaHeader: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  agendaEyebrow: {
    ...typography.eyebrow,
    color: colors.primaryDark,
    textTransform: "uppercase",
    marginBottom: spacing.xs,
  },
  agendaTitleRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  agendaTitle: { marginBottom: 0 },
  agendaCount: { ...typography.metadata, color: colors.muted },
  agendaEmpty: {
    borderTopWidth: 0,
    borderBottomWidth: 0,
    paddingVertical: spacing.xl,
  },
  monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: spacing.md },
  monthTitle: { ...typography.cardTitle, color: colors.ink, textTransform: "capitalize" },
  monthNav: { color: colors.primary, fontSize: fontSizes.s30, fontWeight: fontWeights.bold, paddingHorizontal: spacing.md },
  weekRow: { flexDirection: "row" },
  weekLabel: { ...typography.badge, flex: 1, textAlign: "center", color: colors.muted, marginBottom: spacing.xs },
  dayGrid: { gap: spacing.xxs },
  weekGridRow: { flexDirection: "row" },
  dayCell: { flex: 1, minHeight: controlSizes.default + spacing.sm, alignItems: "center", justifyContent: "center", borderRadius: radii.md },
  todayCell: { borderWidth: 1, borderColor: colors.primary },
  selectedCell: { backgroundColor: colors.primary },
  dayText: { ...typography.metadata, color: colors.text, textAlign: "center" },
  selectedDayText: { color: colors.surface },
  dot: { width: 5, height: 5, borderRadius: radiusValues.r3, backgroundColor: colors.primary, marginTop: spacing.micro },
  selectedDot: { backgroundColor: colors.surface },
  calendarLegend: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.lg,
    paddingTop: spacing.md,
    marginTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  legendItem: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  legendScheduleDot: { width: 6, height: 6, borderRadius: radiusValues.r3, backgroundColor: colors.primary },
  legendToday: { width: 14, height: 14, borderRadius: radii.sm, borderWidth: 1, borderColor: colors.primary },
  legendText: { ...typography.metadata, color: colors.muted },
  sectionTitle: { ...uiPatterns.sectionTitle, marginBottom: spacing.md },
  inlineLoading: { alignItems: "flex-start", marginBottom: spacing.md },
  modalBackdrop: { flex: 1, backgroundColor: overlays.modalCool, alignItems: "center", justifyContent: "center", padding: spacing.lg },
  modalCard: { width: "100%", maxWidth: 520, backgroundColor: colors.surface, borderRadius: radii.xl, borderWidth: 1, borderColor: colors.line, padding: spacing.lg },
  modalTitle: { ...typography.sectionTitle, color: colors.ink, marginBottom: spacing.sm },
  modalText: { ...typography.body, color: colors.text, marginBottom: spacing.md },
  reasonInput: { minHeight: 96, borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surfaceMuted, color: colors.ink, padding: spacing.md, marginBottom: spacing.md },
  checkRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginBottom: spacing.lg },
  checkbox: { width: 20, height: 20, borderRadius: radiusValues.r5, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  checkboxActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  checkText: { ...typography.label, color: colors.text },
  modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: spacing.sm, flexWrap: "wrap" },
  card: { padding: spacing.lg, marginBottom: spacing.md },
  cardPressArea: { flexDirection: "row", borderRadius: radii.lg },
  cardClickable: Platform.OS === "web" ? ({ cursor: "pointer" } as any) : {},
  cardHover: { backgroundColor: colors.primarySoft },
  cardPressed: { opacity: 0.86 },
  summaryDate: { width: 58, alignItems: "center", paddingTop: spacing.xs },
  dayNumber: { color: colors.primary, fontSize: fontSizes.s28, fontWeight: fontWeights.bold, lineHeight: lineHeights.h33 },
  weekday: { ...typography.badge, color: colors.muted, textTransform: "uppercase" },
  cardBody: { flex: 1 },
  cardBodyOffset: { marginLeft: screen.scheduleCardOffset },
  cardTime: { ...typography.label, color: colors.primary },
  cardTitle: { ...typography.cardTitle, color: colors.ink, marginTop: spacing.xs, marginBottom: spacing.xs },
  detail: { ...typography.metadata, color: colors.text },
  status: { ...typography.badge, color: colors.primary, marginTop: spacing.xs },
  assignmentStatusRow: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.xs },
  cardActions: { marginLeft: screen.scheduleCardOffset, marginTop: spacing.md, alignItems: "flex-start" },
  reportButton: { alignSelf: "flex-start", borderWidth: 1, borderColor: colors.line },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.md },
  actionButton: { minHeight: controlSizes.medium, paddingHorizontal: spacing.lg },
}));

