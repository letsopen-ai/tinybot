import { afterEach, describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { createAppStore, type AppStore } from "../src/lib/store";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
});

function setup() {
  const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

function sidebar(): HTMLElement {
  return screen.getByRole("complementary", { name: "Bots and sessions" });
}

function dialog(name: string | RegExp): HTMLElement {
  return screen.getByRole("dialog", { name });
}

async function openSettings(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(within(sidebar()).getByRole("button", { name: "App settings" }));
  return screen.findByRole("dialog", { name: "App settings" });
}

describe("App settings panel", () => {
  it("opens from the sidebar with the three groups and no Shared memory entry", async () => {
    const { user } = setup();
    const panel = await openSettings(user);
    expect(within(panel).getByRole("heading", { name: "App settings", level: 2 })).toBeTruthy();
    expect(within(panel).queryByText(/tinybots Hub/i)).toBeNull();
    expect(within(panel).getByRole("heading", { name: "AI providers", level: 3 })).toBeTruthy();

    const rail = within(panel).getByRole("navigation", { name: "App settings" });
    expect(within(rail).getByText("Connections")).toBeTruthy();
    expect(within(rail).getByText("Personal & security")).toBeTruthy();
    expect(within(rail).getByText("Shared data & usage")).toBeTruthy();
    expect(within(rail).getAllByRole("button").map((item) => item.textContent)).toEqual([
      "AI providers",
      "Connectors",
      "Secrets",
      "Computers",
      "Sign-in & security",
      "Notifications",
      "Appearance",
      "Usage & budget",
      "Data & export",
    ]);
    expect(within(rail).getByRole("button", { name: "AI providers" }).getAttribute("aria-current")).toBe(
      "page",
    );

    // Shared memory belongs to the Bots panel, not App settings.
    expect(panel.textContent).not.toMatch(/shared memory/i);
    expect(within(panel).queryByRole("button", { name: /Shared memory/ })).toBeNull();
  });

  it("renders the real screen for every App settings page", async () => {
    const { user } = setup();
    const panel = await openSettings(user);
    const rail = within(panel).getByRole("navigation", { name: "App settings" });

    const pages: ReadonlyArray<{ label: string; marker: RegExp }> = [
      { label: "Connectors", marker: /Connectors are available in the live app/ },
      { label: "Computers", marker: /MacBook Pro/ },
      { label: "Sign-in & security", marker: /^Passkeys$/ },
      { label: "Notifications", marker: /not supported in this browser/i },
      { label: "Appearance", marker: /Choose how tinybots looks/ },
      { label: "Usage & budget", marker: /loading usage|today|no usage/i },
      { label: "Data & export", marker: /What is in the file/ },
      { label: "AI providers", marker: /Used by/ },
    ];

    for (const page of pages) {
      await user.click(within(rail).getByRole("button", { name: page.label }));
      const body = screen.getByTestId("app-settings-page");
      expect(body.getAttribute("aria-label")).toBe(page.label);
      expect(
        within(body).getByRole("heading", { name: page.label, level: 3 }),
      ).toBeTruthy();
      expect(within(body).getAllByText(page.marker).length).toBeGreaterThan(0);
    }

    // Computers keeps full management inside App settings.
    await user.click(within(rail).getByRole("button", { name: "Computers" }));
    expect(within(screen.getByTestId("app-settings-page")).getByRole("button", { name: "Add computer" })).toBeTruthy();
  });

  it("dismisses on Close, Escape and a backdrop click with no Return button", async () => {
    const { user } = setup();

    let panel = await openSettings(user);
    expect(within(panel).queryByRole("button", { name: /return|back to chat/i })).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    panel = await openSettings(user);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    panel = await openSettings(user);
    const overlay = document.querySelector(".modalOverlay") as HTMLElement;
    expect(overlay).toBeTruthy();
    await user.click(overlay);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps chat switching and settings apart in the shell entries", async () => {
    const { user } = setup();
    const aside = sidebar();
    expect(within(aside).queryByRole("button", { name: /Routines/ })).toBeNull();
    expect(within(aside).queryByRole("button", { name: /Computers/ })).toBeNull();
    expect(within(aside).queryByRole("button", { name: /New bot/ })).toBeNull();
    expect(within(aside).queryByRole("button", { name: "Chat" })).toBeNull();
    expect(within(aside).getByRole("button", { name: "Bots" })).toBeTruthy();
    expect(within(aside).getByRole("button", { name: "App settings" })).toBeTruthy();

    // Bots opens the accordion panel; App settings opens the settings panel.
    await user.click(within(aside).getByRole("button", { name: "Bots" }));
    let panel = await screen.findByRole("dialog", { name: "Bots" });
    expect(within(panel).getByRole("button", { name: /Shared memory/ })).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Close" }));

    await user.click(within(aside).getByRole("button", { name: "App settings" }));
    panel = await screen.findByRole("dialog", { name: "App settings" });
    expect(within(panel).getByRole("navigation", { name: "App settings" })).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
