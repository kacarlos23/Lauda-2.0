import { useState } from "react";
import { Linking, Text, TouchableOpacity, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { Check, Copy, ExternalLink, Lock, LogIn, Mail, ShieldCheck } from "lucide-react-native";
import { useAuthStore } from "../../src/store/authStore";
import { authErrorMessage } from "../../src/services/authError";
import { formatMfaSecret, isMfaRequiredError, normalizeTotpCode } from "../../src/services/mfaService";
import { AuthShell } from "../../src/components/AuthShell";
import { AppInput, Button, ErrorBanner } from "../../src/components/ui";
import { InstallAppPanel } from "../../src/features/install/InstallAppPanel";
import { colors, controlSizes, iconSizes, radii, spacing, typography } from "../../src/theme";
import { uiPatterns } from "../../src/components/ui/patterns";
import { GROUP_HREFS, nav } from "../../src/navigation/routes";
import { createThemedStyles } from "../../src/hooks/useThemedStyles";

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getErrorMessage(error: unknown): string {
  return authErrorMessage(error, "Erro ao fazer login. Tente novamente.");
}

export default function LoginScreen() {
  const styles = useStyles();
  const { login, completeMfaEnrollment, cancelMfaEnrollment, pendingMfaEnrollment, loading, error } = useAuthStore();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [enrollmentCode, setEnrollmentCode] = useState("");
  const [copiedField, setCopiedField] = useState<"secret" | "uri" | null>(null);
  const [showMfaField, setShowMfaField] = useState(false);
  const [mfaPromptVisible, setMfaPromptVisible] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const currentError = localError ?? error;

  const handleLogin = async () => {
    if (loading) return;

    const normalizedEmail = email.trim().toLowerCase();

    if (!isValidEmail(normalizedEmail)) {
      setLocalError("Informe um e-mail válido.");
      return;
    }

    if (password.length < 6) {
      setLocalError("A senha deve ter ao menos 6 caracteres.");
      return;
    }

    const normalizedMfaCode = normalizeTotpCode(mfaCode);
    if (showMfaField && normalizedMfaCode.length > 0 && !/^\d{6}$/.test(normalizedMfaCode)) {
      setLocalError("Informe o código MFA com 6 dígitos.");
      return;
    }

    if (mfaPromptVisible && !/^\d{6}$/.test(normalizedMfaCode)) {
      setLocalError("Informe o código de 6 dígitos do seu aplicativo autenticador.");
      return;
    }

    setLocalError(null);

    try {
      await login(normalizedEmail, password, normalizedMfaCode ? { mfaCode: normalizedMfaCode } : undefined);
      if (useAuthStore.getState().pendingMfaEnrollment) {
        setEnrollmentCode("");
        setCopiedField(null);
        return;
      }
      router.replace(GROUP_HREFS.tabs);
    } catch (err) {
      if (isMfaRequiredError(err)) {
        setShowMfaField(true);
        setMfaPromptVisible(true);
        setLocalError("Esta conta exige autenticação em duas etapas. Informe o código de 6 dígitos do seu aplicativo autenticador.");
        return;
      }
      setLocalError(getErrorMessage(err));
    }
  };

  const handleCompleteEnrollment = async () => {
    if (loading) return;
    const normalized = normalizeTotpCode(enrollmentCode);
    if (!/^\d{6}$/.test(normalized)) {
      setLocalError("Informe o código de 6 dígitos gerado pelo seu aplicativo autenticador.");
      return;
    }

    setLocalError(null);
    try {
      await completeMfaEnrollment(normalized);
      router.replace(GROUP_HREFS.tabs);
    } catch (err) {
      setLocalError(getErrorMessage(err));
    }
  };

  const handleCopyEnrollment = async (value: string, field: "secret" | "uri") => {
    try {
      await Clipboard.setStringAsync(value);
      setCopiedField(field);
    } catch {
      setLocalError("Não foi possível copiar para a área de transferência.");
    }
  };

  const handleOpenAuthenticator = async () => {
    if (!pendingMfaEnrollment?.otpAuthUrl) return;
    try {
      await Linking.openURL(pendingMfaEnrollment.otpAuthUrl);
    } catch {
      setLocalError("Não foi possível abrir o aplicativo autenticador. Copie a chave manualmente.");
    }
  };

  if (pendingMfaEnrollment) {
    return (
      <AuthShell
        overline="Primeiro acesso administrativo"
        title="Configurar MFA do Administrador Global"
        subtitle={`Adicione a chave abaixo no seu aplicativo autenticador para ${pendingMfaEnrollment.email} e confirme com o código de 6 dígitos.`}
      >
        <ErrorBanner message={currentError} style={styles.error} testID="login-mfa-enrollment-error" />

        <View style={styles.enrollmentCard}>
          <Text style={styles.enrollmentLabel}>Chave secreta (Base32)</Text>
          <Text selectable style={styles.enrollmentSecret} testID="login-mfa-enrollment-secret">
            {formatMfaSecret(pendingMfaEnrollment.secret)}
          </Text>
          <View style={styles.enrollmentActions}>
            <Button
              title={copiedField === "secret" ? "Chave copiada" : "Copiar chave"}
              variant="secondary"
              size="sm"
              icon={copiedField === "secret" ? <Check size={iconSizes.s15} /> : <Copy size={iconSizes.s15} />}
              onPress={() => void handleCopyEnrollment(pendingMfaEnrollment.secret, "secret")}
              testID="login-mfa-enrollment-copy-secret"
            />
            <Button
              title="Abrir no autenticador"
              variant="secondary"
              size="sm"
              icon={<ExternalLink size={iconSizes.s15} />}
              onPress={() => void handleOpenAuthenticator()}
              testID="login-mfa-enrollment-open-uri"
            />
            <Button
              title={copiedField === "uri" ? "Link copiado" : "Copiar link"}
              variant="ghost"
              size="sm"
              icon={copiedField === "uri" ? <Check size={iconSizes.s15} /> : <Copy size={iconSizes.s15} />}
              onPress={() => void handleCopyEnrollment(pendingMfaEnrollment.otpAuthUrl, "uri")}
              testID="login-mfa-enrollment-copy-uri"
            />
          </View>
        </View>

        <View style={styles.fields}>
          <AppInput
            label="Código de confirmação (6 dígitos)"
            icon={<ShieldCheck color={colors.muted} size={iconSizes.s18} strokeWidth={2} />}
            placeholder="000000"
            keyboardType="number-pad"
            maxLength={6}
            textContentType="oneTimeCode"
            autoFocus
            value={enrollmentCode}
            onChangeText={(value) => {
              setEnrollmentCode(normalizeTotpCode(value));
              setLocalError(null);
            }}
            returnKeyType="done"
            submitBehavior="blurAndSubmit"
            onSubmitEditing={() => void handleCompleteEnrollment()}
            accessibilityLabel="Código MFA de confirmação"
            testID="login-mfa-enrollment-code"
          />
        </View>

        <Button
          title="Confirmar código e entrar"
          icon={<ShieldCheck color={colors.surface} size={iconSizes.s18} strokeWidth={2.2} />}
          loading={loading}
          style={styles.button}
          onPress={() => void handleCompleteEnrollment()}
          accessibilityLabel="Confirmar código e entrar"
          testID="login-mfa-enrollment-submit"
        />

        <Button
          title="Voltar para o login"
          variant="secondary"
          style={styles.button}
          onPress={() => {
            setEnrollmentCode("");
            setCopiedField(null);
            setLocalError(null);
            cancelMfaEnrollment();
          }}
          accessibilityLabel="Voltar para o login"
          testID="login-mfa-enrollment-cancel"
        />
      </AuthShell>
    );
  }

  return (
    <AuthShell
      overline="Acesso à sua igreja"
      title="Boas-vindas de volta"
      subtitle="Entre para acompanhar escalas, repertório e sua equipe."
    >
      <ErrorBanner message={currentError} style={styles.error} testID="login-error" />

      <View style={styles.fields}>
        <AppInput
          label="E-mail"
          icon={<Mail color={colors.muted} size={iconSizes.s18} strokeWidth={2} />}
          placeholder="voce@igreja.com"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          keyboardType="email-address"
          textContentType="emailAddress"
          value={email}
          onChangeText={(value) => {
            setEmail(value);
            setLocalError(null);
          }}
          accessibilityLabel="E-mail"
          testID="login-email"
        />

        <AppInput
          label="Senha"
          icon={<Lock color={colors.muted} size={iconSizes.s18} strokeWidth={2} />}
          placeholder="Sua senha"
          secureTextEntry
          textContentType="password"
          value={password}
          onChangeText={(value) => {
            setPassword(value);
            setLocalError(null);
          }}
          returnKeyType={showMfaField ? "next" : "done"}
          submitBehavior={showMfaField ? "submit" : "blurAndSubmit"}
          onSubmitEditing={() => {
            if (!showMfaField) void handleLogin();
          }}
          accessibilityLabel="Senha"
          testID="login-password"
        />

        {showMfaField ? (
          <AppInput
            label="Código MFA (6 dígitos)"
            icon={<ShieldCheck color={colors.muted} size={iconSizes.s18} strokeWidth={2} />}
            placeholder="000000"
            keyboardType="number-pad"
            maxLength={6}
            textContentType="oneTimeCode"
            autoFocus={mfaPromptVisible}
            value={mfaCode}
            onChangeText={(value) => {
              setMfaCode(normalizeTotpCode(value));
              setLocalError(null);
            }}
            returnKeyType="done"
            submitBehavior="blurAndSubmit"
            onSubmitEditing={() => void handleLogin()}
            accessibilityLabel="Código MFA"
            testID="login-mfa-code"
          />
        ) : null}
      </View>

      <View style={styles.authLinksRow}>
        <TouchableOpacity
          style={styles.mfaToggleLink}
          onPress={() => {
            setShowMfaField((current) => {
              const next = !current;
              if (!next) {
                setMfaCode("");
                setMfaPromptVisible(false);
              }
              return next;
            });
            setLocalError(null);
          }}
          accessibilityLabel={showMfaField ? "Ocultar código MFA" : "Usar código autenticador (MFA)"}
          accessibilityRole="button"
          testID="login-mfa-toggle"
        >
          <Text style={styles.linkText}>
            {showMfaField ? "Ocultar código MFA" : "Usar código autenticador (MFA)"}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.forgotPasswordLink}
          onPress={() => router.push(nav.forgotPassword)}
          accessibilityLabel="Esqueci minha senha"
          accessibilityRole="button"
          testID="forgot-password"
        >
          <Text style={styles.linkText}>Esqueci minha senha</Text>
        </TouchableOpacity>
      </View>

      <Button
        title="Entrar"
        icon={<LogIn color={colors.surface} size={iconSizes.s18} strokeWidth={2.2} />}
        loading={loading}
        style={styles.button}
        onPress={handleLogin}
        accessibilityLabel="Entrar"
        testID="login-submit"
      />

      <View style={styles.divider}>
        <View style={styles.dividerLine} />
        <Text style={styles.dividerText}>Outras formas de acesso</Text>
        <View style={styles.dividerLine} />
      </View>

      <TouchableOpacity
        style={styles.secondaryLink}
        onPress={() => router.push(nav.memberRegister)}
        accessibilityLabel="Cadastrar como membro"
        accessibilityRole="button"
        testID="go-member-register"
      >
        <Text style={styles.secondaryText}>
          Recebeu um convite? <Text style={styles.linkText}>Cadastre-se como membro</Text>
        </Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.secondaryLink}
        onPress={() => router.push(nav.register)}
        accessibilityLabel="Cadastrar igreja"
        accessibilityRole="button"
        testID="go-register"
      >
        <Text style={styles.secondaryText}>
          Sua igreja ainda não usa o Lauda? <Text style={styles.linkText}>Criar conta</Text>
        </Text>
      </TouchableOpacity>

      <InstallAppPanel variant="compact" testIDPrefix="login-install" />
    </AuthShell>
  );
}

const useStyles = createThemedStyles(() => ({
  error: {
    marginBottom: spacing.lg,
  },
  fields: {
    gap: spacing.md,
  },
  authLinksRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  mfaToggleLink: {
    minHeight: controlSizes.default,
    justifyContent: "center",
  },
  forgotPasswordLink: {
    minHeight: controlSizes.default,
    alignSelf: "flex-end",
    justifyContent: "center",
  },
  button: {
    marginTop: spacing.sm,
  },
  divider: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginVertical: spacing.xl,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: colors.line,
  },
  dividerText: {
    ...typography.metadata,
    color: colors.muted,
  },
  secondaryLink: {
    minHeight: controlSizes.default,
    justifyContent: "center",
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  secondaryText: {
    ...typography.metadata,
    color: colors.muted,
  },
  linkText: {
    ...typography.label,
    color: colors.primary,
  },
  enrollmentCard: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceMuted,
    padding: spacing.md,
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  enrollmentLabel: {
    ...uiPatterns.fieldLabel,
    marginBottom: 0,
  },
  enrollmentSecret: {
    ...typography.label,
    color: colors.ink,
    letterSpacing: 1.2,
  },
  enrollmentActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
}));
