import { describe, expect, it } from "vitest";
import {
  activityBotLine,
  activityGroups,
  activityView,
  canStartWindowDrag,
  activityIcon,
  activityLabel,
  activityReason,
  activityRowTitle,
  dayLabel,
  joinNames,
  localDayKey,
  localDayStarts,
  missingScreenPermissions,
  panelState,
  settingValue,
  tileStatus,
  tileTone,
} from "../../../crates/tinybots-node/ui/state.js";
import { settings, snapshot } from "./fixtures.js";

const ids = (panel) => panel.actions.map((action) => action.id);

describe("left panel state", () => {
  it("starts neutral while loading", () => {
    const panel = panelState(null);
    expect(panel.tone).toBe("neutral");
    expect(panel.headline).toBe("Starting…");
    expect(panel.actions).toEqual([]);
    expect(panel.showTiles).toBe(false);
  });

  it("puts the Full Disk Access step first, in apricot", () => {
    const panel = panelState(
      snapshot({ paired: false, show_full_disk_access_step: true })
    );
    expect(panel.tone).toBe("apricot");
    expect(panel.view).toBe("fda");
    expect(ids(panel)).toEqual(["open_fda"]);
    expect(panel.showTiles).toBe(false);
  });

  it("is neutral and unpaired before pairing", () => {
    const panel = panelState(snapshot({ paired: false }), { busy: false });
    expect(panel.tone).toBe("neutral");
    expect(panel.headline).toBe("Connect this Mac.");
    expect(panel.showTiles).toBe(false);
    expect(panel.view).toBe("pair");
    expect(ids(panel)).toEqual([]);
  });

  it("keeps Stop usable while pairing waits on the keychain", () => {
    const panel = panelState(snapshot({ paired: false }), { busy: true });
    expect(ids(panel)).toEqual(["stop"]);
    expect(panel.actions[0].primary).toBe(true);
  });

  it("asks for keychain access in apricot and keeps Stop reachable", () => {
    const panel = panelState(snapshot({ key_status: "unavailable", key_error: "denied" }));
    expect(panel.tone).toBe("apricot");
    expect(ids(panel)).toEqual(["retry_key", "stop"]);
    expect(panel.actions[0].primary).toBe(true);
    expect(panel.actions[1].primary).toBe(false);

    const pending = panelState(snapshot({ key_status: "pending" }));
    expect(pending.tone).toBe("apricot");
    expect(pending.headline).toBe("Answer the macOS dialog.");
    expect(ids(pending)).toEqual(["stop"]);
  });

  it("offers Resume too when paused combines with a key problem", () => {
    for (const key_status of ["unavailable", "pending"]) {
      const panel = panelState(snapshot({ key_status, paused: true }));
      expect(panel.tone).toBe("apricot");
      expect(ids(panel)).toContain("resume");
      expect(ids(panel)).not.toContain("stop");
    }
  });

  it("stopped is honey with Resume", () => {
    const panel = panelState(snapshot({ paused: true }));
    expect(panel.tone).toBe("honey");
    expect(panel.headline).toBe("Bots are stopped.");
    expect(ids(panel)).toEqual(["resume"]);
  });

  it("explains broken settings with Reload and Stop", () => {
    const panel = panelState(snapshot({ settings_broken: true }));
    expect(panel.tone).toBe("apricot");
    expect(ids(panel)).toEqual(["reload_settings", "stop"]);
  });

  it("is neutral while offline and never mint", () => {
    const panel = panelState(
      snapshot({ connected: false, working_bots: ["Atlas"] })
    );
    expect(panel.tone).toBe("neutral");
    expect(panel.headline).toBe("Reconnecting…");
    expect(ids(panel)).toEqual(["stop"]);
    expect(panel.actions[0].primary).toBe(true);
  });

  it("names missing screen permissions and offers one Allow at a time", () => {
    const both = panelState(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "needs_permission", reason: null, driver_problem: null },
        permissions: { accessibility: false, screen_recording: false, full_disk_access: true },
      })
    );
    expect(both.tone).toBe("apricot");
    expect(both.headline).toBe("Bots can’t click or see.");
    expect(both.body).toContain("Accessibility and Screen Recording");
    expect(ids(both)).toEqual(["allow_accessibility", "stop"]);

    const ax = panelState(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "needs_permission", reason: null, driver_problem: null },
        permissions: { accessibility: false, screen_recording: true, full_disk_access: true },
      })
    );
    expect(ax.headline).toBe("Bots can’t click or type.");
    expect(ids(ax)).toEqual(["allow_accessibility", "stop"]);

    const sr = panelState(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "needs_permission", reason: null, driver_problem: null },
        permissions: { accessibility: true, screen_recording: false, full_disk_access: true },
      })
    );
    expect(sr.headline).toBe("Bots can’t see your screen.");
    expect(ids(sr)).toEqual(["allow_screen_recording", "stop"]);
  });

  it("does not offer macOS permission steps on Windows or Linux", () => {
    const panel = panelState(
      snapshot({
        is_macos: false,
        platform: "windows",
        settings: settings({ screen: { enabled: true } }),
        screen: {
          state: "failed",
          reason:
            "No signed-in Windows desktop session was found, so screen control is not offered. Sign in to the desktop and try again; Files and Commands still work.",
          driver_problem: null,
        },
        permissions: { accessibility: false, screen_recording: false, full_disk_access: false },
        show_full_disk_access_step: false,
      })
    );
    expect(panel.tone).toBe("apricot");
    expect(panel.headline).toBe("Screen couldn’t start.");
    expect(panel.body).not.toContain("macOS");
    expect(ids(panel)).toEqual(["open_screen", "stop"]);

    const unavailable = panelState(
      snapshot({
        is_macos: false,
        platform: "linux",
        settings: settings({ screen: { enabled: true } }),
        screen: {
          state: "needs_permission",
          reason: "Screen control is unavailable in this Wayland session.",
          driver_problem: null,
        },
        permissions: { accessibility: false, screen_recording: false, full_disk_access: false },
      })
    );
    expect(unavailable.headline).toBe("Screen isn’t available here.");
    expect(unavailable.body).toContain("Wayland");
    expect(ids(unavailable)).toEqual(["open_screen", "stop"]);
  });

  it("keeps an unavailable screen calm and out of the warning path", () => {
    const unavailable = snapshot({
      is_macos: false,
      platform: "linux",
      settings: settings({ screen: { enabled: true } }),
      screen: {
        state: "unavailable",
        reason:
          "Screen control is unavailable in this Wayland session. This Linux preview only controls the screen on an X11 desktop; Files and Commands still work.",
        driver_problem: null,
      },
      permissions: { accessibility: false, screen_recording: false, full_disk_access: false },
    });
    expect(tileStatus(unavailable, "screen")).toBe("Unavailable");
    expect(tileTone(unavailable, "screen")).toBe("neutral");

    const panel = panelState(unavailable);
    expect(panel.tone).toBe("neutral");
    expect(panel.key).toBe("screen_unavailable");
    expect(panel.headline).toBe("Screen isn’t available here.");
    expect(panel.body).toContain("Wayland");
    expect(ids(panel)).toEqual(["stop"]);
    expect(ids(panel)).not.toContain("allow_accessibility");
    expect(ids(panel)).not.toContain("allow_screen_recording");
    expect(ids(panel)).not.toContain("open_screen");

    // The rest of the window still reports that Files and Commands work.
    expect(tileStatus(unavailable, "files")).toBe("2 blocked");
    expect(tileStatus(unavailable, "commands")).toBe("On");
  });

  it("points a failed driver at the Screen detail while keeping Stop", () => {
    const panel = panelState(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "failed", reason: "driver exited", driver_problem: "driver exited with code 1" },
      })
    );
    expect(panel.tone).toBe("apricot");
    expect(panel.headline).toBe("Screen couldn’t start.");
    expect(ids(panel)).toEqual(["open_screen", "stop"]);
  });

  it("does not warn for a driver that is merely starting", () => {
    const panel = panelState(
      snapshot({
        settings: settings({ screen: { enabled: true } }),
        screen: { state: "starting", reason: null, driver_problem: null },
        permissions: { accessibility: false, screen_recording: false, full_disk_access: true },
      })
    );
    expect(panel.tone).toBe("mint");
    expect(panel.headline).toBe("Bots can use this Mac.");
  });

  it("does not turn apricot for missing Full Disk Access alone", () => {
    const panel = panelState(
      snapshot({
        permissions: { accessibility: true, screen_recording: true, full_disk_access: false },
      })
    );
    expect(panel.tone).toBe("mint");
    expect(panel.headline).toBe("Bots can use this Mac.");
    expect(tileStatus(
      snapshot({ permissions: { accessibility: true, screen_recording: true, full_disk_access: false } }),
      "files"
    )).toBe("Limited");
    expect(tileTone(
      snapshot({ permissions: { accessibility: true, screen_recording: true, full_disk_access: false } }),
      "files"
    )).toBe("warn");
  });

  it("keeps Files Limited from outranking off, stopped or connection states", () => {
    const limited = (overrides = {}) =>
      snapshot({
        permissions: { accessibility: true, screen_recording: true, full_disk_access: false },
        ...overrides,
      });
    expect(tileStatus(limited(), "files")).toBe("Limited");
    expect(tileStatus(limited({ settings: settings({ files: { enabled: false, deny: [] } }) }), "files")).toBe("Off");
    expect(tileTone(limited({ settings: settings({ files: { enabled: false, deny: [] } }) }), "files")).toBe("off");
    expect(tileTone(limited({ paired: false }), "files")).toBe("neutral");
    expect(tileTone(limited({ paused: true }), "files")).toBe("neutral");
    expect(tileTone(limited({ connected: false }), "files")).toBe("neutral");
    expect(tileTone(limited({ key_status: "unavailable" }), "files")).toBe("neutral");
    expect(tileTone(limited({ settings_broken: true }), "files")).toBe("neutral");
    expect(tileTone(limited({ show_full_disk_access_step: true }), "files")).toBe("neutral");

    const granted = snapshot({
      permissions: { accessibility: true, screen_recording: true, full_disk_access: true },
    });
    expect(tileStatus(granted, "files")).toBe("2 blocked");
    expect(tileTone(granted, "files")).toBe("on");
    expect(
      tileStatus(
        snapshot({
          is_macos: false,
          permissions: { accessibility: false, screen_recording: false, full_disk_access: false },
        }),
        "files"
      )
    ).toBe("2 blocked");
  });

  it("says which bot is using the Mac", () => {
    const one = panelState(snapshot({ working_bots: ["Atlas"] }));
    expect(one.tone).toBe("mint");
    expect(one.headline).toBe("Atlas is using this Mac.");
    expect(ids(one)).toEqual(["stop"]);

    const several = panelState(snapshot({ working_bots: ["Atlas", "Nova", "Orbit"] }));
    expect(several.tone).toBe("mint");
    expect(several.headline).toBe("3 bots are using this Mac.");
    expect(several.body).toBe("Atlas, Nova and Orbit.");
  });

  it("is mint and quiet when online", () => {
    const panel = panelState(snapshot());
    expect(panel.tone).toBe("mint");
    expect(panel.headline).toBe("Bots can use this Mac.");
    expect(panel.body).toBe("Nothing is running right now.");
    expect(ids(panel)).toEqual(["stop"]);
    expect(panel.actions[0].primary).toBe(true);
  });

  it("keeps first-match priority across combinations", () => {
    const keyStates = ["ready", "unavailable", "pending"];
    const screenStates = ["off", "starting", "ready", "needs_permission", "failed"];
    let checked = 0;
    for (const paired of [false, true]) {
      for (const paused of [false, true]) {
        for (const connected of [false, true]) {
          for (const key_status of keyStates) {
            for (const settings_broken of [false, true]) {
              for (const screenEnabled of [false, true]) {
                for (const accessibility of [false, true]) {
                  for (const screen_recording of [false, true]) {
                    for (const screen_state of screenStates) {
                      for (const working of [[], ["Bot A"]]) {
                        const panel = panelState(
                          snapshot({
                            paired,
                            paused,
                            connected,
                            key_status,
                            settings_broken,
                            working_bots: working,
                            settings: settings({ screen: { enabled: screenEnabled } }),
                            screen: { state: screen_state, reason: null, driver_problem: null },
                            permissions: {
                              accessibility,
                              screen_recording,
                              full_disk_access: true,
                            },
                          })
                        );
                        checked += 1;
                        expect(["neutral", "mint", "apricot", "honey"]).toContain(panel.tone);
                        expect(panel.headline.length).toBeGreaterThan(0);
                        expect(panel.body.length).toBeGreaterThan(0);
                        if (panel.tone === "mint") {
                          expect(paired).toBe(true);
                          expect(paused).toBe(false);
                          expect(connected).toBe(true);
                          expect(key_status).toBe("ready");
                          expect(settings_broken).toBe(false);
                        }
                        const stop = panel.actions.some((action) => action.id === "stop");
                        if (paired && !paused) expect(stop).toBe(true);
                        else expect(stop).toBe(false);
                        if (paired && paused && (key_status === "unavailable" || key_status === "pending")) {
                          expect(panel.actions.some((action) => action.id === "resume")).toBe(true);
                        }
                        if (!paired) expect(panel.showTiles).toBe(false);
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    expect(checked).toBe(3840);
  });
});

describe("window drag targets", () => {
  it("drags the panel and tile gaps but not controls", () => {
    const aside = document.createElement("aside");
    aside.dataset.windowDrag = "true";
    const headline = document.createElement("h1");
    headline.textContent = "Bots can use this Mac.";
    aside.appendChild(headline);
    expect(canStartWindowDrag(headline)).toBe(true);

    const button = document.createElement("button");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    svg.appendChild(path);
    button.appendChild(svg);
    aside.appendChild(button);
    expect(canStartWindowDrag(path)).toBe(false);

    const tiles = document.createElement("div");
    tiles.dataset.windowDrag = "true";
    const tile = document.createElement("button");
    tile.textContent = "Screen";
    tiles.appendChild(tile);
    expect(canStartWindowDrag(tiles)).toBe(true);
    expect(canStartWindowDrag(tile)).toBe(false);

    const input = document.createElement("input");
    tiles.appendChild(input);
    expect(canStartWindowDrag(input)).toBe(false);

    const roleSwitch = document.createElement("div");
    roleSwitch.setAttribute("role", "switch");
    tiles.appendChild(roleSwitch);
    expect(canStartWindowDrag(roleSwitch)).toBe(false);

    const tabbable = document.createElement("span");
    tabbable.setAttribute("tabindex", "0");
    tiles.appendChild(tabbable);
    expect(canStartWindowDrag(tabbable)).toBe(false);

    const heading = document.createElement("h2");
    heading.setAttribute("tabindex", "-1");
    tiles.appendChild(heading);
    expect(canStartWindowDrag(heading)).toBe(true);
  });

  it("leaves selectable text, lists and dialog content alone", () => {
    const stage = document.createElement("div");
    stage.dataset.windowDrag = "true";
    const pathText = document.createElement("code");
    pathText.dataset.windowDrag = "false";
    pathText.textContent = "~/notes.txt";
    stage.appendChild(pathText);
    expect(canStartWindowDrag(pathText)).toBe(false);

    const list = document.createElement("ul");
    list.dataset.windowDrag = "false";
    const item = document.createElement("li");
    item.textContent = "Ran a command";
    list.appendChild(item);
    stage.appendChild(list);
    expect(canStartWindowDrag(item)).toBe(false);

    const dialog = document.createElement("dialog");
    dialog.dataset.windowDrag = "true";
    const title = document.createElement("h2");
    title.textContent = "Unpair this Mac?";
    const message = document.createElement("p");
    message.dataset.windowDrag = "false";
    const cancel = document.createElement("button");
    dialog.append(title, message, cancel);
    expect(canStartWindowDrag(title)).toBe(true);
    expect(canStartWindowDrag(message)).toBe(false);
    expect(canStartWindowDrag(cancel)).toBe(false);
  });

  it("never starts a drag on a scrollbar", () => {
    const scroller = document.createElement("div");
    scroller.dataset.windowDrag = "true";
    Object.defineProperties(scroller, {
      clientWidth: { value: 100, configurable: true },
      clientHeight: { value: 100, configurable: true },
      scrollWidth: { value: 100, configurable: true },
      scrollHeight: { value: 200, configurable: true },
    });
    scroller.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 110,
      height: 100,
      right: 110,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON() {},
    });
    expect(canStartWindowDrag(scroller, { clientX: 105, clientY: 50 })).toBe(false);
    expect(canStartWindowDrag(scroller, { clientX: 50, clientY: 50 })).toBe(true);

    const overlay = document.createElement("div");
    overlay.dataset.windowDrag = "true";
    Object.defineProperties(overlay, {
      clientWidth: { value: 100, configurable: true },
      clientHeight: { value: 100, configurable: true },
      scrollWidth: { value: 100, configurable: true },
      scrollHeight: { value: 200, configurable: true },
    });
    overlay.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 100,
      height: 100,
      right: 100,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON() {},
    });
    expect(canStartWindowDrag(overlay, { clientX: 95, clientY: 50 })).toBe(false);
    expect(canStartWindowDrag(overlay, { clientX: 50, clientY: 50 })).toBe(true);
  });
});

describe("tiles", () => {
  it("uses plain status text", () => {
    expect(tileStatus(snapshot(), "files")).toBe("2 blocked");
    expect(tileStatus(snapshot(), "commands")).toBe("On");
    expect(
      tileStatus(
        snapshot({
          settings: settings({ agents: { codex: true, claude: false, timeout_min: 30 } }),
          codex_found: false,
        }),
        "agents"
      )
    ).toBe("Not found");
    expect(
      tileStatus(
        snapshot({ settings: settings({ agents: { codex: true, claude: false, timeout_min: 30 } }) }),
        "agents"
      )
    ).toBe("Codex");
    expect(
      tileStatus(
        snapshot({ settings: settings({ agents: { codex: true, claude: true, timeout_min: 30 } }) }),
        "agents"
      )
    ).toBe("Codex · Claude");
    expect(
      tileStatus(
        snapshot({
          settings: settings({
            agents: {
              codex: false,
              claude: false,
              antigravity: true,
              opencode: true,
              pi: false,
              timeout_min: 30,
            },
          }),
        }),
        "agents"
      )
    ).toBe("Antigravity · opencode");
    expect(
      tileStatus(
        snapshot({
          settings: settings({
            agents: {
              codex: true,
              claude: true,
              antigravity: true,
              opencode: false,
              pi: false,
              timeout_min: 30,
            },
          }),
        }),
        "agents"
      )
    ).toBe("3 on");
    expect(
      tileTone(
        snapshot({
          settings: settings({
            agents: {
              codex: false,
              claude: false,
              antigravity: true,
              opencode: true,
              pi: true,
              timeout_min: 30,
            },
          }),
          pi_found: false,
        }),
        "agents"
      )
    ).toBe("warn");
    expect(tileStatus(snapshot(), "agents")).toBe("Off");
    expect(
      tileTone(
        snapshot({
          settings: settings({ agents: { codex: true, claude: false, timeout_min: 30 } }),
          codex_found: false,
        }),
        "agents"
      )
    ).toBe("warn");
    expect(tileTone(snapshot(), "agents")).toBe("off");
    expect(
      tileStatus(
        snapshot({
          settings: settings({ screen: { enabled: true } }),
          permissions: { accessibility: false, screen_recording: true, full_disk_access: true },
        }),
        "screen"
      )
    ).toBe("Not allowed");
    expect(
      tileStatus(
        snapshot({
          settings: settings({ screen: { enabled: true } }),
          screen: { state: "starting", reason: null, driver_problem: null },
        }),
        "screen"
      )
    ).toBe("Starting…");
    expect(
      tileStatus(
        snapshot({
          settings: settings({ screen: { enabled: true } }),
          screen: { state: "failed", reason: null, driver_problem: "bad" },
        }),
        "screen"
      )
    ).toBe("Failed");
  });

  it("only looks ready when the panel says bots can use the Mac", () => {
    expect(tileTone(snapshot(), "files")).toBe("on");
    expect(tileTone(snapshot({ paused: true }), "files")).toBe("neutral");
    expect(tileTone(snapshot({ connected: false }), "files")).toBe("neutral");
    expect(tileTone(snapshot({ key_status: "unavailable" }), "files")).toBe("neutral");
    expect(tileTone(snapshot({ settings_broken: true }), "files")).toBe("neutral");
    expect(
      tileTone(
        snapshot({
          settings_broken: true,
          settings: settings({ files: { enabled: false, deny: [] } }),
        }),
        "files"
      )
    ).toBe("off");
    expect(tileTone(null, "files")).toBe("neutral");
    expect(
      tileTone(
        snapshot({
          settings: settings({ screen: { enabled: true } }),
          screen: { state: "needs_permission", reason: null, driver_problem: null },
          permissions: { accessibility: false, screen_recording: true, full_disk_access: true },
        }),
        "screen"
      )
    ).toBe("warn");
  });

  it("reads settings and missing permissions safely", () => {
    expect(settingValue(snapshot(), "files")).toBe(true);
    expect(settingValue(snapshot(), "screen")).toBe(false);
    expect(missingScreenPermissions(snapshot({ permissions: { accessibility: true, screen_recording: false, full_disk_access: true } }))).toEqual(["screen_recording"]);
  });
});

describe("activity wording", () => {
  it("uses plain words for native and screen tools", () => {
    expect(activityLabel("fs_list")).toBe("Listed a folder");
    expect(activityLabel("fs_read")).toBe("Read a file");
    expect(activityLabel("fs_write")).toBe("Wrote a file");
    expect(activityLabel("run_exec")).toBe("Ran a command");
    expect(activityLabel("agent_codex")).toBe("Used Codex");
    expect(activityLabel("agent_claude")).toBe("Used Claude");
    expect(activityLabel("agent_antigravity")).toBe("Used Antigravity");
    expect(activityLabel("agent_opencode")).toBe("Used opencode");
    expect(activityLabel("agent_pi")).toBe("Used Pi");
    expect(activityLabel("screenshot")).toBe("Used the screen");
    expect(activityLabel("browser_click")).toBe("Used the screen");
    expect(activityLabel("mystery_tool")).toBe("mystery_tool");
    expect(activityIcon("run_exec")).toBe("cli");
    expect(activityIcon("screenshot")).toBe("screen");
    expect(activityIcon("mystery_tool")).toBe("clock");
  });

  it("shows a count on merged rows", () => {
    expect(activityRowTitle({ tool: "screenshot", count: 1 })).toBe(
      "Used the screen"
    );
    expect(activityRowTitle({ tool: "screenshot", count: 14 })).toBe(
      "Used the screen · 14 times"
    );
    expect(activityRowTitle({ tool: "mystery_tool", count: 2 })).toBe(
      "mystery_tool · 2 times"
    );
  });

  it("explains why an action did not run", () => {
    expect(activityReason({ result: "ok" })).toBe("");
    expect(activityReason({ result: "rejected_local" })).toBe(
      "Not allowed by this Mac's settings"
    );
    expect(activityReason({ result: "paused" })).toBe("Stopped by you");
    expect(activityReason({ result: "busy" })).toBe("This Mac was busy");
    expect(activityReason({ result: "too_large" })).toBe("The result was too large");
    expect(activityReason({ result: "cancelled" })).toBe("Stopped while it ran");
    expect(activityReason({ result: "timeout" })).toBe("Took too long");
    expect(activityReason({ result: "odd_result" })).toBe("odd result");
    expect(activityBotLine({ bot: "Atlas", result: "ok" })).toBe("Atlas");
    expect(activityBotLine({ bot: "Nova", result: "paused" })).toBe(
      "Nova, stopped by you"
    );
    expect(activityBotLine({ bot: "Nova", result: "rejected_local" })).toBe(
      "Nova, not allowed by this Mac's settings"
    );
  });

  it("keeps screen repeats separate across local midnight", () => {
    const now = new Date(2026, 11, 20, 12, 0, 0).getTime();
    const before = new Date(2026, 11, 19, 23, 59, 59, 900).getTime();
    const after = new Date(2026, 11, 20, 0, 0, 0, 100).getTime();
    expect(localDayKey(before)).not.toBe(localDayKey(after));
    const view = activityView(
      [
        {
          timestamp_ms: after,
          bot: "Atlas",
          tool: "screenshot",
          result: "ok",
          count: 3,
        },
        {
          timestamp_ms: before,
          bot: "Atlas",
          tool: "screenshot",
          result: "ok",
          count: 2,
        },
      ],
      now
    );
    expect(view.heading).toBe("What they did today");
    expect(view.groups).toHaveLength(2);
    expect(view.groups[0].items[0].count).toBe(3);
    expect(view.groups[1].items[0].count).toBe(2);
  });

  it("keeps equal timestamps in newest-first order", () => {
    const now = new Date(2026, 11, 20, 12, 0, 0).getTime();
    const view = activityView(
      [
        { timestamp_ms: now, bot: "Atlas", tool: "fs_list", result: "ok" },
        { timestamp_ms: now, bot: "Atlas", tool: "fs_read", result: "ok" },
      ],
      now
    );
    expect(view.groups[0].items.map((item) => item.tool)).toEqual([
      "fs_list",
      "fs_read",
    ]);
  });

  it("builds local-midnight boundaries through a daylight-saving change", () => {
    const now = new Date(2026, 2, 10, 12, 0, 0).getTime();
    const starts = localDayStarts(now, 5);
    expect(starts).toHaveLength(5);
    expect(localDayKey(starts.at(-1))).toBe(localDayKey(now));
    for (let index = 1; index < starts.length; index += 1) {
      const previous = new Date(starts[index - 1]);
      const expected = new Date(
        previous.getFullYear(),
        previous.getMonth(),
        previous.getDate() + 1
      ).getTime();
      expect(starts[index]).toBe(expected);
      expect(starts[index]).toBeGreaterThan(starts[index - 1]);
    }
  });

  it("joins names and groups activity by day with matching headings", () => {
    expect(joinNames(["A"])).toBe("A");
    expect(joinNames(["A", "B"])).toBe("A and B");
    expect(joinNames(["A", "B", "C"])).toBe("A, B and C");
    const now = new Date(2026, 11, 19, 18, 0, 0).getTime();
    expect(dayLabel(now, now)).toBe("Today");
    expect(dayLabel(new Date(2026, 11, 18, 9, 0, 0).getTime(), now)).toBe("Yesterday");
    const older = new Date(2026, 11, 10, 9, 0, 0).getTime();
    expect(dayLabel(older, now)).toBe("December 10");

    const items = [
      { timestamp_ms: new Date(2026, 11, 19, 8, 51).getTime(), tool: "run_exec" },
      { timestamp_ms: new Date(2026, 11, 18, 13, 10).getTime(), tool: "fs_read" },
      { timestamp_ms: new Date(2026, 11, 18, 10, 0).getTime(), tool: "screenshot" },
    ];
    const groups = activityGroups(items, now);
    expect(groups.map((group) => group.label)).toEqual(["Today", "Yesterday"]);
    expect(groups[1].items).toHaveLength(2);
    expect(activityGroups([], now)).toEqual([]);

    const todayView = activityView(items, now);
    expect(todayView.heading).toBe("What they did today");
    expect(todayView.groups.map((group) => group.showLabel)).toEqual([false, true]);

    const yesterday = new Date(2026, 11, 18, 13, 10).getTime();
    const olderView = activityView(
      [{ timestamp_ms: yesterday, tool: "fs_read", bot: "Atlas" }],
      now
    );
    expect(olderView.heading).toBe("What they did");
    expect(olderView.groups[0].showLabel).toBe(true);
    expect(activityView([], now)).toEqual({
      heading: "What they did today",
      groups: [],
    });
  });
});
