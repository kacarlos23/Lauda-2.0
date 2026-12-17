import { useDockContentClearance } from "../navigation/stagingDockClearance";
import { uiPatterns } from "./ui/patterns";
import { InputControl as TextInput } from "./ui/InputControl";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Modal, Platform, ScrollView, Text, TouchableOpacity, View } from "react-native";
import { useRouter } from "expo-router";
import type { Href } from "expo-router";
import { useFormExit } from "../hooks/useFormExit";
import { useResponsiveLayout } from "../hooks/useResponsiveLayout";
import { ArtistPicker } from "./ArtistPicker";
import { AppBackButton } from "./AppBackButton";
import { Artist, MUSICAL_KEYS, MusicalKey, Song } from "../types";
import { CifraClubImportResult, CifraClubSearchResult, musicService, SongPayload } from "../services/musicService";
import {
  colors,
  controlSizes,
  fontFamilies,
  fontSizes,
  fontWeights,
  lineHeights,
  overlays,
  radii,
  screen,
  shadow,
  spacing,
} from "../theme";
import { RichCommentEditor } from "./ui/RichCommentEditor";
import { nav } from "../navigation/routes";
import { canonicalizeYouTubeUrl, extractYouTubeVideoId } from "../utils/youtube";
import { normalizeChordText } from "../../../src/utils/chordText";
import { reviewChordText } from "../utils/chordText";
import { SongTagPicker } from "./songs/SongTagPicker";
import { VisualChordEditor } from "./songs/VisualChordEditor";
import { createThemedStyles } from "../hooks/useThemedStyles";

type Props = {
  initial?: Song;
  saving: boolean;
  error?: string | null;
  onSave: (payload: SongPayload) => Promise<string>;
  backHref: Href;
};

export function SongForm({ initial, saving, error, onSave, backHref }: Props) {
  const styles = useStyles();
  const { isMobile } = useResponsiveLayout();
  const withDockClearance = useDockContentClearance();
  const router = useRouter();
  const [step, setStep] = useState<1 | 2>(initial ? 2 : 1);
  const [artist, setArtist] = useState<Artist | null>(initial ? { ...initial.artist, createdAt: "", updatedAt: "" } : null);
  const [artistQuery, setArtistQuery] = useState(initial?.artist.name ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [composer, setComposer] = useState(initial?.composer ?? "");
  const [originalKey, setOriginalKey] = useState<MusicalKey>(initial?.originalKey ?? "C");
  const [content, setContent] = useState(normalizeChordText(initial?.content ?? ""));
  const [chordNotice, setChordNotice] = useState<string | null>(null);
  const [previousContent, setPreviousContent] = useState<string | null>(null);
  const chordReview = useMemo(() => reviewChordText(content), [content]);
  const changeContent = (value: string) => {
    setContent(value);
    setChordNotice(null);
    setPreviousContent(null);
  };
  const verifyChords = () => {
    if (chordReview.cleanedContent !== content) setPreviousContent(content);
    setContent(chordReview.cleanedContent);
    setChordNotice([
      chordReview.correctedCharacters
        ? `Caracteres invisíveis e espaços especiais corrigidos: ${chordReview.correctedCharacters}.`
        : "Nenhum caractere invisível encontrado.",
      chordReview.chordCount
        ? `Acordes identificados: ${chordReview.chordCount}. Você pode aplicar a cifragem automática.`
        : "Nenhum acorde acima da letra para converter. A letra e os acordes entre colchetes foram preservados.",
    ].join(" "));
  };
  const applyAutomaticChords = () => {
    setPreviousContent(content);
    setContent(chordReview.convertedContent);
    setChordNotice(`Cifragem automática aplicada. Acordes convertidos: ${chordReview.chordCount}. Confira o resultado antes de salvar.`);
  };
  const [bpm, setBpm] = useState(initial?.bpm?.toString() ?? "");
  const [cifraUrl, setCifraUrl] = useState(initial?.cifraUrl ?? "");
  const [letraUrl, setLetraUrl] = useState(initial?.letraUrl ?? "");
  const [audioUrl, setAudioUrl] = useState(initial?.audioUrl ?? "");
  const [videoUrl, setVideoUrl] = useState(initial?.videoUrl ?? "");
  const [comments, setComments] = useState(initial?.comments ?? "");
  const [tags, setTags] = useState<string[]>(initial?.tags ?? []);
  const [knownTags, setKnownTags] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const isSaving = saving || submitting;
  const [cifraClubModalVisible, setCifraClubModalVisible] = useState(false);
  const [cifraClubLoading, setCifraClubLoading] = useState(false);
  const [cifraClubImporting, setCifraClubImporting] = useState(false);
  const [cifraClubError, setCifraClubError] = useState<string | null>(null);
  const [cifraClubResults, setCifraClubResults] = useState<CifraClubSearchResult[]>([]);
  const [cifraClubPreview, setCifraClubPreview] = useState<CifraClubImportResult | null>(null);

  const formValue = { artist, artistQuery, title, composer, originalKey, content, bpm, cifraUrl, letraUrl, audioUrl, videoUrl, comments, tags, step };
  const formExit = useFormExit({
    id: `song:${initial?.id ?? "new"}`,
    value: formValue,
    restore: (value) => {
      setArtist(value.artist); setArtistQuery(value.artistQuery); setTitle(value.title); setComposer(value.composer);
      setOriginalKey(value.originalKey); changeContent(normalizeChordText(value.content)); setBpm(value.bpm); setCifraUrl(value.cifraUrl);
      setLetraUrl(value.letraUrl); setAudioUrl(value.audioUrl); setVideoUrl(value.videoUrl); setComments(value.comments);
      setTags(value.tags ?? []); setStep(value.step);
      setFormError(null);
    },
    save: () => save(),
  });
  const legacyVideoIsUnchanged = Boolean(
    initial?.videoUrl
    && !extractYouTubeVideoId(initial.videoUrl)
    && videoUrl.trim() === initial.videoUrl.trim()
  );
  useEffect(() => {
    let active = true;
    musicService.listSongTags()
      .then((items) => { if (active) setKnownTags(items.map((item) => item.name)); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);

  const videoUrlInvalid = Boolean(
    videoUrl.trim()
    && !extractYouTubeVideoId(videoUrl)
    && !legacyVideoIsUnchanged
  );

  const validateMetadata = () => {
    if (!artist) return "Selecione ou crie um artista.";
    if (!title.trim()) return "Informe o nome da música.";
    if (bpm && (!/^\d+$/.test(bpm) || Number(bpm) < 30 || Number(bpm) > 300)) return "Informe um BPM entre 30 e 300.";
    const invalidLink = [
      ["Cifra", cifraUrl],
      ["Letra", letraUrl],
      ["Áudio", audioUrl],
    ].find(([, url]) => typeof url === "string" && url.trim() && !isValidExternalLink(url));
    if (invalidLink) return `Informe uma URL válida para ${invalidLink[0]}, começando com http:// ou https://.`;
    if (videoUrlInvalid) return "Informe um link válido de vídeo do YouTube.";
    return null;
  };

  const normalizeLink = (value: string) => value.trim() || null;

  const closeCifraClubModal = () => {
    if (cifraClubLoading || cifraClubImporting) return;
    setCifraClubModalVisible(false);
    setCifraClubError(null);
    setCifraClubPreview(null);
  };

  const searchCifraClub = async () => {
    const searchedArtist = artistQuery.trim() || artist?.name.trim() || "";
    const searchedTitle = title.trim();
    if (!searchedArtist && !searchedTitle) {
      setFormError("Informe o artista ou o nome da música antes de buscar no Cifra Club.");
      return;
    }

    try {
      setFormError(null);
      setCifraClubError(null);
      setCifraClubPreview(null);
      setCifraClubLoading(true);
      setCifraClubModalVisible(true);
      const results = await musicService.searchCifraClub({
        ...(searchedArtist ? { artist: searchedArtist } : {}),
        ...(searchedTitle ? { title: searchedTitle } : {}),
      });
      setCifraClubResults(results);
      if (!results.length) setCifraClubError("Nenhuma cifra encontrada para esta música.");
    } catch (reason) {
      setCifraClubResults([]);
      setCifraClubError(reason instanceof Error ? reason.message : "Não foi possível buscar no Cifra Club.");
    } finally {
      setCifraClubLoading(false);
    }
  };

  const importCifraClubResult = async (result: CifraClubSearchResult) => {
    try {
      setCifraClubError(null);
      setCifraClubImporting(true);
      setCifraClubPreview(await musicService.importCifraClub(result.url));
    } catch (reason) {
      setCifraClubError(reason instanceof Error ? reason.message : "Não foi possível importar a cifra.");
    } finally {
      setCifraClubImporting(false);
    }
  };

  const resolveImportedArtist = async (name: string): Promise<Artist> => {
    if (artist && normalizeCatalogName(artist.name) === normalizeCatalogName(name)) return artist;

    const findExact = async () => {
      const matches = (await musicService.listArtists(name, 1, 100)).items;
      return matches.find((candidate) => normalizeCatalogName(candidate.name) === normalizeCatalogName(name)) ?? null;
    };
    const existing = await findExact();
    if (existing) return existing;

    try {
      return await musicService.createArtist({ name });
    } catch (reason) {
      const concurrent = await findExact().catch(() => null);
      if (concurrent) return concurrent;
      throw reason;
    }
  };

  const applyCifraClubPreview = () => {
    if (!cifraClubPreview) return;

    const preview = cifraClubPreview;
    const apply = async () => {
      setCifraClubImporting(true);
      setCifraClubError(null);
      try {
        const importedArtist = await resolveImportedArtist(preview.artist);
        setArtist(importedArtist);
        setArtistQuery(importedArtist.name);
        setTitle(preview.title);
        setOriginalKey(preview.originalKey);
        setCifraUrl(preview.cifraUrl);
        changeContent(normalizeChordText(preview.content));
        setStep(2);
        setCifraClubModalVisible(false);
        setCifraClubPreview(null);
      } catch (reason) {
        setCifraClubError(reason instanceof Error ? reason.message : "Não foi possível vincular o artista importado.");
      } finally {
        setCifraClubImporting(false);
      }
    };

    const hasExistingData = Boolean(content.trim() || cifraUrl.trim());
    if (!hasExistingData) {
      void apply();
      return;
    }

    Alert.alert(
      "Substituir dados da cifra?",
      "A cifra ou o link da cifra já estão preenchidos. Deseja substituir pelos dados importados?",
      [
        { text: "Cancelar", style: "cancel" },
        { text: "Substituir", style: "destructive", onPress: () => void apply() },
      ]
    );
  };

  const next = () => {
    const validation = validateMetadata();
    setFormError(validation);
    if (!validation) setStep(2);
  };

  const save = async () => {
    if (submittingRef.current || saving) return;
    const validation = validateMetadata() ?? (!content ? "Digite a cifra da música." : null);
    setFormError(validation);
    if (validation || !artist) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      const normalizedVideoUrl = normalizeLink(videoUrl);
      const songId = await onSave({
        title: title.trim(),
        artistId: artist.id,
        composer: composer.trim() || null,
        originalKey,
        content,
        bpm: bpm ? Number(bpm) : null,
        cifraUrl: normalizeLink(cifraUrl),
        letraUrl: normalizeLink(letraUrl),
        audioUrl: normalizeLink(audioUrl),
        ...(legacyVideoIsUnchanged
          ? {}
          : { videoUrl: normalizedVideoUrl ? canonicalizeYouTubeUrl(normalizedVideoUrl) : null }),
        comments: comments || null,
        tags,
      });
      const left = await formExit.complete(initial ? formValue : undefined);
      if (!left) setTimeout(() => router.replace(nav.songDetail(songId)), 0);
    } catch {
      submittingRef.current = false;
      setSubmitting(false);
      /* Store error is rendered without clearing the form. */
    }
  };

  return (
    <ScrollView contentContainerStyle={withDockClearance([styles.container, step === 2 && styles.editorContainer, step === 2 && isMobile && styles.editorContainerMobile])} keyboardShouldPersistTaps="handled">
      {formExit.dialog}
      <Modal visible={cifraClubModalVisible} transparent animationType="fade" onRequestClose={closeCifraClubModal}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>Importar do Cifra Club</Text>
                <Text style={styles.modalSubtitle}>{[artistQuery.trim(), title.trim()].filter(Boolean).join(" · ")}</Text>
              </View>
              <TouchableOpacity style={styles.modalClose} onPress={closeCifraClubModal} accessibilityRole="button" accessibilityLabel="Fechar importação do Cifra Club">
                <Text style={styles.modalCloseText}>X</Text>
              </TouchableOpacity>
            </View>

            {cifraClubError ? <Text style={styles.error}>{cifraClubError}</Text> : null}
            {cifraClubLoading ? <ActivityIndicator color={colors.primary} style={styles.modalLoader} /> : null}

            {!cifraClubLoading && !cifraClubPreview ? (
              <ScrollView style={styles.modalList} contentContainerStyle={styles.modalListContent}>
                {cifraClubResults.map((result) => (
                  <TouchableOpacity
                    key={result.url}
                    style={styles.resultCard}
                    onPress={() => void importCifraClubResult(result)}
                    disabled={cifraClubImporting}
                    accessibilityRole="button"
                    accessibilityLabel={`Importar ${result.title} de ${result.artist}`}
                  >
                    <Text style={styles.resultTitle}>{result.title}</Text>
                    <Text style={styles.resultMeta}>{result.artist}{result.originalKey ? ` · Tom ${result.originalKey}` : ""}</Text>
                    <Text style={styles.resultUrl} numberOfLines={1}>{result.url}</Text>
                  </TouchableOpacity>
                ))}
                {cifraClubImporting ? <ActivityIndicator color={colors.primary} style={styles.modalLoader} /> : null}
              </ScrollView>
            ) : null}

            {cifraClubPreview ? (
              <View>
                <Text style={styles.resultTitle}>{cifraClubPreview.title}</Text>
                <Text style={styles.resultMeta}>{cifraClubPreview.artist} · Tom {cifraClubPreview.originalKey}</Text>
                <Text style={styles.resultUrl} numberOfLines={1}>{cifraClubPreview.cifraUrl}</Text>
                <Text style={styles.previewLabel}>Prévia da cifra</Text>
                <ScrollView style={styles.previewScroll} nestedScrollEnabled>
                  <Text style={styles.previewText}>
                    {cifraClubPreview.content.split(/\r?\n/).slice(0, 12).join("\n")}
                  </Text>
                </ScrollView>
                <View style={styles.modalActions}>
                  <TouchableOpacity style={styles.secondaryButton} onPress={() => setCifraClubPreview(null)} accessibilityRole="button">
                    <Text style={styles.secondaryButtonText}>Voltar</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.primarySmallButton, cifraClubImporting && styles.disabled]} onPress={applyCifraClubPreview} accessibilityRole="button" disabled={cifraClubImporting}>
                    {cifraClubImporting ? <ActivityIndicator color={colors.surface} size="small" /> : null}
                    <Text style={styles.primaryText}>{cifraClubImporting ? "Aplicando..." : "Usar esta cifra"}</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </View>
        </View>
      </Modal>
      <View style={styles.backRow}><AppBackButton href={backHref} /></View>
      <View style={styles.progress}><View style={[styles.progressBar, { width: step === 1 ? "50%" : "100%" }]} /></View>
      <Text style={styles.stepLabel}>Etapa {step} de 2</Text>
      {formError || error ? <Text style={styles.error}>{formError ?? error}</Text> : null}

      {step === 1 ? (
        <View style={styles.card}>
          <Text style={styles.title}>Dados da música</Text>
          <ArtistPicker selected={artist} onSelect={setArtist} onQueryChange={setArtistQuery} />
          <Text style={styles.label}>Nome da música *</Text>
          <TextInput accessibilityLabel="Nome da música" style={styles.input} value={title} onChangeText={setTitle} placeholder="Ex: Grande é o Senhor" placeholderTextColor={colors.muted} testID="song-title-input" />
          <TouchableOpacity
            style={[styles.importButton, cifraClubLoading && styles.disabled]}
            onPress={() => void searchCifraClub()}
            accessibilityRole="button"
            disabled={cifraClubLoading}
            testID="song-cifra-club-search-button"
          >
            <Text style={styles.importButtonText}>{cifraClubLoading ? "Buscando..." : "Buscar no Cifra Club"}</Text>
          </TouchableOpacity>
          <Text style={styles.label}>Compositor</Text>
          <TextInput accessibilityLabel="Compositor" style={styles.input} value={composer} onChangeText={setComposer} placeholder="Opcional" placeholderTextColor={colors.muted} testID="song-composer-input" />
          <Text style={styles.label}>Tom *</Text>
          <View style={styles.keyGrid}>
            {MUSICAL_KEYS.map((key) => (
              <TouchableOpacity key={key} style={[styles.key, originalKey === key && styles.keyActive]} onPress={() => setOriginalKey(key)} testID={`song-key-${key}`}>
                <Text style={[styles.keyText, originalKey === key && styles.keyTextActive]}>{key}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={styles.label}>BPM</Text>
          <TextInput accessibilityLabel="BPM" style={styles.input} value={bpm} onChangeText={setBpm} placeholder="Opcional (30 a 300)" placeholderTextColor={colors.muted} keyboardType="number-pad" testID="song-bpm-input" />
          <SongTagPicker
            selected={tags}
            extraOptions={knownTags}
            onChange={setTags}
            allowCustom
            hint="Opcional. As sugestões não são obrigatórias; a igreja guarda só os temas que usar."
          />
          <Text style={styles.sectionTitle}>Links externos</Text>
          <Text style={styles.helperText}>Adicione links opcionais de cifra, letra, áudio e um vídeo do YouTube.</Text>
          <Text style={styles.label}>Cifra</Text>
          <TextInput accessibilityLabel="Cifra" style={styles.input} value={cifraUrl} onChangeText={setCifraUrl} placeholder="https://..." placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} keyboardType="url" testID="song-cifra-url-input" />
          <Text style={styles.label}>Letra</Text>
          <TextInput accessibilityLabel="Letra" style={styles.input} value={letraUrl} onChangeText={setLetraUrl} placeholder="https://..." placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} keyboardType="url" testID="song-letra-url-input" />
          <Text style={styles.label}>Áudio</Text>
          <TextInput accessibilityLabel="Áudio" style={styles.input} value={audioUrl} onChangeText={setAudioUrl} placeholder="https://..." placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} keyboardType="url" testID="song-audio-url-input" />
          <Text style={styles.label}>Vídeo do YouTube</Text>
          <TextInput
            accessibilityLabel="Vídeo do YouTube"
            style={styles.input}
            invalid={videoUrlInvalid}
            value={videoUrl}
            onChangeText={setVideoUrl}
            placeholder="https://www.youtube.com/watch?v=..."
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            testID="song-video-url-input"
          />
          {videoUrlInvalid ? <Text style={styles.fieldError}>Informe um link válido de vídeo do YouTube.</Text> : null}
          <View style={styles.commentsEditor}><RichCommentEditor value={comments} onChange={setComments} label="Comentários" placeholder="Observações sobre a música, execução ou repertório..." testID="song-comments-input" /></View>
          <TouchableOpacity style={styles.primaryButton} onPress={next} testID="song-next-button"><Text style={styles.primaryText}>Continuar para a cifra</Text></TouchableOpacity>
        </View>
      ) : (
        <View style={[styles.card, isMobile && styles.editorCardMobile]}>
          <View style={styles.summary}>
            <View style={{ flex: 1 }}><Text style={styles.title}>{title}</Text><Text style={styles.meta}>{artist?.name} · Tom {originalKey}{bpm ? ` · ${bpm} BPM` : ""}</Text></View>
            <TouchableOpacity onPress={() => setStep(1)} testID="song-edit-metadata-button"><Text style={styles.editLink}>Editar dados</Text></TouchableOpacity>
          </View>
          <Text style={styles.label}>Cifra *</Text>
          <Text style={styles.helperText}>Cole a cifra com os acordes acima da letra ou entre colchetes, como [G]. A verificação corrige caracteres invisíveis sem remover o alinhamento.</Text>
          <VisualChordEditor value={content} onChange={changeContent} originalKey={originalKey} disabled={isSaving} />
          <View style={styles.chordActions}>
            <TouchableOpacity
              style={[styles.secondaryButton, (!content || isSaving) && styles.disabled]}
              accessibilityRole="button"
              onPress={verifyChords}
              disabled={!content || isSaving}
              testID="song-verify-chords-button"
            >
              <Text style={styles.secondaryButtonText}>Verificar cifra novamente</Text>
            </TouchableOpacity>
            {chordReview.chordCount > 0 ? (
              <TouchableOpacity style={[styles.primarySmallButton, isSaving && styles.disabled]} accessibilityRole="button" onPress={applyAutomaticChords} disabled={isSaving} testID="song-auto-chords-button">
                <Text style={styles.primaryText}>Aplicar cifragem automática</Text>
              </TouchableOpacity>
            ) : null}
            {previousContent !== null ? (
              <TouchableOpacity style={styles.secondaryButton} accessibilityRole="button" disabled={isSaving} onPress={() => changeContent(previousContent)} testID="song-undo-chords-button">
                <Text style={styles.secondaryButtonText}>Desfazer correção</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {chordNotice ? <Text style={styles.helperText} accessibilityLiveRegion="polite" testID="song-chord-notice">{chordNotice}</Text> : null}
          <TouchableOpacity style={[styles.primaryButton, isSaving && styles.disabled]} onPress={() => void save()} disabled={isSaving} testID="song-save-button">
            <Text style={styles.primaryText}>{isSaving ? "Salvando..." : "Salvar música"}</Text>
          </TouchableOpacity>
        </View>
      )}
    </ScrollView>
  );
}

function normalizeCatalogName(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().replace(/\s+/g, " ").toLocaleLowerCase("pt-BR");
}

function isValidExternalLink(value: string): boolean {
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

const useStyles = createThemedStyles(() => ({
  container: { width: "100%", maxWidth: screen.formMaxWidth, alignSelf: "center", padding: spacing.xl, paddingBottom: screen.contentBottomPadding },
  editorContainer: { width: "100%", maxWidth: "100%" },
  editorContainerMobile: { paddingHorizontal: spacing.md },
  editorCardMobile: { padding: spacing.md },
  chordActions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginVertical: spacing.md },
  backRow: { marginBottom: spacing.md },
  progress: { height: 4, borderRadius: radii.sm, backgroundColor: colors.line, overflow: "hidden", marginBottom: spacing.sm },
  progressBar: { height: "100%", backgroundColor: colors.accent },
  stepLabel: { color: colors.muted, fontSize: fontSizes.s12, fontWeight: fontWeights.extrabold, letterSpacing: 0.8, textTransform: "uppercase", marginBottom: spacing.lg },
  card: { ...uiPatterns.section },
  title: { ...uiPatterns.pageTitle, marginBottom: spacing.md },
  label: { ...uiPatterns.fieldLabel, marginTop: spacing.md },
  commentsEditor: { marginTop: spacing.md },
  input: { minHeight: controlSizes.default, borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surface, color: colors.ink, paddingHorizontal: spacing.md, fontSize: fontSizes.s15 },
  inputInvalid: { borderColor: colors.danger },
  fieldError: { color: colors.danger, fontSize: fontSizes.s12, fontWeight: fontWeights.bold, marginTop: spacing.xs },
  keyGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  key: { minWidth: 45, height: controlSizes.medium, borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surfaceMuted, alignItems: "center", justifyContent: "center" },
  keyActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  keyText: { color: colors.text, fontSize: fontSizes.s13, fontWeight: fontWeights.extrabold },
  keyTextActive: { color: colors.surface },
  importButton: { minHeight: controlSizes.default, marginTop: spacing.sm, borderRadius: radii.md, backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.line, alignItems: "center", justifyContent: "center", paddingHorizontal: spacing.lg },
  importButtonText: { color: colors.primary, fontSize: fontSizes.s13, fontWeight: fontWeights.black },
  sectionTitle: { ...uiPatterns.sectionTitle, marginTop: spacing.xl, paddingTop: spacing.lg, borderTopWidth: 1, borderTopColor: colors.line, marginBottom: spacing.xs },
  helperText: { color: colors.muted, fontSize: fontSizes.s13, lineHeight: lineHeights.h19 },
  primaryButton: { ...uiPatterns.action, ...uiPatterns.primaryAction, marginTop: spacing.xl },
  primaryText: { ...uiPatterns.actionText, color: colors.surface },
  disabled: { opacity: 0.65 },
  error: { color: colors.danger, fontSize: fontSizes.s13, fontWeight: fontWeights.extrabold, backgroundColor: colors.dangerSoft, padding: spacing.md, borderRadius: radii.md, marginBottom: spacing.md },
  summary: { flexDirection: "row", alignItems: "flex-start", gap: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.line, paddingBottom: spacing.md },
  meta: { color: colors.muted, fontSize: fontSizes.s13, fontWeight: fontWeights.semibold, marginTop: -spacing.md },
  editLink: { color: colors.primary, fontSize: fontSizes.s13, fontWeight: fontWeights.extrabold },
  editor: { minHeight: 496, borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surface, color: colors.ink, padding: spacing.md, fontSize: fontSizes.s14, lineHeight: lineHeights.h21, fontFamily: fontFamilies.monospace },
  modalBackdrop: { flex: 1, backgroundColor: overlays.modal, alignItems: "center", justifyContent: "center", padding: spacing.lg },
  modalCard: { width: "100%", maxWidth: 680, maxHeight: "90%", backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, borderRadius: radii.lg, padding: spacing.lg, ...shadow },
  modalHeader: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: spacing.md, marginBottom: spacing.lg },
  modalTitle: { color: colors.ink, fontSize: fontSizes.s20, fontWeight: fontWeights.black, marginBottom: spacing.xs },
  modalSubtitle: { color: colors.muted, fontSize: fontSizes.s13, fontWeight: fontWeights.bold },
  modalClose: { width: 38, height: 38, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted, alignItems: "center", justifyContent: "center" },
  modalCloseText: { color: colors.text, fontSize: fontSizes.s24, fontWeight: fontWeights.bold, lineHeight: lineHeights.h28 },
  modalLoader: { marginVertical: spacing.lg },
  modalList: { maxHeight: 420 },
  modalListContent: { gap: spacing.sm },
  resultCard: { borderBottomWidth: 1, borderBottomColor: colors.line, backgroundColor: colors.surface, paddingVertical: spacing.md },
  resultTitle: { color: colors.ink, fontSize: fontSizes.s16, fontWeight: fontWeights.black, marginBottom: spacing.xs },
  resultMeta: { color: colors.primary, fontSize: fontSizes.s13, fontWeight: fontWeights.extrabold, marginBottom: spacing.xs },
  resultUrl: { color: colors.muted, fontSize: fontSizes.s12, fontWeight: fontWeights.semibold },
  previewLabel: { color: colors.text, fontSize: fontSizes.s13, fontWeight: fontWeights.black, marginTop: spacing.lg, marginBottom: spacing.sm },
  previewScroll: { maxHeight: 220 },
  previewText: { borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surfaceMuted, color: colors.ink, padding: spacing.md, fontSize: fontSizes.s13, lineHeight: lineHeights.h19, fontFamily: fontFamilies.monospace },
  modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: spacing.sm, marginTop: spacing.lg, flexWrap: "wrap" },
  secondaryButton: { ...uiPatterns.action, ...uiPatterns.secondaryAction },
  secondaryButtonText: { ...uiPatterns.actionText, color: colors.text },
  primarySmallButton: { ...uiPatterns.action, ...uiPatterns.primaryAction },
}));
