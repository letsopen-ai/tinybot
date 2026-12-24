import { useEffect, useSyncExternalStore } from "react";

export type Appearance = "system" | "light" | "dark";
export type ResolvedScheme = "light" | "dark";

export const APPEARANCE_STORAGE_KEY = "tinybots.appearance";
export const APPEARANCE_OPTIONS: ReadonlyArray<{ value: Appearance; label: string }> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
export const THEME_COLORS = {
  light: "#05CA47",
  dark: "#151b20",
} as const;

const APPEARANCE_EVENT = "tinybots:appearance-change";

export function parseAppearance(value: string | null | undefined): Appearance {
  return value === "light" || value === "dark" || value === "system" ? value : "system";
}

function browserStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readStoredAppearance(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): Appearance {
  if (!storage) return "system";
  try {
    return parseAppearance(storage.getItem(APPEARANCE_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function writeStoredAppearance(
  preference: Appearance,
  storage: Pick<Storage, "setItem"> | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(APPEARANCE_STORAGE_KEY, preference);
  } catch {
    // Saving is best-effort; the current session still applies the choice.
  }
}

export function resolveScheme(
  preference: Appearance,
  systemPrefersDark: boolean,
): ResolvedScheme {
  if (preference === "light" || preference === "dark") return preference;
  return systemPrefersDark ? "dark" : "light";
}

export function systemPrefersDark(
  win: Pick<Window, "matchMedia"> | undefined = typeof window === "undefined"
    ? undefined
    : window,
): boolean {
  if (!win || typeof win.matchMedia !== "function") return false;
  try {
    return win.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

export function currentAppearance(): Appearance {
  return readStoredAppearance();
}

export function currentScheme(): ResolvedScheme {
  return resolveScheme(currentAppearance(), systemPrefersDark());
}

export function applyAppearance(
  preference: Appearance = currentAppearance(),
  scheme: ResolvedScheme = resolveScheme(preference, systemPrefersDark()),
  doc: Document | undefined = typeof document === "undefined" ? undefined : document,
): void {
  if (!doc) return;
  const root = doc.documentElement;
  root.setAttribute("data-appearance", preference);
  root.setAttribute("data-scheme", scheme);
  root.style.colorScheme = scheme;
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", scheme === "dark" ? THEME_COLORS.dark : THEME_COLORS.light);
  }
}

const listeners = new Set<() => void>();
let unbindGlobal: (() => void) | null = null;

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function handleSystemChange(): void {
  applyAppearance();
  notify();
}

function handleStorageChange(event: StorageEvent): void {
  if (event.key !== APPEARANCE_STORAGE_KEY && event.key !== null) return;
  applyAppearance();
  notify();
}

function handleAppearanceChange(): void {
  notify();
}

function bindGlobalListeners(): void {
  if (typeof window === "undefined") return;
  const cleanups: Array<() => void> = [];
  window.addEventListener(APPEARANCE_EVENT, handleAppearanceChange);
  cleanups.push(() => window.removeEventListener(APPEARANCE_EVENT, handleAppearanceChange));
  window.addEventListener("storage", handleStorageChange);
  cleanups.push(() => window.removeEventListener("storage", handleStorageChange));
  if (typeof window.matchMedia === "function") {
    try {
      const query = window.matchMedia("(prefers-color-scheme: dark)");
      if (typeof query.addEventListener === "function") {
        query.addEventListener("change", handleSystemChange);
        cleanups.push(() => query.removeEventListener("change", handleSystemChange));
      } else if (typeof query.addListener === "function") {
        query.addListener(handleSystemChange);
        cleanups.push(() => query.removeListener(handleSystemChange));
      }
    } catch {
      // No media query support; System stays light.
    }
  }
  unbindGlobal = () => {
    for (const cleanup of cleanups) cleanup();
  };
}

export function subscribeAppearance(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) bindGlobalListeners();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && unbindGlobal) {
      unbindGlobal();
      unbindGlobal = null;
    }
  };
}

export function setAppearance(preference: Appearance): void {
  const next = parseAppearance(preference);
  writeStoredAppearance(next);
  applyAppearance(next);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(APPEARANCE_EVENT));
  }
}

export function useAppearancePreference(): Appearance {
  return useSyncExternalStore(subscribeAppearance, currentAppearance, () => "system");
}

export function useResolvedScheme(): ResolvedScheme {
  return useSyncExternalStore(subscribeAppearance, currentScheme, () => "light");
}

/** Keeps the document attributes, native controls and browser theme-color in
 * sync with the stored preference and live OS changes. */
export function useAppearanceSync(): Appearance {
  const preference = useAppearancePreference();
  const scheme = useResolvedScheme();
  useEffect(() => {
    applyAppearance(preference, scheme);
  }, [preference, scheme]);
  return preference;
}
