import React, { useEffect, useState } from "react";
import { Platform, Text, TouchableOpacity, View } from "react-native";
import { Bell } from "lucide-react-native";
import { useRouter } from "expo-router";
import { useSafeInsets } from "../hooks/useSafeInsets";
import { useNotificationStore } from "../store/notificationStore";
import { colors, fontSizes, fontWeights, iconSizes, radii, shadow, spacing } from "../theme";
import { resolveNotificationDestination } from "../navigation/notificationDestination";
import { requestFormNavigation } from "../navigation/formExitGuard";
import { createThemedStyles } from "../hooks/useThemedStyles";

export function NotificationToast() {
  const styles = useStyles();
  const router = useRouter();
  const insets = useSafeInsets();
  const notification = useNotificationStore((state) => state.latestRealtime);
  const clear = useNotificationStore((state) => state.clearLatestRealtime);
  const [visibleId, setVisibleId] = useState<string | null>(null);

  useEffect(() => {
    if (!notification) return;
    setVisibleId(notification.id);
    const timer = setTimeout(() => {
      setVisibleId(null);
      clear();
    }, 5_000);
    return () => clearTimeout(timer);
  }, [clear, notification]);

  if (!notification || visibleId !== notification.id) return null;
  return (
    <View style={[styles.host, Platform.OS !== "web" && { top: spacing.lg + insets.top }]} pointerEvents="box-none">
      <TouchableOpacity
        style={styles.toast}
        onPress={() => {
          setVisibleId(null);
          clear();
          const destination = resolveNotificationDestination(notification);
          if (destination) {
            requestFormNavigation(() => router.push(destination));
          }
        }}
        accessibilityRole="button"
        accessibilityLabel={`Abrir notificação: ${notification.title}`}
      >
        <Bell color={colors.inverse} size={iconSizes.s20} />
        <View style={styles.copy}>
          <Text style={styles.title}>{notification.title}</Text>
          <Text style={styles.body} numberOfLines={2}>{notification.body}</Text>
        </View>
      </TouchableOpacity>
    </View>
  );
}

const useStyles = createThemedStyles(() => ({
  host: { position: "absolute", zIndex: 1000, top: spacing.lg, right: spacing.lg, left: spacing.lg, alignItems: "flex-end" },
  toast: { width: "100%", maxWidth: 420, flexDirection: "row", alignItems: "center", gap: spacing.md, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceDark, ...shadow },
  copy: { flex: 1 },
  title: { color: colors.inverse, fontSize: fontSizes.s14, fontWeight: fontWeights.bold },
  body: { color: colors.inverseMeta, fontSize: fontSizes.s12, marginTop: 2 },
}));
