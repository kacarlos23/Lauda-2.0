import { Appearance, Platform } from "react-native";
import { create } from "zustand";
import { applyNativeThemeTokens, lightColors, lightOverlays } from "../theme";
import { ColorMode, ThemePreference, THEME_STORAGE_KEY, darkColors, darkOverlays, isThemePreference, resolveColorMode, themeVariable } from "../tokens/colorModes";

type NativeThemeStorage = {
  getItem?: (key: string) => string | null;
  setItem?: (key: string, value: string) => void;
  getItemAsync?: (key: string) => Promise<string | null>;
  setItemAsync?: (key: string, value: string) => Promise<void>;
};

let preferenceRevision = 0;

function getNativeStorage(): NativeThemeStorage | null {
  if (Platform.OS === "web") return null;
  try {
    return require("expo-secure-store") as NativeThemeStorage;
  } catch {
    return null;
  }
}

function readNativeSystemDark(): boolean {
  return Appearance?.getColorScheme?.() === "dark";
}

function syncNativeAppearance(preference: ThemePreference): void {
  try {
    Appearance?.setColorScheme?.(preference === "system" ? null : preference);
  } catch {
    /* Ignore platforms or test mocks without Appearance.setColorScheme. */
  }
}

export function applyNativeTheme(preference: ThemePreference, systemDark: boolean): ColorMode {
  const mode = resolveColorMode(preference, systemDark);
  applyNativeThemeTokens(mode);
  return mode;
}

export function applyWebTheme(preference: ThemePreference, systemDark: boolean): ColorMode {
  const mode = resolveColorMode(preference, systemDark);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    for (const [group, values] of Object.entries({ color: mode === "dark" ? { ...lightColors, ...darkColors } : lightColors, overlay: mode === "dark" ? { ...lightOverlays, ...darkOverlays } : lightOverlays })) {
      for (const [key, value] of Object.entries(values)) root.style.setProperty(themeVariable(group, key), value);
    }
    root.dataset.colorMode = mode;
    root.style.colorScheme = mode;
    const themeMeta = document.querySelector?.('meta[name="theme-color"]');
    themeMeta?.setAttribute("content", mode === "dark" ? darkColors.background : lightColors.primaryDark);
  }
  return mode;
}

function getInitialThemeState(): { preference: ThemePreference; mode: ColorMode } {
  if (Platform.OS === "web") return { preference: "system", mode: "light" };
  let saved: string | null = null;
  try {
    saved = getNativeStorage()?.getItem?.(THEME_STORAGE_KEY) ?? null;
  } catch {
    /* Use the system preference when storage is unavailable. */
  }
  const preference: ThemePreference = isThemePreference(saved) ? saved : "system";
  if (preference !== "system") syncNativeAppearance(preference);
  const mode = applyNativeTheme(preference, readNativeSystemDark());
  return { preference, mode };
}

type ThemeState = {
  preference: ThemePreference;
  mode: ColorMode;
  setPreference: (preference: ThemePreference) => void;
  initialize: () => () => void;
};

export const useThemeStore = create<ThemeState>((set) => ({
  ...getInitialThemeState(),
  setPreference: (preference) => {
    if (Platform.OS === "web") {
      if (typeof window === "undefined") return;
      try { window.localStorage.setItem(THEME_STORAGE_KEY, preference); } catch { /* A blocked storage must not disable theme switching. */ }
      const url = new URL(window.location.href);
      if (url.searchParams.has("theme")) {
        url.searchParams.set("theme", preference);
        window.history.replaceState(window.history.state, "", url);
      }
      const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
      const mode = applyWebTheme(preference, Boolean(media?.matches));
      set({ preference, mode });
      return;
    }

    preferenceRevision += 1;
    const storage = getNativeStorage();
    try {
      if (typeof storage?.setItem === "function") {
        storage.setItem(THEME_STORAGE_KEY, preference);
      } else if (typeof storage?.setItemAsync === "function") {
        void storage.setItemAsync(THEME_STORAGE_KEY, preference).catch(() => {});
      }
    } catch {
      /* A blocked storage must not disable theme switching. */
    }

    if (preference === "system") {
      syncNativeAppearance("system");
      const mode = applyNativeTheme("system", readNativeSystemDark());
      set({ preference, mode });
      return;
    }

    const mode = applyNativeTheme(preference, false);
    set({ preference, mode });
    syncNativeAppearance(preference);
  },
  initialize: () => {
    if (Platform.OS === "web") {
      if (typeof window === "undefined") return () => {};
      const media = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
      const requested = new URL(window.location.href).searchParams.get("theme");
      let saved: string | null = null;
      try { saved = window.localStorage.getItem(THEME_STORAGE_KEY); } catch { /* Use the system preference when storage is unavailable. */ }
      const preference = isThemePreference(requested) ? requested : isThemePreference(saved) ? saved : "system";
      const mode = applyWebTheme(preference, Boolean(media?.matches));
      set({ preference, mode });
      if (isThemePreference(requested)) {
        try { window.localStorage.setItem(THEME_STORAGE_KEY, requested); } catch { /* Theme is still applied. */ }
      }
      const onSystemChange = () => {
        const current = useThemeStore.getState().preference;
        if (current === "system") set({ mode: applyWebTheme(current, Boolean(media?.matches)) });
      };
      media?.addEventListener?.("change", onSystemChange);
      return () => media?.removeEventListener?.("change", onSystemChange);
    }

    let active = true;
    const startRevision = preferenceRevision;
    const storage = getNativeStorage();

    const applyLoadedPreference = (raw: string | null) => {
      const preference: ThemePreference = isThemePreference(raw) ? raw : "system";
      if (preference === "system") syncNativeAppearance("system");
      const mode = applyNativeTheme(preference, readNativeSystemDark());
      set({ preference, mode });
      if (preference !== "system") syncNativeAppearance(preference);
    };

    if (typeof storage?.getItem === "function") {
      let saved: string | null = null;
      try {
        saved = storage.getItem(THEME_STORAGE_KEY);
      } catch {
        /* Use the system preference when storage is unavailable. */
      }
      applyLoadedPreference(saved);
    } else {
      applyLoadedPreference(null);
      if (typeof storage?.getItemAsync === "function") {
        void storage.getItemAsync(THEME_STORAGE_KEY).then(
          (saved) => {
            if (active && preferenceRevision === startRevision) {
              applyLoadedPreference(saved);
            }
          },
          () => { /* Keep default system mode if reading storage fails. */ },
        );
      }
    }

    const subscription = Appearance?.addChangeListener?.(({ colorScheme }) => {
      const current = useThemeStore.getState().preference;
      if (current === "system") {
        set({ mode: applyNativeTheme(current, colorScheme === "dark") });
      }
    });

    return () => {
      active = false;
      subscription?.remove?.();
    };
  },
}));

const INLINE_SCRIPT_ESCAPES: Record<string, string> = {
  "<": "\\u003c",
  ">": "\\u003e",
  "&": "\\u0026",
  "\u2028": "\\u2028",
  "\u2029": "\\u2029",
};

function serializeForInlineScript(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (char) => INLINE_SCRIPT_ESCAPES[char]);
}

// Runs in the document head before the first paint, using the same color roles as React.
export function themeBootstrapScript(): string {
  const palettes = {
    light: { color: lightColors, overlay: lightOverlays },
    dark: { color: { ...lightColors, ...darkColors }, overlay: { ...lightOverlays, ...darkOverlays } },
  };
  return `(function(){try{var q=new URL(location.href).searchParams.get('theme'),s=null;try{s=localStorage.getItem('${THEME_STORAGE_KEY}');}catch(e){}var a=['light','dark','system'],p=a.indexOf(q)>=0?q:a.indexOf(s)>=0?s:'system';var m=p==='dark'||p==='system'&&typeof matchMedia==='function'&&matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';var d=${serializeForInlineScript(palettes)}[m];for(var g in d)for(var k in d[g])document.documentElement.style.setProperty('--lauda-'+g+'-'+k,d[g][k]);document.documentElement.dataset.colorMode=m;document.documentElement.style.colorScheme=m;var t=document.querySelector&&document.querySelector('meta[name="theme-color"]');if(t)t.setAttribute('content',m==='dark'?d.color.background:d.color.primaryDark);}catch(e){}})();`;
}
