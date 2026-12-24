import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import {
  APPEARANCE_STORAGE_KEY,
  applyAppearance,
  parseAppearance,
  readStoredAppearance,
  resolveScheme,
  THEME_COLORS,
} from "../src/lib/appearance";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];
const realMatchMedia = window.matchMedia;
let systemDark = false;
const systemListeners = new Set<() => void>();

beforeEach(() => {
  localStorage.clear();
  systemDark = false;
  systemListeners.clear();
  document.documentElement.removeAttribute("data-appearance");
  document.documentElement.removeAttribute("data-scheme");
  document.documentElement.style.removeProperty("color-scheme");
  document.head.querySelector('meta[name="theme-color"]')?.remove();
  const meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = THEME_COLORS.light;
  document.head.appendChild(meta);
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (query: string) => {
      const isScheme = query.includes("prefers-color-scheme: dark");
      return {
        get matches() {
          return isScheme ? systemDark : false;
        },
        media: query,
        onchange: null,
        addListener: (listener: () => void) => {
          if (isScheme) systemListeners.add(listener);
        },
        removeListener: (listener: () => void) => {
          if (isScheme) systemListeners.delete(listener);
        },
        addEventListener: (_type: string, listener: () => void) => {
          if (isScheme) systemListeners.add(listener);
        },
        removeEventListener: (_type: string, listener: () => void) => {
          if (isScheme) systemListeners.delete(listener);
        },
        dispatchEvent: () => false,
      };
    },
  });
});

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: realMatchMedia,
  });
});

function changeSystemDark(next: boolean): void {
  systemDark = next;
  act(() => {
    for (const listener of [...systemListeners]) listener();
  });
}

function renderApp() {
  const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

function metaContent(): string | null {
  return document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null;
}

function settingsIconSrc(): string | null {
  return (
    screen
      .getByRole("button", { name: "App settings" })
      .querySelector("img")
      ?.getAttribute("src") ?? null
  );
}

async function openAppearance(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "App settings" }));
  const panel = await screen.findByRole("dialog", { name: "App settings" });
  await user.click(within(panel).getByRole("button", { name: "Appearance" }));
  return panel;
}

describe("appearance preference logic", () => {
  it("defaults to System, resolves explicit choices and falls back for invalid stored values", () => {
    expect(readStoredAppearance({ getItem: () => null })).toBe("system");
    expect(readStoredAppearance({ getItem: () => "sepia" })).toBe("system");
    expect(readStoredAppearance({ getItem: () => "" })).toBe("system");
    expect(readStoredAppearance({ getItem: () => "light" })).toBe("light");
    expect(readStoredAppearance({ getItem: () => "dark" })).toBe("dark");
    expect(
      readStoredAppearance({
        getItem: () => {
          throw new Error("storage unavailable");
        },
      }),
    ).toBe("system");
    expect(parseAppearance(undefined)).toBe("system");

    expect(resolveScheme("system", false)).toBe("light");
    expect(resolveScheme("system", true)).toBe("dark");
    expect(resolveScheme("light", true)).toBe("light");
    expect(resolveScheme("dark", false)).toBe("dark");
  });

  it("applies the resolved scheme to the document, native controls and browser theme-color", () => {
    applyAppearance("dark", "dark", document);
    expect(document.documentElement.getAttribute("data-appearance")).toBe("dark");
    expect(document.documentElement.getAttribute("data-scheme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(metaContent()).toBe(THEME_COLORS.dark);

    applyAppearance("light", "light", document);
    expect(document.documentElement.getAttribute("data-scheme")).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(metaContent()).toBe(THEME_COLORS.light);
  });

  it("pre-paint theme-init script applies the stored choice before React and respects CSP", () => {
    const html = readFileSync(resolve(import.meta.dirname, "../index.html"), "utf8");
    expect(html).toContain('<script src="/theme-init.js"></script>');
    expect(html.indexOf('src="/theme-init.js"')).toBeLessThan(html.indexOf("</head>"));
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);

    const script = readFileSync(resolve(import.meta.dirname, "../public/theme-init.js"), "utf8");
    function run(stored: string | null, osDark: boolean) {
      const attrs: Record<string, string> = {};
      const root = {
        style: { colorScheme: "" },
        setAttribute: (name: string, value: string) => {
          attrs[name] = value;
        },
        getAttribute: (name: string) => attrs[name] ?? null,
      };
      const meta = {
        content: "",
        setAttribute(name: string, value: string) {
          (this as Record<string, string>)[name] = value;
        },
      };
      const win = {
        localStorage: { getItem: () => stored },
        matchMedia: () => ({
          matches: osDark,
          addEventListener: () => undefined,
          addListener: () => undefined,
        }),
        addEventListener: () => undefined,
      };
      const doc = {
        documentElement: root,
        querySelector: (selector: string) =>
          selector.includes("theme-color") ? meta : null,
      };
      new Function("window", "document", script)(win, doc);
      return { attrs, root, meta };
    }

    const darkStoredOnLightOs = run("dark", false);
    expect(darkStoredOnLightOs.attrs["data-appearance"]).toBe("dark");
    expect(darkStoredOnLightOs.attrs["data-scheme"]).toBe("dark");
    expect(darkStoredOnLightOs.root.style.colorScheme).toBe("dark");
    expect(darkStoredOnLightOs.meta.content).toBe(THEME_COLORS.dark);

    const invalidStoredOnDarkOs = run("sepia", true);
    expect(invalidStoredOnDarkOs.attrs["data-appearance"]).toBe("system");
    expect(invalidStoredOnDarkOs.attrs["data-scheme"]).toBe("dark");
    expect(invalidStoredOnDarkOs.meta.content).toBe(THEME_COLORS.dark);
  });
});

describe("Appearance setting", () => {
  it("defaults to System and follows live OS changes across CSS state, icons and theme-color", () => {
    renderApp();
    expect(document.documentElement.getAttribute("data-appearance")).toBe("system");
    expect(document.documentElement.getAttribute("data-scheme")).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(metaContent()).toBe(THEME_COLORS.light);
    expect(settingsIconSrc()).toContain("/assets/icons/chrome-light/settings.webp");

    changeSystemDark(true);
    expect(document.documentElement.getAttribute("data-appearance")).toBe("system");
    expect(document.documentElement.getAttribute("data-scheme")).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(metaContent()).toBe(THEME_COLORS.dark);
    expect(settingsIconSrc()).toContain("/assets/icons/chrome-dark/settings.webp");

    changeSystemDark(false);
    expect(document.documentElement.getAttribute("data-scheme")).toBe("light");
    expect(metaContent()).toBe(THEME_COLORS.light);
    expect(settingsIconSrc()).toContain("/assets/icons/chrome-light/settings.webp");
  });

  it("overrides the OS with Light or Dark and persists the choice per device", async () => {
    systemDark = true;
    const { user } = renderApp();
    const panel = await openAppearance(user);
    const body = screen.getByTestId("app-settings-page");
    expect(within(panel).getByRole("heading", { name: "Appearance", level: 3 })).toBeTruthy();
    expect(within(body).getByRole("button", { name: "System" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    await user.click(within(body).getByRole("button", { name: "Light" }));
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBe("light");
    expect(within(body).getByRole("button", { name: "Light" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(document.documentElement.getAttribute("data-appearance")).toBe("light");
    expect(document.documentElement.getAttribute("data-scheme")).toBe("light");
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(metaContent()).toBe(THEME_COLORS.light);
    expect(within(panel).getByRole("button", { name: "Appearance" }).querySelector("img")?.getAttribute("src")).toContain(
      "/assets/icons/chrome-light/theme.webp",
    );

    await user.click(within(body).getByRole("button", { name: "Dark" }));
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBe("dark");
    expect(document.documentElement.getAttribute("data-scheme")).toBe("dark");
    expect(within(panel).getByRole("button", { name: "Appearance" }).querySelector("img")?.getAttribute("src")).toContain(
      "/assets/icons/chrome-dark/theme.webp",
    );
    changeSystemDark(false);
    expect(document.documentElement.getAttribute("data-scheme")).toBe("dark");

    await user.click(within(body).getByRole("button", { name: "System" }));
    expect(localStorage.getItem(APPEARANCE_STORAGE_KEY)).toBe("system");
    expect(document.documentElement.getAttribute("data-scheme")).toBe("light");
    changeSystemDark(true);
    expect(document.documentElement.getAttribute("data-scheme")).toBe("dark");
  });

  it("falls back to System for an invalid stored value", async () => {
    systemDark = true;
    localStorage.setItem(APPEARANCE_STORAGE_KEY, "sepia");
    const { user } = renderApp();
    expect(document.documentElement.getAttribute("data-appearance")).toBe("system");
    expect(document.documentElement.getAttribute("data-scheme")).toBe("dark");
    expect(flightIconSrc()).toContain("/assets/icons/chrome-dark/");
    await openAppearance(user);
    const body = screen.getByTestId("app-settings-page");
    expect(within(body).getByRole("button", { name: "System" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });
});

function flightIconSrc(): string {
  return screen.getByRole("button", { name: "Bots" }).querySelector("img")?.getAttribute("src") ?? "";
}

describe("wordmark dark-mode token", () => {
  it("uses the existing bright green token for bots in dark mode and leaves light unchanged", () => {
    const css = readFileSync(resolve(import.meta.dirname, "../src/index.css"), "utf8");
    expect(css).toContain("color: var(--wordmark-bots, var(--tinybots-green-deep));");
    expect(css).toContain("--wordmark-bots: var(--tinybots-green-bright);");
    expect(css).not.toContain("--wordmark-bots: #00e04b");
  });
});
