import { useDockContentClearance } from "../../src/navigation/stagingDockClearance";
import { uiPatterns } from "../../src/components/ui/patterns";
import { InputControl as TextInput } from "../../src/components/ui/InputControl";
import { InstrumentBadge } from "../../src/components/instruments/InstrumentBadge";
import { InstrumentAppearanceEditor } from "../../src/components/instruments/InstrumentAppearanceEditor";
import { AppearancePreferences } from "../../src/components/ThemeControls";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Modal, Platform, ScrollView, Text, TouchableOpacity, View } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Camera, Check, Pencil, Globe2, LogOut, Plus, Save, Settings2, Trash2, User, X } from "lucide-react-native";
import { GROUP_HREFS, nav } from "../../src/navigation/routes";
import { Button, EmptyState, ErrorBanner, LoadingState, RoleBadge } from "../../src/components/ui";
import { InstallAppPanel } from "../../src/features/install/InstallAppPanel";
import { MfaSecurityPanel } from "../../src/components/MfaSecurityPanel";
import { OfflineSyncPanel } from "../../src/components/OfflineSyncPanel";
import { useOfflineStore } from "../../src/features/offline/offlineStore";
import { useResponsiveLayout } from "../../src/hooks/useResponsiveLayout";
import { useAuthStore } from "../../src/store/authStore";
import { instrumentService } from "../../src/services/instrumentService";
import { memberService } from "../../src/services/memberService";
import {
  canManageInstrumentCatalog,
  normalizeColorHex,
  normalizeInstrumentName,
  validateInstrumentForm,
} from "../../src/utils/instrumentCatalog";
import { formatRoleLabel, isGlobalAdmin } from "../../src/utils/permissions";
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
  shadow,
  spacing,
  typography,
} from "../../src/theme";
import { Instrument } from "../../src/types";
import { createThemedStyles } from "../../src/hooks/useThemedStyles";

const emptyInstrumentForm = { name: "", colorHex: "", iconKey: "" };

const MAX_AVATAR_DIMENSION = 256;
const MAX_AVATAR_DATA_URL_LENGTH = 70_000;

async function compressAvatarOnWeb(sourceUri: string): Promise<string | null> {
  if (Platform.OS !== "web" || typeof document === "undefined") {
    return null;
  }

  return new Promise((resolve) => {
    const ImageConstructor = (globalThis as { Image?: new () => HTMLImageElement }).Image;
    if (!ImageConstructor) {
      resolve(null);
      return;
    }

    const image = new ImageConstructor();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      try {
        const width = image.naturalWidth || image.width || MAX_AVATAR_DIMENSION;
        const height = image.naturalHeight || image.height || MAX_AVATAR_DIMENSION;
        const scale = Math.min(1, MAX_AVATAR_DIMENSION / Math.max(width, height));
        const targetWidth = Math.max(1, Math.round(width * scale));
        const targetHeight = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const context = canvas.getContext("2d");
        if (!context) {
          resolve(null);
          return;
        }
        context.drawImage(image, 0, 0, targetWidth, targetHeight);
        for (const mime of ["image/webp", "image/jpeg"]) {
          for (const quality of [0.75, 0.55, 0.35]) {
            const candidate = canvas.toDataURL(mime, quality);
            if (candidate.startsWith(`data:${mime};base64,`) && candidate.length <= MAX_AVATAR_DATA_URL_LENGTH) {
              resolve(candidate);
              return;
            }
          }
        }
        resolve(canvas.toDataURL("image/jpeg", 0.3));
      } catch {
        resolve(null);
      }
    };
    image.onerror = () => resolve(null);
    image.src = sourceUri;
  });
}

function getInstrumentIds(instruments?: Instrument[]): string[] {
  return instruments?.map((item) => item.id) ?? [];
}

function sortInstruments(instruments: Instrument[]): Instrument[] {
  return [...instruments].sort((first, second) =>
    first.name.localeCompare(second.name, "pt-BR", { sensitivity: "base" })
  );
}


export default function ProfileScreen() {
  const styles = useStyles();
  const withDockClearance = useDockContentClearance();
  const { user, logout, applyCurrentUser, refreshCurrentUser } = useAuthStore();
  const router = useRouter();
  const { section } = useLocalSearchParams<{ section?: string }>();
  const [availableInstruments, setAvailableInstruments] = useState<Instrument[]>([]);
  const [selectedInstruments, setSelectedInstruments] = useState<Instrument[]>(() => user?.instruments ?? []);
  const [selectedIds, setSelectedIds] = useState<string[]>(() => getInstrumentIds(user?.instruments));
  const [instrumentsLoading, setInstrumentsLoading] = useState(true);
  const [instrumentsSaving, setInstrumentsSaving] = useState(false);
  const [profileRefreshing, setProfileRefreshing] = useState(false);
  const [instrumentsError, setInstrumentsError] = useState<string | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [instrumentForm, setInstrumentForm] = useState(emptyInstrumentForm);
  const [instrumentFormError, setInstrumentFormError] = useState<string | null>(null);
  const [creatingInstrument, setCreatingInstrument] = useState(false);
  const [name, setName] = useState(user?.name ?? "");
  const [phone, setPhone] = useState(user?.phone ?? "");
  const [avatarUrl, setAvatarUrl] = useState<string | null>(user?.avatarUrl ?? null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const scrollViewRef = useRef<ScrollView>(null);
  const instrumentsSectionYRef = useRef<number | null>(null);
  const appSectionYRef = useRef<number | null>(null);
  const handledInstrumentsFocusRef = useRef(false);
  const handledAppFocusRef = useRef(false);
  const hasLoadedProfileDataRef = useRef(false);
  const inFlightProfileRefreshRef = useRef<Promise<void> | null>(null);
  const { isMobile } = useResponsiveLayout();
  const canManageInstruments = canManageInstrumentCatalog(user);
  const hasGlobalAccess = isGlobalAdmin(user);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  useEffect(() => {
    const instruments = user?.instruments ?? [];
    setSelectedInstruments(instruments);
    setSelectedIds(getInstrumentIds(instruments));
  }, [user?.id, user?.instruments]);

  useEffect(() => {
    setName(user?.name ?? "");
    setPhone(user?.phone ?? "");
    setAvatarUrl(user?.avatarUrl ?? null);
  }, [user?.id, user?.name, user?.phone, user?.avatarUrl]);

  const refreshProfileData = useCallback(async (options?: { initial?: boolean }) => {
    if (inFlightProfileRefreshRef.current) {
      return inFlightProfileRefreshRef.current;
    }

    const request = (async () => {
      try {
        setInstrumentsError(null);
        if (options?.initial && !hasLoadedProfileDataRef.current) {
          setInstrumentsLoading(true);
        } else {
          setProfileRefreshing(true);
        }
        const [instruments, currentMember] = await Promise.all([
          instrumentService.getInstruments(),
          memberService.getCurrentMember(),
        ]);
        const currentInstruments = currentMember.instruments ?? [];
        const currentIds = getInstrumentIds(currentInstruments);
        setAvailableInstruments(sortInstruments(instruments));
        setSelectedInstruments(currentInstruments);
        setSelectedIds(currentIds);
        hasLoadedProfileDataRef.current = true;
        await applyCurrentUser({
          id: currentMember.id,
          name: currentMember.name,
          email: currentMember.email,
          role: currentMember.role,
          tenantId: currentMember.tenantId,
          instruments: currentInstruments,
          phone: currentMember.phone,
          avatarUrl: currentMember.avatarUrl,
        });
      } catch (error) {
        setInstrumentsError(error instanceof Error ? error.message : "Não foi possível carregar instrumentos.");
      } finally {
        setInstrumentsLoading(false);
        setProfileRefreshing(false);
      }
    })();

    inFlightProfileRefreshRef.current = request;
    try {
      await request;
    } finally {
      if (inFlightProfileRefreshRef.current === request) inFlightProfileRefreshRef.current = null;
    }
  }, [applyCurrentUser]);

  useFocusEffect(useCallback(() => {
    handledInstrumentsFocusRef.current = false;
    handledAppFocusRef.current = false;
    void refreshProfileData({ initial: !hasLoadedProfileDataRef.current });
    return () => {
      handledInstrumentsFocusRef.current = false;
      handledAppFocusRef.current = false;
    };
  }, [refreshProfileData]));

  useEffect(() => {
    if (section !== "instruments") {
      handledInstrumentsFocusRef.current = false;
      return;
    }
    if (instrumentsLoading || instrumentsError || handledInstrumentsFocusRef.current) {
      return;
    }
    handledInstrumentsFocusRef.current = true;
    setPickerVisible(true);
    if (instrumentsSectionYRef.current !== null) {
      scrollViewRef.current?.scrollTo({
        y: Math.max(0, instrumentsSectionYRef.current - spacing.lg),
        animated: true,
      });
    }
  }, [section, instrumentsLoading, instrumentsError]);

  useEffect(() => {
    if (section !== "app" || isMobile) {
      handledAppFocusRef.current = false;
      return;
    }
    if (handledAppFocusRef.current || appSectionYRef.current === null) {
      return;
    }
    handledAppFocusRef.current = true;
    scrollViewRef.current?.scrollTo({
      y: Math.max(0, appSectionYRef.current - spacing.lg),
      animated: true,
    });
  }, [section, isMobile]);

  const performLogout = async () => {
    await logout();
    router.replace(GROUP_HREFS.auth);
  };

  const handleLogout = () => {
    const pendingCount = useOfflineStore.getState().pendingCount;
    const message =
      pendingCount > 0
        ? `Você possui ${pendingCount} alteração(ões) salva(s) offline ainda não sincronizada(s). Ao sair agora, essas alterações serão descartadas neste aparelho. Deseja encerrar sua sessão?`
        : "Deseja encerrar sua sessão?";
    if (Platform.OS === "web") {
      const confirmed = window.confirm(message);
      if (confirmed) {
        void performLogout();
      }
      return;
    }
    Alert.alert("Sair", message, [
      { text: "Cancelar", style: "cancel" },
      {
        text: pendingCount > 0 ? "Descartar e sair" : "Sair",
        style: "destructive",
        onPress: () => void performLogout(),
      },
    ]);
  };

  const showInstrumentError = (message: string) => {
    Alert.alert("Erro", message);
  };

  const handleToggleInstrument = async (instrumentId: string) => {

    const previousIds = selectedIds;
    const previousInstruments = selectedInstruments;
    const nextIds = selectedSet.has(instrumentId)
      ? selectedIds.filter((id) => id !== instrumentId)
      : [...selectedIds, instrumentId];
    const optimisticInstruments = nextIds
      .map((id) => availableInstruments.find((instrument) => instrument.id === id) ?? selectedInstruments.find((instrument) => instrument.id === id))
      .filter((instrument): instrument is Instrument => Boolean(instrument));

    setSelectedIds(nextIds);
    setSelectedInstruments(optimisticInstruments);
    setInstrumentsSaving(true);

    try {
      const result = await instrumentService.updateMyInstruments(nextIds);
      setSelectedIds(getInstrumentIds(result.instruments));
      setSelectedInstruments(result.instruments);
      await applyCurrentUser({ instruments: result.instruments });
      void refreshCurrentUser();
    } catch (error) {
      setSelectedIds(previousIds);
      setSelectedInstruments(previousInstruments);
      showInstrumentError(error instanceof Error ? error.message : "Não foi possível atualizar instrumentos.");
    } finally {
      setInstrumentsSaving(false);
    }
  };

  const pickAvatar = async () => {
    setProfileError(null);
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      setProfileError("Permita o acesso às fotos para selecionar uma imagem.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.3,
      base64: true,
    });
    if (result.canceled) return;
    const asset = result.assets[0];
    const rawDataUri = asset.base64 ? `data:${asset.mimeType ?? "image/jpeg"};base64,${asset.base64}` : null;
    const compressedWeb = await compressAvatarOnWeb(asset.uri || rawDataUri || "");
    const nextAvatar = compressedWeb ?? rawDataUri;
    if (!nextAvatar) {
      setProfileError("Não foi possível processar a imagem selecionada.");
      return;
    }
    if (nextAvatar.length > 3_000_000) {
      setProfileError("A imagem é muito grande. Escolha uma foto menor.");
      return;
    }
    setAvatarUrl(nextAvatar);
  };

  const saveProfile = async () => {
    if (name.trim().length < 2) {
      setProfileError("Informe um nome com ao menos 2 caracteres.");
      return;
    }
    setProfileSaving(true);
    setProfileError(null);
    try {
      const updated = await memberService.updateMyProfile({ name: name.trim(), phone: phone.trim() || null, avatarUrl });
      await applyCurrentUser({ name: updated.name, phone: updated.phone, avatarUrl: updated.avatarUrl });
      void refreshCurrentUser();
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : "Não foi possível atualizar o perfil.");
    } finally {
      setProfileSaving(false);
    }
  };

  const resetInstrumentForm = () => {
    setInstrumentForm(emptyInstrumentForm);
    setInstrumentFormError(null);
  };

  const handleCreateInstrument = async () => {
    const validation = validateInstrumentForm(instrumentForm);
    if (validation) {
      setInstrumentFormError(validation);
      return;
    }

    setCreatingInstrument(true);
    setInstrumentFormError(null);

    try {
      const created = await instrumentService.createInstrument({
        name: normalizeInstrumentName(instrumentForm.name),
        colorHex: normalizeColorHex(instrumentForm.colorHex),
        iconKey: instrumentForm.iconKey || null,
      });
      const nextIds = Array.from(new Set([...selectedIds, created.id]));
      const result = await instrumentService.updateMyInstruments(nextIds);

      setAvailableInstruments((current) => sortInstruments([...current.filter((item) => item.id !== created.id), created]));
      setSelectedIds(getInstrumentIds(result.instruments));
      setSelectedInstruments(result.instruments);
      await applyCurrentUser({ instruments: result.instruments });
      void refreshCurrentUser();
      resetInstrumentForm();
    } catch (error) {
      setInstrumentFormError(error instanceof Error ? error.message : "Não foi possível criar o instrumento.");
    } finally {
      setCreatingInstrument(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={["left", "right"]}>
      <ScrollView ref={scrollViewRef} contentContainerStyle={withDockClearance(styles.container)}>
        <View style={styles.profileCard}>
          <TouchableOpacity style={styles.avatarButton} onPress={() => void pickAvatar()} accessibilityLabel="Alterar foto de perfil" testID="profile-avatar-picker">
            {avatarUrl ? <Image source={{ uri: avatarUrl }} style={styles.avatarImage} /> : <View style={styles.avatarCircle}><User color={colors.surface} size={iconSizes.s38} strokeWidth={2.4} /></View>}
            <View style={styles.cameraBadge}><Camera color={colors.surface} size={iconSizes.s16} strokeWidth={2.6} /></View>
          </TouchableOpacity>

          <View style={styles.profileIdentity}>
            <Text style={styles.name}>{user?.name}</Text>
            <Text style={styles.email}>{user?.email}</Text>
            <RoleBadge status={user?.role} label={formatRoleLabel(user?.role)} style={styles.badge} textStyle={styles.badgeText} />
            {profileRefreshing ? <Text style={styles.refreshingText}>Atualizando dados...</Text> : null}
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Editar dados</Text>
          <Text style={styles.rowLabel}>Nome</Text>
          <TextInput accessibilityLabel="Nome" style={styles.profileInput} value={name} onChangeText={setName} autoCapitalize="words" testID="profile-name-input" />
          <Text style={styles.rowLabel}>Telefone</Text>
          <TextInput accessibilityLabel="Telefone" style={styles.profileInput} value={phone} onChangeText={setPhone} keyboardType="phone-pad" placeholder="Opcional" placeholderTextColor={colors.muted} testID="profile-phone-input" />
          <Text style={styles.rowLabel}>E-mail</Text>
          <View style={styles.readonlyInput}><Text style={styles.rowValue}>{user?.email}</Text></View>
          {avatarUrl ? <TouchableOpacity style={styles.removePhotoButton} onPress={() => setAvatarUrl(null)}><Trash2 color={colors.danger} size={iconSizes.s16} /><Text style={styles.removePhotoText}>Remover foto</Text></TouchableOpacity> : null}
          <ErrorBanner message={profileError} style={styles.profileError} />
          <TouchableOpacity style={[styles.saveProfileButton, profileSaving && styles.buttonDisabled]} onPress={() => void saveProfile()} disabled={profileSaving} testID="profile-save-button">
            {profileSaving ? <ActivityIndicator color={colors.surface} /> : <Save color={colors.surface} size={iconSizes.s17} />}
            <Text style={styles.saveProfileText}>{profileSaving ? "Salvando..." : "Salvar dados"}</Text>
          </TouchableOpacity>
          <View style={styles.permissionRow}><Text style={styles.rowLabel}>Permissão</Text><Text style={styles.rowValue}>{formatRoleLabel(user?.role)}</Text></View>
        </View>

        <AppearancePreferences />

        {hasGlobalAccess ? (
          <View style={styles.globalAccessCard}>
            <View style={styles.globalAccessHeader}>
              <View style={styles.globalAccessIcon}>
                <Globe2 color={colors.primary} size={iconSizes.s22} strokeWidth={2.5} />
              </View>
              <View style={styles.globalAccessTextBox}>
                <Text style={styles.globalAccessTitle}>Acesso global</Text>
                <Text style={styles.globalAccessText}>
                  Você pode visualizar e administrar todas as igrejas cadastradas no sistema.
                </Text>
              </View>
            </View>
            <TouchableOpacity
              style={styles.globalAccessButton}
              onPress={() => router.push(nav.globalAdmin)}
              accessibilityRole="button"
              testID="open-global-admin-button"
            >
              <Text style={styles.globalAccessButtonText}>Abrir Painel Global</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        <MfaSecurityPanel />

        <View
          style={styles.section}
          testID="profile-instruments-section"
          onLayout={(event) => {
            instrumentsSectionYRef.current = event.nativeEvent.layout.y;
          }}
        >
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Meus instrumentos/cargos</Text>
            {!instrumentsLoading && !instrumentsError ? (
              <TouchableOpacity
                style={styles.editInstrumentsButton}
                onPress={() => setPickerVisible(true)}
                accessibilityRole="button"
                accessibilityLabel="Selecionar instrumentos e cargos"
                testID="open-instrument-picker"
              >
                <Pencil color={colors.ink} size={iconSizes.s14} />
                <Text style={styles.editInstrumentsButtonText}>
                  {selectedInstruments.length > 0 ? "Editar" : "Selecionar"}
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {instrumentsLoading ? (
            <LoadingState centered={false} message="Carregando instrumentos..." style={styles.instrumentLoading} />
          ) : instrumentsError ? (
            <View style={styles.instrumentLoading}>
              <ErrorBanner
                message={instrumentsError}
                action={
                  <Button
                    title="Tentar novamente"
                    variant="secondary"
                    size="sm"
                    style={styles.retryButton}
                    onPress={() => void refreshProfileData({ initial: true })}
                    accessibilityLabel="Tentar carregar instrumentos novamente"
                  />
                }
              />
            </View>
          ) : selectedInstruments.length === 0 ? (
            <EmptyState
              title="Nenhum instrumento selecionado"
              description="Selecione os instrumentos ou cargos que aparecem no seu perfil."
              action={
                <Button
                  title="Selecionar"
                  variant="secondary"
                  size="sm"
                  onPress={() => setPickerVisible(true)}
                  accessibilityLabel="Selecionar instrumentos e cargos"
                />
              }
            />
          ) : (
            <View style={styles.instrumentList}>
              {selectedInstruments.map((instrument) => <InstrumentBadge key={instrument.id} instrument={instrument} />)}
            </View>
          )}
        </View>

        <Modal
          visible={pickerVisible}
          animationType="fade"
          transparent
          onRequestClose={() => setPickerVisible(false)}
        >
          <View style={styles.modalBackdrop}>
            <View style={styles.modalCard}>
              <View style={styles.modalHeader}>
                <View style={styles.modalTitleGroup}>
                  <Text style={styles.modalTitle}>Selecionar instrumentos/cargos</Text>
                  <Text style={styles.modalSubtitle}>
                    {instrumentsSaving
                      ? "Salvando vínculo no servidor..."
                      : "Toque nas opções para atualizar o seu perfil."}
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.closeButton}
                  onPress={() => setPickerVisible(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Fechar seleção de instrumentos"
                >
                  <X color={colors.primary} size={iconSizes.s20} strokeWidth={2.5} />
                </TouchableOpacity>
              </View>

              <ScrollView style={styles.modalList} contentContainerStyle={styles.modalListContent}>
              {canManageInstruments ? (
                <View style={styles.createInstrumentBox}>
                  <Text style={styles.createInstrumentTitle}>Novo instrumento/cargo</Text>
                  <TextInput
                    style={styles.modalInput}
                    value={instrumentForm.name}
                    onChangeText={(name) => {
                      setInstrumentForm((current) => ({ ...current, name }));
                      setInstrumentFormError(null);
                    }}
                    accessibilityLabel="Nome do novo instrumento/cargo"
                    maxLength={50}
                    placeholder="Nome"
                    placeholderTextColor={colors.muted}
                    autoCapitalize="words"
                    testID="profile-instrument-name-input"
                  />
                  <InstrumentAppearanceEditor value={instrumentForm} onChange={setInstrumentForm} testID="profile-instrument" />
                  <ErrorBanner message={instrumentFormError} style={styles.profileError} />
                  <TouchableOpacity
                    style={[styles.createInstrumentButton, creatingInstrument && styles.buttonDisabled]}
                    onPress={() => void handleCreateInstrument()}
                    disabled={creatingInstrument}
                    accessibilityRole="button"
                    testID="profile-instrument-create-button"
                  >
                    {creatingInstrument ? (
                      <ActivityIndicator color={colors.surface} />
                    ) : (
                      <Plus color={colors.surface} size={iconSizes.s17} strokeWidth={2.4} />
                    )}
                    <Text style={styles.createInstrumentButtonText}>Criar e selecionar</Text>
                  </TouchableOpacity>
                </View>
              ) : null}


                {availableInstruments.length === 0 ? (
                  <EmptyState
                    title="Nenhum instrumento disponível"
                    description="Peça a um administrador para cadastrar instrumentos ou cargos."
                  />
                ) : (
                  availableInstruments.map((instrument) => {
                    const selected = selectedSet.has(instrument.id);
                    return (
                      <TouchableOpacity
                        key={instrument.id}
                        style={[styles.modalInstrumentRow, selected && styles.modalInstrumentRowSelected]}
                        onPress={() => void handleToggleInstrument(instrument.id)}
                        accessibilityRole="button"
                        accessibilityLabel={`${selected ? "Remover" : "Adicionar"} ${instrument.name}`}
                        testID={`instrument-toggle-${instrument.id}`}
                      >
                        <View style={{ flex: 1 }}><InstrumentBadge instrument={instrument} /></View>
                        {selected ? <Check color={colors.primary} size={iconSizes.s20} strokeWidth={2.8} /> : null}
                      </TouchableOpacity>
                    );
                  })
                )}
              </ScrollView>
            </View>
          </View>
        </Modal>

        {canManageInstruments ? (
          <TouchableOpacity
            style={styles.adminButton}
            onPress={() => router.push(nav.instruments(nav.profile))}
            accessibilityRole="button"
            accessibilityLabel="Gerenciar instrumentos e cargos"
            testID="manage-instruments-button"
          >
            <Settings2 color={colors.primary} size={iconSizes.s18} strokeWidth={2.5} />
            <Text style={styles.adminButtonText}>Gerenciar instrumentos/cargos</Text>
          </TouchableOpacity>
        ) : null}

        {!isMobile ? (
          <View
            testID="profile-app-section"
            onLayout={(event) => {
              appSectionYRef.current = event.nativeEvent.layout.y;
              if (section === "app" && !handledAppFocusRef.current) {
                handledAppFocusRef.current = true;
                scrollViewRef.current?.scrollTo({
                  y: Math.max(0, event.nativeEvent.layout.y - spacing.lg),
                  animated: true,
                });
              }
            }}
          >
            <InstallAppPanel variant="card" testIDPrefix="profile-install" />
          </View>
        ) : null}

        <OfflineSyncPanel variant="card" testIDPrefix="profile-offline" />

        <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout} testID="logout-submit">
          <LogOut color={colors.danger} size={iconSizes.s18} strokeWidth={2.6} />
          <Text style={styles.logoutText}>Sair da conta</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const useStyles = createThemedStyles(() => ({
  safe: { flex: 1, backgroundColor: colors.background },
  container: {
    width: "100%",
    maxWidth: screen.listMaxWidth,
    alignSelf: "center",
    padding: spacing.xl,
    paddingBottom: screen.contentBottomPadding,
  },
  profileCard: { ...uiPatterns.section, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.lg, marginBottom: spacing.lg },
  profileIdentity: { flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 200, alignItems: "flex-start" },
  avatarCircle: {
    width: 92,
    height: 92,
    borderRadius: radii.pill,
    backgroundColor: colors.primary,
    justifyContent: "center",
    alignItems: "center",
  },
  avatarButton: { width: 96, height: 96, alignItems: "center", justifyContent: "center" },
  avatarImage: { width: 92, height: 92, borderRadius: radiusValues.r46, backgroundColor: colors.surfaceMuted },
  cameraBadge: { position: "absolute", right: 0, bottom: 0, width: 32, height: 32, borderRadius: radiusValues.r16, backgroundColor: colors.primary, borderWidth: 3, borderColor: colors.surface, alignItems: "center", justifyContent: "center" },
  name: { fontSize: fontSizes.s30, fontWeight: fontWeights.bold, lineHeight: lineHeights.h36, color: colors.ink, marginBottom: spacing.xs },
  email: { ...typography.metadata, color: colors.muted, marginBottom: spacing.md },
  badge: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  badgeText: { ...typography.badge, textTransform: "uppercase" },
  refreshingText: { ...typography.badge, color: colors.muted, fontWeight: fontWeights.regular, marginTop: spacing.sm },
  section: { ...uiPatterns.section, marginBottom: spacing.lg },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  sectionHeaderText: { flex: 1 },
  sectionTitle: { ...uiPatterns.sectionTitle, marginBottom: spacing.md },
  row: {
    paddingVertical: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  rowLabel: { ...uiPatterns.fieldLabel },
  rowValue: { ...typography.body, color: colors.text },
  profileInput: { minHeight: controlSizes.default, borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surface, color: colors.ink, paddingHorizontal: spacing.md, fontSize: fontSizes.s15, marginBottom: spacing.md },
  readonlyInput: { ...uiPatterns.readonlyField, marginBottom: spacing.md },
  removePhotoButton: { alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: spacing.xs, marginBottom: spacing.md },
  removePhotoText: { ...typography.label, color: colors.danger },
  saveProfileButton: { ...uiPatterns.action, ...uiPatterns.primaryAction, marginTop: spacing.xs },
  saveProfileText: { ...uiPatterns.actionText, color: colors.surface },
  permissionRow: { borderTopWidth: 1, borderTopColor: colors.line, marginTop: spacing.lg, paddingTop: spacing.md },
  globalAccessCard: {
    backgroundColor: colors.primarySoft,
    borderRadius: radii.lg,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.line,
    marginBottom: spacing.lg,
  },
  globalAccessHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  globalAccessIcon: {
    width: controlSizes.default,
    height: controlSizes.default,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  globalAccessTextBox: { flex: 1 },
  globalAccessTitle: { ...typography.sectionTitle, color: colors.ink, marginBottom: spacing.xs },
  globalAccessText: { ...typography.metadata, color: colors.text },
  globalAccessButton: { ...uiPatterns.action, ...uiPatterns.primaryAction },
  globalAccessButtonText: { ...uiPatterns.actionText, color: colors.surface },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
    marginBottom: spacing.md,
  },
  editInstrumentsButton: {
    minHeight: 32, paddingHorizontal: spacing.md, borderRadius: radii.pill,
    backgroundColor: colors.instrumentChip, flexDirection: "row", gap: spacing.xs,
    alignItems: "center", justifyContent: "center",
  },
  editInstrumentsButtonText: { ...typography.label, color: colors.ink },
  instrumentLoading: {
    gap: spacing.sm,
    alignItems: "flex-start",
  },
  instrumentMuted: { ...typography.metadata, color: colors.muted },
  errorText: { ...typography.error, color: colors.danger },
  profileError: { marginBottom: spacing.md },
  retryButton: {
    alignSelf: "flex-start",
  },
  retryButtonText: { ...typography.label, color: colors.primary },
  instrumentList: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  instrumentChip: {
    minHeight: 30,
    borderRadius: radii.pill,
    borderWidth: 1,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  instrumentChipText: { ...typography.label, color: colors.text },
  instrumentChipTextSelected: { ...typography.label, color: colors.surface },
  modalBackdrop: {
    flex: 1,
    backgroundColor: overlays.modalNeutral,
    justifyContent: "center",
    alignItems: "center",
    padding: spacing.lg,
  },
  modalCard: {
    width: "100%",
    maxWidth: screen.maxWidth,
    maxHeight: "88%",
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.lg,
    ...shadow,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  modalTitleGroup: { flex: 1 },
  modalTitle: { ...typography.sectionTitle, color: colors.ink, marginBottom: spacing.xs },
  modalSubtitle: { ...typography.metadata, color: colors.muted },
  closeButton: {
    width: controlSizes.medium,
    height: controlSizes.medium,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  createInstrumentBox: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceMuted,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  createInstrumentTitle: { ...typography.label, color: colors.ink, marginBottom: spacing.md },
  modalInput: {
    minHeight: controlSizes.default,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface,
    color: colors.ink,
    ...typography.metadata,
    paddingHorizontal: spacing.md,
    marginBottom: spacing.sm,
  },
  createInstrumentButton: { ...uiPatterns.action, ...uiPatterns.primaryAction, marginTop: spacing.xs },
  createInstrumentButtonText: { ...uiPatterns.actionText, color: colors.surface },
  buttonDisabled: { opacity: 0.7 },
  modalList: { flexGrow: 0 },
  modalListContent: { gap: spacing.sm },
  modalInstrumentRow: {
    minHeight: controlSizes.large,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surfaceMuted,
    paddingHorizontal: spacing.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  modalInstrumentRowSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  modalInstrumentColor: {
    width: 24,
    height: 24,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
  },
  modalInstrumentName: { ...typography.label, flex: 1, color: colors.ink },
  adminButton: {
    width: "100%",
    minHeight: 46,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  adminButtonText: { ...typography.button, color: colors.primary },
  logoutBtn: {
    width: "100%",
    minHeight: controlSizes.default,
    backgroundColor: "transparent",
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: radii.md,
    paddingVertical: spacing.control,
    alignItems: "center",
    justifyContent: "center",
    flexDirection: "row",
    gap: spacing.sm,
  },
  logoutText: { ...typography.button, color: colors.danger, fontSize: fontSizes.s16 },
}));
