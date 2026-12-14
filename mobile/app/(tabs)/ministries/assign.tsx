import { useDockContentClearance } from "../../../src/navigation/stagingDockClearance";
import { uiPatterns } from "../../../src/components/ui/patterns";
import { InputControl as TextInput } from "../../../src/components/ui/InputControl";
import { useCallback, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, Text, TouchableOpacity, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Check } from "lucide-react-native";
import { ministryApi } from "../../../src/services/ministryApi";
import { useAuthStore } from "../../../src/store/authStore";
import { MemberStatus, Ministry } from "../../../src/types";
import {
  colors,
  controlSizes,
  fontSizes,
  fontWeights,
  iconSizes,
  radii,
  screen,
  spacing,
} from "../../../src/theme";
import { AppBackButton } from "../../../src/components/AppBackButton";
import { goBackTo } from "../../../src/utils/navigation";
import { can, canAccessMinistries } from "../../../src/utils/permissions";
import { nav } from "../../../src/navigation/routes";
import { createThemedStyles } from "../../../src/hooks/useThemedStyles";

const statuses: MemberStatus[] = ["ACTIVE", "INACTIVE"];

export default function AssignMemberScreen() {
  const styles = useStyles();
  const withDockClearance = useDockContentClearance();
  const router = useRouter();
  const params = useLocalSearchParams<{ ministryId?: string }>();
  const { user } = useAuthStore();
  const canOpenMinistries = canAccessMinistries(user);
  const [ministries, setMinistries] = useState<Ministry[]>([]);
  const [ministryId, setMinistryId] = useState(params.ministryId ?? "");
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState("");
  const [skillsText, setSkillsText] = useState("");
  const [notes, setNotes] = useState("");
  const [status, setStatus] = useState<MemberStatus>("ACTIVE");
  const [isLeader, setIsLeader] = useState(false);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const loadMinistries = useCallback(async () => {
    if (!canOpenMinistries) return;
    try {
      setLoading(true);
      const data = await ministryApi.getMinistries();
      setMinistries(data);
      if (!ministryId && data[0]) setMinistryId(data[0].id);
    } catch (error) {
      Alert.alert("Erro", error instanceof Error ? error.message : "Não foi possível carregar ministérios.");
    } finally {
      setLoading(false);
    }
  }, [canOpenMinistries, ministryId]);

  useFocusEffect(
    useCallback(() => {
      if (!canOpenMinistries) return;
      void loadMinistries();
    }, [canOpenMinistries, loadMinistries])
  );

  const handleSubmit = async () => {
    const skills = skillsText
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);

    if (!ministryId || !userId.trim()) {
      Alert.alert("Dados obrigatórios", "Informe o ministério e o ID do usuário.");
      return;
    }

    try {
      setSubmitting(true);
      await ministryApi.assignMember({
        ministryId,
        userId: userId.trim(),
        role: role.trim() || undefined,
        skills,
        status,
        notes: notes.trim() || undefined,
        isLeader,
      });
      Alert.alert("Membro atribuído", "A atribuição foi criada com sucesso.", [
        { text: "OK", onPress: () => goBackTo(router, ministryId ? nav.ministryMembers(ministryId) : nav.ministries) },
      ]);
    } catch (error) {
      Alert.alert("Erro", error instanceof Error ? error.message : "Não foi possível atribuir o membro.");
    } finally {
      setSubmitting(false);
    }
  };

  if (!canOpenMinistries) {
    return <Redirect href={nav.home} />;
  }

  if (!can(user, "ministry:assign_members")) {
    return (
      <View style={styles.center}>
        <Text style={styles.errorText}>Você não tem permissão para atribuir membros.</Text>
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safe} edges={["left", "right"]}>
      <ScrollView contentContainerStyle={withDockClearance(styles.content)}>
        <View style={styles.topBar}>
          <AppBackButton href={ministryId ? nav.ministryMembers(ministryId) : nav.ministries} compact />
          <Text style={styles.title}>Atribuir membro</Text>
        </View>

        {loading ? <ActivityIndicator color={colors.primary} style={styles.loader} /> : null}

        <Text style={styles.label}>Ministério</Text>
        <View style={styles.chips}>
          {ministries.map((ministry) => (
            <TouchableOpacity
              key={ministry.id}
              style={[styles.chip, ministryId === ministry.id && styles.chipActive]}
              onPress={() => setMinistryId(ministry.id)}
              accessibilityRole="button"
            >
              <Text style={[styles.chipText, ministryId === ministry.id && styles.chipTextActive]}>{ministry.name}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <Text style={styles.label}>ID do usuário *</Text>
        <TextInput accessibilityLabel="ID do usuário"
          style={styles.input}
          value={userId}
          onChangeText={setUserId}
          placeholder="UUID do usuário"
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
        />

        <Text style={styles.label}>Cargo</Text>
        <TextInput accessibilityLabel="Cargo"
          style={styles.input}
          value={role}
          onChangeText={setRole}
          placeholder="Ex: Vocalista"
          placeholderTextColor={colors.muted}
        />

        <Text style={styles.label}>Habilidades</Text>
        <TextInput accessibilityLabel="Habilidades"
          style={styles.input}
          value={skillsText}
          onChangeText={setSkillsText}
          placeholder="violão, vocal, bateria"
          placeholderTextColor={colors.muted}
        />

        <Text style={styles.label}>Situação no ministério</Text>
        <View style={styles.chips}>
          {statuses.map((item) => (
            <TouchableOpacity
              key={item}
              style={[styles.chip, status === item && styles.chipActive]}
              onPress={() => setStatus(item)}
              accessibilityRole="button"
            >
              <Text style={[styles.chipText, status === item && styles.chipTextActive]}>{item}</Text>
            </TouchableOpacity>
          ))}
        </View>

        <TouchableOpacity style={styles.toggleRow} onPress={() => setIsLeader((value) => !value)} accessibilityRole="button">
          <View style={[styles.checkbox, isLeader && styles.checkboxActive]}>
            {isLeader ? <Check color={colors.surface} size={iconSizes.s16} /> : null}
          </View>
          <Text style={styles.toggleText}>Marcar como líder do ministério</Text>
        </TouchableOpacity>

        <Text style={styles.label}>Notas</Text>
        <TextInput accessibilityLabel="Notas"
          style={[styles.input, styles.textArea]}
          value={notes}
          onChangeText={setNotes}
          placeholder="Observações internas"
          placeholderTextColor={colors.muted}
          multiline
          textAlignVertical="top"
        />

        <TouchableOpacity
          style={[styles.submitButton, submitting && styles.disabled]}
          onPress={handleSubmit}
          disabled={submitting}
          accessibilityRole="button"
        >
          {submitting ? <ActivityIndicator color={colors.surface} /> : <Text style={styles.submitText}>Atribuir</Text>}
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const useStyles = createThemedStyles(() => ({
  safe: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, backgroundColor: colors.background, alignItems: "center", justifyContent: "center", padding: spacing.xl },
  content: { width: "100%", maxWidth: screen.formMaxWidth, alignSelf: "center", padding: spacing.xl, paddingBottom: screen.contentBottomPadding },
  topBar: { flexDirection: "row", alignItems: "center", gap: spacing.md, marginBottom: spacing.xl },
  iconBtn: { padding: spacing.sm },
  title: { ...uiPatterns.pageTitle },
  loader: { marginBottom: spacing.lg },
  label: { ...uiPatterns.fieldLabel },
  input: {
    backgroundColor: colors.surface,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
    color: colors.ink,
    fontSize: fontSizes.s15,
    paddingHorizontal: spacing.lg,
    minHeight: controlSizes.default,
    paddingVertical: spacing.control,
    marginBottom: spacing.md,
  },
  textArea: { minHeight: 96 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginBottom: spacing.md },
  chip: {
    minHeight: 38,
    borderRadius: radii.pill,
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
  toggleRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, minHeight: controlSizes.default, marginBottom: spacing.md, paddingVertical: spacing.sm, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.line },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.surface,
  },
  checkboxActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  toggleText: { color: colors.text, fontSize: fontSizes.s15, fontWeight: fontWeights.bold },
  submitButton: { ...uiPatterns.action, ...uiPatterns.primaryAction },
  submitText: { ...uiPatterns.actionText, color: colors.surface },
  disabled: { opacity: 0.6 },
  errorText: { color: colors.danger, fontSize: fontSizes.s16, fontWeight: fontWeights.bold, textAlign: "center" },
}));
