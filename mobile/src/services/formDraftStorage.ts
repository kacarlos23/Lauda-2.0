import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";

const DRAFT_PREFIX = "lauda-form-";

// Drafts may contain long chord sheets, which exceed SecureStore's value limit.
const file = (key: string) => `${FileSystem.cacheDirectory}form-${encodeURIComponent(key)}.json`;
export async function readFormDraft(key: string): Promise<string | null> {
  if (Platform.OS === "web") return window.localStorage.getItem(key);
  const path = file(key);
  return (await FileSystem.getInfoAsync(path)).exists ? FileSystem.readAsStringAsync(path) : null;
}
export async function writeFormDraft(key: string, value: string): Promise<void> {
  if (Platform.OS === "web") { window.localStorage.setItem(key, value); return; }
  await FileSystem.writeAsStringAsync(file(key), value);
}
export async function removeFormDraft(key: string): Promise<void> {
  if (Platform.OS === "web") { window.localStorage.removeItem(key); return; }
  await FileSystem.deleteAsync(file(key), { idempotent: true });
}

export async function clearAllFormDrafts(): Promise<void> {
  if (Platform.OS === "web") {
    try {
      const storage = typeof window !== "undefined" ? window.localStorage : null;
      if (!storage) return;
      const keysToDelete: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(DRAFT_PREFIX)) {
          keysToDelete.push(key);
        }
      }
      for (const key of keysToDelete) {
        storage.removeItem(key);
      }
    } catch {
      // Ignore storage access errors during logout cleanup.
    }
    return;
  }

  try {
    const dir = FileSystem.cacheDirectory;
    if (!dir) return;
    const files = await FileSystem.readDirectoryAsync(dir);
    await Promise.all(
      files
        .filter((entry) => entry.startsWith("form-") && entry.endsWith(".json"))
        .map((entry) => FileSystem.deleteAsync(`${dir}${entry}`, { idempotent: true })),
    );
  } catch {
    // Ignore native draft directory errors during logout cleanup.
  }
}
