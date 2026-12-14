import { Stack } from "expo-router";
import { useThemeMode } from "../../src/hooks/useThemedStyles";
import { colors } from "../../src/theme";

export default function AuthLayout() {
  useThemeMode();
  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
      <Stack.Screen name="login" />
      <Stack.Screen name="register" />
    </Stack>
  );
}
