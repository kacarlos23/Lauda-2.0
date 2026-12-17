/**
 * Native mobile builds (Android/iOS) run offline synchronization automatically
 * and silently in the background without manual preparation or sync controls.
 */
export function isSilentOfflinePlatform(): boolean {
  try {
    const { Platform } = require("react-native") as typeof import("react-native");
    return Platform?.OS === "android" || Platform?.OS === "ios";
  } catch {
    return false;
  }
}
