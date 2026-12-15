import React, { useState } from "react";
import { Linking, Modal, Text, TouchableOpacity, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Check, Copy, ExternalLink, KeyRound, ShieldCheck, X } from "lucide-react-native";
import { createThemedStyles } from "../hooks/useThemedStyles";
import { authErrorMessage } from "../services/authError";
import { formatMfaSecret, mfaService, normalizeTotpCode, type MfaSetupPayload } from "../services/mfaService";
import { useAuthStore } from "../store/authStore";
import { colors, controlSizes, iconSizes, overlays, radii, screen, shadow, spacing, typography } from "../theme";
import { AppInput, Badge, Button, ErrorBanner, InlineNotice } from "./ui";
import { uiPatterns } from "./ui/patterns";

export function MfaSecurityPanel() {
  const styles = useStyles();
  const { user, applyCurrentUser, refreshCurrentUser } = useAuthStore();
  const [modalVisible, setModalVisible] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [setupData, setSetupData] = useState<MfaSetupPayload | null>(null);
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<"secret" | "uri" | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  if (!user) return null;

  const isEnabled = Boolean(user.mfaEnabled);

  function resetModalState() {
    setCurrentPassword("");
    setSetupData(null);
    setCode("");
    setError(null);
    setCopiedField(null);
  }

  function openModal() {
    resetModalState();
    setSuccessNotice(null);
    setModalVisible(true);
  }

  function closeModal() {
    setModalVisible(false);
    resetModalState();
  }

  async function handleStartSetup() {
    if (loading) return;
    if (currentPassword.length < 6) {
      setError("Informe sua senha atual (mínimo 6 caracteres).");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await mfaService.setupMfa(currentPassword);
      setSetupData(data);
      setCurrentPassword("");
      setCode("");
    } catch (err) {
      setError(authErrorMessage(err, "Não foi possível iniciar a configuração de MFA."));
    } finally {
      setLoading(false);
    }
  }

  async function handleConfirmSetup() {
    if (loading) return;
    const normalized = normalizeTotpCode(code);
    if (!/^\d{6}$/.test(normalized)) {
      setError("Informe o código de 6 dígitos do aplicativo autenticador.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await mfaService.confirmMfa(normalized);
      await applyCurrentUser({ mfaEnabled: true });
      void refreshCurrentUser();
      setSuccessNotice("Autenticação em duas etapas (MFA) ativada com sucesso.");
      closeModal();
    } catch (err) {
      setError(authErrorMessage(err, "Não foi possível confirmar o código MFA."));
    } finally {
      setLoading(false);
    }
  }

  async function handleCopy(value: string, field: "secret" | "uri") {
    try {
      await Clipboard.setStringAsync(value);
      setCopiedField(field);
    } catch {
      setError("Não foi possível copiar para a área de transferência.");
    }
  }

  async function handleOpenAuthenticator() {
    if (!setupData?.otpAuthUrl) return;
    try {
      await Linking.openURL(setupData.otpAuthUrl);
    } catch {
      setError("Não foi possível abrir o aplicativo autenticador. Copie a chave manualmente.");
    }
  }

  return (
    <>
      <View style={styles.section} testID="profile-mfa-section">
        <View style={styles.headerRow}>
          <View style={styles.titleRow}>
            <ShieldCheck color={colors.primary} size={iconSizes.s20} strokeWidth={2.3} />
            <Text style={styles.title}>Autenticação em duas etapas (MFA)</Text>
          </View>
          <Badge
            label={isEnabled ? "Ativo" : "Desativado"}
            tone={isEnabled ? "success" : "neutral"}
            testID="profile-mfa-badge"
          />
        </View>

        <Text style={styles.description}>
          Proteja sua conta com códigos TOTP de 6 dígitos gerados por aplicativo autenticador.
        </Text>

        {successNotice ? (
          <InlineNotice
            tone="success"
            message={successNotice}
            style={styles.notice}
            testID="profile-mfa-success"
          />
        ) : null}

        <Button
          title={isEnabled ? "Reconfigurar MFA" : "Configurar MFA"}
          variant="secondary"
          icon={<KeyRound size={iconSizes.s17} strokeWidth={2.2} />}
          onPress={openModal}
          testID="open-mfa-setup-button"
        />
      </View>

      <Modal
        visible={modalVisible}
        animationType="fade"
        transparent
        onRequestClose={closeModal}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <View style={styles.modalTitleGroup}>
                <Text style={styles.modalTitle}>
                  {setupData ? "Vincular aplicativo autenticador" : "Configurar autenticação MFA"}
                </Text>
                <Text style={styles.modalSubtitle}>
                  {setupData
                    ? "Adicione a chave ao autenticador e confirme com o código de 6 dígitos."
                    : "Confirme sua senha atual para gerar uma nova chave secreta TOTP."}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.closeButton}
                onPress={closeModal}
                accessibilityRole="button"
                accessibilityLabel="Fechar configuração de MFA"
              >
                <X color={colors.primary} size={iconSizes.s20} strokeWidth={2.5} />
              </TouchableOpacity>
            </View>

            <ErrorBanner message={error} style={styles.errorBanner} />

            {!setupData ? (
              <View style={styles.formGap}>
                <AppInput
                  label="Senha atual"
                  placeholder="Digite sua senha"
                  secureTextEntry
                  textContentType="password"
                  value={currentPassword}
                  onChangeText={(value) => {
                    setCurrentPassword(value);
                    setError(null);
                  }}
                  returnKeyType="done"
                  onSubmitEditing={() => void handleStartSetup()}
                  testID="mfa-current-password"
                />
                <View style={styles.actionsRow}>
                  <Button title="Cancelar" variant="secondary" onPress={closeModal} style={styles.actionItem} />
                  <Button
                    title="Gerar chave"
                    loading={loading}
                    onPress={() => void handleStartSetup()}
                    style={styles.actionItem}
                    testID="mfa-generate-button"
                  />
                </View>
              </View>
            ) : (
              <View style={styles.formGap}>
                <View style={styles.secretBox}>
                  <Text style={styles.secretLabel}>Chave secreta (Base32)</Text>
                  <Text selectable style={styles.secretValue} testID="mfa-secret-value">
                    {formatMfaSecret(setupData.secret)}
                  </Text>
                  <View style={styles.secretButtonsRow}>
                    <Button
                      title={copiedField === "secret" ? "Chave copiada" : "Copiar chave"}
                      variant="secondary"
                      size="sm"
                      icon={copiedField === "secret" ? <Check size={iconSizes.s15} /> : <Copy size={iconSizes.s15} />}
                      onPress={() => void handleCopy(setupData.secret, "secret")}
                      testID="mfa-copy-secret"
                    />
                    <Button
                      title="Abrir no autenticador"
                      variant="secondary"
                      size="sm"
                      icon={<ExternalLink size={iconSizes.s15} />}
                      onPress={() => void handleOpenAuthenticator()}
                      testID="mfa-open-uri"
                    />
                    <Button
                      title={copiedField === "uri" ? "Link copiado" : "Copiar link"}
                      variant="ghost"
                      size="sm"
                      icon={copiedField === "uri" ? <Check size={iconSizes.s15} /> : <Copy size={iconSizes.s15} />}
                      onPress={() => void handleCopy(setupData.otpAuthUrl, "uri")}
                      testID="mfa-copy-uri"
                    />
                  </View>
                </View>

                <AppInput
                  label="Código de confirmação (6 dígitos)"
                  placeholder="000000"
                  keyboardType="number-pad"
                  maxLength={6}
                  textContentType="oneTimeCode"
                  value={code}
                  onChangeText={(value) => {
                    setCode(normalizeTotpCode(value));
                    setError(null);
                  }}
                  returnKeyType="done"
                  onSubmitEditing={() => void handleConfirmSetup()}
                  testID="mfa-confirm-code"
                />

                <View style={styles.actionsRow}>
                  <Button title="Cancelar" variant="secondary" onPress={closeModal} style={styles.actionItem} />
                  <Button
                    title="Confirmar e ativar"
                    loading={loading}
                    onPress={() => void handleConfirmSetup()}
                    style={styles.actionItem}
                    testID="mfa-confirm-submit"
                  />
                </View>
              </View>
            )}
          </View>
        </View>
      </Modal>
    </>
  );
}

const useStyles = createThemedStyles(() => ({
  section: { ...uiPatterns.section, marginBottom: spacing.lg, gap: spacing.md },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    flexWrap: "wrap",
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    flexShrink: 1,
  },
  title: { ...uiPatterns.sectionTitle, marginBottom: 0, flexShrink: 1 },
  description: { ...typography.metadata, color: colors.muted },
  notice: { marginTop: spacing.xs },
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
    backgroundColor: colors.surface,
    borderRadius: radii.xl,
    borderWidth: 1,
    borderColor: colors.line,
    padding: spacing.lg,
    gap: spacing.md,
    ...shadow,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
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
  errorBanner: { marginBottom: spacing.xs },
  formGap: { gap: spacing.md },
  secretBox: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceMuted,
    padding: spacing.md,
    gap: spacing.sm,
  },
  secretLabel: { ...uiPatterns.fieldLabel, marginBottom: 0 },
  secretValue: {
    ...typography.label,
    color: colors.ink,
    letterSpacing: 1.2,
  },
  secretButtonsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  actionsRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  actionItem: { flex: 1 },
}));
