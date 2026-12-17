import React, { useEffect, useMemo, useRef, useState } from "react";
import { Modal, ScrollView, Text, TextInput, TouchableOpacity, View } from "react-native";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Eye,
  MousePointer2,
  Move,
  Pencil,
  Plus,
  Redo2,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
} from "lucide-react-native";
import { ChordSheetView } from "../ChordSheetView";
import { createThemedStyles } from "../../hooks/useThemedStyles";
import {
  colors,
  controlSizes,
  fontFamilies,
  fontSizes,
  fontWeights,
  iconSizes,
  lineHeights,
  overlays,
  radii,
  radiusValues,
  shadow,
  spacing,
  typography,
} from "../../theme";
import {
  blockLabel,
  changeChord,
  editorLines,
  graphemeCells,
  insertChord,
  isChordSymbol,
  legacyConversion,
  lineRuns,
  moveChord,
  normalizeEditorChord,
  paletteChords,
  removeEditorLine,
  replaceLineLyrics,
  type EditorLine,
} from "../../utils/visualChordEditor";
import type { VisualChordEditorProps } from "./VisualChordEditor.types";

type MarkSelection = { line: number; mark: number };
type Mode = "visual" | "text" | "preview";

const MAX_CIFRA_LENGTH = 100_000;

export function VisualChordEditor({
  value,
  onChange,
  originalKey,
  disabled = false,
}: VisualChordEditorProps) {
  const styles = useStyles();
  const [mode, setMode] = useState<Mode>("visual");
  const [selectedChord, setSelectedChord] = useState(() => paletteChords(value)[0] ?? "");
  const [extraChords, setExtraChords] = useState<string[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const [newChord, setNewChord] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [activeLine, setActiveLine] = useState<number | null>(null);
  const [zoom, setZoom] = useState(false);
  const [selection, setSelection] = useState<MarkSelection | null>(null);
  const [replacement, setReplacement] = useState("");
  const [moving, setMoving] = useState<MarkSelection | null>(null);
  const [conversionOpen, setConversionOpen] = useState(false);
  const [conversionSourceOpen, setConversionSourceOpen] = useState(false);
  const [lyricEdit, setLyricEdit] = useState<{ line: number; text: string; source: string } | null>(null);
  const [lineRemoval, setLineRemoval] = useState<{ line: number; source: string } | null>(null);
  const [composing, setComposing] = useState(!value.trim());
  const [, setHistoryVersion] = useState(0);
  const history = useRef({ present: value, past: [] as string[], future: [] as string[] });

  const lines = useMemo(() => editorLines(value), [value]);
  const conversion = useMemo(() => legacyConversion(value), [value]);
  const palette = useMemo(
    () => [
      ...new Set([
        ...paletteChords(conversion.convertedLines ? conversion.content : value),
        ...extraChords,
      ]),
    ],
    [value, conversion, extraChords],
  );

  const selectedMark = selection ? lines[selection.line]?.marks[selection.mark] : undefined;
  const movingMark = moving ? lines[moving.line]?.marks[moving.mark] : undefined;

  let lyricPreview: ReturnType<typeof replaceLineLyrics> | undefined;
  let lyricError = "";
  if (lyricEdit) {
    try {
      lyricPreview = replaceLineLyrics(lyricEdit.source, lyricEdit.line, lyricEdit.text);
      if (lyricPreview.content.length > MAX_CIFRA_LENGTH) {
        lyricError = "A cifra deve ter no máximo 100 mil caracteres.";
      }
    } catch (reason) {
      lyricError = reason instanceof Error ? reason.message : "Revise a letra.";
    }
  }

  useEffect(() => {
    if (history.current.present !== value) {
      history.current = { present: value, past: [], future: [] };
      setSelection(null);
      setMoving(null);
      setLyricEdit(null);
      setLineRemoval(null);
      if (value.trim()) {
        setComposing(false);
      }
      setHistoryVersion((version) => version + 1);
    }
  }, [value]);

  useEffect(() => {
    if (!selectedChord && palette.length > 0) {
      setSelectedChord(palette[0]);
    }
  }, [palette, selectedChord]);

  const modalOpen = conversionOpen || Boolean(lyricEdit) || Boolean(lineRemoval);

  function commit(next: string, message?: string) {
    if (disabled) return;
    if (next.length > MAX_CIFRA_LENGTH) {
      setError("A cifra deve ter no máximo 100 mil caracteres.");
      return;
    }
    if (next === value) return;
    history.current = {
      present: next,
      past: [...history.current.past, value].slice(-80),
      future: [],
    };
    setHistoryVersion((version) => version + 1);
    setSelection(null);
    setMoving(null);
    setError("");
    if (message) setFeedback(message);
    onChange(next);
  }

  function act(operation: () => string, message?: string) {
    try {
      commit(operation(), message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível alterar a cifra.");
    }
  }

  function undo(redo = false) {
    const state = history.current;
    const stack = redo ? state.future : state.past;
    if (!stack.length || disabled) return;
    const next = stack[stack.length - 1];
    history.current = redo
      ? { present: next, past: [...state.past, value], future: state.future.slice(0, -1) }
      : { present: next, past: state.past.slice(0, -1), future: [...state.future, value] };
    setSelection(null);
    setMoving(null);
    setLyricEdit(null);
    setError("");
    setFeedback(redo ? "Alteração refeita." : "Alteração desfeita.");
    setHistoryVersion((version) => version + 1);
    onChange(next);
  }

  function choosePosition(line: number, position: number) {
    setActiveLine(line);
    if (moving) {
      act(() => moveChord(value, moving.line, moving.mark, line, position), "Acorde movido.");
    } else if (selectedChord) {
      act(() => insertChord(value, line, position, selectedChord), `${selectedChord} inserido.`);
    } else {
      setFeedback("Selecione ou adicione um acorde na paleta antes de tocar na letra.");
    }
  }

  function handleAddChord() {
    const chord = normalizeEditorChord(newChord);
    if (!isChordSymbol(chord)) {
      setError("Informe um acorde como C, Am7, G/B ou Bb9.");
      return;
    }
    setExtraChords((items) => [...new Set([...items, chord])]);
    setSelectedChord(chord);
    setNewChord("");
    setError("");
    setAddOpen(false);
    setFeedback(`${chord} selecionado. Toque na letra para inserir.`);
  }

  function requestLineRemoval(line: EditorLine) {
    setSelection(null);
    setMoving(null);
    setActiveLine(null);
    if (!line.raw.trim()) {
      act(() => removeEditorLine(value, line.index), "Linha removida. Você pode desfazer.");
    } else {
      setLineRemoval({ line: line.index, source: value });
    }
  }

  function closeModal() {
    setConversionOpen(false);
    setConversionSourceOpen(false);
    setLyricEdit(null);
    setLineRemoval(null);
  }

  const tabs: Array<{ id: Mode; title: string; Icon: typeof MousePointer2 }> = [
    { id: "visual", title: "Visual", Icon: MousePointer2 },
    { id: "text", title: "Texto ChordPro", Icon: Type },
    { id: "preview", title: "Prévia", Icon: Eye },
  ];

  return (
    <View style={styles.root} testID="visual-chord-editor">
      <View style={styles.heading}>
        <View style={styles.headingCopy}>
          <Text style={styles.eyebrow}>CONSTRUA A CIFRA</Text>
          <Text style={styles.headingTitle}>Os acordes, no lugar certo.</Text>
          <Text style={styles.headingSubtitle}>
            Escolha um acorde e toque na letra onde ele entra.
          </Text>
        </View>
        {process.env.EXPO_PUBLIC_APP_ENV === "staging" ? (
          <View style={styles.experimentBadge}>
            <Text style={styles.experimentText}>Editor visual · teste</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.tools}>
        <View style={styles.modeRow}>
          <View style={styles.tabs} accessibilityRole="tablist" accessibilityLabel="Modo de edição">
            {tabs.map(({ id, title, Icon }) => {
              const active = mode === id;
              return (
                <TouchableOpacity
                  key={id}
                  style={[styles.tab, active && styles.tabActive, disabled && styles.disabled]}
                  disabled={disabled}
                  testID={`ve-tab-${id}`}
                  accessibilityRole="tab"
                  accessibilityLabel={title}
                  accessibilityState={{ selected: active, disabled }}
                  onPress={() => {
                    setMode(id);
                    setSelection(null);
                    setMoving(null);
                    if (id === "visual" && value.trim()) {
                      setComposing(false);
                    }
                  }}
                >
                  <Icon color={active ? colors.primary : colors.muted} size={iconSizes.s15} />
                  <Text style={[styles.tabText, active && styles.tabTextActive]}>{title}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          <View style={styles.historyRow}>
            <TouchableOpacity
              style={[
                styles.iconBtn,
                (disabled || !history.current.past.length) && styles.disabled,
              ]}
              disabled={disabled || !history.current.past.length}
              testID="visual-undo-button"
              accessibilityRole="button"
              accessibilityLabel="Desfazer alteração da cifra"
              onPress={() => undo()}
            >
              <Undo2 color={colors.muted} size={iconSizes.s18} />
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.iconBtn,
                (disabled || !history.current.future.length) && styles.disabled,
              ]}
              disabled={disabled || !history.current.future.length}
              testID="visual-redo-button"
              accessibilityRole="button"
              accessibilityLabel="Refazer alteração da cifra"
              onPress={() => undo(true)}
            >
              <Redo2 color={colors.muted} size={iconSizes.s18} />
            </TouchableOpacity>
          </View>
        </View>

        {mode === "visual" ? (
          <>
            <View style={styles.paletteHeader}>
              <Text style={styles.sectionLabel}>Acordes da música</Text>
              <TouchableOpacity
                style={[styles.textBtn, disabled && styles.disabled]}
                disabled={disabled}
                testID="visual-toggle-add-chord"
                accessibilityRole="button"
                accessibilityLabel="Adicionar acorde"
                onPress={() => setAddOpen((open) => !open)}
              >
                <Plus color={colors.primary} size={iconSizes.s15} />
                <Text style={styles.textBtnLabel}>Adicionar acorde</Text>
              </TouchableOpacity>
            </View>

            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.paletteContent}
              accessibilityLabel="Paleta de acordes"
            >
              {palette.map((chord) => {
                const active = selectedChord === chord;
                return (
                  <TouchableOpacity
                    key={chord}
                    style={[styles.chip, active && styles.chipActive, disabled && styles.disabled]}
                    disabled={disabled}
                    testID={`visual-palette-chord-${chord}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Selecionar acorde ${chord}`}
                    accessibilityState={{ selected: active, disabled }}
                    onPress={() => {
                      setSelectedChord(chord);
                      setMoving(null);
                      setSelection(null);
                      setFeedback(`${chord} selecionado. Toque na letra para inserir.`);
                    }}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{chord}</Text>
                  </TouchableOpacity>
                );
              })}
              {!palette.length ? (
                <Text style={styles.mutedText}>Adicione os acordes que você vai usar.</Text>
              ) : null}
            </ScrollView>

            {addOpen ? (
              <View style={styles.addForm}>
                <TextInput
                  style={styles.inlineInput}
                  value={newChord}
                  onChangeText={setNewChord}
                  placeholder="Ex.: Am7, G/B, Bb9"
                  placeholderTextColor={colors.muted}
                  maxLength={32}
                  editable={!disabled}
                  autoCorrect={false}
                  autoCapitalize="none"
                  returnKeyType="done"
                  onSubmitEditing={handleAddChord}
                  testID="visual-new-chord"
                  accessibilityLabel="Novo acorde"
                />
                <TouchableOpacity
                  style={[styles.actionBtn, styles.actionBtnPrimary, disabled && styles.disabled]}
                  disabled={disabled}
                  testID="visual-add-chord-submit"
                  accessibilityRole="button"
                  accessibilityLabel="Confirmar novo acorde"
                  onPress={handleAddChord}
                >
                  <Plus color={colors.surface} size={iconSizes.s15} />
                  <Text style={styles.actionBtnPrimaryText}>Adicionar</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.iconBtn}
                  accessibilityRole="button"
                  accessibilityLabel="Cancelar novo acorde"
                  onPress={() => setAddOpen(false)}
                >
                  <X color={colors.muted} size={iconSizes.s16} />
                </TouchableOpacity>
              </View>
            ) : null}

            <View style={styles.instructionRow}>
              <View style={styles.instructionCopy}>
                {movingMark ? (
                  <View style={styles.instructionInline}>
                    <Move color={colors.primary} size={iconSizes.s14} />
                    <Text style={styles.instructionText}>
                      Mover <Text style={styles.instructionStrong}>{movingMark.chord}</Text>: toque no novo ponto.
                    </Text>
                  </View>
                ) : selectedChord ? (
                  <View style={styles.instructionInline}>
                    <MousePointer2 color={colors.primary} size={iconSizes.s14} />
                    <Text style={styles.instructionText}>
                      <Text style={styles.instructionStrong}>{selectedChord}</Text> selecionado · toque em uma letra.
                    </Text>
                  </View>
                ) : (
                  <Text style={styles.instructionText}>Selecione um acorde para começar.</Text>
                )}
              </View>

              {moving ? (
                <TouchableOpacity
                  style={styles.textBtn}
                  testID="visual-cancel-move"
                  accessibilityRole="button"
                  onPress={() => setMoving(null)}
                >
                  <Text style={styles.textBtnLabel}>Cancelar movimento</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  style={styles.textBtn}
                  testID="visual-zoom-toggle"
                  accessibilityRole="button"
                  accessibilityState={{ selected: zoom }}
                  onPress={() => setZoom((current) => !current)}
                >
                  <ZoomIn color={colors.primary} size={iconSizes.s15} />
                  <Text style={[styles.textBtnLabel, zoom && styles.textBtnActive]}>
                    {zoom ? "Reduzir letras" : "Ampliar letras"}
                  </Text>
                </TouchableOpacity>
              )}
            </View>

            {selectedMark && selection ? (
              <View
                style={styles.markActions}
                accessibilityLabel={`Editar acorde ${selectedMark.chord}`}
                testID="visual-mark-actions"
              >
                <Text style={styles.markActionsLabel}>Acorde {selectedMark.chord}</Text>
                <View style={styles.markActionsControls}>
                  <TextInput
                    style={styles.replaceInput}
                    value={replacement}
                    onChangeText={setReplacement}
                    maxLength={32}
                    editable={!disabled}
                    autoCorrect={false}
                    autoCapitalize="none"
                    testID="visual-replace-chord-input"
                    accessibilityLabel="Substituir acorde"
                  />
                  <TouchableOpacity
                    style={[styles.smallBtn, disabled && styles.disabled]}
                    disabled={disabled}
                    testID="visual-replace-chord-btn"
                    accessibilityRole="button"
                    onPress={() =>
                      act(
                        () => changeChord(value, selection.line, selection.mark, replacement.trim()),
                        "Acorde alterado.",
                      )
                    }
                  >
                    <Check color={colors.primary} size={iconSizes.s14} />
                    <Text style={styles.smallBtnText}>Trocar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.smallBtn, disabled && styles.disabled]}
                    disabled={disabled}
                    testID="visual-move-chord-btn"
                    accessibilityRole="button"
                    onPress={() => {
                      setMoving(selection);
                      setSelection(null);
                    }}
                  >
                    <Move color={colors.primary} size={iconSizes.s14} />
                    <Text style={styles.smallBtnText}>Mover</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.smallBtn, disabled && styles.disabled]}
                    disabled={disabled}
                    testID="visual-remove-chord-btn"
                    accessibilityRole="button"
                    onPress={() =>
                      act(
                        () => changeChord(value, selection.line, selection.mark, null),
                        "Acorde removido.",
                      )
                    }
                  >
                    <Trash2 color={colors.danger} size={iconSizes.s14} />
                    <Text style={[styles.smallBtnText, styles.dangerText]}>Remover</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.iconBtn}
                    accessibilityRole="button"
                    accessibilityLabel="Fechar ações do acorde"
                    onPress={() => setSelection(null)}
                  >
                    <X color={colors.muted} size={iconSizes.s16} />
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </>
        ) : null}
      </View>

      {error ? (
        <View style={styles.errorBox} accessibilityRole="alert" testID="visual-editor-error">
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      {feedback ? (
        <Text
          style={styles.feedbackText}
          accessibilityLiveRegion="polite"
          testID="visual-editor-feedback"
        >
          {feedback}
        </Text>
      ) : null}

      {mode === "text" ? (
        <View style={styles.textMode}>
          <Text style={styles.mutedText}>
            O mesmo conteúdo da edição visual. Os acordes ficam entre colchetes: [C]Vou te [G]cantar.
          </Text>
          <TextInput
            value={value}
            onChangeText={(next) => commit(next)}
            editable={!disabled}
            multiline
            textAlignVertical="top"
            autoCorrect={false}
            autoCapitalize="none"
            testID="song-chord-input"
            accessibilityLabel="Texto ChordPro"
            placeholder="Use ChordPro: [G]Grande é o [D]Senhor"
            placeholderTextColor={colors.muted}
            style={styles.chordTextInput}
          />
          <Text style={styles.charCount} testID="visual-char-count">
            {value.length.toLocaleString("pt-BR")} / 100.000 caracteres
          </Text>
        </View>
      ) : mode === "preview" ? (
        <View style={styles.previewMode} testID="visual-preview-panel">
          <Text style={styles.previewHeading}>
            COMO A CIFRA SERÁ EXIBIDA · TOM {originalKey}
          </Text>
          <ChordSheetView
            content={value}
            originalKey={originalKey}
            semitones={0}
            fontSize={fontSizes.s16}
          />
        </View>
      ) : composing ? (
        <View style={styles.composeCard}>
          <Text style={styles.stepEyebrow}>01 / A LETRA</Text>
          <Text style={styles.composeTitle}>Comece com a letra da música</Text>
          <Text style={styles.composeSubtitle}>
            Cole a letra pura ou uma cifra em ChordPro. Depois, posicione os acordes com um toque.
          </Text>
          <TextInput
            style={styles.composeInput}
            value={value}
            onChangeText={(next) => commit(next)}
            editable={!disabled}
            multiline
            textAlignVertical="top"
            autoCorrect={false}
            autoCapitalize="none"
            testID="visual-initial-lyrics"
            accessibilityLabel="Letra inicial"
            placeholder={"Vou te cantar\nCom todo o meu coração"}
            placeholderTextColor={colors.muted}
          />
          <TouchableOpacity
            style={[
              styles.actionBtn,
              styles.actionBtnPrimary,
              styles.fullWidthBtn,
              (disabled || !value.trim()) && styles.disabled,
            ]}
            disabled={disabled || !value.trim()}
            testID="visual-start-chording"
            accessibilityRole="button"
            onPress={() => setComposing(false)}
          >
            <Text style={styles.actionBtnPrimaryText}>Começar a cifrar</Text>
            <ChevronRight color={colors.surface} size={iconSizes.s16} />
          </TouchableOpacity>
        </View>
      ) : conversion.convertedLines > 0 ? (
        <View style={styles.conversionCard}>
          <Text style={styles.stepEyebrow}>PREPARAR PARA EDIÇÃO VISUAL</Text>
          <Text style={styles.composeTitle}>Esta cifra usa acordes acima da letra.</Text>
          <Text style={styles.composeSubtitle}>
            Confira a conversão para posicionar os acordes por toque. Seu conteúdo só muda quando você aplicar a conversão.
          </Text>
          <View style={styles.conversionActions}>
            <TouchableOpacity
              style={[styles.actionBtn, styles.actionBtnPrimary, disabled && styles.disabled]}
              disabled={disabled}
              testID="visual-open-conversion"
              accessibilityRole="button"
              onPress={() => setConversionOpen(true)}
            >
              <Text style={styles.actionBtnPrimaryText}>Conferir conversão</Text>
              <ChevronRight color={colors.surface} size={iconSizes.s16} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.actionBtn}
              testID="visual-continue-text"
              accessibilityRole="button"
              onPress={() => setMode("text")}
            >
              <Text style={styles.actionBtnText}>Continuar no texto</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.legacyPreview}>
            <ChordSheetView
              content={value}
              originalKey={originalKey}
              semitones={0}
              fontSize={fontSizes.s15}
            />
          </View>
        </View>
      ) : (
        <View style={styles.sheet} testID="visual-sheet">
          <View style={styles.sheetHeading}>
            <Text style={styles.sectionLabel}>TOQUE NA LETRA PARA INSERIR</Text>
            <Text style={styles.mutedText}>Toque em um acorde para ajustar.</Text>
          </View>

          {lines.map((line) =>
            line.protected ? (
              <View
                key={line.index}
                style={styles.protectedLine}
                testID={`visual-protected-${line.index}`}
              >
                <Text style={styles.protectedText}>{blockLabel(line.raw) || " "}</Text>
                <TouchableOpacity
                  style={styles.iconBtn}
                  accessibilityRole="button"
                  accessibilityLabel={`Editar bloco da linha ${line.index + 1} no texto`}
                  onPress={() => setMode("text")}
                >
                  <Type color={colors.muted} size={iconSizes.s14} />
                </TouchableOpacity>
              </View>
            ) : (
              <View
                key={line.index}
                style={[styles.line, activeLine === line.index && styles.lineFocused]}
                testID={`visual-line-${line.index}`}
              >
                <View style={styles.lineRail}>
                  <Text style={styles.lineNumber}>{String(line.index + 1).padStart(2, "0")}</Text>
                  <TouchableOpacity
                    style={[styles.lineEditBtn, disabled && styles.disabled]}
                    disabled={disabled}
                    testID={`visual-edit-line-${line.index}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Editar letra da linha ${line.index + 1}`}
                    onPress={() => {
                      setSelection(null);
                      setLyricEdit({ line: line.index, text: line.lyrics, source: value });
                    }}
                  >
                    <Pencil color={colors.muted} size={iconSizes.s14} />
                  </TouchableOpacity>
                </View>

                <View style={styles.lineContent}>
                  {lineRuns(line).map((run, runIndex) => (
                    <View key={`${run.position}-${runIndex}`} style={styles.wordRun}>
                      <View style={styles.chordSpace}>
                        {run.marks.map((mark) => {
                          const isSelected =
                            selection?.line === line.index && selection.mark === mark.markIndex;
                          return (
                            <TouchableOpacity
                              key={mark.markIndex}
                              style={[
                                styles.chordBadge,
                                isSelected && styles.chordBadgeSelected,
                                disabled && styles.disabled,
                              ]}
                              disabled={disabled}
                              testID={`visual-chord-${line.index}-${mark.markIndex}`}
                              accessibilityRole="button"
                              accessibilityLabel={`Editar ${mark.chord} na linha ${line.index + 1}`}
                              onPress={() => {
                                setSelection({ line: line.index, mark: mark.markIndex });
                                setReplacement(mark.chord);
                                setMoving(null);
                                setActiveLine(line.index);
                              }}
                            >
                              <Text
                                style={[
                                  styles.chordBadgeText,
                                  isSelected && styles.chordBadgeTextSelected,
                                ]}
                              >
                                {mark.chord}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>

                      <View style={styles.lyricsRow}>
                        {graphemeCells(run.text).map((cell) => {
                          const absPos = run.position + cell.position;
                          const isSpace = cell.text === " ";
                          return (
                            <TouchableOpacity
                              key={cell.position}
                              style={[
                                styles.letterTarget,
                                zoom && styles.letterTargetZoomed,
                                isSpace && styles.spaceTarget,
                              ]}
                              disabled={disabled}
                              testID={`visual-letter-${line.index}-${absPos}`}
                              accessibilityRole="button"
                              accessibilityLabel={`${isSpace ? "Espaço" : cell.text}, linha ${line.index + 1}`}
                              onPress={() => choosePosition(line.index, absPos)}
                            >
                              <Text
                                style={[
                                  styles.letterText,
                                  zoom && styles.letterTextZoomed,
                                ]}
                              >
                                {cell.text}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                  ))}

                  <TouchableOpacity
                    style={[styles.lineEndBtn, disabled && styles.disabled]}
                    disabled={disabled}
                    testID={`visual-line-end-${line.index}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Inserir acorde no fim da linha ${line.index + 1}`}
                    onPress={() => choosePosition(line.index, line.lyrics.length)}
                  >
                    <Plus color={colors.muted} size={iconSizes.s13} />
                  </TouchableOpacity>
                </View>

                <TouchableOpacity
                  style={[
                    styles.lineDeleteBtn,
                    (disabled || (lines.length === 1 && !line.raw)) && styles.disabled,
                  ]}
                  disabled={disabled || (lines.length === 1 && !line.raw)}
                  testID={`visual-remove-line-${line.index}`}
                  accessibilityRole="button"
                  accessibilityLabel={`Remover linha ${line.index + 1}`}
                  onPress={() => requestLineRemoval(line)}
                >
                  <Trash2 color={colors.muted} size={iconSizes.s15} />
                </TouchableOpacity>
              </View>
            ),
          )}

          <TouchableOpacity
            style={[styles.textBtn, styles.addLineBtn, disabled && styles.disabled]}
            disabled={disabled}
            testID="visual-add-line"
            accessibilityRole="button"
            onPress={() => {
              const ending = lines.find((line) => line.ending)?.ending ?? "\n";
              commit(value + ending);
              setActiveLine(lines.length);
            }}
          >
            <Plus color={colors.primary} size={iconSizes.s15} />
            <Text style={styles.textBtnLabel}>Adicionar linha</Text>
          </TouchableOpacity>
        </View>
      )}

      <View style={styles.footer}>
        <View style={styles.footerStatus}>
          <View style={styles.statusDot} />
          <Text style={styles.footerText}>As alterações ficam no formulário até você salvar.</Text>
        </View>
        <Text style={styles.footerKey}>Tom {originalKey}</Text>
      </View>

      <Modal visible={modalOpen} transparent animationType="fade" onRequestClose={closeModal}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard} accessibilityViewIsModal>
            <View style={styles.modalHeader}>
              <View style={styles.modalHeaderCopy}>
                <Text style={styles.eyebrow}>
                  {lineRemoval ? "REMOVER LINHA" : lyricEdit ? "AJUSTAR A LETRA" : "CONFERIR CONVERSÃO"}
                </Text>
                <Text style={styles.modalTitle}>
                  {lineRemoval
                    ? `Remover linha ${lineRemoval.line + 1}?`
                    : lyricEdit
                      ? `Editar linha ${lyricEdit.line + 1}`
                      : "A mesma cifra, com acordes ancorados."}
                </Text>
              </View>
              <TouchableOpacity
                style={styles.iconBtn}
                accessibilityRole="button"
                accessibilityLabel="Fechar janela do editor"
                onPress={closeModal}
              >
                <X color={colors.muted} size={iconSizes.s20} />
              </TouchableOpacity>
            </View>

            {lineRemoval ? (
              <>
                <ScrollView style={styles.modalBody} contentContainerStyle={styles.modalBodyContent}>
                  <Text style={styles.mutedText}>
                    A letra e todos os acordes desta linha serão removidos do formulário. Você pode usar Desfazer antes de salvar a música.
                  </Text>
                  <View style={styles.removalPreview}>
                    <ChordSheetView
                      content={lines[lineRemoval.line]?.raw ?? ""}
                      originalKey={originalKey}
                      semitones={0}
                      fontSize={fontSizes.s16}
                    />
                  </View>
                </ScrollView>
                <View style={styles.modalFooter}>
                  <TouchableOpacity
                    style={styles.actionBtn}
                    accessibilityRole="button"
                    onPress={closeModal}
                  >
                    <Text style={styles.actionBtnText}>Cancelar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.actionBtn,
                      styles.actionBtnDanger,
                      (disabled || lineRemoval.source !== value) && styles.disabled,
                    ]}
                    disabled={disabled || lineRemoval.source !== value}
                    testID="visual-confirm-remove-line"
                    accessibilityRole="button"
                    onPress={() => {
                      act(
                        () => removeEditorLine(value, lineRemoval.line),
                        "Linha e acordes removidos. Você pode desfazer.",
                      );
                      closeModal();
                    }}
                  >
                    <Trash2 color={colors.danger} size={iconSizes.s16} />
                    <Text style={[styles.actionBtnText, styles.dangerText]}>Remover linha</Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : lyricEdit ? (
              <>
                <ScrollView style={styles.modalBody} contentContainerStyle={styles.modalBodyContent}>
                  <Text style={styles.sectionLabel}>Letra da linha, sem acordes</Text>
                  <TextInput
                    style={styles.modalInput}
                    value={lyricEdit.text}
                    onChangeText={(text) => setLyricEdit({ ...lyricEdit, text })}
                    multiline
                    textAlignVertical="top"
                    autoCorrect={false}
                    autoCapitalize="none"
                    testID="visual-lyric-edit-input"
                    accessibilityLabel="Letra da linha"
                  />
                  <Text style={styles.mutedText}>
                    Os acordes acompanham as letras preservadas. Você também pode inserir quebras de linha.
                  </Text>
                  {lyricPreview?.removed.length ? (
                    <View style={styles.warningBox} accessibilityRole="alert">
                      <Text style={styles.warningText}>
                        Este trecho contém {lyricPreview.removed.length} acorde(s):{" "}
                        {lyricPreview.removed.map((mark) => mark.chord).join(", ")}. Eles serão removidos ao aplicar a alteração.
                      </Text>
                    </View>
                  ) : null}
                  {lyricError ? (
                    <View style={styles.errorBox} accessibilityRole="alert">
                      <Text style={styles.errorText}>{lyricError}</Text>
                    </View>
                  ) : null}
                </ScrollView>
                <View style={styles.modalFooter}>
                  <TouchableOpacity
                    style={styles.actionBtn}
                    accessibilityRole="button"
                    onPress={closeModal}
                  >
                    <Text style={styles.actionBtnText}>Cancelar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.actionBtn,
                      styles.actionBtnPrimary,
                      (disabled || Boolean(lyricError) || lyricEdit.source !== value) &&
                        styles.disabled,
                    ]}
                    disabled={disabled || Boolean(lyricError) || lyricEdit.source !== value}
                    testID="visual-apply-lyrics"
                    accessibilityRole="button"
                    onPress={() => {
                      if (lyricPreview) {
                        commit(lyricPreview.content, "Letra atualizada.");
                      }
                      closeModal();
                    }}
                  >
                    <Check color={colors.surface} size={iconSizes.s16} />
                    <Text style={styles.actionBtnPrimaryText}>
                      {lyricPreview?.removed.length
                        ? `Aplicar e remover ${lyricPreview.removed.length} acorde(s)`
                        : "Aplicar letra"}
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : (
              <>
                <ScrollView style={styles.modalBody} contentContainerStyle={styles.modalBodyContent}>
                  <Text style={styles.mutedText}>
                    Confira a posição dos acordes. A conversão preserva as seções e só altera o formulário após sua confirmação.
                  </Text>

                  <View style={styles.conversionBlock}>
                    <Text style={styles.sectionLabel}>Texto original</Text>
                    <ScrollView horizontal nestedScrollEnabled style={styles.codeScroll}>
                      <Text style={styles.codeText}>{value}</Text>
                    </ScrollView>
                  </View>

                  <View style={styles.conversionBlock}>
                    <Text style={styles.sectionLabel}>Prévia convertida</Text>
                    <View style={styles.removalPreview}>
                      <ChordSheetView
                        content={conversion.content}
                        originalKey={originalKey}
                        semitones={0}
                        fontSize={fontSizes.s15}
                      />
                    </View>
                  </View>

                  <TouchableOpacity
                    style={styles.detailsToggle}
                    testID="visual-conversion-details-toggle"
                    accessibilityRole="button"
                    onPress={() => setConversionSourceOpen((open) => !open)}
                  >
                    {conversionSourceOpen ? (
                      <ChevronUp color={colors.muted} size={iconSizes.s16} />
                    ) : (
                      <ChevronDown color={colors.muted} size={iconSizes.s16} />
                    )}
                    <Text style={styles.mutedText}>Ver texto ChordPro convertido</Text>
                  </TouchableOpacity>

                  {conversionSourceOpen ? (
                    <ScrollView
                      horizontal
                      nestedScrollEnabled
                      style={styles.codeScroll}
                      testID="visual-conversion-source"
                    >
                      <Text style={styles.codeText}>{conversion.content}</Text>
                    </ScrollView>
                  ) : null}

                  {conversion.content.length > MAX_CIFRA_LENGTH ? (
                    <View style={styles.errorBox} accessibilityRole="alert">
                      <Text style={styles.errorText}>
                        A conversão ultrapassa o limite de 100 mil caracteres. Revise a cifra no modo Texto ChordPro.
                      </Text>
                    </View>
                  ) : null}
                </ScrollView>
                <View style={styles.modalFooter}>
                  <TouchableOpacity
                    style={styles.actionBtn}
                    accessibilityRole="button"
                    onPress={closeModal}
                  >
                    <Text style={styles.actionBtnText}>Cancelar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.actionBtn,
                      styles.actionBtnPrimary,
                      (disabled || conversion.content.length > MAX_CIFRA_LENGTH) && styles.disabled,
                    ]}
                    disabled={disabled || conversion.content.length > MAX_CIFRA_LENGTH}
                    testID="visual-apply-conversion"
                    accessibilityRole="button"
                    onPress={() => {
                      commit(conversion.content, "Conversão aplicada ao formulário.");
                      closeModal();
                    }}
                  >
                    <Check color={colors.surface} size={iconSizes.s16} />
                    <Text style={styles.actionBtnPrimaryText}>Aplicar conversão</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  root: {
    width: "100%",
    gap: spacing.sm,
  },
  heading: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.md,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xs,
  },
  headingCopy: {
    flex: 1,
    gap: spacing.xs,
  },
  eyebrow: {
    ...typography.eyebrow,
    color: colors.primary,
    textTransform: "uppercase",
  },
  stepEyebrow: {
    ...typography.eyebrow,
    color: colors.primary,
  },
  headingTitle: {
    color: colors.ink,
    fontSize: fontSizes.s22,
    lineHeight: lineHeights.h28,
    fontWeight: fontWeights.extrabold,
  },
  headingSubtitle: {
    ...typography.metadata,
    color: colors.muted,
  },
  experimentBadge: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.pill,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  experimentText: {
    ...typography.badge,
    color: colors.muted,
  },
  tools: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.lg,
    padding: spacing.md,
    gap: spacing.sm,
  },
  modeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: spacing.xs,
  },
  tabs: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.xs,
    flex: 1,
  },
  tab: {
    minHeight: controlSizes.compact,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.sm,
  },
  tabActive: {
    backgroundColor: colors.primarySoft,
  },
  tabText: {
    ...typography.label,
    color: colors.muted,
  },
  tabTextActive: {
    color: colors.primary,
    fontWeight: fontWeights.bold,
  },
  historyRow: {
    flexDirection: "row",
    alignItems: "center",
    borderLeftWidth: 1,
    borderLeftColor: colors.line,
    paddingLeft: spacing.xs,
    gap: spacing.xxs,
  },
  iconBtn: {
    minWidth: controlSizes.compact,
    minHeight: controlSizes.compact,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.sm,
    padding: spacing.xs,
  },
  paletteHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: spacing.sm,
  },
  sectionLabel: {
    ...typography.label,
    color: colors.muted,
  },
  textBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    minHeight: controlSizes.compact,
    paddingHorizontal: spacing.xs,
  },
  textBtnLabel: {
    ...typography.label,
    color: colors.primary,
    fontWeight: fontWeights.bold,
  },
  textBtnActive: {
    textDecorationLine: "underline",
  },
  paletteContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingVertical: spacing.xxs,
  },
  chip: {
    minWidth: controlSizes.default,
    minHeight: controlSizes.default,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    alignItems: "center",
    justifyContent: "center",
  },
  chipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  chipText: {
    color: colors.primary,
    fontSize: fontSizes.s15,
    fontWeight: fontWeights.extrabold,
  },
  chipTextActive: {
    color: colors.surface,
  },
  addForm: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: spacing.xs,
    paddingTop: spacing.xs,
  },
  inlineInput: {
    flex: 1,
    minWidth: 120,
    minHeight: controlSizes.medium,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    color: colors.ink,
    paddingHorizontal: spacing.sm,
    fontSize: fontSizes.s14,
  },
  instructionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: spacing.xs,
    paddingTop: spacing.xxs,
  },
  instructionCopy: {
    flex: 1,
    minWidth: 180,
  },
  instructionInline: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  instructionText: {
    ...typography.metadata,
    color: colors.muted,
  },
  instructionStrong: {
    color: colors.primary,
    fontWeight: fontWeights.bold,
  },
  markActions: {
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
  markActionsLabel: {
    ...typography.label,
    color: colors.muted,
  },
  markActionsControls: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: spacing.xs,
  },
  replaceInput: {
    width: 82,
    minHeight: controlSizes.compact,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
    color: colors.ink,
    paddingHorizontal: spacing.sm,
    fontSize: fontSizes.s14,
  },
  smallBtn: {
    minHeight: controlSizes.compact,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.sm,
    backgroundColor: colors.surface,
  },
  smallBtnText: {
    ...typography.label,
    color: colors.primary,
  },
  actionBtn: {
    minHeight: controlSizes.default,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  actionBtnPrimary: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  actionBtnDanger: {
    borderColor: colors.danger,
    backgroundColor: colors.dangerSoft,
  },
  actionBtnText: {
    ...typography.label,
    color: colors.primary,
    fontWeight: fontWeights.bold,
  },
  actionBtnPrimaryText: {
    ...typography.label,
    color: colors.surface,
    fontWeight: fontWeights.bold,
  },
  fullWidthBtn: {
    width: "100%",
  },
  dangerText: {
    color: colors.danger,
  },
  errorBox: {
    padding: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.dangerSoft,
  },
  errorText: {
    ...typography.metadata,
    color: colors.danger,
    fontWeight: fontWeights.bold,
  },
  warningBox: {
    padding: spacing.md,
    borderRadius: radii.md,
    backgroundColor: colors.warningSoft,
  },
  warningText: {
    ...typography.metadata,
    color: colors.warningTextStrong,
  },
  feedbackText: {
    ...typography.metadata,
    color: colors.primary,
    fontWeight: fontWeights.semibold,
  },
  mutedText: {
    ...typography.metadata,
    color: colors.muted,
  },
  textMode: {
    gap: spacing.sm,
    paddingTop: spacing.xs,
  },
  chordTextInput: {
    minHeight: 420,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.md,
    padding: spacing.md,
    color: colors.ink,
    backgroundColor: colors.surface,
    fontFamily: fontFamilies.monospace,
    fontSize: fontSizes.s14,
    lineHeight: lineHeights.h21,
  },
  charCount: {
    ...typography.metadata,
    color: colors.muted,
    textAlign: "right",
  },
  previewMode: {
    paddingVertical: spacing.md,
    gap: spacing.md,
  },
  previewHeading: {
    ...typography.label,
    color: colors.muted,
  },
  composeCard: {
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  composeTitle: {
    color: colors.ink,
    fontSize: fontSizes.s20,
    lineHeight: lineHeights.h26,
    fontWeight: fontWeights.bold,
  },
  composeSubtitle: {
    ...typography.body,
    color: colors.muted,
  },
  composeInput: {
    minHeight: 220,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.md,
    padding: spacing.md,
    color: colors.ink,
    backgroundColor: colors.surface,
    fontFamily: fontFamilies.monospace,
    fontSize: fontSizes.s14,
    lineHeight: lineHeights.h21,
  },
  conversionCard: {
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  conversionActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  legacyPreview: {
    marginTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: spacing.md,
  },
  sheet: {
    paddingTop: spacing.sm,
    gap: spacing.xs,
  },
  sheetHeading: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: spacing.xs,
    marginBottom: spacing.xs,
  },
  protectedLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    backgroundColor: colors.surfaceMuted,
    borderLeftWidth: 2,
    borderLeftColor: colors.lineStrong,
    borderRadius: radii.sm,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    marginVertical: spacing.xs,
  },
  protectedText: {
    flex: 1,
    fontFamily: fontFamilies.monospace,
    fontSize: fontSizes.s12,
    color: colors.muted,
  },
  line: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.xs,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: "transparent",
    paddingVertical: spacing.xs,
    paddingRight: spacing.xs,
  },
  lineFocused: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.primarySoftBorder,
  },
  lineRail: {
    width: 28,
    alignItems: "center",
    gap: spacing.xxs,
    paddingTop: spacing.xs,
  },
  lineNumber: {
    fontFamily: fontFamilies.monospace,
    fontSize: fontSizes.s11,
    color: colors.muted,
  },
  lineEditBtn: {
    minWidth: 28,
    minHeight: 30,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.sm,
  },
  lineContent: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "flex-end",
  },
  wordRun: {
    flexDirection: "column",
    alignItems: "flex-start",
    maxWidth: "100%",
  },
  chordSpace: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.micro,
    minHeight: 30,
    paddingRight: spacing.micro,
  },
  chordBadge: {
    minHeight: 26,
    borderRadius: radii.sm,
    backgroundColor: colors.primarySoft,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xxs,
    justifyContent: "center",
  },
  chordBadgeSelected: {
    backgroundColor: colors.primary,
  },
  chordBadgeText: {
    fontFamily: fontFamilies.monospace,
    fontSize: fontSizes.s13,
    lineHeight: lineHeights.h17,
    fontWeight: fontWeights.extrabold,
    color: colors.primary,
  },
  chordBadgeTextSelected: {
    color: colors.surface,
  },
  lyricsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    minHeight: 28,
  },
  letterTarget: {
    minHeight: 28,
    justifyContent: "center",
    borderRadius: radiusValues.r2,
  },
  letterTargetZoomed: {
    minHeight: 36,
    paddingHorizontal: spacing.xxs,
  },
  spaceTarget: {
    minWidth: 10,
  },
  letterText: {
    fontFamily: fontFamilies.monospace,
    fontSize: fontSizes.s16,
    lineHeight: lineHeights.h24,
    color: colors.ink,
  },
  letterTextZoomed: {
    fontSize: fontSizes.s22,
    lineHeight: lineHeights.h33,
  },
  lineEndBtn: {
    minWidth: 28,
    minHeight: 28,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.lineStrong,
    borderRadius: radii.sm,
    marginLeft: spacing.xs,
    marginBottom: spacing.xxs,
  },
  lineDeleteBtn: {
    minWidth: controlSizes.compact,
    minHeight: controlSizes.compact,
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  addLineBtn: {
    alignSelf: "flex-start",
    marginLeft: spacing.xl,
    marginTop: spacing.xs,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: spacing.md,
    marginTop: spacing.xs,
  },
  footerStatus: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    flex: 1,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.primary,
  },
  footerText: {
    ...typography.metadata,
    color: colors.muted,
    flex: 1,
  },
  footerKey: {
    ...typography.label,
    color: colors.muted,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: overlays.modalStrong,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.md,
  },
  modalCard: {
    width: "100%",
    maxWidth: 640,
    maxHeight: "90%",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.lg,
    overflow: "hidden",
    ...shadow,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.sm,
    padding: spacing.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  modalHeaderCopy: {
    flex: 1,
    gap: spacing.xs,
  },
  modalTitle: {
    color: colors.ink,
    fontSize: fontSizes.s18,
    lineHeight: lineHeights.h24,
    fontWeight: fontWeights.bold,
  },
  modalBody: {
    maxHeight: 420,
  },
  modalBodyContent: {
    padding: spacing.lg,
    gap: spacing.md,
  },
  modalInput: {
    minHeight: 140,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    borderRadius: radii.md,
    padding: spacing.md,
    color: colors.ink,
    backgroundColor: colors.surface,
    fontFamily: fontFamilies.monospace,
    fontSize: fontSizes.s14,
    lineHeight: lineHeights.h21,
  },
  removalPreview: {
    padding: spacing.md,
    backgroundColor: colors.surfaceMuted,
    borderRadius: radii.md,
  },
  conversionBlock: {
    gap: spacing.xs,
  },
  codeScroll: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: radii.md,
    padding: spacing.md,
  },
  codeText: {
    fontFamily: fontFamilies.monospace,
    fontSize: fontSizes.s12,
    lineHeight: lineHeights.h20,
    color: colors.ink,
  },
  detailsToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingVertical: spacing.xs,
  },
  modalFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    flexWrap: "wrap",
    gap: spacing.sm,
    padding: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.line,
  },
  disabled: {
    opacity: 0.45,
  },
}));
