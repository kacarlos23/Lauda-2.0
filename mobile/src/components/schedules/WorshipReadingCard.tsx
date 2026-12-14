import React from "react";
import { Text, View } from "react-native";
import { Button } from "../ui";
import { colors, radii, spacing, typography } from "../../theme";
import { createThemedStyles } from "../../hooks/useThemedStyles";

export function WorshipReadingCard({ text, position, editable, onEdit, onRemove, onUp, onDown, first, last, dragHandle }: {
  text: string; position: number; editable: boolean; onEdit: () => void; onRemove: () => void;
  onUp: () => void; onDown: () => void; first: boolean; last: boolean; dragHandle?: React.ReactNode;
}) {
  const styles = useStyles();
  return <View style={styles.card}>
    {dragHandle}
    <View style={styles.body}>
      <Text style={styles.heading}>{String(position).padStart(2, "0")} · Leitura bíblica</Text>
      <Text style={styles.text}>{text}</Text>
      {editable ? <View style={styles.actions}>
        <Button title="Editar leitura" variant="ghost" onPress={onEdit} />
        <Button title="Subir leitura" accessibilityLabel={`Mover leitura ${position} para cima`} variant="ghost" disabled={first} onPress={onUp} />
        <Button title="Descer leitura" accessibilityLabel={`Mover leitura ${position} para baixo`} variant="ghost" disabled={last} onPress={onDown} />
        <Button title="Remover leitura" variant="ghost" onPress={onRemove} />
      </View> : null}
    </View>
  </View>;
}
const useStyles = createThemedStyles(() => ({
  card: { flexDirection: "row", alignItems: "stretch", borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surface, overflow: "hidden" },
  body: { flex: 1, minWidth: 0, padding: spacing.md, gap: spacing.sm },
  heading: { ...typography.label, color: colors.primary }, text: { ...typography.body, color: colors.text },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
}));
