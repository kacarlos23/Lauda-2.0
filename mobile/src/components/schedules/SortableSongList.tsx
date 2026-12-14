import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, PanResponder, Platform, View } from "react-native";
import { Equal } from "lucide-react-native";
import { colors, iconSizes, motion, radii, spacing } from "../../theme";
import { createThemedStyles } from "../../hooks/useThemedStyles";

const LIST_GAP = spacing.md;

export function moveListItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items;
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function DragHandle({ label, disabled, active, variant, onStart, onMove, onEnd }: {
  label: string; disabled: boolean; active: boolean; variant: "inline" | "outside";
  onStart: () => void; onMove: (y: number, dx: number, dy: number) => void; onEnd: (commit: boolean) => void;
}) {
  const styles = useStyles();
  const latest = useRef({ disabled, onStart, onMove, onEnd });
  latest.current = { disabled, onStart, onMove, onEnd };
  const responder = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => !latest.current.disabled,
    onMoveShouldSetPanResponder: () => !latest.current.disabled,
    onPanResponderGrant: () => latest.current.onStart(),
    onPanResponderMove: (_, gesture) => latest.current.onMove(gesture.moveY, gesture.dx, gesture.dy),
    onPanResponderRelease: () => latest.current.onEnd(true),
    onPanResponderTerminate: () => latest.current.onEnd(false),
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
  })).current;
  return <View {...responder.panHandlers} accessible accessibilityLabel={`Arrastar ${label}`} accessibilityHint="Arraste até a posição desejada. Use as setas para ordenar sem arrastar."
    testID={`drag-${label}`} style={[variant === "inline" ? styles.handleInline : styles.handleOutside, Platform.OS === "web" ? { cursor: disabled ? "default" : active ? "grabbing" : "grab", touchAction: "none", userSelect: "none" } as any : null]}>
    <Equal size={iconSizes.s16} color={colors.muted} />
  </View>;
}

export function SortableSongList<T>({ items, itemKey, itemLabel, onMove, disabled = false, renderItem, canDragItem, handlePlacement = "outside" }: {
  items: T[]; itemKey: (item: T) => string; itemLabel: (item: T) => string;
  onMove: (from: number, to: number) => void; disabled?: boolean; renderItem: (item: T, index: number, dragHandle?: React.ReactNode) => React.ReactNode;
  canDragItem?: (item: T) => boolean;
  handlePlacement?: "outside" | "inline";
}) {
  const styles = useStyles();
  const refs = useRef(new Map<string, View>());
  const translations = useRef(new Map<string, Animated.ValueXY>());
  const reducedMotion = useRef(false);
  const drag = useRef<{ from: number; to: number; dx: number; dy: number; rows: { index: number; key: string; y: number; height: number }[] } | null>(null);
  const pending = useRef<{ keys: string[]; offsets: Map<string, { x: number; y: number }> } | null>(null);
  const [feedback, setFeedback] = useState<{ from: number; to: number } | null>(null);
  const [elevatedKey, setElevatedKey] = useState<string | null>(null);
  const keys = items.map(itemKey);
  const keyOrder = JSON.stringify(keys);
  function translation(key: string) {
    let value = translations.current.get(key);
    if (!value) { value = new Animated.ValueXY({ x: 0, y: 0 }); translations.current.set(key, value); }
    return value;
  }
  function settle(value: Animated.ValueXY, complete?: () => void) {
    Animated.timing(value, {
      toValue: { x: 0, y: 0 }, duration: reducedMotion.current ? 0 : motion.sheetCloseMs,
      easing: Easing.out(Easing.cubic), useNativeDriver: Platform.OS !== "web",
    }).start(({ finished }) => { if (finished) complete?.(); });
  }
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo?.isReduceMotionEnabled?.().then((enabled) => { if (mounted) reducedMotion.current = enabled; });
    const listener = AccessibilityInfo?.addEventListener?.("reduceMotionChanged", (enabled) => { reducedMotion.current = enabled; });
    return () => { mounted = false; listener?.remove(); translations.current.forEach((value) => value.stopAnimation()); };
  }, []);
  // Invert the new layout before paint, then slide every displaced row to its destination.
  // Measured heights keep cards with different moments/descriptions aligned throughout the move.
  useLayoutEffect(() => {
    const next = pending.current;
    if (!next || JSON.stringify(next.keys) !== keyOrder) return;
    pending.current = null;
    next.offsets.forEach((offset, key) => {
      const value = translation(key);
      value.setValue(offset);
      settle(value, key === elevatedKey ? () => setElevatedKey(null) : undefined);
    });
  }, [keyOrder, elevatedKey]);
  function start(from: number) {
    pending.current = null;
    translations.current.forEach((value) => { value.stopAnimation(); value.setValue({ x: 0, y: 0 }); });
    const current = { from, to: from, dx: 0, dy: 0, rows: [] as { index: number; key: string; y: number; height: number }[] };
    drag.current = current;
    setElevatedKey(keys[from]); setFeedback({ from, to: from });
    items.forEach((item, index) => refs.current.get(itemKey(item))?.measureInWindow((_, y, __, height) => {
      if (drag.current === current) current.rows.push({ index, key: itemKey(item), y, height });
    }));
  }
  function move(y: number, dx: number, dy: number) {
    const current = drag.current;
    if (!current) return;
    current.dx = dx; current.dy = dy;
    translation(keys[current.from]).setValue({ x: dx, y: dy });
    if (!current.rows.length) return;
    const closest = current.rows.reduce((a, b) => Math.abs(a.y + a.height / 2 - y) <= Math.abs(b.y + b.height / 2 - y) ? a : b);
    if (current.to !== closest.index) {
      current.to = closest.index;
      setFeedback({ from: current.from, to: current.to });
    }
  }
  function end(commit: boolean) {
    const current = drag.current;
    drag.current = null; setFeedback(null);
    if (!current) return;
    if (commit && !disabled && current.from !== current.to && current.rows.length === items.length) {
      const rows = [...current.rows].sort((a, b) => a.index - b.index);
      const reordered = moveListItem(rows, current.from, current.to);
      let y = rows[0].y;
      const offsets = new Map<string, { x: number; y: number }>();
      reordered.forEach((row) => {
        const active = row.index === current.from;
        offsets.set(row.key, { x: active ? current.dx : 0, y: row.y - y + (active ? current.dy : 0) });
        y += row.height + LIST_GAP;
      });
      pending.current = { keys: reordered.map((row) => row.key), offsets };
      onMove(current.from, current.to);
    } else {
      settle(translation(keys[current.from]), () => setElevatedKey(null));
    }
  }
  return <View style={styles.list}>{items.map((item, index) => {
    const key = itemKey(item);
    const canDrag = !disabled && items.length > 1 && (canDragItem?.(item) ?? true);
    const handle = canDrag ? (
      <DragHandle
        label={itemLabel(item)}
        disabled={disabled}
        active={feedback?.from === index}
        variant={handlePlacement}
        onStart={() => start(index)}
        onMove={move}
        onEnd={end}
      />
    ) : null;
    return <View key={key} testID={`sortable-${key}`}
      ref={(node) => { if (node) refs.current.set(key, node); else refs.current.delete(key); }} collapsable={false}
      style={elevatedKey === key ? styles.elevated : undefined}>
      <Animated.View testID={`sortable-motion-${key}`} style={[
        handlePlacement === "inline" ? styles.rowInline : styles.rowOutside,
        { transform: translation(key).getTranslateTransform() },
        feedback?.from === index && styles.dragging,
        feedback?.to === index && feedback.from !== index && styles.target,
      ]}>
        {handlePlacement === "inline" ? renderItem(item, index, handle) : <>{handle}<View style={styles.itemContent}>{renderItem(item, index, null)}</View></>}
      </Animated.View>
    </View>;
  })}</View>;
}

const useStyles = createThemedStyles(() => ({
  list: { gap: LIST_GAP, width: "100%" },
  rowInline: { width: "100%" },
  rowOutside: { flexDirection: "row", alignItems: "stretch", gap: spacing.xs, width: "100%" },
  itemContent: { flex: 1, minWidth: 0 },
  handleInline: { width: 30, alignSelf: "stretch", alignItems: "center", justifyContent: "center", borderRightWidth: 1, borderRightColor: colors.line, backgroundColor: colors.surfaceMuted },
  handleOutside: { width: 30, minHeight: 36, alignSelf: "stretch", alignItems: "center", justifyContent: "center", borderRadius: radii.sm },
  elevated: { zIndex: 10, elevation: 10 }, dragging: { opacity: 0.96 }, target: { backgroundColor: colors.primarySoft, borderRadius: radii.md },
}));
