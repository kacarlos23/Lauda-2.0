import React, { useEffect, useState } from "react";
import { Modal, Text, TouchableOpacity, View } from "react-native";
import { ShieldCheck, X } from "lucide-react-native";
import { createThemedStyles } from "../hooks/useThemedStyles";
import { authErrorMessage } from "../services/authError";
import { mfaService, normalizeTotpCode, type StepUpPayload } from "../services/mfaService";
import { colors, controlSizes, iconSizes, overlays, radii, screen, shadow, spacing, typography } from "../theme";
import { AppInput, Button, ErrorBanner } from "./ui";

type StepUpModalProps = {
  visible: boolean;
  actionLabel?: string;
  onClose: () => void;
  onVerified: (result: StepUpPayload) => Promise<void> | void;
};

export function StepUpModal({
  visible,
  actionLabel,
  onClose,
  onVerified,
}: StepUpModalProps) {
  const styles = useStyles();
  const [currentPassword, setCurrentPassword] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setCurrentPassword("");
      setCode("");
      setError(null);
      setLoading(false);
    }
  }, [visible]);

  async function handleSubmit() {
    if (loading) return;
    if (currentPassword.length < 6) {
      setError("Informe sua senha atual (mínimo 6 caracteres).");
      return;
    }
    const normalized = normalizeTotpCode(code);
    if (!/^\d{6}$/.test(normalized)) {
      setError("Informe o código MFA de 6 dígitos.");
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const result = await mfaService.stepUp(currentPassword, normalized);
      setCurrentPassword("");
      setCode("");
      await onVerified(result);
    } catch (err) {
      setError(authErrorMessage(err, "Não foi possível confirmar o acesso MFA."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.titleRow}>
              <View style={styles.iconBox}>
                <ShieldCheck color={colors.primary} size={iconSizes.s20} strokeWidth={2.4} />
              </View>
              <View style={styles.titleCopy}>
                <Text style={styles.title}>Confirmar acesso administrativo (MFA)</Text>
                <Text style={styles.subtitle}>
                  {actionLabel
                    ? `Confirme sua identidade para continuar: ${actionLabel}.`
                    : "Confirme sua senha atual e o código do aplicativo autenticador para executar mutações globais."}
                </Text>
              </View>
            </View>
            <TouchableOpacity
              style={styles.closeButton}
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Fechar confirmação MFA"
            >
              <X color={colors.primary} size={iconSizes.s20} strokeWidth={2.5} />
            </TouchableOpacity>
          </View>

          <ErrorBanner message={error} />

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
            returnKeyType="next"
            testID="step-up-password"
          />

          <AppInput
            label="Código MFA (6 dígitos)"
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
            onSubmitEditing={() => void handleSubmit()}
            testID="step-up-code"
          />

          <View style={styles.footer}>
            <Button title="Cancelar" variant="secondary" onPress={onClose} style={styles.footerButton} />
            <Button
              title="Confirmar"
              loading={loading}
              onPress={() => void handleSubmit()}
              style={styles.footerButton}
              testID="step-up-submit"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const useStyles = createThemedStyles(() => ({
  backdrop: {
    flex: 1,
    backgroundColor: overlays.modalWarm,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.lg,
  },
  card: {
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
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  titleRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
  },
  iconBox: {
    width: controlSizes.medium,
    height: controlSizes.medium,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  titleCopy: { flex: 1 },
  title: { ...typography.sectionTitle, color: colors.ink, marginBottom: spacing.xs },
  subtitle: { ...typography.metadata, color: colors.muted },
  closeButton: {
    width: controlSizes.medium,
    height: controlSizes.medium,
    borderRadius: radii.md,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  footer: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  footerButton: { flex: 1 },
}));
