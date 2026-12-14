import React, { useId, useState } from "react";
import { GestureResponderEvent, Image, Text, TouchableOpacity, View } from "react-native";
import { ChevronDown, ChevronUp, Music2, Trash2 } from "lucide-react-native";
import { ScheduleSong, Song } from "../../types";
import { colors, fontSizes, fontWeights, iconSizes, lineHeights, radii, shadow, spacing } from "../../theme";
import { SongMomentChevron, SongMomentDrawer } from "./SongMomentDrawer";
import { createThemedStyles } from "../../hooks/useThemedStyles";

type DisplaySong = Pick<Song, "id" | "title" | "originalKey" | "bpm" | "artist"> | ScheduleSong["song"];

type Props = {
  song: DisplaySong;
  position: number;
  onPress?: (event: GestureResponderEvent) => void;
  onRemove?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  disableMoveUp?: boolean;
  disableMoveDown?: boolean;
  footer?: React.ReactNode;
  momentLabel?: string;
  momentDrawer?: boolean;
  compact?: boolean;
  dragHandle?: React.ReactNode;
  inlineActions?: boolean;
};

export function ScheduleSongCard({ song, position, onPress, onRemove, onMoveUp, onMoveDown, disableMoveUp, disableMoveDown, footer, momentLabel, momentDrawer = false, compact = false, dragHandle, inlineActions = false }: Props) {
  const styles = useStyles();
  const [momentOpen, setMomentOpen] = useState(false);
  const drawerId = useId();
  const hasDrawer = momentDrawer && Boolean(footer);
  const content = (
    <>
      <View style={styles.media}>
        <View style={[styles.position, compact && styles.compactPosition]}>
          <Text style={[styles.positionText, compact && styles.compactPositionText]}>{String(position).padStart(2, "0")}</Text>
        </View>
        {song.artist?.imageUrl ? (
          <Image source={{ uri: song.artist.imageUrl }} style={[styles.image, compact && styles.compactImage]} accessibilityLabel={`Imagem de ${song.artist.name}`} />
        ) : (
          <View style={[styles.placeholder, compact && styles.compactImage]}>
            <Music2 color={colors.primary} size={compact ? iconSizes.s24 : iconSizes.s20} />
          </View>
        )}
      </View>
      <View style={styles.copy}>
        <Text style={[styles.title, compact && styles.compactTitle]} numberOfLines={2}>{song.title}</Text>
        <Text style={[styles.artist, compact && styles.compactArtist]} numberOfLines={1}>{song.artist?.name ?? "Artista não informado"}</Text>
        <View style={[styles.metadata, compact && styles.compactMetadata]}>
          {song.originalKey ? <Text style={styles.metaChip}>Tom {song.originalKey}</Text> : null}
          {hasDrawer ? <TouchableOpacity style={[styles.momentTrigger, momentOpen && styles.momentTriggerOpen]}
            accessibilityRole="button" accessibilityLabel={`Momento de ${song.title}: ${momentLabel ?? "Louvor"}`}
            accessibilityState={{ expanded: momentOpen }} aria-controls={drawerId}
            onPress={(event) => { event.stopPropagation(); setMomentOpen((open) => !open); }}>
            <Text style={styles.momentTriggerText}>{momentLabel ?? "Louvor"}</Text>
            <SongMomentChevron open={momentOpen}><ChevronDown size={iconSizes.s14} color={colors.momentText} /></SongMomentChevron>
          </TouchableOpacity> : momentLabel ? <Text style={styles.metaChip}>{momentLabel}</Text> : null}
          {song.bpm ? <Text style={styles.metaChip}>{song.bpm} BPM</Text> : null}
        </View>
      </View>
    </>
  );

  const card = (
    <View testID={compact ? "schedule-song-compact" : undefined} style={[styles.card, !compact && styles.raisedCard, compact && styles.compactCard]}>
      {dragHandle}
      {onPress ? (
        <TouchableOpacity style={[styles.main, compact && styles.compactMain]} onPress={onPress} accessibilityRole="link" accessibilityLabel={`Abrir cifra de ${song.title}`}>
          {content}
        </TouchableOpacity>
      ) : <View style={[styles.main, compact && styles.compactMain]}>{content}</View>}
      {onRemove || onMoveUp || onMoveDown ? (
        <View style={[styles.actions, inlineActions && styles.actionsInline]}>
          {onMoveUp ? <TouchableOpacity accessibilityRole="button" style={[styles.iconButton, inlineActions && styles.iconButtonInline]} onPress={onMoveUp} disabled={disableMoveUp} accessibilityLabel={`Mover ${song.title} para cima`}><ChevronUp color={disableMoveUp ? colors.line : colors.primary} size={inlineActions ? iconSizes.s18 : iconSizes.s16} /></TouchableOpacity> : null}
          {onMoveDown ? <TouchableOpacity accessibilityRole="button" style={[styles.iconButton, inlineActions && styles.iconButtonInline]} onPress={onMoveDown} disabled={disableMoveDown} accessibilityLabel={`Mover ${song.title} para baixo`}><ChevronDown color={disableMoveDown ? colors.line : colors.primary} size={inlineActions ? iconSizes.s18 : iconSizes.s16} /></TouchableOpacity> : null}
          {onRemove ? <TouchableOpacity accessibilityRole="button" style={[styles.iconButton, inlineActions && styles.iconButtonInline]} onPress={onRemove} accessibilityLabel={`Remover ${song.title}`}><Trash2 color={colors.danger} size={inlineActions ? iconSizes.s17 : iconSizes.s15} /></TouchableOpacity> : null}
        </View>
      ) : null}
    </View>
  );
  return footer ? <View style={[styles.withFooter, hasDrawer && styles.withDrawer]}>{card}
    {hasDrawer ? <SongMomentDrawer open={momentOpen} id={drawerId}>{footer}</SongMomentDrawer> : footer}
  </View> : card;
}

const useStyles = createThemedStyles(() => ({
  compactCard: { width: "100%", minWidth: 0, flexGrow: 0, flexShrink: 0, flexBasis: "auto" },
  compactMain: { minHeight: 88, gap: spacing.md, padding: spacing.control },
  compactImage: { width: 60, height: 60 },
  compactPosition: { minWidth: 24, height: 24, borderRadius: 12 },
  compactPositionText: { fontSize: fontSizes.s12 },
  compactTitle: { fontSize: fontSizes.s16 },
  compactArtist: { marginTop: 3, fontSize: fontSizes.s14 },
  compactMetadata: { marginTop: spacing.xs },
  withFooter: { width: "100%", minWidth: 0, gap: spacing.sm },
  withDrawer: { gap: 0 },
  card: { position: "relative", zIndex: 20, width: "100%", minWidth: 0, flexDirection: "row", alignItems: "stretch", borderWidth: 1, borderColor: colors.line, borderRadius: radii.md, backgroundColor: colors.surface, overflow: "hidden" },
  momentTrigger: { flexDirection: "row", alignItems: "center", gap: spacing.xs, borderWidth: 1, borderColor: colors.momentBorder, borderRadius: radii.pill, paddingHorizontal: spacing.sm, paddingVertical: spacing.xxs, backgroundColor: colors.momentSurface },
  momentTriggerOpen: { borderColor: colors.momentText },
  momentTriggerText: { color: colors.momentText, fontSize: fontSizes.s12, lineHeight: lineHeights.h15, fontWeight: fontWeights.semibold },
  raisedCard: { ...shadow },
  main: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingVertical: 6, paddingHorizontal: spacing.sm },
  media: { position: "relative", flexShrink: 0 },
  position: { position: "absolute", top: -4, left: -4, zIndex: 1, minWidth: 20, height: 20, paddingHorizontal: 4, alignItems: "center", justifyContent: "center", borderRadius: 10, backgroundColor: colors.surfaceDark },
  positionText: { color: colors.inverse, fontSize: fontSizes.s11, fontWeight: fontWeights.bold },
  image: { width: 48, height: 48, borderRadius: radii.sm, backgroundColor: colors.background },
  placeholder: { width: 48, height: 48, borderRadius: radii.sm, backgroundColor: colors.primarySoft, alignItems: "center", justifyContent: "center" },
  copy: { flex: 1, minWidth: 0 },
  title: { color: colors.ink, fontSize: fontSizes.s15, lineHeight: lineHeights.h19, fontWeight: fontWeights.bold },
  artist: { marginTop: 1, color: colors.muted, fontSize: fontSizes.s13, lineHeight: lineHeights.h17 },
  metadata: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.xs, marginTop: spacing.xs },
  metaChip: { color: colors.primaryDark, backgroundColor: colors.primarySoft, borderRadius: radii.pill, paddingHorizontal: spacing.sm, paddingVertical: spacing.xxs, fontSize: fontSizes.s12, lineHeight: lineHeights.h15, fontWeight: fontWeights.semibold },
  actions: { justifyContent: "center", alignItems: "center", borderLeftWidth: 1, borderLeftColor: colors.line, paddingVertical: 3, paddingHorizontal: spacing.xs, gap: 2 },
  actionsInline: { flexDirection: "row", alignItems: "center", paddingHorizontal: spacing.xs, gap: 2 },
  iconButton: { width: 28, height: 22, alignItems: "center", justifyContent: "center", borderRadius: radii.sm },
  iconButtonInline: { width: 32, height: 32 },
}));
