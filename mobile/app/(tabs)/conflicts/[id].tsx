import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AxiosError } from "axios";
import { Text, TouchableOpacity, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { AlertTriangle, ArrowLeft, CheckCircle2, RotateCcw } from "lucide-react-native";
import {
  Badge,
  Button,
  EmptyState,
  ErrorBanner,
  LoadingState,
  Screen,
} from "../../../src/components/ui";
import { InputControl as TextInput } from "../../../src/components/ui/InputControl";
import { uiPatterns } from "../../../src/components/ui/patterns";
import { readNavigatorOnline } from "../../../src/features/offline/connectivity";
import type { SyncConflictDetail } from "../../../src/features/offline/contracts";
import { useOfflineStore } from "../../../src/features/offline/offlineStore";
import { syncApi } from "../../../src/features/offline/syncApi";
import { generateOfflineUuid } from "../../../src/features/offline/uuid";
import { nav } from "../../../src/navigation/routes";
import {
  colors,
  controlSizes,
  fontFamilies,
  iconSizes,
  radii,
  spacing,
  typography,
} from "../../../src/theme";
import { createThemedStyles } from "../../../src/hooks/useThemedStyles";

type LineDiffEntry = {
  kind: "same" | "added" | "removed";
  text: string;
};

function computeLineDiff(currentText: string, proposedText: string): LineDiffEntry[] {
  const currentLines = currentText.replace(/\r\n/g, "\n").split("\n");
  const proposedLines = proposedText.replace(/\r\n/g, "\n").split("\n");
  const maxLines = Math.max(currentLines.length, proposedLines.length);

  if (maxLines > 250) {
    return [
      ...currentLines.slice(0, 60).map((text) => ({ kind: "removed" as const, text })),
      ...proposedLines.slice(0, 60).map((text) => ({ kind: "added" as const, text })),
    ];
  }

  const m = currentLines.length;
  const n = proposedLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] =
        currentLines[i] === proposedLines[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const diff: LineDiffEntry[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (currentLines[i] === proposedLines[j]) {
      diff.push({ kind: "same", text: currentLines[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      diff.push({ kind: "removed", text: currentLines[i] });
      i += 1;
    } else {
      diff.push({ kind: "added", text: proposedLines[j] });
      j += 1;
    }
  }
  while (i < m) {
    diff.push({ kind: "removed", text: currentLines[i] });
    i += 1;
  }
  while (j < n) {
    diff.push({ kind: "added", text: proposedLines[j] });
    j += 1;
  }
  return diff;
}

function fieldDisplayLabel(field: string): string {
  const labels: Record<string, string> = {
    title: "Título",
    name: "Nome",
    artistId: "Artista",
    composer: "Compositor",
    originalKey: "Tom original",
    content: "Cifra e letra",
    comments: "Observações",
    bpm: "BPM",
    cifraUrl: "Link de cifra",
    letraUrl: "Link de letra",
    audioUrl: "Link de áudio",
    videoUrl: "Link de vídeo",
    tags: "Temas",
    imageUrl: "Imagem",
    date: "Data e horário",
    ministryId: "Ministério",
    songs: "Músicas da escala",
    songIds: "Músicas da escala",
    songDetails: "Detalhes musicais",
    assignments: "Participantes",
    status: "Status",
    declineReason: "Motivo da recusa",
    morning: "Culto da manhã",
    evening: "Culto da noite",
    worshipPeriod: "Período do culto",
  };
  return labels[field] ?? field;
}

function formatSnapshotField(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (Array.isArray(value)) {
    if (value.length === 0) return "(vazio)";
    return value
      .map((entry, idx) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object") {
          const obj = entry as Record<string, unknown>;
          if (typeof obj.title === "string") return `${idx + 1}. ${obj.title}`;
          if (typeof obj.songId === "string") {
            return `${idx + 1}. ${obj.moment ? `[${String(obj.moment)}] ` : ""}${obj.songId}`;
          }
          if (typeof obj.userId === "string") {
            return `${idx + 1}. ${obj.userId} (${String(obj.role ?? "")}${obj.status ? ` · ${String(obj.status)}` : ""})`;
          }
          if (typeof obj.text === "string") return `${idx + 1}. ${obj.text}`;
        }
        return JSON.stringify(entry);
      })
      .join("\n");
  }
  if (typeof value === "object") {
    return JSON.stringify(value, null, 2);
  }
  return String(value);
}

function buildInitialMergeState(detail: SyncConflictDetail): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(detail.serverSnapshot ?? {}) };
  for (const field of detail.changedFields) {
    if (detail.proposedSnapshot[field] !== undefined) {
      merged[field] = detail.proposedSnapshot[field];
    }
  }
  if (detail.resourceType === "schedule") {
    if (!Array.isArray(merged.songIds) && Array.isArray(merged.songs)) {
      merged.songIds = (merged.songs as Array<{ songId?: string }>)
        .map((s) => s.songId)
        .filter((s): s is string => Boolean(s));
    }
  }
  return merged;
}

const EDITABLE_TEXT_FIELDS = new Set([
  "title",
  "name",
  "composer",
  "originalKey",
  "content",
  "comments",
  "cifraUrl",
  "letraUrl",
  "audioUrl",
  "videoUrl",
  "imageUrl",
  "date",
]);

export default function ConflictDetailScreen() {
  const styles = useStyles();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const conflictId = Array.isArray(params.id) ? params.id[0] : params.id;
  const syncNow = useOfflineStore((state) => state.syncNow);

  const [detail, setDetail] = useState<SyncConflictDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [mergeMode, setMergeMode] = useState(false);
  const [mergedDraft, setMergedDraft] = useState<Record<string, unknown>>({});
  const [note, setNote] = useState("");
  const [resolutionId, setResolutionId] = useState<string>(() => generateOfflineUuid());

  const loadDetail = useCallback(async () => {
    if (!conflictId) {
      setError("Identificador de conflito inválido.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      if (!readNavigatorOnline()) {
        throw new Error("Conecte-se à internet para carregar os detalhes e resolver esta revisão.");
      }
      const fetched = await syncApi.getConflict(conflictId);
      setDetail(fetched);
      setMergedDraft(buildInitialMergeState(fetched));
      setResolutionId(generateOfflineUuid());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível carregar a revisão.");
    } finally {
      setLoading(false);
    }
  }, [conflictId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const songLineDiff = useMemo(() => {
    if (!detail || detail.resourceType !== "song") return null;
    const serverContent = String(detail.serverSnapshot?.content ?? "");
    const proposedContent = String(detail.proposedSnapshot?.content ?? "");
    if (!proposedContent && !serverContent) return null;
    if (serverContent === proposedContent) return null;
    return computeLineDiff(serverContent, proposedContent);
  }, [detail]);

  const supportsMerge = Boolean(
    detail &&
      detail.canResolve &&
      detail.status === "OPEN" &&
      ["artist", "song", "schedule", "worshipOrder"].includes(detail.resourceType) &&
      detail.commandType !== "schedule.assignment.respond" &&
      detail.commandType !== "schedule.substitution.resolve" &&
      detail.commandType !== "song.tags.batch",
  );

  const submitResolution = async (
    decision: "keep_current" | "apply_proposal" | "apply_merge",
    options?: { recreateDeleted?: boolean },
  ) => {
    if (!detail || submitting) return;
    setSubmitting(true);
    setError(null);
    setStaleNotice(null);

    try {
      const updated = await syncApi.resolveConflict(detail.id, {
        resolutionId,
        expectedConflictRevision: detail.conflictRevision,
        expectedServerRevisions: detail.currentServerRevisions,
        decision,
        ...(decision === "apply_merge" ? { mergedPayload: mergedDraft } : {}),
        ...(options?.recreateDeleted ? { recreateDeleted: true } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setDetail(updated);
      setMergeMode(false);
      setResolutionId(generateOfflineUuid());
      void syncNow();
    } catch (err) {
      const status = err instanceof AxiosError ? err.response?.status : undefined;
      if (status === 409) {
        setStaleNotice(
          "Esta revisão ou o item no servidor mudou enquanto você analisava. Recarregamos a versão mais recente.",
        );
        await loadDetail();
      } else {
        setError(err instanceof Error ? err.message : "Não foi possível concluir a resolução.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const selectMergeSource = (field: string, source: "server" | "proposed") => {
    if (!detail) return;
    const value = source === "server" ? detail.serverSnapshot?.[field] : detail.proposedSnapshot?.[field];
    setMergedDraft((current) => ({ ...current, [field]: value ?? null }));
  };

  return (
    <Screen scroll testID="conflict-detail-screen">
      <View style={styles.topBar}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => router.push(nav.conflicts)}
          accessibilityRole="button"
          accessibilityLabel="Voltar para revisões pendentes"
          testID="conflict-back-button"
        >
          <ArrowLeft color={colors.primary} size={iconSizes.s18} />
          <Text style={styles.backText}>Revisões</Text>
        </TouchableOpacity>
        <Button
          title="Recarregar"
          icon={<RotateCcw size={iconSizes.s15} />}
          variant="secondary"
          size="sm"
          onPress={() => void loadDetail()}
          testID="conflict-reload-button"
        />
      </View>

      {staleNotice ? (
        <View style={styles.staleBanner} testID="conflict-stale-banner">
          <AlertTriangle color={colors.warningTextStrong} size={iconSizes.s18} />
          <Text style={styles.staleBannerText}>{staleNotice}</Text>
        </View>
      ) : null}

      <ErrorBanner message={error} style={styles.errorBanner} />

      {loading ? (
        <LoadingState />
      ) : !detail ? (
        <EmptyState
          title="Revisão indisponível"
          description="Não foi possível carregar este conflito."
        />
      ) : (
        <View style={styles.body}>
          <View style={styles.summaryCard}>
            <View style={styles.badgeRow}>
              <Badge label={detail.resourceType} tone="primary" />
              <Badge
                label={
                  detail.status === "OPEN"
                    ? "Pendente"
                    : detail.status === "RESOLVED_KEEP_CURRENT"
                      ? "Atual mantida"
                      : detail.status === "RESOLVED_APPLY_PROPOSAL"
                        ? "Proposta aplicada"
                        : "Mesclado"
                }
                tone={detail.status === "OPEN" ? "warning" : "success"}
                testID="conflict-status-badge"
              />
              {!detail.targetExists ? <Badge label="Excluído no servidor" tone="danger" /> : null}
            </View>
            <Text style={styles.title}>Comparação de alteração offline</Text>
            <Text style={styles.meta}>
              Autor da edição offline: {detail.author?.name ?? "Usuário"} · Comando: {detail.commandType} · Revisão{" "}
              {detail.conflictRevision}
            </Text>
            {detail.status !== "OPEN" ? (
              <View style={styles.resolvedBox}>
                <CheckCircle2 color={colors.success} size={iconSizes.s18} />
                <Text style={styles.resolvedText}>
                  Resolvido por {detail.resolvedBy?.name ?? "Revisor"}
                  {detail.resolutionNote ? ` · Nota: "${detail.resolutionNote}"` : ""}
                </Text>
              </View>
            ) : !detail.canResolve ? (
              <Text style={styles.readOnlyText}>
                Você tem acesso somente de visualização para esta revisão. Um líder ou administrador precisa decidir.
              </Text>
            ) : null}
          </View>

          {songLineDiff ? (
            <View style={styles.diffCard} testID="conflict-chord-diff">
              <Text style={styles.sectionTitle}>Comparação linha a linha da cifra</Text>
              <View style={styles.codeBlock}>
                {songLineDiff.map((line, index) => (
                  <Text
                    key={`${index}-${line.kind}`}
                    style={[
                      styles.codeLine,
                      line.kind === "added"
                        ? styles.codeAdded
                        : line.kind === "removed"
                          ? styles.codeRemoved
                          : styles.codeSame,
                    ]}
                  >
                    {line.kind === "added" ? "+ " : line.kind === "removed" ? "- " : "  "}
                    {line.text || " "}
                  </Text>
                ))}
              </View>
            </View>
          ) : null}

          <View style={styles.diffCard}>
            <Text style={styles.sectionTitle}>Campos comparados</Text>
            {(detail.changedFields.length > 0 ? detail.changedFields : Object.keys(detail.proposedSnapshot)).map(
              (field) => (
                <View key={field} style={styles.fieldBlock}>
                  <Text style={styles.fieldTitle}>{fieldDisplayLabel(field)}</Text>
                  <View style={styles.columns}>
                    {detail.baseSnapshot ? (
                      <View style={styles.column}>
                        <Text style={styles.columnLabel}>Base offline</Text>
                        <Text style={styles.columnValue}>{formatSnapshotField(detail.baseSnapshot[field])}</Text>
                      </View>
                    ) : null}
                    <View style={styles.column}>
                      <Text style={styles.columnLabel}>Servidor atual</Text>
                      <Text style={styles.columnValue}>
                        {detail.targetExists
                          ? formatSnapshotField(detail.serverSnapshot?.[field])
                          : "(Item excluído no servidor)"}
                      </Text>
                    </View>
                    <View style={styles.column}>
                      <Text style={styles.columnLabel}>Proposta offline</Text>
                      <Text style={styles.columnValue}>{formatSnapshotField(detail.proposedSnapshot[field])}</Text>
                    </View>
                  </View>
                </View>
              ),
            )}
          </View>

          {detail.status === "OPEN" && detail.canResolve ? (
            <View style={styles.decisionCard}>
              <Text style={styles.sectionTitle}>Decisão da revisão</Text>

              <Text style={styles.inputLabel}>Observação (opcional)</Text>
              <TextInput
                style={styles.noteInput}
                value={note}
                onChangeText={setNote}
                placeholder="Ex.: Mantida a cifra atual e preservadas observações"
                placeholderTextColor={colors.muted}
                maxLength={500}
                testID="conflict-resolution-note"
              />

              {mergeMode && supportsMerge ? (
                <View style={styles.mergeBox} testID="conflict-merge-editor">
                  <Text style={styles.mergeHeader}>Montar versão mesclada</Text>
                  {detail.changedFields.map((field) => (
                    <View key={`merge-${field}`} style={styles.mergeFieldRow}>
                      <View style={styles.mergeFieldTop}>
                        <Text style={styles.fieldTitle}>{fieldDisplayLabel(field)}</Text>
                        <View style={styles.mergeSourceButtons}>
                          <Button
                            title="Usar atual"
                            variant="secondary"
                            size="sm"
                            onPress={() => selectMergeSource(field, "server")}
                          />
                          <Button
                            title="Usar proposta"
                            variant="secondary"
                            size="sm"
                            onPress={() => selectMergeSource(field, "proposed")}
                          />
                        </View>
                      </View>
                      {EDITABLE_TEXT_FIELDS.has(field) ? (
                        <TextInput
                          style={[styles.noteInput, field === "content" && styles.multilineInput]}
                          multiline={field === "content" || field === "comments"}
                          value={String(mergedDraft[field] ?? "")}
                          onChangeText={(text) =>
                            setMergedDraft((current) => ({ ...current, [field]: text }))
                          }
                          testID={`conflict-merge-input-${field}`}
                        />
                      ) : (
                        <Text style={styles.columnValue}>{formatSnapshotField(mergedDraft[field])}</Text>
                      )}
                    </View>
                  ))}
                  <View style={styles.actionsRow}>
                    <Button
                      title="Confirmar mesclagem"
                      variant="primary"
                      loading={submitting}
                      testID="conflict-submit-merge"
                      onPress={() =>
                        void submitResolution("apply_merge", {
                          recreateDeleted: !detail.targetExists && detail.canRecreate,
                        })
                      }
                    />
                    <Button
                      title="Cancelar mesclagem"
                      variant="secondary"
                      disabled={submitting}
                      onPress={() => setMergeMode(false)}
                    />
                  </View>
                </View>
              ) : (
                <View style={styles.actionsRow}>
                  <Button
                    title="Manter versão atual"
                    variant="secondary"
                    loading={submitting}
                    testID="conflict-keep-current"
                    onPress={() => void submitResolution("keep_current")}
                  />
                  {detail.targetExists ? (
                    <Button
                      title="Aplicar proposta offline"
                      variant="primary"
                      loading={submitting}
                      testID="conflict-apply-proposal"
                      onPress={() => void submitResolution("apply_proposal")}
                    />
                  ) : detail.canRecreate ? (
                    <Button
                      title="Recriar item excluído"
                      variant="primary"
                      loading={submitting}
                      testID="conflict-recreate-deleted"
                      onPress={() => void submitResolution("apply_proposal", { recreateDeleted: true })}
                    />
                  ) : null}
                  {supportsMerge ? (
                    <Button
                      title="Mesclar alterações"
                      variant="secondary"
                      disabled={submitting}
                      testID="conflict-open-merge"
                      onPress={() => setMergeMode(true)}
                    />
                  ) : null}
                </View>
              )}
            </View>
          ) : null}
        </View>
      )}
    </Screen>
  );
}

const useStyles = createThemedStyles(() => ({
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: spacing.lg,
  },
  backButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: controlSizes.compact,
  },
  backText: { ...typography.label, color: colors.primary },
  staleBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.warningSoft,
    marginBottom: spacing.md,
  },
  staleBannerText: { ...typography.metadata, color: colors.warningTextStrong, flex: 1 },
  errorBanner: { marginBottom: spacing.md },
  body: { gap: spacing.lg },
  summaryCard: { ...uiPatterns.section, gap: spacing.sm },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  title: { ...uiPatterns.sectionTitle },
  meta: { ...typography.metadata, color: colors.muted },
  resolvedBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.successSoft,
  },
  resolvedText: { ...typography.label, color: colors.success, flex: 1 },
  readOnlyText: { ...typography.metadata, color: colors.warningTextStrong },
  diffCard: { ...uiPatterns.section, gap: spacing.md },
  sectionTitle: { ...typography.sectionTitle, color: colors.ink },
  codeBlock: {
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: "hidden",
  },
  codeLine: {
    ...typography.metadata,
    fontFamily: fontFamilies.monospace,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xxs,
  },
  codeSame: { color: colors.text, backgroundColor: colors.surface },
  codeAdded: { color: colors.success, backgroundColor: colors.successSoft },
  codeRemoved: { color: colors.danger, backgroundColor: colors.dangerSoft },
  fieldBlock: {
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  fieldTitle: { ...typography.label, color: colors.ink },
  columns: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  column: {
    flexGrow: 1,
    flexBasis: 200,
    padding: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.line,
    gap: spacing.xs,
  },
  columnLabel: { ...typography.badge, color: colors.muted, textTransform: "uppercase" },
  columnValue: { ...typography.metadata, color: colors.text },
  decisionCard: { ...uiPatterns.section, gap: spacing.md },
  inputLabel: { ...uiPatterns.fieldLabel },
  noteInput: {
    minHeight: controlSizes.default,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    color: colors.ink,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    ...typography.body,
  },
  multilineInput: {
    minHeight: 140,
    textAlignVertical: "top",
    fontFamily: fontFamilies.monospace,
  },
  mergeBox: { gap: spacing.md },
  mergeHeader: { ...typography.cardTitle, color: colors.ink },
  mergeFieldRow: { gap: spacing.xs },
  mergeFieldTop: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  mergeSourceButtons: { flexDirection: "row", gap: spacing.xs },
  actionsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
}));
