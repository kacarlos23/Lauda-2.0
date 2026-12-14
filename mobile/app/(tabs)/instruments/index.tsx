import { useDockContentClearance } from "../../../src/navigation/stagingDockClearance";
import { uiPatterns } from "../../../src/components/ui/patterns";
import { InputControl as TextInput } from "../../../src/components/ui/InputControl";
import { InstrumentBadge } from "../../../src/components/instruments/InstrumentBadge";
import { InstrumentAppearanceEditor } from "../../../src/components/instruments/InstrumentAppearanceEditor";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, Text, TouchableOpacity, View } from "react-native";
import { Redirect, useLocalSearchParams } from "expo-router";
import { Edit3, Plus, Save, Trash2, X } from "lucide-react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AppInput, EmptyState, ErrorBanner, FilterButton, FilterPanel, LoadingState } from "../../../src/components/ui";
import { useAuthStore } from "../../../src/store/authStore";
import { useInstrumentStore } from "../../../src/store/instrumentStore";
import {
  canManageInstrumentCatalog,
  canViewInstrumentCatalog,
  buildDeleteInstrumentConfirmation,
  normalizeColorHex,
  normalizeInstrumentName,
  validateInstrumentForm,
} from "../../../src/utils/instrumentCatalog";
import { Instrument } from "../../../src/types";
import {
  colors,
  controlSizes,
  fontSizes,
  fontWeights,
  iconSizes,
  lineHeights,
  radii,
  screen,
  spacing,
} from "../../../src/theme";
import { AppBackButton } from "../../../src/components/AppBackButton";
import { safeReturnTo } from "../../../src/utils/navigation";
import { emptyInstrumentFilters, filterInstruments, hasActiveFilters, InstrumentListFilters } from "../../../src/utils/listFilters";
import { nav } from "../../../src/navigation/routes";
import { createThemedStyles } from "../../../src/hooks/useThemedStyles";

const emptyForm = { name: "", colorHex: "", iconKey: "" };

export default function InstrumentCatalogScreen() {
  const styles = useStyles();
  const withDockClearance = useDockContentClearance();
  const params = useLocalSearchParams<{ returnTo?: string | string[] }>();
  const returnTo = safeReturnTo(params.returnTo, [nav.profile, nav.church] as const, nav.profile);
  const { user } = useAuthStore();
  const {
    instruments,
    loading,
    saving,
    deletingId,
    error,
    clearError,
    createInstrument,
    deleteInstrument,
    loadInstruments,
    updateInstrument,
  } = useInstrumentStore();
  const scrollRef = useRef<ScrollView>(null);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [filters, setFilters] = useState<InstrumentListFilters>(emptyInstrumentFilters);
  const [draftFilters, setDraftFilters] = useState<InstrumentListFilters>(emptyInstrumentFilters);
  const [showFilters, setShowFilters] = useState(false);
  const canView = canViewInstrumentCatalog(user);
  const canManage = canManageInstrumentCatalog(user);
  const activeFilters = hasActiveFilters(filters);
  const canApplyFilters = hasActiveFilters(draftFilters);
  const filteredInstruments = filterInstruments(instruments, filters);

  useEffect(() => {
    if (canView) {
      void loadInstruments();
    }
  }, [canView, loadInstruments]);

  if (!canView) {
    return <Redirect href={nav.profile} />;
  }

  const resetForm = () => {
    setForm(emptyForm);
    setEditingId(null);
    setFormError(null);
  };

  const showStoreError = () => {
    const message = useInstrumentStore.getState().error;
    if (message) {
      Alert.alert("Erro", message);
      return true;
    }

    return false;
  };

  const handleSubmit = async () => {
    const validation = validateInstrumentForm(form);
    if (validation) {
      setFormError(validation);
      return;
    }

    setFormError(null);
    const payload = {
      name: normalizeInstrumentName(form.name),
      colorHex: normalizeColorHex(form.colorHex),
      iconKey: form.iconKey || null,
    };

    try {
      if (editingId) {
        await updateInstrument(editingId, payload);
      } else {
        await createInstrument(payload);
      }
      resetForm();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Não foi possível salvar o instrumento.";
      setFormError(message);
      Alert.alert("Erro", message);
    }
  };

  const handleEdit = (instrument: Instrument) => {
    clearError();
    setForm({
      name: instrument.name,
      colorHex: instrument.colorHex ?? "",
      iconKey: instrument.iconKey ?? "",
    });
    setEditingId(instrument.id);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
    setFormError(null);
  };

  const handleDelete = (instrument: Instrument) => {
    const confirmation = buildDeleteInstrumentConfirmation(async () => {
      try {
        await deleteInstrument(instrument.id);
        if (editingId === instrument.id) {
          resetForm();
        }
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : "Não foi possível excluir o instrumento.";
        Alert.alert("Erro", message);
      }
    });

    Alert.alert(confirmation.title, confirmation.message, confirmation.buttons);
  };

  const retryLoad = () => {
    clearError();
    void loadInstruments();
  };

  const openFilters = () => {
    setDraftFilters(filters);
    setShowFilters(true);
  };

  const clearFilters = () => {
    setFilters(emptyInstrumentFilters);
    setDraftFilters(emptyInstrumentFilters);
    setShowFilters(false);
  };

  const applyFilters = () => {
    if (!hasActiveFilters(draftFilters)) return;
    setFilters(draftFilters);
    setShowFilters(false);
  };

  return (
    <SafeAreaView style={styles.safe} edges={["left", "right"]}>
      <FilterPanel
        visible={showFilters}
        title="Filtrar instrumentos"
        canApply={canApplyFilters}
        onApply={applyFilters}
        onClose={() => setShowFilters(false)}
        onClear={activeFilters || canApplyFilters ? clearFilters : undefined}
      >
        <AppInput
          label="Palavra-chave geral"
          value={draftFilters.query ?? ""}
          onChangeText={(query) => setDraftFilters((current) => ({ ...current, query }))}
          placeholder="Nome ou cor"
          accessibilityLabel="Buscar instrumentos e cargos"
        />
      </FilterPanel>
      <ScrollView ref={scrollRef} contentContainerStyle={withDockClearance(styles.container)} keyboardShouldPersistTaps="handled">
        <View style={styles.backRow}><AppBackButton href={returnTo} /></View>
        <View style={styles.header}>
          <Text style={styles.title}>Instrumentos/Cargos</Text>
          <Text style={styles.subtitle}>
            {canManage
              ? "Gerencie o catálogo usado nos perfis e na lista de membros."
              : "Consulte os instrumentos e cargos usados nos perfis e escalas."}
          </Text>
        </View>

        {canManage ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>{editingId ? "Editar instrumento/cargo" : "Novo instrumento/cargo"}</Text>
            <TextInput
              style={styles.input}
              value={form.name}
              onChangeText={(name) => setForm((current) => ({ ...current, name }))}
              accessibilityLabel="Nome do instrumento/cargo"
              maxLength={50}
              placeholder="Nome"
              placeholderTextColor={colors.muted}
              autoCapitalize="words"
              testID="instrument-name-input"
            />
            <InstrumentAppearanceEditor key={editingId ?? "new"} value={form} onChange={setForm} />
            {editingId ? <Text style={styles.subtitle}>O visual deste instrumento será atualizado em todos os perfis que o utilizam.</Text> : null}
            <ErrorBanner message={formError} style={styles.formError} />
            <View style={styles.formActions}>
              <TouchableOpacity
                style={[styles.primaryButton, saving && styles.disabledButton]}
                onPress={() => void handleSubmit()}
                disabled={saving}
                accessibilityRole="button"
                testID="instrument-save-button"
              >
                {saving ? (
                  <ActivityIndicator color={colors.surface} />
                ) : editingId ? (
                  <Save color={colors.surface} size={iconSizes.s17} />
                ) : (
                  <Plus color={colors.surface} size={iconSizes.s17} />
                )}
                <Text style={styles.primaryButtonText}>{editingId ? "Salvar" : "Criar"}</Text>
              </TouchableOpacity>
              {editingId ? (
                <TouchableOpacity
                  style={styles.secondaryButton}
                  onPress={resetForm}
                  accessibilityRole="button"
                  testID="instrument-cancel-edit-button"
                >
                  <X color={colors.primary} size={iconSizes.s17} />
                  <Text style={styles.secondaryButtonText}>Cancelar</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        ) : null}

        <View style={styles.section}>
          <View style={styles.listHeader}>
            <Text style={styles.sectionTitle}>Catálogo</Text>
            <View style={styles.listActions}>
              <FilterButton active={activeFilters} onPress={openFilters} accessibilityLabel="Abrir filtros de instrumentos" />
              {loading ? <ActivityIndicator color={colors.primary} /> : null}
            </View>
          </View>
          {activeFilters ? (
            <TouchableOpacity style={styles.secondaryButton} onPress={clearFilters} accessibilityRole="button" accessibilityLabel="Limpar filtros de instrumentos">
              <Text style={styles.secondaryButtonText}>Limpar filtros</Text>
            </TouchableOpacity>
          ) : null}
          {error && !loading ? (
            <View style={styles.errorBox}>
              <ErrorBanner
                message={error}
                action={
                  <TouchableOpacity style={styles.secondaryButton} onPress={retryLoad} accessibilityRole="button" accessibilityLabel="Tentar carregar instrumentos novamente">
                    <Text style={styles.secondaryButtonText}>Tentar novamente</Text>
                  </TouchableOpacity>
                }
              />
            </View>
          ) : null}

          {loading ? (
            <LoadingState centered={false} message="Carregando instrumentos..." style={styles.inlineLoading} />
          ) : !error && filteredInstruments.length === 0 ? (
            <EmptyState
              title={activeFilters ? "Nenhum instrumento encontrado" : "Nenhum instrumento cadastrado"}
              description={activeFilters
                ? "Ajuste ou limpe os filtros para ver outros instrumentos e cargos."
                : canManage
                  ? "Crie instrumentos ou cargos para organizar perfis, membros e escalas."
                  : "Nenhum instrumento ou cargo cadastrado até o momento."}
              action={activeFilters ? (
                <TouchableOpacity style={styles.secondaryButton} onPress={clearFilters} accessibilityRole="button" accessibilityLabel="Limpar filtros de instrumentos">
                  <Text style={styles.secondaryButtonText}>Limpar filtros</Text>
                </TouchableOpacity>
              ) : null}
            />
          ) : (
            <View style={styles.instrumentList}>
              {filteredInstruments.map((instrument) => {
                const isDeleting = deletingId === instrument.id;
                return (
                  <View key={instrument.id} style={styles.instrumentRow}>
                    <View style={styles.instrumentInfo}><InstrumentBadge instrument={instrument} /></View>
                    {canManage ? (
                      <>
                        <TouchableOpacity
                          style={styles.iconButton}
                          onPress={() => handleEdit(instrument)}
                          disabled={isDeleting}
                          accessibilityRole="button"
                          accessibilityLabel={`Editar ${instrument.name}`}
                          testID={`instrument-edit-${instrument.id}`}
                        >
                          <Edit3 color={colors.primary} size={iconSizes.s18} />
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.iconButton, styles.dangerButton]}
                          onPress={() => handleDelete(instrument)}
                          disabled={isDeleting}
                          accessibilityRole="button"
                          accessibilityLabel={`Excluir ${instrument.name}`}
                          testID={`instrument-delete-${instrument.id}`}
                        >
                          {isDeleting ? <ActivityIndicator color={colors.danger} /> : <Trash2 color={colors.danger} size={iconSizes.s18} />}
                        </TouchableOpacity>
                      </>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const useStyles = createThemedStyles(() => ({
  safe: { flex: 1, backgroundColor: colors.background },
  container: {
    width: "100%",
    maxWidth: screen.maxWidth,
    alignSelf: "center",
    padding: spacing.xl,
    paddingBottom: screen.contentBottomPadding,
  },
  header: { marginBottom: spacing.lg },
  backRow: { marginBottom: spacing.lg },
  title: { ...uiPatterns.pageTitle, marginBottom: spacing.xs },
  subtitle: { ...uiPatterns.subtitle },
  section: { ...uiPatterns.section, marginBottom: spacing.lg },
  sectionTitle: { ...uiPatterns.sectionTitle, marginBottom: spacing.md },
  input: {
    minHeight: 46,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surfaceMuted,
    color: colors.ink,
    fontSize: fontSizes.s15,
    fontWeight: fontWeights.semibold,
    paddingHorizontal: spacing.md,
    marginBottom: spacing.md,
  },
  colorRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  colorInput: { flex: 1 },
  colorPreview: {
    width: 46,
    height: 46,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
    marginBottom: spacing.md,
  },
  formActions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  primaryButton: { ...uiPatterns.action, ...uiPatterns.primaryAction },
  primaryButtonText: { ...uiPatterns.actionText, color: colors.surface },
  secondaryButton: { ...uiPatterns.action, ...uiPatterns.secondaryAction },
  secondaryButtonText: { ...uiPatterns.actionText, color: colors.primary },
  disabledButton: { opacity: 0.72 },
  listHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  listActions: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  errorBox: { gap: spacing.sm, marginBottom: spacing.md, alignItems: "flex-start" },
  formError: { marginBottom: spacing.md },
  inlineLoading: { alignItems: "flex-start", marginBottom: spacing.md },
  errorText: { color: colors.danger, fontSize: fontSizes.s13, fontWeight: fontWeights.bold, marginBottom: spacing.sm },
  instrumentList: { gap: spacing.sm },
  instrumentRow: {
    minHeight: 66,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surfaceMuted,
    padding: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  instrumentColor: {
    width: 28,
    height: 28,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
  },
  instrumentInfo: { flex: 1 },
  instrumentName: { color: colors.ink, fontSize: fontSizes.s15, fontWeight: fontWeights.extrabold, marginBottom: spacing.xs },
  instrumentColorText: { color: colors.muted, fontSize: fontSizes.s12, fontWeight: fontWeights.bold },
  iconButton: {
    width: controlSizes.medium,
    height: controlSizes.medium,
    borderRadius: radii.md,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.primarySoft,
  },
  dangerButton: { backgroundColor: colors.dangerSurfaceStrong },
}));
