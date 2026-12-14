import { uiPatterns } from "./patterns";
import { InputControl as TextInput } from "./InputControl";
import React, { useState } from "react";
import { Text, TextInputSelectionChangeEventData, TouchableOpacity, View } from "react-native";
import { countRichTextCharacters, RICH_TEXT_MAX_CHARACTERS } from "../../../../src/contracts/richText";
import {
  colors,
  controlSizes,
  fontSizes,
  fontWeights,
  radii,
  radiusValues,
  spacing,
} from "../../theme";
import { RichCommentView } from "./RichCommentView";
import { createThemedStyles } from "../../hooks/useThemedStyles";

type Props = {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  testID?: string;
};

export function RichCommentEditor({ value, onChange, label = "Comentários", placeholder = "Adicione comentários...", disabled, testID }: Props) {
  const styles = useStyles();
  const colorsList = [colors.ink, colors.primary, colors.info, colors.accent, colors.danger];
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const count = countRichTextCharacters(value);

  const commit = (next: string, nextSelection?: { start: number; end: number }) => {
    if (countRichTextCharacters(next) > RICH_TEXT_MAX_CHARACTERS) return;
    onChange(next);
    if (nextSelection) setSelection(nextSelection);
  };

  const wrap = (open: string, close: string) => {
    const selected = value.slice(selection.start, selection.end) || "texto";
    const next = `${value.slice(0, selection.start)}${open}${selected}${close}${value.slice(selection.end)}`;
    const start = selection.start + open.length;
    commit(next, { start, end: start + selected.length });
  };

  const addList = () => {
    const selected = value.slice(selection.start, selection.end) || "Novo tópico";
    const items = selected.split(/\r?\n/).map((item) => `<li>${item}</li>`).join("");
    const replacement = `<ul>${items}</ul>`;
    commit(`${value.slice(0, selection.start)}${replacement}${value.slice(selection.end)}`, {
      start: selection.start,
      end: selection.start + replacement.length,
    });
  };

  return (
    <View style={styles.container} testID={testID}>
      <View style={styles.labelRow}>
        <Text style={styles.label}>{label}</Text>
        <Text style={[styles.counter, count >= RICH_TEXT_MAX_CHARACTERS && styles.limit]}>{count}/{RICH_TEXT_MAX_CHARACTERS}</Text>
      </View>
      <View style={styles.toolbar} accessibilityLabel="Formatação dos comentários">
        <FormatButton label="B" onPress={() => wrap("<strong>", "</strong>")} style={{ fontWeight: fontWeights.black }} disabled={disabled} />
        <FormatButton label="I" onPress={() => wrap("<em>", "</em>")} style={{ fontStyle: "italic" }} disabled={disabled} />
        <FormatButton label="U" onPress={() => wrap("<u>", "</u>")} style={{ textDecorationLine: "underline" }} disabled={disabled} />
        <FormatButton label="• Lista" onPress={addList} disabled={disabled} />
        {colorsList.map((color) => (
          <TouchableOpacity key={color} style={[styles.colorButton, { backgroundColor: color }]} onPress={() => wrap(`<span style="color:${color}">`, "</span>")} disabled={disabled} accessibilityLabel={`Cor ${color}`} />
        ))}
      </View>
      <TextInput
        value={value}
        onChangeText={commit}
        selection={selection}
        onSelectionChange={(event: { nativeEvent: TextInputSelectionChangeEventData }) => setSelection(event.nativeEvent.selection)}
        style={styles.input}
        multiline
        editable={!disabled}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        textAlignVertical="top"
        accessibilityLabel={label}
      />
      {value ? <View style={styles.preview}><Text style={styles.previewLabel}>Pré-visualização</Text><RichCommentView value={value} /></View> : null}
    </View>
  );
}

function FormatButton({ label, onPress, style, disabled }: { label: string; onPress: () => void; style?: object; disabled?: boolean }) {
  const styles = useStyles();
  return <TouchableOpacity style={styles.formatButton} onPress={onPress} disabled={disabled} accessibilityLabel={label}><Text style={[styles.formatText, style]}>{label}</Text></TouchableOpacity>;
}

const useStyles = createThemedStyles(() => ({
  container: { gap: spacing.sm },
  labelRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  label: { ...uiPatterns.fieldLabel },
  counter: { color: colors.muted, fontSize: fontSizes.s12, fontWeight: fontWeights.bold },
  limit: { color: colors.danger },
  toolbar: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.xs },
  formatButton: { minWidth: 38, height: controlSizes.compact, paddingHorizontal: spacing.sm, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: colors.line, borderRadius: radii.sm, backgroundColor: colors.surface },
  formatText: { color: colors.ink, fontSize: fontSizes.s13, fontWeight: fontWeights.bold },
  colorButton: { width: 28, height: 28, borderRadius: radiusValues.r14, borderWidth: 2, borderColor: colors.surface },
  input: { minHeight: 130, borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surfaceMuted, color: colors.ink, padding: spacing.md, fontSize: fontSizes.s14 },
  preview: { borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, padding: spacing.md, backgroundColor: colors.surface },
  previewLabel: { color: colors.muted, fontSize: fontSizes.s11, fontWeight: fontWeights.extrabold, marginBottom: spacing.sm, textTransform: "uppercase" },
}));
