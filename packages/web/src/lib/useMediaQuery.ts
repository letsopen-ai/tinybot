import { useSyncExternalStore } from "react";

/** Breakpoint at and below which the app uses the mobile shell. */
export const MOBILE_QUERY = "(max-width: 800px)";

/** Subscribes to a CSS media query. Reports false when matchMedia is unavailable. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window.matchMedia !== "function") return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => typeof window.matchMedia === "function" && window.matchMedia(query).matches,
    () => false,
  );
}
