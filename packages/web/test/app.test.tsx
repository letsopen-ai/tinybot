import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "../src/App";
import { accessSummary } from "../src/lib/api";
import { createAppStore, type AppStore } from "../src/lib/store";
import { CURRENT_TIMING_LARGE } from "./test-helpers";

const stores: AppStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.destroy();
});

function setup(timing = CURRENT_TIMING_LARGE) {
  const store = createAppStore({ timing });
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

function setupWithStore(store: AppStore) {
  stores.push(store);
  const user = userEvent.setup();
  const view = render(<App store={store} />);
  return { store, user, ...view };
}

function stubClipboard() {
  const writeText = vi.fn(async (_text: string) => undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

function card(container: HTMLElement, botName: string): HTMLElement {
  const element = container.querySelector(`section[aria-label="${botName}"]`);
  if (!element) throw new Error(`Missing bot card ${botName}`);
  return element as HTMLElement;
}

function dialog(name: string | RegExp): HTMLElement {
  return screen.getByRole("dialog", { name });
}

describe("Card Studio navigation, sessions and themed bot cards", () => {
  it("fills the selected card with its own theme colour and keeps others white with coloured stamps", async () => {
    const { container, user } = setup();
    const sunny = card(container, "Sunny");
    const pip = card(container, "Pip");
    expect(sunny.classList.contains("selected")).toBe(true);
    expect(sunny.style.getPropertyValue("--bot-accent")).toBe("#F6A35D");
    expect(pip.classList.contains("selected")).toBe(false);
    expect(pip.style.getPropertyValue("--bot-accent")).toBe("#05CA47");

    expect(
      within(sunny).getByRole("button", { name: "Open Tokyo flight with Sunny" }).getAttribute("aria-current"),
    ).toBe("true");
    await user.click(within(sunny).getByRole("button", { name: "Show all sessions for Sunny" }));
    expect(
      within(sunny).getByRole("button", { name: "Open Hotel in Kyoto with Sunny" }),
    ).toBeTruthy();

    // Only the selected bot's open session is checked/current.
    const pipProject = within(pip).getByRole("button", { name: "Open Project notes with Pip" });
    expect(pipProject.getAttribute("aria-current")).toBeNull();
    expect(pipProject.querySelectorAll("svg")).toHaveLength(1);
  });

  it("expands and collapses session cards with aria-expanded while keeping focus and selection", async () => {
    const { container, user } = setup();
    const sunny = card(container, "Sunny");
    const expand = within(sunny).getByRole("button", { name: "Show all sessions for Sunny" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    expect(expand.textContent).toContain("2 more sessions");

    await user.click(expand);
    const collapse = within(sunny).getByRole("button", { name: "Show fewer sessions for Sunny" });
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect(collapse.textContent).toContain("Show fewer");
    expect(document.activeElement).toBe(collapse);
    expect(
      within(sunny).getByRole("button", { name: "Open Tokyo flight with Sunny" }).getAttribute("aria-current"),
    ).toBe("true");
    expect(within(sunny).getByRole("button", { name: "Open Hotel in Kyoto with Sunny" })).toBeTruthy();
    expect(within(sunny).getByRole("button", { name: "Open Passport renewal with Sunny" })).toBeTruthy();
    expect(screen.getByRole("log", { name: "Tokyo flight with Sunny" })).toBeTruthy();

    await user.click(collapse);
    expect(within(sunny).getByRole("button", { name: "Show all sessions for Sunny" }).getAttribute("aria-expanded")).toBe("false");
    expect(within(sunny).queryByRole("button", { name: "Open Passport renewal with Sunny" })).toBeNull();

    // Expand Pip without selecting it; chat and selection stay on Sunny.
    const pip = card(container, "Pip");
    await user.click(within(pip).getByRole("button", { name: "Show all sessions for Pip" }));
    expect(within(pip).getByRole("button", { name: "Show fewer sessions for Pip" })).toBeTruthy();
    expect(within(pip).getByRole("button", { name: "Open Weekly report with Pip" })).toBeTruthy();
    expect(screen.getByRole("log", { name: "Tokyo flight with Sunny" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Bots and sessions, Sunny" })).toBeTruthy();
  });

  it("keeps independent drafts and messages per session and closes the mobile sheet on selection", async () => {
    const { container, user } = setup();
    const sunny = card(container, "Sunny");
    const input = screen.getByLabelText("Message") as HTMLInputElement;

    await user.type(input, "draft for Tokyo");
    await user.click(within(sunny).getByRole("button", { name: "Show all sessions for Sunny" }));
    await user.click(within(sunny).getByRole("button", { name: "Open Hotel in Kyoto with Sunny" }));
    expect((screen.getByLabelText("Message") as HTMLInputElement).value).toBe("");
    await user.type(screen.getByLabelText("Message"), "draft for Kyoto");
    expect(screen.getByRole("log", { name: "Hotel in Kyoto with Sunny" })).toBeTruthy();

    // Choosing a session moves it to the top of that bot's sessions.
    expect(
      within(sunny).getByRole("button", { name: "Open Hotel in Kyoto with Sunny" }).getAttribute("aria-current"),
    ).toBe("true");

    await user.click(within(sunny).getByRole("button", { name: "Open Tokyo flight with Sunny" }));
    expect((screen.getByLabelText("Message") as HTMLInputElement).value).toBe("draft for Tokyo");
    await user.click(within(sunny).getByRole("button", { name: "Open Hotel in Kyoto with Sunny" }));
    expect((screen.getByLabelText("Message") as HTMLInputElement).value).toBe("draft for Kyoto");

    // Collapse Sunny, switch to Pip's Weekly report, then verify Sunny still shows Hotel in Kyoto.
    await user.click(within(sunny).getByRole("button", { name: "Show fewer sessions for Sunny" }));
    const pip = card(container, "Pip");
    await user.click(within(pip).getByRole("button", { name: "Open Project notes with Pip" }));
    await user.click(within(pip).getByRole("button", { name: "Show all sessions for Pip" }));
    await user.click(within(pip).getByRole("button", { name: "Open Weekly report with Pip" }));
    expect(screen.getByRole("log", { name: "Weekly report with Pip" })).toBeTruthy();
    expect(within(sunny).getByRole("button", { name: "Open Hotel in Kyoto with Sunny" })).toBeTruthy();
    expect((screen.getByLabelText("Message") as HTMLInputElement).value).toBe("");

    // Open the mobile Bots and sessions sheet from the header and choose a session; it closes.
    await user.click(screen.getByRole("button", { name: "Bots and sessions, Pip" }));
    const sheet = dialog("Bots and sessions");
    expect(within(sheet).getByRole("button", { name: "Open Project notes with Pip" })).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Open Project notes with Pip" }));
    expect(screen.queryByRole("dialog", { name: "Bots and sessions" })).toBeNull();
    expect(screen.getByRole("log", { name: "Project notes with Pip" })).toBeTruthy();
  });

  it("shares theme, pin and model across a bot's sessions without changing other bots", async () => {
    const { container, user, store } = setup();

    // Pin MacBook Pro for Sunny in Computers for Sunny.
    await user.click(screen.getByRole("button", { name: /Computers for Sunny, Sunny chooses per task/ }));
    let sheet = dialog("Computers for Sunny");
    await user.click(within(sheet).getByRole("button", { name: "Pin MacBook Pro for Sunny" }));
    expect(within(sheet).getByRole("button", { name: "Unpin MacBook Pro for Sunny" })).toBeTruthy();
    expect(within(sheet).getByText(/Pinned for Sunny:/)).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: /Computers for Sunny, pinned for Sunny, MacBook Pro/ })).toBeTruthy();

    await user.click(within(card(container, "Sunny")).getByRole("button", { name: "Show all sessions for Sunny" }));
    await user.click(within(card(container, "Sunny")).getByRole("button", { name: "Open Hotel in Kyoto with Sunny" }));
    expect(screen.getByRole("button", { name: /Computers for Sunny, pinned for Sunny, MacBook Pro/ })).toBeTruthy();

    // Theme updates live and is bot-scoped.
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(within(dialog("Settings")).getByRole("button", { name: /Theme/ }));
    sheet = dialog("Settings");
    const honey = within(sheet).getByRole("radio", { name: "Honey" });
    await user.click(honey);
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.theme).toBe("honey");
    expect(card(container, "Sunny").style.getPropertyValue("--bot-accent")).toBe("#E8BE47");
    expect(card(container, "Pip").style.getPropertyValue("--bot-accent")).toBe("#05CA47");
    await user.click(within(sheet).getByRole("button", { name: "Close" }));

    // Change Sunny's model.
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(within(dialog("Settings")).getByRole("button", { name: /Model/ }));
    sheet = dialog("Settings");
    expect(within(sheet).getByText("Demo only · no real credentials")).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Use Custom OpenAI-compatible API for Sunny" }));
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.model).toBe("custom");
    await user.click(within(sheet).getByRole("button", { name: "Close" }));

    // Back on Sunny's other session, the same pin/theme/model persist.
    await user.click(within(card(container, "Sunny")).getByRole("button", { name: "Open Tokyo flight with Sunny" }));
    expect(screen.getByRole("button", { name: /pinned for Sunny, MacBook Pro/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(within(dialog("Settings")).getByRole("button", { name: /Model/ }));
    sheet = dialog("Settings");
    expect(
      within(sheet).getByRole("button", { name: "Use Custom OpenAI-compatible API for Sunny" }).getAttribute("aria-pressed"),
    ).toBe("true");
    await user.click(within(sheet).getByRole("button", { name: "Close" }));

    // Switch to Pip: independent theme, model and pin.
    await user.click(within(card(container, "Pip")).getByRole("button", { name: "Open Project notes with Pip" }));
    expect(screen.getByRole("button", { name: /Computers for Pip, Pip chooses per task/ })).toBeTruthy();
    expect(card(container, "Pip").style.getPropertyValue("--bot-accent")).toBe("#05CA47");
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(within(dialog("Settings")).getByRole("button", { name: /Model/ }));
    sheet = dialog("Settings");
    expect(
      within(sheet).getByRole("button", { name: "Use ChatGPT (Codex) for Pip" }).getAttribute("aria-pressed"),
    ).toBe("true");
    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(card(container, "Sunny").style.getPropertyValue("--bot-accent")).toBe("#E8BE47");
  });
});

describe("computer icons, access and pin placement", () => {
  it("sorts icons per bot, caps at four with +N and opens the bot's ordered list", async () => {
    const { container, user } = setup();
    const sunnyGroup = within(card(container, "Sunny")).getByRole("group", { name: "Computers for Sunny" });
    expect(within(sunnyGroup).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "MacBook Pro for Sunny",
      "Studio PC for Sunny",
      "Travel Mac for Sunny",
      "Office PC for Sunny",
      "Show all computers for Sunny (+2 more)",
    ]);
    expect(within(sunnyGroup).getAllByRole("button").at(-1)?.textContent).toBe("+2");

    const pipGroup = within(card(container, "Pip")).getByRole("group", { name: "Computers for Pip" });
    expect(within(pipGroup).getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Office PC for Pip",
      "MacBook Pro for Pip",
      "Studio PC for Pip",
      "Travel Mac for Pip",
      "Show all computers for Pip (+2 more)",
    ]);

    await user.click(within(sunnyGroup).getByRole("button", { name: "Show all computers for Sunny (+2 more)" }));
    const sheet = dialog("Computers for Sunny");
    const names = Array.from(sheet.querySelectorAll(".connection")).map(
      (element) => element.querySelector(".row b")?.textContent,
    );
    expect(names).toEqual([
      "MacBook Pro",
      "Studio PC",
      "Travel Mac",
      "Office PC",
      "Home PC",
      "Archive Mac",
    ]);
    expect(within(sheet).getAllByRole("button", { name: /^(Pin|Unpin) / })).toHaveLength(6);
  });

  it("never offers pin controls in account-wide Computers or machine details", async () => {
    const { container, user } = setup();
    await user.click(screen.getByRole("button", { name: /Computers, 6 paired/ }));
    let sheet = dialog("Computers");
    expect(within(sheet).getByText("MacBook Pro")).toBeTruthy();
    const accountButtons = within(sheet).getAllByRole("button");
    expect(accountButtons.some((button) => /pin/i.test(button.getAttribute("aria-label") ?? button.textContent ?? ""))).toBe(false);
    expect(sheet.textContent).not.toMatch(/pinned/i);
    expect(within(sheet).getAllByText(/All bots \(default\) · Sunny, Pip/).length).toBeGreaterThan(0);
    expect(within(sheet).getByRole("button", { name: "Add computer" })).toBeTruthy();

    await user.click(within(sheet).getByRole("button", { name: /MacBook Pro, Online/ }));
    sheet = dialog("MacBook Pro");
    expect(within(sheet).getByText("Manage agent access")).toBeTruthy();
    expect(within(sheet).getByText("Local permissions")).toBeTruthy();
    for (const group of ["Screen", "Files", "Commands", "AI Agents"]) {
      expect(within(sheet).getByText(group)).toBeTruthy();
    }
    const detailButtons = within(sheet).getAllByRole("button");
    expect(detailButtons.some((button) => /pin/i.test(button.getAttribute("aria-label") ?? button.textContent ?? ""))).toBe(false);
    expect(sheet.textContent).not.toMatch(/pinned/i);
  });

  it("hides restricted computers from a bot's icons and list while keeping machine details available", async () => {
    const { container, user, store } = setup();
    act(() => store.saveMachineAccess("win", ["pip"]));
    // Restricted bot sees only its allowed computers.
    const sunnyGroup = within(card(container, "Sunny")).getByRole("group", { name: "Computers for Sunny" });
    const sunnyNames = within(sunnyGroup).getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(sunnyNames.some((name) => name?.includes("Studio PC"))).toBe(false);
    expect(sunnyNames.at(-1)).toBe("Show all computers for Sunny (+1 more)");

    const pipGroup = within(card(container, "Pip")).getByRole("group", { name: "Computers for Pip" });
    expect(
      within(pipGroup).getAllByRole("button").some((button) => button.getAttribute("aria-label") === "Studio PC for Pip"),
    ).toBe(true);

    await user.click(within(sunnyGroup).getByRole("button", { name: /Show all computers for Sunny/ }));
    let sheet = dialog("Computers for Sunny");
    expect(within(sheet).queryByText("Studio PC")).toBeNull();
    await user.click(within(sheet).getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: /Computers, 6 paired/ }));
    sheet = dialog("Computers");
    expect(within(sheet).getByText(/Restricted to Pip/)).toBeTruthy();
    const studioCard = Array.from(sheet.querySelectorAll(".connection")).find((element) =>
      element.textContent?.includes("Studio PC"),
    ) as HTMLElement;
    await user.click(within(studioCard).getByRole("button", { name: /Studio PC, Offline/ }));
    sheet = dialog("Studio PC");
    expect(within(sheet).getByText("Unavailable to Sunny")).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: /Machine notes/ })).toBeNull();
  });

  it("removes a bot's pin when access is removed without affecting another bot's pin", async () => {
    const store = createAppStore({ timing: CURRENT_TIMING_LARGE });
    store.togglePin("sunny", "mbp");
    store.togglePin("pip", "mbp");
    const { user } = setupWithStore(store);

    expect(screen.getByRole("button", { name: /pinned for Sunny, MacBook Pro/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Computers, 6 paired/ }));
    let sheet = dialog("Computers");
    await user.click(within(sheet).getByRole("button", { name: /MacBook Pro, Online/ }));
    sheet = dialog("MacBook Pro");
    await user.click(within(sheet).getByRole("button", { name: /Manage agent access/ }));
    sheet = dialog("Manage agent access");
    const sunnyCheckbox = within(sheet).getByRole("checkbox", { name: "Sunny" }) as HTMLInputElement;
    expect(sunnyCheckbox.checked).toBe(true);
    await user.click(sunnyCheckbox);
    await user.click(within(sheet).getByRole("button", { name: "Save access" }));

    // Detail now explains availability and hides machine notes from Sunny.
    sheet = dialog("MacBook Pro");
    expect(within(sheet).getByText("Unavailable to Sunny")).toBeTruthy();
    expect(within(sheet).queryByRole("button", { name: /Machine notes/ })).toBeNull();
    expect(sheet.textContent).not.toMatch(/pinned/i);

    const state = store.getState();
    expect(state.bots.find((bot) => bot.id === "sunny")?.pin).toBeNull();
    expect(state.bots.find((bot) => bot.id === "pip")?.pin).toBe("mbp");
    const tokyo = state.sessions.find((session) => session.id === "tokyo")!;
    expect(tokyo.taskReceipts.some((receipt) => receipt.text.includes("MacBook Pro was unpinned because Sunny lost access."))).toBe(true);

    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: /Computers for Sunny, Sunny chooses per task/ })).toBeTruthy();
    expect(screen.getByText("MacBook Pro was unpinned because Sunny lost access.")).toBeTruthy();

    // Restoring access does not recreate the removed pin and leaves Pip's pin intact.
    store.saveMachineAccess("mbp", null);
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.pin).toBeNull();
    expect(store.getState().bots.find((bot) => bot.id === "pip")?.pin).toBe("mbp");
    expect(accessSummary(store.getState().machines.find((machine) => machine.id === "mbp")!.botAccess, store.getState().bots)).toBe(
      "All bots (default) · Sunny, Pip",
    );
  });
});

describe("chat, activity, receipts and blocked sends", () => {
  it("starts Check me in, shows activity across sessions, pauses, stops and returns receipts to the origin session", async () => {
    const { container, user, store } = setup();
    await user.click(screen.getByRole("button", { name: /Check me in/ }));

    expect(screen.getByLabelText("Task progress")).toBeTruthy();
    expect(screen.getByText("Checking in")).toBeTruthy();
    expect(screen.getByText("1/3")).toBeTruthy();
    expect(screen.getByText((_content, element) => element?.classList.contains("live") && (element.textContent ?? "").includes("Safari"))).toBeTruthy();
    expect(screen.getByText(/Remembered:/)).toBeTruthy();
    expect(store.getState().memories.some((memory) => memory.text === "Prefers window seats on evening flights")).toBe(true);
    const sunnyCard = card(container, "Sunny");
    expect(
      within(sunnyCard).getByRole("button", { name: "MacBook Pro for Sunny · In use · Working" }),
    ).toBeTruthy();
    expect((screen.getByLabelText("Message") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    expect(within(screen.getByLabelText("Task progress")).getByText("Paused")).toBeTruthy();
    expect(
      within(sunnyCard).getByRole("button", { name: "MacBook Pro for Sunny · In use · Paused" }),
    ).toBeTruthy();

    // Switch to another Sunny session; task stays visible and names its source.
    await user.click(within(sunnyCard).getByRole("button", { name: "Show all sessions for Sunny" }));
    await user.click(within(sunnyCard).getByRole("button", { name: "Open Passport renewal with Sunny" }));
    expect(screen.getByRole("log", { name: "Passport renewal with Sunny" })).toBeTruthy();
    expect(screen.getByLabelText("Task progress")).toBeTruthy();
    expect(screen.getByText("Task from Tokyo flight")).toBeTruthy();
    expect((screen.getByLabelText("Message") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(screen.queryByLabelText("Task progress")).toBeNull();
    expect((screen.getByLabelText("Message") as HTMLInputElement).disabled).toBe(false);
    expect(screen.queryByText(/Stopped on MacBook Pro/)).toBeNull();

    await user.click(within(sunnyCard).getByRole("button", { name: "Open Tokyo flight with Sunny" }));
    expect(screen.getByText("Stopped on MacBook Pro. Any completed steps may still apply.")).toBeTruthy();
    expect(screen.queryByLabelText("Task progress")).toBeNull();
  });

  it("shows active icons and shared usage marks for multiple machines", async () => {
    const { container, user, store } = setup();
    await user.click(screen.getByLabelText("Message"));
    await user.type(screen.getByLabelText("Message"), "Find the latest draft on MacBook Pro and Home PC.");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.run?.machines).toEqual(["mbp", "home"]);
    const sunnyCard = card(container, "Sunny");
    expect(
      within(sunnyCard).getByRole("button", { name: "MacBook Pro for Sunny · In use · Working" }),
    ).toBeTruthy();
    expect(
      within(sunnyCard).getByRole("button", { name: "Home PC for Sunny · In use · Working" }),
    ).toBeTruthy();
    expect(screen.getByText((_content, element) => element?.classList.contains("live") && (element.textContent ?? "").includes("MacBook Pro"))).toBeTruthy();
    expect(screen.getByText((_content, element) => element?.classList.contains("live") && (element.textContent ?? "").includes("Home PC"))).toBeTruthy();
    expect(screen.getAllByText("Sunny is working").length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(
      within(sunnyCard).getByRole("button", { name: "MacBook Pro for Sunny · In use · Paused" }),
    ).toBeTruthy();
    expect(
      within(sunnyCard).getByRole("button", { name: "Home PC for Sunny · In use · Paused" }),
    ).toBeTruthy();
    expect(screen.getAllByText("Sunny is paused").length).toBeGreaterThanOrEqual(2);
  });

  it("blocked send preserves the draft, creates no memory or activity, and recovers after reconnect", async () => {
    const { user, store } = setup();

    // Make Sunny use ChatGPT, then expire it via Settings → Model detail.
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(within(dialog("Settings")).getByRole("button", { name: /Model/ }));
    let sheet = dialog("Settings");
    expect(within(sheet).getByText("Cloudflare AI Gateway")).toBeTruthy();
    expect(within(sheet).getByText("ChatGPT (Codex)")).toBeTruthy();
    expect(within(sheet).getByText("Custom OpenAI-compatible API")).toBeTruthy();
    expect(sheet.querySelectorAll("input, textarea")).toHaveLength(0);
    await user.click(within(sheet).getByRole("button", { name: "Use ChatGPT (Codex) for Sunny" }));
    await user.click(within(sheet).getByRole("button", { name: /ChatGPT \(Codex\), Connected/ }));
    sheet = dialog("ChatGPT (Codex)");
    expect(sheet.querySelectorAll("input, textarea")).toHaveLength(0);
    await user.click(within(sheet).getByRole("button", { name: "Mark as expired" }));
    expect(within(sheet).getByText("Expired · Reconnect needed")).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Close" }));

    const memoryCount = store.getState().memories.length;
    const sessionBefore = store.getState().sessions.find((session) => session.id === "tokyo")!;
    const messageCount = sessionBefore.messages.length;
    const text = "Remember that I prefer window seats on evening flights.";
    await user.type(screen.getByLabelText("Message"), text);
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect((screen.getByLabelText("Message") as HTMLInputElement).value).toBe(text);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Nothing ran");
    expect(alert.textContent).toContain("ChatGPT connection expired");
    expect(screen.queryByLabelText("Task progress")).toBeNull();
    expect(screen.queryByText(/Remembered:/)).toBeNull();
    const afterBlocked = store.getState();
    expect(afterBlocked.memories).toHaveLength(memoryCount);
    expect(afterBlocked.sessions.find((session) => session.id === "tokyo")?.messages).toHaveLength(messageCount);
    expect(afterBlocked.bots.find((bot) => bot.id === "sunny")?.run).toBeNull();

    // Open Model from the blocked notice, reconnect ChatGPT and resend explicitly.
    await user.click(within(alert).getByRole("button", { name: /Open Model/ }));
    sheet = dialog("Settings");
    await user.click(within(sheet).getByRole("button", { name: /ChatGPT \(Codex\), Expired/ }));
    sheet = dialog("ChatGPT (Codex)");
    await user.click(within(sheet).getByRole("button", { name: "Reconnect ChatGPT" }));
    sheet = dialog("ChatGPT (Codex)");
    await user.click(within(sheet).getByRole("button", { name: "Simulate sign-in" }));
    sheet = dialog("ChatGPT (Codex)");
    expect(within(sheet).getByText("Connected")).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Close" }));

    expect((screen.getByLabelText("Message") as HTMLInputElement).value).toBe(text);
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect((screen.getByLabelText("Message") as HTMLInputElement).value).toBe("");
    expect(screen.getByText(/Remembered:/)).toBeTruthy();
    expect(screen.getByLabelText("Task progress")).toBeTruthy();
    expect(store.getState().memories).toHaveLength(memoryCount + 1);
  });

  it("renders valid json-render replies and sends REPLY_ACTION as an ordinary user message", async () => {
    const { container, user, store } = setup();
    await user.click(within(card(container, "Pip")).getByRole("button", { name: "Open Project notes with Pip" }));
    expect(screen.getByText("The latest drafts and design assets live in the shared Projects folder.")).toBeTruthy();
    const action = screen.getByRole("button", { name: "Open shared folder" });
    await user.click(action);
    const tokyo = store.getState().sessions.find((session) => session.id === "project-notes")!;
    expect(tokyo.messages.at(-2)).toMatchObject({
      role: "user",
      text: "Find the latest draft in my project folder.",
    });
    expect(screen.getByText("Find the latest draft in my project folder.")).toBeTruthy();
    expect(screen.getByLabelText("Task progress")).toBeTruthy();
  });
});

describe("settings, memory, computers and pairing views", () => {
  it("supports memory receipts, undo/restore, settings list, edit, source and automatic memory switch", async () => {
    const { user, store } = setup();
    await user.click(screen.getByLabelText("Message"));
    await user.type(screen.getByLabelText("Message"), "I prefer window seats on evening flights.");
    await user.click(screen.getByRole("button", { name: "Send message" }));

    expect(screen.getByText(/Remembered:/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText("Forgotten")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Restore" }));
    expect(screen.getByText(/Remembered:/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(within(dialog("Settings")).getByRole("button", { name: /Memory/ }));
    let sheet = dialog("Settings");
    expect(within(sheet).getByText("Prefer nonstop flights.")).toBeTruthy();
    expect(within(sheet).getByText("Home airport is San Francisco (SFO).")).toBeTruthy();
    expect(within(sheet).queryByText("Use Markdown for project notes.")).toBeNull();
    expect(within(sheet).getByRole("switch", { name: /Automatic memory/ }).getAttribute("aria-checked")).toBe("true");

    let memoryRow = within(sheet)
      .getByText("Prefers window seats on evening flights")
      .closest(".item") as HTMLElement;
    await user.click(within(memoryRow).getByRole("button", { name: "Source" }));
    expect(within(dialog("Source message")).getByText("I prefer window seats on evening flights.")).toBeTruthy();
    await user.click(within(dialog("Source message")).getByRole("button", { name: "Back" }));
    sheet = dialog("Settings");
    memoryRow = within(sheet)
      .getByText("Prefers window seats on evening flights")
      .closest(".item") as HTMLElement;
    await user.click(within(memoryRow).getByRole("button", { name: "Edit" }));
    const textarea = within(dialog("Edit memory")).getByLabelText("Memory text") as HTMLTextAreaElement;
    await user.clear(textarea);
    await user.type(textarea, "Prefers aisle seats.");
    await user.click(within(dialog("Edit memory")).getByRole("button", { name: "Save changes" }));
    sheet = dialog("Settings");
    expect(within(sheet).getByText("Prefers aisle seats.")).toBeTruthy();

    await user.click(within(sheet).getByRole("switch", { name: /Automatic memory/ }));
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.autoMemory).toBe(false);
    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    await user.type(screen.getByLabelText("Message"), "Remember that I like tea.");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    expect(store.getState().memories.some((memory) => memory.text === "Tea" || memory.text.toLowerCase().includes("tea"))).toBe(false);
    expect(store.getState().sessions.find((session) => session.id === "tokyo")?.memoryReceipts).toHaveLength(1);
    expect(screen.queryByText(/Remembered:.*tea/i)).toBeNull();
  });

  it("covers theme swatches, model labels and cloud details without credential fields", async () => {
    const { container, user, store } = setup();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(within(dialog("Settings")).getByRole("button", { name: /Theme/ }));
    let sheet = dialog("Settings");
    for (const label of ["Mint Deep", "Apricot", "Citron", "Honey", "Obsidian", "Blossom"]) {
      expect(within(sheet).getByRole("radio", { name: label })).toBeTruthy();
    }
    expect(within(sheet).getByRole("radio", { name: "Apricot" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    await user.click(within(sheet).getByRole("radio", { name: "Citron" }));
    expect(card(container, "Sunny").style.getPropertyValue("--bot-accent")).toBe("#C0D956");
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.theme).toBe("citron");
    await user.click(within(sheet).getByRole("radio", { name: "Blossom" }));
    expect(card(container, "Sunny").style.getPropertyValue("--bot-accent")).toBe("#FF5FA2");
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.theme).toBe("blossom");

    // Open Gateway detail, check choices, no credential inputs.
    await user.click(within(sheet).getByRole("button", { name: "Model" }));
    sheet = dialog("Settings");
    await user.click(within(sheet).getByRole("button", { name: /Cloudflare AI Gateway, Stored provider keys/ }));
    let cloud = dialog("Cloudflare AI Gateway");
    expect(cloud.querySelectorAll("input, textarea")).toHaveLength(1);
    expect(within(cloud).getByLabelText("Model ID")).toHaveProperty("value", "google/sample");
    await user.click(within(cloud).getByRole("button", { name: "sample-lab" }));
    await user.click(within(cloud).getByRole("button", { name: /Cloudflare credits/ }));
    expect(store.getState().cloud.gateway).toMatchObject({ gatewayId: "sample-lab", state: "credits" });
    await user.click(within(cloud).getByRole("button", { name: "Back" }));

    // Custom API detail keeps its stored key hidden.
    sheet = dialog("Settings");
    await user.click(within(sheet).getByRole("button", { name: "Use Custom OpenAI-compatible API for Sunny" }));
    await user.click(within(sheet).getByRole("button", { name: /Custom OpenAI-compatible API, Key stored/ }));
    cloud = dialog("Custom OpenAI-compatible API");
    expect(cloud.querySelectorAll("input, textarea")).toHaveLength(0);
    expect(within(cloud).getByText(/API key stored in Workers Secrets · hidden/)).toBeTruthy();
    expect(cloud.textContent).not.toContain("sk-");
    await user.click(within(cloud).getByRole("button", { name: "Endpoint unreachable" }));
    expect(within(cloud).getByText(/unreachable/)).toBeTruthy();
    await user.click(within(cloud).getByRole("button", { name: "Simulate retry" }));
    await user.click(within(cloud).getByRole("button", { name: "Key rejected" }));
    expect(within(cloud).getByText(/rejected the key/)).toBeTruthy();
    await user.click(within(cloud).getByRole("button", { name: "Replace" }));
    let replace = dialog("Custom OpenAI-compatible API");
    await user.click(within(replace).getByRole("button", { name: "Simulate saving key" }));
    cloud = dialog("Custom OpenAI-compatible API");
    expect(within(cloud).getByText("Key stored")).toBeTruthy();
    await user.click(within(cloud).getByRole("button", { name: "Remove" }));
    expect(within(cloud).getByText("Key missing")).toBeTruthy();
    await user.click(within(cloud).getByRole("button", { name: "Back" }));

    // Local CLI delegation is separate from cloud connection choice.
    sheet = dialog("Settings");
    expect(within(sheet).getByText("Use a subscription")).toBeTruthy();
    const delegate = within(sheet).getByRole("switch", { name: /Delegate to Codex/ });
    await user.click(delegate);
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.delegateToCodex).toBe(true);
    expect(store.getState().bots.find((bot) => bot.id === "sunny")?.model).toBe("custom");
  });

  it("pairs and approves a new computer with all tools off and rejects duplicate names", async () => {
    const { user, store } = setup();
    await user.click(screen.getByRole("button", { name: /Computers, 6 paired/ }));
    let sheet = dialog("Computers");
    await user.click(within(sheet).getByRole("button", { name: "Add computer" }));
    sheet = dialog("Add computer");
    const link = within(sheet).getByText(/#pair=/).textContent ?? "";
    expect(link).toMatch(
      new RegExp(`^${window.location.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/#pair=[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$`),
    );
    expect(within(sheet).getByRole("button", { name: "Copy pairing link" })).toBeTruthy();
    await user.click(within(sheet).getByRole("button", { name: "Simulate code entry" }));
    sheet = dialog("Approve computer");
    expect((within(sheet).getByRole("checkbox", { name: "Sunny" }) as HTMLInputElement).checked).toBe(true);
    expect((within(sheet).getByRole("checkbox", { name: "Pip" }) as HTMLInputElement).checked).toBe(true);
    expect(within(sheet).getByText(/Every agent can use this computer by default/)).toBeTruthy();

    const nameInput = within(sheet).getByLabelText("Short name") as HTMLInputElement;
    await user.clear(nameInput);
    await user.type(nameInput, "mbp");
    await user.click(within(sheet).getByRole("button", { name: "Approve computer" }));
    expect(within(sheet).getByRole("alert").textContent).toContain("unique");
    await user.clear(nameInput);
    await user.type(nameInput, "craft-mac");
    await user.click(within(sheet).getByRole("button", { name: "Approve computer" }));
    sheet = dialog("craft-mac");
    expect(store.getState().machines.some((machine) => machine.id === "craft-mac")).toBe(true);
    for (const group of ["Screen", "Files", "Commands", "AI Agents"]) {
      expect(within(sheet).getByText(group)).toBeTruthy();
    }
    const newMachine = store.getState().machines.find((machine) => machine.id === "craft-mac")!;
    expect(newMachine.tools).toEqual({ screen: false, folders: false, commands: false, agentCli: false });
    expect(newMachine.botAccess).toBeNull();
  });

  it("adds author-attributed machine notes and gates them by bot access", async () => {
    const { container, user, store } = setup();
    await user.click(within(card(container, "Sunny")).getByRole("group", { name: "Computers for Sunny" }).querySelector('button[aria-label="MacBook Pro for Sunny"]')!);
    // The icon opens machine detail after selecting Sunny's session.
    let sheet = dialog("MacBook Pro");
    await user.click(within(sheet).getByRole("button", { name: /Machine notes/ }));
    sheet = dialog("Machine notes");
    expect(within(sheet).getByText("Safari is signed in to the airline account.")).toBeTruthy();
    expect(within(sheet).getAllByText("Example").length).toBeGreaterThanOrEqual(1);
    const noteBox = within(sheet).getByPlaceholderText("What’s on this computer?");
    await user.type(noteBox, "Gate B is nearby.");
    await user.click(within(sheet).getByRole("button", { name: "Add note" }));
    expect(within(sheet).getByText("Gate B is nearby.")).toBeTruthy();
    expect(within(sheet).getByText("New note as Sunny")).toBeTruthy();
    expect(store.getState().memories).toHaveLength(3);

    // Pip can read Sunny's note and add its own.
    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    await user.click(within(card(container, "Pip")).getByRole("button", { name: "Open Project notes with Pip" }));
    await user.click(within(card(container, "Pip")).getByRole("group", { name: "Computers for Pip" }).querySelector('button[aria-label="MacBook Pro for Pip"]')!);
    sheet = dialog("MacBook Pro");
    await user.click(within(sheet).getByRole("button", { name: /Machine notes/ }));
    sheet = dialog("Machine notes");
    expect(within(sheet).getByText("Gate B is nearby.")).toBeTruthy();
    await user.type(within(sheet).getByPlaceholderText("What’s on this computer?"), "Design drafts are in Projects.");
    await user.click(within(sheet).getByRole("button", { name: "Add note" }));
    const mac = store.getState().machines.find((machine) => machine.id === "mbp")!;
    expect(mac.notes[0]).toMatchObject({ authorBotId: "pip", text: "Design drafts are in Projects." });
    expect(mac.notes[1]).toMatchObject({ authorBotId: "sunny", text: "Gate B is nearby." });
    expect(screen.queryByText("New note as Pip")).toBeTruthy();
  });
});


describe("static ChatGPT polish, model picker and copy controls", () => {
  it("copies one pairing link that carries both the Hub address and code", async () => {
    const { user } = setup();
    const writeText = stubClipboard();
    await user.click(screen.getByRole("button", { name: /Computers, 6 paired/ }));
    let sheet = dialog("Computers");
    await user.click(within(sheet).getByRole("button", { name: "Add computer" }));
    sheet = dialog("Add computer");
    const link = within(sheet).getByText(/#pair=/).textContent ?? "";
    expect(link).toMatch(
      new RegExp(`^${window.location.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/#pair=[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$`),
    );
    expect(within(sheet).queryByRole("button", { name: "Copy Hub address" })).toBeNull();
    expect(within(sheet).queryByRole("button", { name: "Copy pairing code" })).toBeNull();
    const field = within(sheet).getByText(link).closest(".hubAddressField") as HTMLElement;
    expect(field).toBeTruthy();
    const copy = within(field).getByRole("button", { name: "Copy pairing link" });
    expect(copy.textContent?.trim()).toBe("");
    await user.click(copy);
    expect(writeText).toHaveBeenLastCalledWith(link);
    expect(copy.textContent).toContain("Copied");
    expect(copy.querySelector("svg path")?.getAttribute("d")).toBe("M4 12l5 5L20 6");
  });

  it("shows the Codex model selector, saves a model, and polishes the device-code screen", async () => {
    const { user, store } = setup();
    const writeText = stubClipboard();
    await user.click(screen.getByRole("button", { name: "Settings" }));
    await user.click(within(dialog("Settings")).getByRole("button", { name: /Model/ }));
    await user.click(
      within(dialog("Settings")).getByRole("button", { name: /ChatGPT \(Codex\), Connected/ }),
    );
    let cloud = dialog("ChatGPT (Codex)");
    expect(cloud.textContent).not.toMatch(/legacy/i);
    expect(cloud.querySelectorAll("input, textarea")).toHaveLength(0);
    const group = within(cloud).getByRole("group", { name: "Available Codex models" });
    const names = within(group)
      .getAllByRole("button")
      .map((button) => button.querySelector("b")?.textContent);
    expect(names.slice(0, 3)).toEqual(["GPT-6.3-Astra", "GPT-6.2-Astra", "GPT-6.2-Sol"]);
    expect(within(group).getByRole("button", { name: /GPT-6\.2-Sol/ }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(within(group).getByText("Fast, go-to model for coding and everyday work.")).toBeTruthy();

    await user.click(within(group).getByRole("button", { name: /GPT-6\.1 Terra/ }));
    await user.click(within(cloud).getByRole("button", { name: "Save model" }));
    await within(cloud).findByText("Saved GPT-6.1 Terra.");
    expect(store.getState().cloud.chatgpt?.config?.modelId).toBe("gpt-6.1-terra");
    expect(store.getState().cloud.chatgpt?.model).toBe("gpt-6.1-terra");
    expect(
      within(group).getByRole("button", { name: /GPT-6\.1 Terra/ }).getAttribute("aria-pressed"),
    ).toBe("true");

    await user.click(within(cloud).getByRole("button", { name: "Reconnect ChatGPT" }));
    const signIn = dialog("ChatGPT (Codex)");
    expect(within(signIn).getByLabelText("ChatGPT sign-in code").textContent).toBe("ABCD-EFGH");
    const copy = within(signIn).getByRole("button", { name: "Copy ChatGPT sign-in code" });
    await user.click(copy);
    expect(writeText).toHaveBeenLastCalledWith("ABCD-EFGH");
    expect(copy.textContent).toContain("Copied");
    expect(within(signIn).getByRole("link", { name: "Open ChatGPT sign-in" }).getAttribute("href")).toBe(
      "https://auth.openai.com/codex/device",
    );
    expect(within(signIn).getByText(/Code expires in \d{2}:\d{2}/)).toBeTruthy();
    await user.click(within(signIn).getByRole("button", { name: "Cancel sign-in" }));
    cloud = dialog("ChatGPT (Codex)");
    expect(within(cloud).getByRole("group", { name: "Available Codex models" })).toBeTruthy();

    await user.click(within(cloud).getByRole("button", { name: "Reconnect ChatGPT" }));
    const again = dialog("ChatGPT (Codex)");
    await user.click(within(again).getByRole("button", { name: "Simulate sign-in" }));
    cloud = dialog("ChatGPT (Codex)");
    expect(within(cloud).getByText("Connected · token hidden")).toBeTruthy();
  });
});
