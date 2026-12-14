import React from "react";
import { ActivityIndicator, GestureResponderEvent, Pressable, Text, View } from "react-native";
import { Copy, Download } from "lucide-react-native";
import { Button, Card, RichCommentView, ScheduleStatusBadge } from "../ui";
import {
  colors,
  fontSizes,
  fontWeights,
  iconSizes,
  lineHeights,
  radii,
  screen,
  spacing,
  typography,
} from "../../theme";
import { Schedule, ScheduleAssignment } from "../../types";
import { ScheduleSongCard } from "./ScheduleSongCard";
import { createThemedStyles } from "../../hooks/useThemedStyles";

const weekday = new Intl.DateTimeFormat("pt-BR", { weekday: "short" });
const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

type ScheduleCardProps = {
  schedule: Schedule;
  assignment?: ScheduleAssignment;
  canManage?: boolean;
  updating?: boolean;
  exporting?: boolean;
  exportingSongs?: boolean;
  duplicating?: boolean;
  onEdit?: () => void;
  onDuplicate?: () => void;
  onExport?: () => void;
  onWorshipOrder?: () => void;
  onExportSongs?: () => void;
  onAccept?: () => void;
  onDecline?: () => void;
  onRequestSubstitute?: () => void;
  onResolveSubstitution?: (assignment: ScheduleAssignment) => void;
  onOpenSong?: (songId: string) => void;
  highlighted?: boolean;
};

function statusCounts(schedule: Schedule) {
  return (schedule.assignments ?? []).reduce(
    (result, assignment) => ({
      pending: result.pending + (assignment.status === "PENDING" ? 1 : 0),
      accepted: result.accepted + (assignment.status === "ACCEPTED" ? 1 : 0),
      declined: result.declined + (assignment.status === "DECLINED" ? 1 : 0),
    }),
    { pending: 0, accepted: 0, declined: 0 }
  );
}

export function ScheduleCard({
  schedule,
  assignment,
  canManage = false,
  updating = false,
  exporting = false,
  exportingSongs = false,
  duplicating = false,
  onEdit,
  onDuplicate,
  onExport,
  onWorshipOrder,
  onExportSongs,
  onAccept,
  onDecline,
  onRequestSubstitute,
  onResolveSubstitution,
  onOpenSong,
  highlighted = false,
}: ScheduleCardProps) {
  const styles = useStyles();
  const date = new Date(schedule.date);
  const counts = statusCounts(schedule);
  const isPending = assignment?.status === "PENDING";

  const independent = (action?: () => void) => (event?: GestureResponderEvent) => {
    event?.stopPropagation();
    action?.();
  };
  const card = (
    <Card style={[styles.card, highlighted && styles.highlighted]}>
      <View style={styles.pressArea}>
        <View style={styles.summaryDate}>
          <Text style={styles.dayNumber}>{date.getDate()}</Text>
          <Text style={styles.weekday}>{weekday.format(date).replace(".", "")}</Text>
        </View>
        <View style={styles.body}>
          <View style={styles.titleRow}>
            <View style={styles.titleText}>
              <Text style={styles.cardTime}>{time.format(date)}</Text>
              <Text style={styles.cardTitle}>{schedule.title}</Text>
            </View>
            {assignment ? <ScheduleStatusBadge status={assignment.status} /> : null}
          </View>
          <Text style={styles.detail}>Ministério: {schedule.ministry?.name ?? "Não informado"}</Text>
          <Text style={styles.detail}>Membros escalados: {schedule.assignments?.length ?? 0}</Text>
          <View style={styles.statusSummary}>
            <Text style={styles.statusText}>Pendentes: {counts.pending}</Text>
            <Text style={styles.statusText}>Aceites: {counts.accepted}</Text>
            <Text style={styles.statusText}>Recusas: {counts.declined}</Text>
          </View>
          {schedule.comments ? <View style={styles.comments}><Text style={styles.commentsTitle}>Comentários</Text><RichCommentView value={schedule.comments} numberOfLines={5} /></View> : null}
          {schedule.assignments?.length ? (
            <View style={styles.membersList}>
              {(schedule.assignments ?? []).map((item) => (
                <View key={item.id} style={styles.memberRow}>
                  <Text style={styles.memberName}>{item.user?.name ?? "Membro"}</Text>
                  <Text style={styles.memberRole}>{item.role}</Text>
                  <ScheduleStatusBadge status={item.status} />
                  {item.declineReason ? <Text style={styles.reason}>Motivo: {item.declineReason}</Text> : null}
                  {item.substituteRequestedAt && !item.substituteResolvedAt ? (
                    <View style={styles.substitutionRow}>
                      <Text style={styles.substitutionText}>Substituto solicitado</Text>
                      {canManage && onResolveSubstitution ? (
                        <Button title="Resolver" variant="secondary" size="sm" onPress={independent(() => onResolveSubstitution(item))} accessibilityLabel={`Resolver substituição de ${item.user?.name ?? "membro"}`} />
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}
          {assignment ? (
            <Text style={styles.status}>Minha atribuicao: {assignment.role}</Text>
          ) : null}
        </View>
      </View>

          {schedule.songs?.length ? <View style={styles.songsSection}>
            <Text style={styles.commentsTitle}>Músicas da escala</Text>
            <View style={styles.songCards}>{[...(schedule.songs ?? [])].sort((a, b) => a.order - b.order).map((entry, index) => (
              <ScheduleSongCard
                compact
                key={entry.id}
                song={entry.song}
                position={index + 1}
                momentLabel={entry.moment === "Outro" && entry.momentDescription ? `Outro: ${entry.momentDescription}` : entry.moment ?? "Louvor"}
                onPress={onOpenSong ? independent(() => onOpenSong(entry.songId)) : undefined}
              />
            ))}</View>
          </View> : null}

      <View style={styles.actions}>
        {canManage ? (
          <>
            <Button title={duplicating ? "Duplicando..." : "Duplicar"} icon={duplicating ? <ActivityIndicator color={colors.primary} /> : <Copy color={colors.primary} size={iconSizes.s16} />} variant="secondary" size="sm" style={styles.actionButton} textStyle={styles.actionText} disabled={duplicating} onPress={independent(onDuplicate)} accessibilityLabel={`Duplicar escala ${schedule.title}`} />
          </>
        ) : null}
        {onWorshipOrder ? <Button title="Ordem de Culto — PDF" variant="secondary" size="sm" style={styles.actionButton} textStyle={styles.actionText} onPress={independent(onWorshipOrder)} accessibilityLabel={`Abrir Ordem de Culto da escala ${schedule.title}`} /> : null}
        {onExport ? (
          <Button title={exporting ? "Gerando..." : "Relatório de escala"} icon={<Download color={colors.primary} size={iconSizes.s16} />} loading={exporting} variant="secondary" size="sm" style={styles.actionButton} textStyle={styles.actionText} onPress={independent(onExport)} accessibilityLabel={`Gerar relatório da escala ${schedule.title}`} />
        ) : null}
        {onExportSongs ? (
          <Button title={exportingSongs ? "Gerando..." : "Cifras"} icon={<Download color={colors.primary} size={iconSizes.s16} />} loading={exportingSongs} variant="secondary" size="sm" style={styles.actionButton} textStyle={styles.actionText} onPress={independent(onExportSongs)} accessibilityLabel={`Exportar cifras da escala ${schedule.title}`} />
        ) : null}
      </View>

      {isPending && assignment ? (
        <View style={styles.responseActions}>
          <Button title={updating ? "Atualizando..." : "Aceitar"} size="sm" disabled={updating} onPress={independent(onAccept)} accessibilityLabel="Aceitar escala" />
          <Button title="Recusar" variant="ghost" size="sm" disabled={updating} onPress={independent(onDecline)} accessibilityLabel="Recusar escala" />
          <Button title="Solicitar substituto" variant="secondary" size="sm" disabled={updating} onPress={independent(onRequestSubstitute)} accessibilityLabel="Solicitar substituto" />
        </View>
      ) : null}
    </Card>
  );
  return canManage && onEdit ? <Pressable onPress={onEdit} accessibilityRole="button" accessibilityLabel={`Editar escala ${schedule.title}`}
    testID={`schedule-card-${schedule.id}`} style={styles.clickableCard}>{card}</Pressable> : card;
}

const useStyles = createThemedStyles(() => ({
  card: {
    padding: spacing.lg,
    marginBottom: 0,
    borderRadius: 0,
    borderTopWidth: 0,
    borderLeftWidth: 0,
    borderRightWidth: 0,
  },
  pressArea: { flexDirection: "row", borderRadius: radii.sm },
  highlighted: { borderLeftWidth: 4, borderLeftColor: colors.warning, backgroundColor: colors.primarySoft },
  summaryDate: { width: 48, minHeight: 48, alignSelf: "flex-start", alignItems: "center", justifyContent: "center" },
  dayNumber: { color: colors.primary, fontSize: fontSizes.s24, fontWeight: fontWeights.bold, lineHeight: lineHeights.h28 },
  weekday: { ...typography.badge, color: colors.muted, textTransform: "uppercase" },
  body: { flex: 1 },
  titleRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: spacing.sm },
  titleText: { flex: 1 },
  cardTime: { ...typography.label, color: colors.primary },
  cardTitle: { ...typography.cardTitle, color: colors.ink, marginTop: spacing.xs, marginBottom: spacing.xs },
  detail: { ...typography.metadata, color: colors.text, marginTop: spacing.xxs },
  comments: { marginTop: spacing.md, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceMuted },
  commentsTitle: { ...typography.label, color: colors.ink, marginBottom: spacing.xs },
  songsSection: { marginTop: spacing.md },
  songCards: { width: "100%", gap: spacing.sm },
  status: { ...typography.badge, color: colors.primary, marginTop: spacing.xs },
  statusSummary: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.sm },
  statusText: { ...typography.badge, color: colors.text },
  membersList: { gap: spacing.xs, marginTop: spacing.md },
  memberRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, flexWrap: "wrap" },
  memberName: { ...typography.label, color: colors.ink },
  memberRole: { ...typography.metadata, color: colors.text },
  reason: { ...typography.metadata, color: colors.danger, width: "100%" },
  substitutionRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, width: "100%", flexWrap: "wrap" },
  substitutionText: { ...typography.badge, color: colors.warning },
  clickableCard: { width: "100%" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, width: "100%", marginTop: spacing.md },
  actionButton: { flexGrow: 1, flexBasis: "45%", minWidth: 120, minHeight: 36, paddingVertical: spacing.xs, paddingHorizontal: spacing.sm, backgroundColor: colors.primarySoft, borderWidth: 0, borderRadius: radii.sm },
  actionText: { fontSize: fontSizes.s12, lineHeight: lineHeights.h18 },
  responseActions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginLeft: screen.scheduleCardOffset, marginTop: spacing.md },
}));
