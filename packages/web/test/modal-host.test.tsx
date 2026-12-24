import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen } from "@testing-library/react";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
  localStorage.clear();
});

function setup() {
  const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
  stores.push(store);
  render(<App store={store} />);
  return store;
}

function modal(): HTMLElement {
  return document.querySelector(".appModal") as HTMLElement;
}

describe("desktop modal sizing and scroll reset", () => {
  it("resets the shared modal content scroll position when the screen changes", () => {
    const store = setup();
    act(() => store.openAppSettings("providers"));
    const dialog = screen.getByRole("dialog", { name: "App settings" });
    const content = dialog.querySelector(".content") as HTMLElement;
    content.scrollTop = 240;
    expect(content.scrollTop).toBe(240);

    act(() => store.openScreen({ name: "cloud", connectionId: "gateway" }));
    expect(screen.getByRole("dialog", { name: "Cloudflare AI Gateway" })).toBeTruthy();
    const nextContent = document.querySelector(".content") as HTMLElement;
    expect(nextContent.scrollTop).toBe(0);

    act(() => store.openScreen({ name: "session" }));
    expect(screen.getByRole("dialog", { name: "Chat settings" })).toBeTruthy();
    expect((document.querySelector(".content") as HTMLElement).scrollTop).toBe(0);
  });

  it("assigns semantic desktop width tiers to secondary screens", () => {
    const store = setup();

    act(() => store.openScreen({ name: "session" }));
    expect(modal().className).toContain("modalCompact");

    act(() => store.openScreen({ name: "pair" }));
    expect(modal().className).toContain("modalCompact");

    act(() => store.openScreen({ name: "chatgptSignIn" }));
    expect(modal().className).toContain("modalCompact");

    act(() => store.openScreen({ name: "cloud", connectionId: "gateway" }));
    expect(modal().className).toContain("cloudDetail");
    expect(modal().className).toContain("modalMedium");

    act(() => store.openScreen({ name: "machine", machineId: "missing" }));
    expect(modal().className).toContain("modalMedium");

    act(() => store.openScreen({ name: "manageAccess", machineId: "missing" }));
    expect(modal().className).toContain("modalMedium");

    act(() => store.openScreen({ name: "approval" }));
    expect(modal().className).toContain("modalMedium");

    act(() => store.openScreen({ name: "connector", connectorId: "missing" }));
    expect(modal().className).toContain("modalWide");

    act(() => store.openScreen({ name: "bots" }));
    expect(modal().className).toContain("modalSheet");

    act(() => store.openAppSettings("providers"));
    expect(modal().className).toContain("settingsPanelModal");
    expect(modal().className).not.toContain("modalMedium");
  });
});

describe("secondary screen polish", () => {
  it("removes the redundant onboarding hero, spaces the custom key card and lowers secondary CTAs", () => {
    const live = readFileSync(resolve(import.meta.dirname, "../src/components/LiveScreens.tsx"), "utf8");
    expect(live).not.toContain("onboardingHero");
    expect(live).toContain('className="item customApiKeyCard"');
    expect(live).toContain('className="pill wide"\n          onPress={() => store.selectModel(bot.id, connectionId)}');
    const provider = readFileSync(
      resolve(import.meta.dirname, "../src/components/ProviderConnectionForm.tsx"),
      "utf8",
    );
    expect(provider).toContain('<Button className="pill wide" onPress={() => void saveModel()}');
    expect(provider).not.toContain('<Button className="pill primary wide" onPress={() => void saveModel()}');
  });
});
