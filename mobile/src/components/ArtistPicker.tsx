import { uiPatterns } from "./ui/patterns";
import { InputControl as TextInput } from "./ui/InputControl";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Image, Text, TouchableOpacity, View } from "react-native";
import React from "react";
import { Plus, UserRound } from "lucide-react-native";
import { Artist } from "../types";
import { musicService } from "../services/musicService";
import { foldCatalogSearch, normalizeCatalogText } from "../../../src/utils/catalogNormalization";
import {
  colors,
  controlSizes,
  fontSizes,
  fontWeights,
  iconSizes,
  radii,
  radiusValues,
  spacing,
} from "../theme";
import { createThemedStyles } from "../hooks/useThemedStyles";

type Props = {
  selected: Artist | null;
  onSelect: (artist: Artist | null) => void;
  onQueryChange?: (query: string) => void;
  canCreate?: boolean;
  label?: string;
  placeholder?: string;
  testID?: string;
};

const normalize = (value: string) => normalizeCatalogText(value);
const fold = (value: string) => foldCatalogSearch(value);

export function ArtistPicker({
  selected,
  onSelect,
  onQueryChange,
  canCreate = true,
  label = "Artista *",
  placeholder = "Digite para buscar ou criar",
  testID = "artist-search-input",
}: Props) {
  const styles = useStyles();
  const [query, setQuery] = useState(selected?.name ?? "");
  const [artists, setArtists] = useState<Artist[]>([]);
  const [searchedQuery, setSearchedQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);

  useEffect(() => {
    if (!selected || normalize(query) === normalize(selected.name)) return;
    setQuery(selected.name);
    onQueryChange?.(selected.name);
  }, [onQueryChange, query, selected]);

  useEffect(() => {
    if (selected && normalize(query) === normalize(selected.name)) return;
    const trimmed = query.trim();
    if (!trimmed) {
      requestIdRef.current += 1;
      setArtists([]);
      setSearchedQuery("");
      setLoading(false);
      return;
    }
    const requestId = ++requestIdRef.current;
    let active = true;
    const timer = setTimeout(async () => {
      if (!active || requestId !== requestIdRef.current) return;
      setLoading(true);
      setError(null);
      try {
        const result = (await musicService.listArtists(trimmed, 1, 10)).items;
        if (!active || requestId !== requestIdRef.current) return;
        setArtists(result);
        setSearchedQuery(trimmed);
      } catch (reason) {
        if (!active || requestId !== requestIdRef.current) return;
        setError(reason instanceof Error ? reason.message : "Não foi possível buscar artistas.");
      } finally {
        if (active && requestId === requestIdRef.current) setLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, selected]);

  const trimmedQuery = query.trim();
  const exactMatch = useMemo(() => {
    const foldedQuery = fold(query);
    return artists.find((artist) =>
      normalize(artist.name) === normalize(query) || (foldedQuery.length > 0 && fold(artist.name) === foldedQuery)
    );
  }, [artists, query]);
  const searchReadyForQuery = !loading && searchedQuery === trimmedQuery;
  const showOptions = trimmedQuery.length >= 2 && (!selected || normalize(selected.name) !== normalize(query));

  const choose = (artist: Artist) => {
    requestIdRef.current += 1;
    setQuery(artist.name);
    onQueryChange?.(artist.name);
    onSelect(artist);
    setArtists([]);
    setSearchedQuery(artist.name.trim());
    setLoading(false);
  };

  const create = async () => {
    const name = query.trim().replace(/\s+/g, " ");
    if (name.length < 2) return;
    setCreating(true);
    setError(null);
    try { choose(await musicService.createArtist({ name })); }
    catch (reason) {
      try {
        const matches = (await musicService.listArtists(name, 1, 10)).items;
        const foldedName = fold(name);
        const existing = matches.find((artist) =>
          normalize(artist.name) === normalize(name) || (foldedName.length > 0 && fold(artist.name) === foldedName)
        );
        if (existing) { choose(existing); return; }
      } catch { /* Preserve the original API error. */ }
      setError(reason instanceof Error ? reason.message : "Não foi possível criar o artista.");
    } finally { setCreating(false); }
  };

  return (
    <View>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.inputRow}>
        <TextInput
          accessibilityLabel={label}
          style={styles.input}
          value={query}
          onChangeText={(value) => { setQuery(value); onQueryChange?.(value); onSelect(null); setError(null); }}
          placeholder={placeholder}
          placeholderTextColor={colors.muted}
          autoCapitalize="words"
          testID={testID}
        />
        {loading ? <ActivityIndicator color={colors.primary} /> : null}
      </View>
      {showOptions ? (
        <View style={styles.options}>
          {canCreate && searchReadyForQuery && !exactMatch ? (
            <TouchableOpacity style={styles.option} onPress={() => void create()} disabled={creating} testID="artist-create-option">
              <View style={styles.avatar}><Plus color={colors.primary} size={iconSizes.s18} /></View>
              <Text style={styles.createText}>{creating ? "Criando..." : `Criar \u201c${query.trim().replace(/\s+/g, " ")}\u201d`}</Text>
            </TouchableOpacity>
          ) : null}
          {artists.map((artist) => (
            <TouchableOpacity key={artist.id} style={styles.option} onPress={() => choose(artist)} testID={`artist-option-${artist.id}`}>
              {artist.imageUrl ? <Image source={{ uri: artist.imageUrl }} style={styles.image} /> : <View style={styles.avatar}><UserRound color={colors.muted} size={iconSizes.s18} /></View>}
              <Text style={styles.optionText}>{artist.name}</Text>
            </TouchableOpacity>
          ))}
          {searchReadyForQuery && artists.length === 0 && (!canCreate || exactMatch) ? <Text style={styles.empty}>Nenhum artista encontrado.</Text> : null}
        </View>
      ) : null}
      {selected ? <Text style={styles.selected}>Selecionado: {selected.name}</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  label: { ...uiPatterns.fieldLabel },
  inputRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  input: { flex: 1, minHeight: controlSizes.large, borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surfaceMuted, color: colors.ink, paddingHorizontal: spacing.md, fontSize: fontSizes.s15 },
  options: { borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surface, marginTop: spacing.xs, overflow: "hidden" },
  option: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: spacing.md, paddingHorizontal: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.line },
  avatar: { width: 32, height: 32, borderRadius: radiusValues.r16, backgroundColor: colors.primarySoft, alignItems: "center", justifyContent: "center" },
  image: { width: 32, height: 32, borderRadius: radiusValues.r16, backgroundColor: colors.surfaceMuted },
  optionText: { color: colors.ink, fontSize: fontSizes.s14, fontWeight: fontWeights.bold, flex: 1 },
  createText: { color: colors.primary, fontSize: fontSizes.s14, fontWeight: fontWeights.extrabold, flex: 1 },
  empty: { color: colors.muted, padding: spacing.md, fontSize: fontSizes.s13 },
  selected: { color: colors.primary, fontSize: fontSizes.s12, fontWeight: fontWeights.bold, marginTop: spacing.xs },
  error: { color: colors.danger, fontSize: fontSizes.s12, fontWeight: fontWeights.bold, marginTop: spacing.xs },
}));
