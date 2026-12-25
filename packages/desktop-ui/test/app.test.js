import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createApp } from "../../../crates/tinybots-node/ui/app.js";
import { settings, snapshot } from "./fixtures.js";

const html = fs.readFileSync(
  path.resolve(process.cwd(), "../../crates/tinybots-node/ui/index.html"),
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

function setup(initialState, initialActivity = [], options = {}) {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.head.innerHTML = parsed.head.innerHTML;
  document.body.innerHTML = parsed.body.innerHTML;
  let state = initialState;
  let activity = initialActivity;
  const grantOnRequest = options.grantOnRequest !== false;
  const calls = [];
  const invoke = vi.fn(async (command, args) => {
    calls.push({ command, args });
    switch (command) {
      case "get_state":
      case "refresh_permissions":
        return state;
      case "recent_activity":
        return activity;
      case "bot_presence":
        return options.presence || [];
      case "get_version":
        return "0.1.0";
      case "get_about":
        return { version: "0.1.0", notices: "Notices text" };
      case "save_settings":
        state = { ...state, settings: args.settings };
        return state;
      case "request_accessibility":
        if (options.requestError) throw new Error(options.requestError);
        if (grantOnRequest) {
          state = {
            ...state,
            permissions: { ...state.permissions, accessibility: true },
          };
        }
        return state;
      case "request_screen_recording":
        if (options.requestError) throw new Error(options.requestError);
        if (grantOnRequest) {
          state = {
            ...state,
            permissions: { ...state.permissions, screen_recording: true },
          };
        }
        return state;
      case "reopen_app":
        return undefined;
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
  const app = createApp({
    doc: document,
    win: window,
    invoke,
    invokeWindow: options.invokeWindow,
  });
  running.push(app);
  app.start();
  return {
    app,
    calls,
    invoke,
    invokeWindow: options.invokeWindow,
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
    expect(document.getElementById("tile-agents-state").textContent).toBe("Off");
    expect(document.getElementById("activity").textContent).toContain("Nothing yet.");
    expect(document.getElementById("panelActions").textContent).toContain("Stop all bots");
  });

  it("labels a test copy and never labels the installed app", async () => {
    const view = setup(snapshot());
    await tick();
    const banner = document.getElementById("testBuildBanner");
    expect(banner.hidden).toBe(true);
    view.app.stop();
    setup(snapshot({ test_build: true, paired: false }));
    await tick();
    expect(document.getElementById("testBuildBanner").hidden).toBe(false);
    expect(document.getElementById("testBuildBanner").textContent).toContain("Test copy");
  });

  it("moves the window from the panel and stage but not from controls", async () => {
    const invokeWindow = vi.fn(async () => {});
    setup(snapshot(), [], { invokeWindow });
    await tick();
    const headline = document.getElementById("panelHeadline");
    headline.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, detail: 1, clientX: 120, clientY: 120 })
    );
    expect(invokeWindow).toHaveBeenCalledWith("start_dragging");

    invokeWindow.mockClear();
    document.getElementById("tile-files").dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, detail: 1, clientX: 120, clientY: 120 })
    );
    expect(invokeWindow).not.toHaveBeenCalled();

    invokeWindow.mockClear();
    document.getElementById("activity").dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, detail: 1, clientX: 120, clientY: 320 })
    );
    expect(invokeWindow).not.toHaveBeenCalled();
  });

  it("zooms on a top-band double-click only", async () => {
    const invokeWindow = vi.fn(async () => {});
    setup(snapshot(), [], { invokeWindow });
    await tick();
    document.getElementById("stageScroll").dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, button: 0, clientX: 500, clientY: 10 })
    );
    expect(invokeWindow).toHaveBeenCalledWith("internal_toggle_maximize");

    invokeWindow.mockClear();
    document.getElementById("panelHeadline").dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, button: 0, clientX: 120, clientY: 120 })
    );
    expect(invokeWindow).not.toHaveBeenCalled();
  });

  it("opens a detail view from the keyboard and returns focus to its tile on back", async () => {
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

  it("does not draw the Back focus ring after a mouse click", async () => {
    setup(snapshot());
    await tick();
    document.getElementById("tile-files").dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 1 })
    );
    expect(document.activeElement.id).toBe("detailTitle");
    expect(document.activeElement.id).not.toBe("backBtn");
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

  it("keeps the Allow button useful after a refusal and shows the switch hint", async () => {
    const { calls } = setup(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "needs_permission", reason: null, driver_problem: null },
        permissions: {
          accessibility: false,
          screen_recording: false,
          full_disk_access: true,
        },
      }),
      [],
      { grantOnRequest: false }
    );
    await tick();
    expect(document.getElementById("panelHint").hidden).toBe(true);

    document.querySelector('[data-action="allow_accessibility"]').click();
    await tick();
    expect(
      calls.filter((call) => call.command === "request_accessibility").length
    ).toBe(1);
    const hint = document.getElementById("panelHint");
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toContain("Switch on tinybots in the list");
    expect(hint.textContent).toContain("turn it off and on again");

    // macOS returns false silently after the first refusal; the button still
    // asks again instead of doing nothing.
    document.querySelector('[data-action="allow_accessibility"]').click();
    await tick();
    expect(
      calls.filter((call) => call.command === "request_accessibility").length
    ).toBe(2);
  });

  it("offers Reopen tinybots for Screen Recording only after returning still off", async () => {
    const { calls } = setup(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "needs_permission", reason: null, driver_problem: null },
        permissions: {
          accessibility: true,
          screen_recording: false,
          full_disk_access: true,
        },
      }),
      [],
      { grantOnRequest: false }
    );
    await tick();
    document.getElementById("tile-screen").click();
    const allow = document.querySelector('[data-focus-key="allow-screen-recording"]');
    expect(allow).toBeTruthy();
    allow.click();
    await tick();
    const detail = document.getElementById("detailBody");
    expect(detail.textContent).toContain("Switch on tinybots in the list");
    expect(detail.textContent).toContain("turn it off and on again");
    expect(detail.textContent).not.toContain("reopen tinybots");
    expect(document.querySelector('[data-focus-key="reopen-allow-screen-recording"]')).toBeNull();

    window.dispatchEvent(new Event("focus"));
    await tick();
    await tick();
    expect(detail.textContent).toContain("reopen tinybots");
    expect(detail.textContent).not.toContain("turn it off and on again");
    expect(document.getElementById("panelHint").textContent).toContain("reopen tinybots");
    const reopen = document.querySelector('[data-focus-key="reopen-allow-screen-recording"]');
    expect(reopen).toBeTruthy();
    reopen.click();
    await tick();
    expect(calls.some((call) => call.command === "reopen_app")).toBe(true);
  });

  it("turns the panel green again when the window returns with both permissions on", async () => {
    const granted = snapshot({
      settings: settings({ screen: { enabled: true } }),
      screen: { state: "ready", reason: null, driver_problem: null },
      permissions: {
        accessibility: true,
        screen_recording: true,
        full_disk_access: true,
      },
    });
    const { setState } = setup(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "needs_permission", reason: null, driver_problem: null },
        permissions: {
          accessibility: true,
          screen_recording: false,
          full_disk_access: true,
        },
      }),
      [],
      { grantOnRequest: false }
    );
    await tick();
    document.querySelector('[data-action="allow_screen_recording"]').click();
    await tick();
    expect(document.getElementById("panelHint").hidden).toBe(false);

    setState(granted);
    window.dispatchEvent(new Event("focus"));
    await tick();
    await tick();
    expect(document.getElementById("panel").dataset.tone).toBe("mint");
    expect(document.getElementById("panelHint")).toBeNull();
    expect(document.querySelector('[data-action="allow_screen_recording"]')).toBeNull();
  });

  it("shows a plain error when System Settings cannot be opened", async () => {
    const message =
      "Could not open System Settings. Open System Settings → Privacy & Security → Screen Recording yourself.";
    setup(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "needs_permission", reason: null, driver_problem: null },
        permissions: {
          accessibility: true,
          screen_recording: false,
          full_disk_access: true,
        },
      }),
      [],
      { grantOnRequest: false, requestError: message }
    );
    await tick();
    document.querySelector('[data-action="allow_screen_recording"]').click();
    await tick();
    const toast = document.getElementById("globalMessage");
    expect(toast.hidden).toBe(false);
    expect(document.getElementById("globalMessageText").textContent).toContain(
      "Privacy & Security → Screen Recording"
    );
  });

  it("marks Files Limited when Full Disk Access is off and opens its row", async () => {
    const { app, setState } = setup(
      snapshot({
        permissions: {
          accessibility: true,
          screen_recording: true,
          full_disk_access: false,
        },
      })
    );
    await tick();
    const tile = document.getElementById("tile-files");
    expect(document.getElementById("tile-files-state").textContent).toBe("Limited");
    expect(tile.className).toContain("warn");
    expect(tile.getAttribute("aria-label")).toBe("Files: Limited");
    tile.click();
    const body = document.getElementById("detailBody");
    expect(body.textContent).toContain("Full Disk Access is off");
    expect(body.textContent).toContain("Desktop, Documents and Mail");
    const open = body.querySelector('[data-focus-key="open-fda"]');
    expect(open).toBeTruthy();
    expect(open.textContent).toBe("Open System Settings");

    setState(
      snapshot({
        permissions: {
          accessibility: true,
          screen_recording: true,
          full_disk_access: true,
        },
      })
    );
    await app.refresh();
    await tick();
    expect(document.getElementById("tile-files-state").textContent).toBe("2 blocked");
    expect(tile.className).not.toContain("warn");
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
        count: 4,
      },
    ]);
    await app.refresh();
    await tick();
    const activity = document.getElementById("activity");
    expect(activity.textContent).toContain("Ran a command");
    expect(activity.textContent).toContain("Atlas, stopped by you");
    expect(activity.textContent).toContain("Used the screen · 4 times");
    expect(document.getElementById("activityTitle").textContent).toBe(
      "What they did today"
    );
    expect(activity.querySelector(".day")).toBeNull();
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

  it("accepts one pasted pairing link and keeps the two-field fallback", async () => {
    const { calls } = setup(snapshot({ paired: false }));
    await tick();
    expect(document.getElementById("pairTitle").textContent).toBe("Pair this Mac");
    expect(
      document.querySelector('label[for="pairingLink"]').textContent
    ).toBe("Pairing link");
    expect(document.getElementById("hubAddress")).toBeTruthy();
    expect(document.getElementById("pairingCode")).toBeTruthy();

    const link = "https://hub.example.com/#pair=K7M9-Q2X4-8RTV";
    document.getElementById("pairingLink").value = link;
    document.getElementById("pairForm").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await tick();
    const pairCall = calls.find((call) => call.command === "pair");
    expect(pairCall.args).toEqual({ hubAddress: link, code: "" });
  });

  it("keeps Stop reachable while pairing waits on the keychain", async () => {
    const { invoke } = setup(snapshot({ paired: false }));
    await tick();
    let resolvePair;
    invoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePair = resolve;
        })
    );
    document.getElementById("hubAddress").value = "https://hub.example.com";
    document.getElementById("pairingCode").value = "K7M9-Q2X4-8RTV";
    document.getElementById("pairForm").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await tick();
    const stop = document.querySelector('[data-action="stop"]');
    expect(stop).toBeTruthy();
    expect(stop.disabled).toBe(false);
    resolvePair(snapshot({ paired: true }));
    await tick();
  });

  it("keeps Stop reachable while unpair waits on the keychain", async () => {
    const { app, invoke } = setup(snapshot());
    await tick();
    app.openSettings();
    let resolveUnpair;
    invoke.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUnpair = resolve;
        })
    );
    document.getElementById("unpairBtn").click();
    await tick();
    document.getElementById("confirmOkBtn").click();
    await tick();
    const stop = document.querySelector('[data-action="stop"]');
    expect(stop).toBeTruthy();
    expect(stop.disabled).toBe(false);
    resolveUnpair(snapshot({ paired: false }));
    await tick();
  });

  it("keeps Stop in place and disabled while a stop is pending", async () => {
    const { invoke } = setup(snapshot());
    await tick();
    let rejectStop;
    invoke.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectStop = reject;
        })
    );
    document.querySelector('[data-action="stop"]').click();
    await tick();
    const pending = document.querySelector('[data-action="stop"]');
    expect(pending).toBeTruthy();
    expect(pending.disabled).toBe(true);
    rejectStop(new Error("Keychain is busy."));
    await tick();
    await tick();
    const after = document.querySelector('[data-action="stop"]');
    expect(after).toBeTruthy();
    expect(after.disabled).toBe(false);
    expect(document.getElementById("globalMessageText").textContent).toContain(
      "Keychain is busy."
    );
  });

  it("shows a failed command save in the rebuilt detail", async () => {
    const { app, invoke } = setup(snapshot());
    await tick();
    app.openDetail("commands");
    const form = document.querySelector("#detailBody form");
    const input = form.querySelector("input");
    input.value = "git";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    invoke.mockRejectedValueOnce(new Error("The disk is full."));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await tick();
    await tick();
    const message = document.querySelector('[data-message="commands"]');
    expect(message).toBeTruthy();
    expect(message.textContent).toBe("The disk is full.");
    expect(message.className).toContain("error");
  });

  it("drops the duplicate Today label but keeps older day headings", async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    yesterday.setHours(12, 0, 0, 0);
    const { app, setActivity } = setup(snapshot());
    await tick();
    setActivity([]);
    await app.refresh();
    expect(document.getElementById("activityTitle").textContent).toBe(
      "What they did today"
    );
    setActivity([
      {
        timestamp_ms: yesterday.getTime(),
        bot: "Atlas",
        tool: "fs_read",
        result: "ok",
        error: null,
      },
    ]);
    await app.refresh();
    expect(document.getElementById("activityTitle").textContent).toBe("What they did");
    expect(document.querySelector("#activity .day").textContent).toBe("Yesterday");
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

  it("keeps the Full Disk Access action only in the left panel", async () => {
    setup(snapshot({ paired: false, show_full_disk_access_step: true }));
    await tick();
    expect(document.getElementById("fdaStepTitle").textContent).toBe(
      "Three quick steps"
    );
    expect(
      [...document.querySelectorAll("#fdaView button")].some(
        (button) => button.textContent === "Open System Settings"
      )
    ).toBe(false);
    expect(document.querySelector('#panelActions [data-action="open_fda"]')).toBeTruthy();
    expect(document.getElementById("notNowFdaBtn").textContent).toBe("Not now");
  });

  it("uses distinct right-hand pairing words and keeps one Reload", async () => {
    const { app } = setup(
      snapshot({ paired: false, show_full_disk_access_step: false })
    );
    await tick();
    expect(document.getElementById("pairTitle").textContent).toBe(
      "Pair this Mac"
    );
    expect(document.getElementById("pairBtn").textContent).toBe("Pair this Mac");

    app.stop();
    const broken = setup(snapshot({ settings_broken: true }));
    await tick();
    expect(document.getElementById("brokenBanner").querySelector("button")).toBeNull();
    expect(
      document.querySelector('#panelActions [data-action="reload_settings"]')
    ).toBeTruthy();
    broken.app.stop();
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

describe("updates", () => {
  const view = (overrides) => ({
    status: "idle",
    current_version: "0.2.0",
    available_version: null,
    notes: null,
    message: null,
    error: null,
    progress: null,
    supported: true,
    manual: false,
    from_web: false,
    ...overrides,
  });

  async function startWith(update, state = snapshot()) {
    const current = { view: update };
    const context = setup(state);
    const original = context.invoke.getMockImplementation();
    context.invoke.mockImplementation(async (command, args) => {
      if (command === "get_update_state") return current.view;
      if (command === "dismiss_update") {
        current.view = { ...current.view, manual: false };
        return current.view;
      }
      return original(command, args);
    });
    await context.app.start();
    await tick();
    return { ...context, current };
  }

  const dialog = () => document.getElementById("updateDialog");

  it("keeps the answer of a menu bar check on screen until dismissed, every time", async () => {
    const upToDate = view({
      status: "up_to_date",
      manual: true,
      message: "tinybots 0.2.0 is up to date.",
    });
    const context = await startWith(upToDate, snapshot({ paired: false }));
    for (let round = 0; round < 2; round += 1) {
      context.current.view = upToDate;
      await context.app.refresh();
      expect(dialog().open).toBe(true);
      expect(dialog().textContent).toContain("tinybots 0.2.0 is up to date.");
      document.getElementById("updateOkBtn").click();
      await tick();
      expect(dialog().open).toBe(false);
    }
  });

  it("stays quiet after a background check", async () => {
    await startWith(view({ status: "up_to_date" }));
    expect(dialog().open).toBeFalsy();
  });

  it("says that an update was started from the web, without buttons", async () => {
    const context = await startWith(
      view({ status: "waiting", available_version: "0.3.0", from_web: true }),
    );
    expect(dialog().open).toBe(true);
    expect(dialog().textContent).toContain("Started from the tinybots web app.");
    expect(dialog().textContent).toContain("Waiting for bot work to finish");
    expect(document.getElementById("updateInstallBtn").hidden).toBe(true);
    context.current.view = view({
      status: "restarting",
      available_version: "0.3.0",
      from_web: true,
    });
    await context.app.refresh();
    expect(dialog().textContent).toContain("Restarting tinybots");
  });
});

describe("the bot character", () => {
  it("shows the idle character, then the working bot with its pill and count", async () => {
    setup(snapshot());
    await tick();
    expect(document.querySelector("#actorFrame .botActor").dataset.mode).toBe("idle");
    expect(document.getElementById("actorPill").hidden).toBe(true);

    for (const app of running.splice(0)) app.stop();
    const presence = [
      { id: "b1", name: "Sunny", avatar: "mint-deep", busy: true, idle_ms: 0 },
      { id: "b2", name: "Pip", avatar: "honey", busy: true, idle_ms: 0 },
    ];
    setup(snapshot(), [], { presence });
    await tick();
    expect(document.querySelector("#actorFrame .botActor").dataset.mode).toBe("working");
    expect(document.getElementById("actorPillText").textContent).toBe("Working · Sunny");
    expect(document.getElementById("actorPlus").textContent).toBe("+1");
  });
});

describe("the character off the mint pane", () => {
  const actor = () => document.querySelector("#actorFrame .botActor");
  const paused = () => document.getElementById("panelHero").dataset.actorPaused;

  it.each([
    ["pairing", { paired: false }, "idle", "false"],
    ["offline", { connected: false }, "working", "false"],
    ["paused", { paused: true }, "idle", "true"],
    ["an error", { key_status: "unavailable" }, "idle", "true"],
    ["broken settings", { settings_broken: true }, "idle", "true"],
  ])("stands in %s", async (_name, overrides, mode, still) => {
    setup(snapshot(overrides));
    await tick();
    expect(document.getElementById("panelHero").hidden).toBe(false);
    expect(actor().dataset.mode).toBe(mode);
    expect(actor().dataset.bot).toBe("mint-deep");
    expect(paused()).toBe(still);
    expect(document.getElementById("actorPill").hidden).toBe(true);
  });

  it("is working while the window starts up", () => {
    setup(snapshot());
    expect(document.getElementById("panelHeadline").textContent).toBe("Starting…");
    expect(actor().dataset.mode).toBe("working");
  });
});
