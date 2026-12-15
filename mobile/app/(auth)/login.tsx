import { useState } from "react";
import { Text, TouchableOpacity, View } from "react-native";
import { useRouter } from "expo-router";
import { Lock, LogIn, Mail, ShieldCheck } from "lucide-react-native";
import { useAuthStore } from "../../src/store/authStore";
import { authErrorMessage } from "../../src/services/authError";
import { isMfaRequiredError, normalizeTotpCode } from "../../src/services/mfaService";
import { AuthShell } from "../../src/components/AuthShell";
import { AppInput, Button, ErrorBanner } from "../../src/components/ui";
import { InstallAppPanel } from "../../src/features/install/InstallAppPanel";
import { colors, controlSizes, iconSizes, spacing, typography } from "../../src/theme";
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
  const { login, loading, error } = useAuthStore();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfaCode, setMfaCode] = useState("");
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
}));
