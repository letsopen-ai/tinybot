import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createApp } from "../../../crates/tinybot-node/ui/app.js";
import { settings, snapshot } from "./fixtures.js";

const html = fs.readFileSync(
  path.resolve(process.cwd(), "../../crates/tinybot-node/ui/index.html"),
  "utf8"
);

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeAll(() => {
  const proto = window.HTMLDialogElement && window.HTMLDialogElement.prototype;
  if (proto && typeof proto.showModal !== "function") {
    proto.showModal = function showModal() {
      this.open = true;
    };
    proto.close = function close() {
      this.open = false;
    };
  }
});

let running = [];
afterEach(() => {
  for (const app of running) app.stop();
  running = [];
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

function setup(initialState, initialActivity = []) {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  let state = initialState;
  let activity = initialActivity;
  const calls = [];
  const invoke = vi.fn(async (command, args) => {
    calls.push({ command, args });
    switch (command) {
      case "get_state":
      case "refresh_permissions":
        return state;
      case "recent_activity":
        return activity;
      case "get_version":
        return "0.1.0";
      case "get_about":
        return { version: "0.1.0", notices: "Notices text" };
      case "save_settings":
        state = { ...state, settings: args.settings };
        return state;
      case "request_accessibility":
        state = {
          ...state,
          permissions: { ...state.permissions, accessibility: true },
        };
        return state;
      case "request_screen_recording":
        state = {
          ...state,
          permissions: { ...state.permissions, screen_recording: true },
        };
        return state;
      case "reload_settings":
        state = { ...state, settings_broken: false, settings_error: null };
        return state;
      case "dismiss_full_disk_access_step":
        state = { ...state, show_full_disk_access_step: false };
        return state;
      case "unpair":
        state = snapshot({ paired: false, hub_address: null, machine_id: null });
        return state;
      case "pair":
        state = snapshot({ hub_address: args.hubAddress });
        return state;
      default:
        return state;
    }
  });
  const app = createApp({ doc: document, win: window, invoke });
  running.push(app);
  app.start();
  return {
    app,
    calls,
    setState(next) {
      state = next;
    },
    setActivity(next) {
      activity = next;
    },
  };
}

describe("desktop window", () => {
  it("shows the approved online panel, tiles and empty activity", async () => {
    setup(snapshot());
    await tick();
    expect(document.getElementById("panelHeadline").textContent).toBe(
      "Bots can use this Mac."
    );
    expect(document.getElementById("panelBody").textContent).toBe(
      "Nothing is running right now."
    );
    expect(document.getElementById("tile-files-state").textContent).toBe("2 blocked");
    expect(document.getElementById("tile-codex-state").textContent).toBe("Off");
    expect(document.getElementById("activity").textContent).toContain("Nothing yet.");
    expect(document.getElementById("panelActions").textContent).toContain("Stop all bots");
  });

  it("opens a detail view and returns focus to its tile on back", async () => {
    setup(snapshot());
    await tick();
    document.getElementById("tile-files").click();
    expect(document.getElementById("detailView").hidden).toBe(false);
    expect(document.getElementById("detailTitle").textContent).toBe("Files");
    expect(document.activeElement.id).toBe("backBtn");
    document.getElementById("backBtn").click();
    expect(document.getElementById("detailView").hidden).toBe(true);
    expect(document.activeElement.id).toBe("tile-files");
  });

  it("opens Settings with the connected address and notices", async () => {
    const { app } = setup(snapshot());
    await tick();
    app.openSettings();
    expect(document.getElementById("settingsView").hidden).toBe(false);
    expect(document.getElementById("settingsHub").textContent).toBe(
      "https://hub.example.com"
    );
    expect(document.getElementById("settingsComputer").textContent).toBe("Test Mac");
    document.getElementById("showNoticesBtn").click();
    await tick();
    expect(document.getElementById("aboutNotices").textContent).toBe("Notices text");
  });

  it("keeps command validation and typed text across a poll", async () => {
    const { app, setState } = setup(snapshot());
    await tick();
    app.openDetail("commands");
    const form = document.querySelector("#detailBody form");
    const input = form.querySelector("input");
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(document.querySelector('[data-message="commands"]').textContent).toBe(
      "Enter a command name."
    );
    input.value = "git";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    setState(snapshot({ connected: false }));
    await app.refresh();
    await tick();
    expect(input.value).toBe("git");
    expect(document.getElementById("panelHeadline").textContent).toBe("Reconnecting…");
    expect(document.getElementById("detailTitle").textContent).toBe("Commands");
  });

  it("saves a setting from a detail switch", async () => {
    const { calls } = setup(snapshot());
    await tick();
    document.getElementById("tile-files").click();
    const sw = document.querySelector("#detailSwitch .sw");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    sw.click();
    await tick();
    const saved = calls.find((call) => call.command === "save_settings");
    expect(saved).toBeTruthy();
    expect(saved.args.settings.files.enabled).toBe(false);
  });

  it("offers one Allow action for missing screen permission", async () => {
    const { calls } = setup(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "needs_permission", reason: null, driver_problem: null },
        permissions: {
          accessibility: false,
          screen_recording: false,
          full_disk_access: true,
        },
      })
    );
    await tick();
    expect(document.getElementById("panel").dataset.tone).toBe("apricot");
    expect(document.getElementById("panelHeadline").textContent).toBe(
      "Bots can’t click or see."
    );
    const allow = document.querySelector('[data-action="allow_accessibility"]');
    expect(allow).toBeTruthy();
    expect(document.querySelector('[data-action="allow_screen_recording"]')).toBeNull();
    allow.click();
    await tick();
    expect(calls.some((call) => call.command === "request_accessibility")).toBe(true);
  });

  it("shows activity in plain words with an expandable error", async () => {
    const now = Date.now();
    const { app, setActivity } = setup(snapshot());
    await tick();
    setActivity([
      {
        timestamp_ms: now,
        bot: "Atlas",
        tool: "run_exec",
        result: "paused",
        error: "Stopped by you before it started.",
      },
      {
        timestamp_ms: now - 1000,
        bot: "Orbit",
        tool: "screenshot",
        result: "ok",
        error: null,
      },
    ]);
    await app.refresh();
    await tick();
    const activity = document.getElementById("activity");
    expect(activity.textContent).toContain("Ran a command");
    expect(activity.textContent).toContain("Atlas, stopped by you");
    expect(activity.textContent).toContain("Used the screen");
    expect(activity.textContent).toContain("Today");
    const more = activity.querySelector(".actMore");
    expect(more).toBeTruthy();
    more.click();
    expect(activity.textContent).toContain("Stopped by you before it started.");
    expect(more.getAttribute("aria-expanded")).toBe("true");
  });


  it("keeps activity focus and expanded details across a poll", async () => {
    const now = Date.now();
    const stopped = {
      timestamp_ms: now - 1000,
      bot: "Nova",
      tool: "run_exec",
      result: "paused",
      error: "You stopped this command before it started.",
    };
    const { app, setActivity } = setup(snapshot(), [stopped]);
    await tick();
    const more = document.querySelector(".actMore");
    more.click();
    more.focus();
    setActivity([
      {
        timestamp_ms: now,
        bot: "Atlas",
        tool: "screenshot",
        result: "ok",
        error: null,
      },
      stopped,
    ]);
    await app.refresh();
    await tick();
    const again = document.querySelector(".actMore");
    expect(again).toBeTruthy();
    expect(document.activeElement).toBe(again);
    expect(again.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("activity").textContent).toContain("Atlas");
  });

  it("confirms before unpairing", async () => {
    const { app, calls } = setup(snapshot());
    await tick();
    app.openSettings();
    document.getElementById("unpairBtn").click();
    await tick();
    const dialog = document.getElementById("confirmDialog");
    expect(dialog.open).toBe(true);
    expect(document.getElementById("confirmMessage").textContent).toContain(
      "removes its local credentials"
    );
    document.getElementById("confirmCancelBtn").click();
    await tick();
    expect(calls.some((call) => call.command === "unpair")).toBe(false);

    document.getElementById("unpairBtn").click();
    await tick();
    document.getElementById("confirmOkBtn").click();
    await tick();
    expect(calls.some((call) => call.command === "unpair")).toBe(true);
  });

  it("shows the Full Disk Access step before pairing", async () => {
    setup(snapshot({ paired: false, show_full_disk_access_step: true }));
    await tick();
    expect(document.getElementById("fdaView").hidden).toBe(false);
    expect(document.getElementById("mainView").hidden).toBe(true);
    expect(document.getElementById("panel").dataset.tone).toBe("apricot");
    expect(document.getElementById("panelActions").textContent).toContain(
      "Open System Settings"
    );
  });

  it("shows the pairing form after Not now", async () => {
    const { calls } = setup(
      snapshot({ paired: false, show_full_disk_access_step: true })
    );
    await tick();
    document.getElementById("notNowFdaBtn").click();
    await tick();
    expect(calls.some((call) => call.command === "dismiss_full_disk_access_step")).toBe(
      true
    );
    expect(document.getElementById("pairView").hidden).toBe(false);
    expect(document.getElementById("fdaView").hidden).toBe(true);
  });
});
