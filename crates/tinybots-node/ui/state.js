// Pure state and wording helpers for the tinybots desktop window.
// Kept free of DOM access so the same rules can be tested without a webview.

export const TILE_KEYS = ["screen", "files", "commands", "agents"];

const TILE_NAMES = {
  screen: "Screen",
  files: "Files",
  commands: "Commands",
  agents: "AI Agents",
};

// Every tool name the bundled cua-driver can expose. Keep this in step with
// crates/tinybots-node/src/audit.rs (is_known_screen_tool).
const SCREEN_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "drag",
  "type_text",
  "browser_type",
  "press_key",
  "hotkey",
  "scroll",
  "move_cursor",
  "set_window_frame",
  "run_script",
  "run_steps",
  "get_desktop_state",
  "get_window_state",
  "get_browser_state",
  "get_accessibility_tree",
  "verify_state",
  "zoom",
  "screenshot",
  "launch_app",
  "kill_app",
  "list_apps",
  "list_windows",
  "bring_to_front",
  "invoke_menu",
  "set_value",
  "clipboard_read",
  "clipboard_write",
  "clipboard_clear",
  "browser_click",
  "browser_navigate",
  "browser_select",
  "browser_dialog",
  "browser_set_input_files",
  "browser_download",
  "browser_pointer",
  "browser_prepare",
  "page",
  "get_screen_size",
  "get_cursor_position",
  "get_agent_cursor_state",
  "health_report",
  "check_permissions",
  "get_config",
  "get_recording_state",
  "start_recording",
  "stop_recording",
  "get_session",
  "list_sessions",
  "start_session",
  "end_session",
  "get_guide",
  "parse_visual_regions",
  "set_agent_cursor_enabled",
  "set_agent_cursor_motion",
  "set_agent_cursor_theme",
  "set_agent_cursor_badge",
]);

const INTERACTIVE_TAGS = new Set([
  "A",
  "AUDIO",
  "BUTTON",
  "INPUT",
  "LABEL",
  "OPTION",
  "SELECT",
  "SUMMARY",
  "TEXTAREA",
  "VIDEO",
]);

const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "gridcell",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
]);

function isInteractiveElement(el) {
  if (!el || el.nodeType !== 1) return false;
  if (INTERACTIVE_TAGS.has(el.tagName)) return true;
  if (el.isContentEditable) return true;
  const editable = el.getAttribute("contenteditable");
  if (editable !== null && editable !== "false") return true;
  const tabindex = el.getAttribute("tabindex");
  if (tabindex !== null && tabindex !== "-1") return true;
  const role = el.getAttribute("role");
  return Boolean(role && INTERACTIVE_ROLES.has(role));
}

function isScrollbarPoint(el, point) {
  if (!point || typeof point.clientX !== "number" || typeof point.clientY !== "number") {
    return false;
  }
  if (typeof el.getBoundingClientRect !== "function") return false;
  const vertical = el.scrollHeight > el.clientHeight;
  const horizontal = el.scrollWidth > el.clientWidth;
  if (!vertical && !horizontal) return false;
  const rect = el.getBoundingClientRect();
  if (!rect || !rect.width || !rect.height) return false;
  const x = point.clientX - rect.left;
  const y = point.clientY - rect.top;
  if (vertical && x >= el.clientWidth) return true;
  if (horizontal && y >= el.clientHeight) return true;
  // macOS uses overlay scrollbars that sit inside the element's client box.
  // Keep the narrow right/bottom edge clear so the thumb stays usable.
  if (vertical && rect.width - el.clientWidth <= 0 && x >= rect.width - 16) return true;
  if (horizontal && rect.height - el.clientHeight <= 0 && y >= rect.height - 16) return true;
  return false;
}

/**
 * Whether a pointer-down on this target may move the window. Interactive
 * controls and anything marked `data-window-drag="false"` always win over a
 * draggable ancestor; scrollbar hits never start a drag.
 */
export function canStartWindowDrag(target, point) {
  let el = target;
  if (el && el.nodeType !== 1) el = el.parentElement;
  for (; el; el = el.parentElement) {
    if (isInteractiveElement(el)) return false;
    const flag = el.dataset ? el.dataset.windowDrag : undefined;
    if (flag === "false") return false;
    if (flag === "true") return !isScrollbarPoint(el, point);
  }
  return false;
}

const TOOL_WORDS = {
  fs_list: { label: "Listed a folder", icon: "folder" },
  fs_read: { label: "Read a file", icon: "folder" },
  fs_write: { label: "Wrote a file", icon: "folder" },
  run_exec: { label: "Ran a command", icon: "cli" },
  agent_codex: { label: "Used Codex", icon: "model" },
  agent_claude: { label: "Used Claude", icon: "model" },
  agent_antigravity: { label: "Used Antigravity", icon: "model" },
  agent_opencode: { label: "Used opencode", icon: "model" },
  agent_pi: { label: "Used Pi", icon: "model" },
};

export const LOCAL_AGENTS = [
  { key: "codex", label: "Codex", foundKey: "codex_found" },
  { key: "claude", label: "Claude", foundKey: "claude_found" },
  { key: "antigravity", label: "Antigravity", foundKey: "antigravity_found" },
  { key: "opencode", label: "opencode", foundKey: "opencode_found" },
  { key: "pi", label: "Pi", foundKey: "pi_found" },
];

const RESULT_REASONS = {
  rejected_local: "Not allowed by this Mac's settings",
  paused: "Stopped by you",
  busy: "This Mac was busy",
  too_large: "The result was too large",
  cancelled: "Stopped while it ran",
  timeout: "Took too long",
};

const SETTING_KEYS = {
  screen: ["screen", "enabled"],
  files: ["files", "enabled"],
  commands: ["commands", "enabled"],
  codex: ["agents", "codex"],
  claude: ["agents", "claude"],
  antigravity: ["agents", "antigravity"],
  opencode: ["agents", "opencode"],
  pi: ["agents", "pi"],
};

function settingsOf(snapshot) {
  return (snapshot && snapshot.settings) || {};
}

function groupEnabled(snapshot, group, field) {
  const section = settingsOf(snapshot)[group];
  return Boolean(section && section[field]);
}

export function settingValue(snapshot, key) {
  const pair = SETTING_KEYS[key];
  if (!pair) return false;
  return groupEnabled(snapshot, pair[0], pair[1]);
}

export function settingGroupAndField(key) {
  const pair = SETTING_KEYS[key];
  return pair ? pair.slice() : null;
}

export function denyList(snapshot, key) {
  const section = settingsOf(snapshot)[key];
  return section && Array.isArray(section.deny) ? section.deny : [];
}

export function tileName(key) {
  return TILE_NAMES[key] || key;
}

function screenPermissionMissing(snapshot) {
  if (!snapshot || !snapshot.is_macos) return false;
  const permissions = snapshot.permissions || {};
  return !permissions.accessibility || !permissions.screen_recording;
}

export function screenNeedsHelp(snapshot) {
  if (!snapshot || !settingValue(snapshot, "screen")) return false;
  const screen = snapshot.screen || {};
  if (screen.state === "starting" || screen.state === "unavailable") return false;
  if (screen.state === "failed" || screen.state === "needs_permission") return true;
  return screenPermissionMissing(snapshot);
}

function filesNeedFullDiskAccess(snapshot) {
  if (!snapshot || !snapshot.is_macos) return false;
  const permissions = snapshot.permissions || {};
  return !permissions.full_disk_access;
}

export function missingScreenPermissions(snapshot) {
  const permissions = (snapshot && snapshot.permissions) || {};
  const names = [];
  if (!permissions.accessibility) names.push("accessibility");
  if (!permissions.screen_recording) names.push("screen_recording");
  return names;
}

export function tileStatus(snapshot, key) {
  if (!snapshot) return "Starting…";
  if (key === "agents") {
    const enabled = LOCAL_AGENTS.filter((agent) => settingValue(snapshot, agent.key));
    if (enabled.length === 0) return "Off";
    const found = enabled.some((agent) => Boolean(snapshot[agent.foundKey]));
    if (!found) return "Not found";
    if (enabled.length <= 2) return enabled.map((agent) => agent.label).join(" · ");
    return `${enabled.length} on`;
  }
  if (!settingValue(snapshot, key)) return "Off";
  if (key === "screen") {
    const screen = snapshot.screen || {};
    if (screen.state === "starting") return "Starting…";
    if (screen.state === "failed") return "Failed";
    if (screen.state === "unavailable") return "Unavailable";
    if (screenNeedsHelp(snapshot)) return "Not allowed";
    return "On";
  }
  if (key === "files" || key === "commands") {
    if (key === "files" && filesNeedFullDiskAccess(snapshot)) return "Limited";
    const count = denyList(snapshot, key).length;
    return count > 0 ? `${count} blocked` : "On";
  }
  return "On";
}

export function botsCanUseThisMac(snapshot) {
  return Boolean(
    snapshot &&
      snapshot.paired &&
      !snapshot.paused &&
      snapshot.connected &&
      snapshot.key_status === "ready" &&
      !snapshot.settings_broken &&
      !snapshot.show_full_disk_access_step
  );
}

export function tileTone(snapshot, key) {
  if (!snapshot) return "neutral";
  if (key === "agents") {
    const enabled = LOCAL_AGENTS.filter((agent) => settingValue(snapshot, agent.key));
    if (enabled.length === 0) return "off";
    if (!botsCanUseThisMac(snapshot)) return "neutral";
    const missing = enabled.some((agent) => !snapshot[agent.foundKey]);
    const found = enabled.some((agent) => Boolean(snapshot[agent.foundKey]));
    if (missing || !found) return "warn";
    return "on";
  }
  if (!settingValue(snapshot, key)) return "off";
  const status = tileStatus(snapshot, key);
  if (status === "Unavailable") return "neutral";
  if (status === "Not allowed" || status === "Failed") return "warn";
  if (!botsCanUseThisMac(snapshot)) return "neutral";
  if (status === "Limited") return "warn";
  return "on";
}

export function joinNames(names) {
  const clean = (names || []).map((name) => String(name).trim()).filter(Boolean);
  if (clean.length === 0) return "";
  if (clean.length === 1) return clean[0];
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean.slice(0, -1).join(", ")} and ${clean[clean.length - 1]}`;
}

function stopAction(snapshot, options, primary) {
  const paired = Boolean(snapshot && snapshot.paired);
  const paused = Boolean(snapshot && snapshot.paused);
  const busy = Boolean(options.busy);
  // Today's rule: Stop stays usable while Pair or Unpair waits on the keychain.
  if (!snapshot || paused || (!paired && !busy)) return null;
  return { id: "stop", label: "Stop all bots", primary };
}

function withStop(actions, snapshot, options) {
  // Stop is the main action when nothing else helps; otherwise it is the
  // second, quieter button.
  const stop = stopAction(snapshot, options, actions.length === 0);
  return stop ? [...actions, stop] : actions;
}

function panel(tone, key, headline, body, actions, extra) {
  return {
    tone,
    key,
    headline,
    body,
    actions: actions || [],
    showTiles: true,
    view: "main",
    ...(extra || {}),
  };
}

/**
 * The single place that decides the left panel: color, headline, sentence and
 * the actions that help. First match wins, in the order approved by the owner.
 */
export function panelState(snapshot, options = {}) {
  const opts = options || {};
  if (!snapshot) {
    return {
      tone: "neutral",
      key: "loading",
      headline: "Starting…",
      body: "Getting this Mac ready.",
      actions: [],
      showTiles: false,
      view: "main",
    };
  }

  const paired = Boolean(snapshot.paired);
  const paused = Boolean(snapshot.paused);
  const keyStatus = snapshot.key_status || "ready";
  const settings = settingsOf(snapshot);
  const screenOn = Boolean(settings.screen && settings.screen.enabled);

  // 2. Full Disk Access first step, before pairing.
  if (snapshot.show_full_disk_access_step) {
    return panel(
      "apricot",
      "fda",
      "Allow Full Disk Access.",
      "Bots need it to open Desktop, Documents and Mail. macOS has no prompt for this, so allow it in System Settings.",
      [{ id: "open_fda", label: "Open System Settings", primary: true }],
      { showTiles: false, view: "fda" }
    );
  }

  // 3. Not paired.
  if (!paired) {
    const busy = Boolean(opts.busy);
    const actions = busy && !paused && !opts.stopping
      ? [{ id: "stop", label: "Stop all bots", primary: true }]
      : [];
    return panel(
      "neutral",
      "pair",
      "Connect this Mac.",
      "Pair it with your tinybots account so bots can use it.",
      actions,
      { showTiles: false, view: "pair" }
    );
  }

  // 4. The key is unavailable or still being read. This comes before Pause.
  if (keyStatus === "unavailable") {
    const actions = [{ id: "retry_key", label: "Retry", primary: true }];
    if (paused) actions.push({ id: "resume", label: "Resume", primary: false });
    return panel(
      "apricot",
      "key_unavailable",
      "This Mac can’t use its key.",
      "Allow keychain access if macOS asked, then try again. Unpair is in Settings.",
      withStop(actions, snapshot, opts)
    );
  }
  if (keyStatus === "pending") {
    let actions = [];
    if (paused) actions = [{ id: "resume", label: "Resume", primary: true }];
    else actions = withStop([], snapshot, opts);
    return panel(
      "apricot",
      "key_pending",
      "Answer the macOS dialog.",
      "tinybots is waiting for keychain access before it can connect.",
      actions
    );
  }

  // 5. Paused.
  if (paused) {
    return panel(
      "honey",
      "paused",
      "Bots are stopped.",
      "Nothing runs here until you resume.",
      [{ id: "resume", label: "Resume", primary: true }]
    );
  }

  // 6. Broken settings: everything is off until it is fixed.
  if (snapshot.settings_broken) {
    return panel(
      "apricot",
      "settings_broken",
      "Settings need a fix.",
      "tinybots can’t read settings.toml, so bots can’t use this Mac.",
      withStop([{ id: "reload_settings", label: "Reload", primary: true }], snapshot, opts)
    );
  }

  // 7. Offline. Never mint while the Mac is not connected.
  if (!snapshot.connected) {
    return panel(
      "neutral",
      "offline",
      "Reconnecting…",
      "tinybots is trying to reach your account. Bots can’t use this Mac until it connects.",
      withStop([], snapshot, opts)
    );
  }

  // 8. Screen is on, but this desktop session cannot host screen control at
  // all (Wayland, no X11 display, a Windows session without a desktop). This is
  // calm, not a warning: Files and Commands still work.
  if (screenOn && (snapshot.screen || {}).state === "unavailable") {
    const reason = (snapshot.screen || {}).reason || "Files and Commands still work.";
    return panel(
      "neutral",
      "screen_unavailable",
      "Screen isn’t available here.",
      reason,
      withStop([], snapshot, opts)
    );
  }

  // Screen is on but macOS permission is missing, or the driver failed.
  if (screenOn && screenNeedsHelp(snapshot)) {
    const screen = snapshot.screen || {};
    const missing = snapshot.is_macos ? missingScreenPermissions(snapshot) : [];
    const failed = screen.state === "failed";
    const macos = Boolean(snapshot && snapshot.is_macos);
    let headline = "Screen needs your permission.";
    let body = "Allow it in macOS so bots can use the screen.";
    if (failed) {
      headline = "Screen couldn’t start.";
      body = "Open Screen to see what went wrong, or stop the bots.";
    } else if (!macos) {
      // Windows and the Linux preview have no per-app permission to grant.
      headline = "Screen isn’t available here.";
      body = screen.reason || "Files and Commands still work.";
    } else if (missing.length === 2) {
      headline = "Bots can’t click or see.";
      body = "Accessibility and Screen Recording are off in macOS.";
    } else if (missing[0] === "accessibility") {
      headline = "Bots can’t click or type.";
      body = "Accessibility is off in macOS.";
    } else if (missing[0] === "screen_recording") {
      headline = "Bots can’t see your screen.";
      body = "Screen Recording is off in macOS.";
    }
    const actions = [];
    if (failed) {
      actions.push({ id: "open_screen", label: "Open Screen", primary: true });
    } else if (missing[0] === "accessibility") {
      actions.push({ id: "allow_accessibility", label: "Allow Accessibility…", primary: true });
    } else if (missing[0] === "screen_recording") {
      actions.push({ id: "allow_screen_recording", label: "Allow Screen Recording…", primary: true });
    } else {
      actions.push({ id: "open_screen", label: "Open Screen", primary: true });
    }
    return panel("apricot", `screen_${failed ? "failed" : missing.join("_")}`, headline, body, withStop(actions, snapshot, opts));
  }

  // 9. Working.
  const bots = (snapshot.working_bots || [])
    .map((name) => String(name).trim())
    .filter(Boolean);
  if (bots.length > 0) {
    if (bots.length === 1) {
      return panel(
        "mint",
        `working_${bots[0]}`,
        `${bots[0]} is using this Mac.`,
        "Working right now.",
        withStop([], snapshot, opts)
      );
    }
    const count = bots.length === 2 ? "2 bots" : `${bots.length} bots`;
    return panel(
      "mint",
      `working_${bots.join(",")}`,
      `${count} are using this Mac.`,
      `${joinNames(bots)}.`,
      withStop([], snapshot, opts)
    );
  }

  // 10. Online.
  return panel(
    "mint",
    "online",
    "Bots can use this Mac.",
    "Nothing is running right now.",
    withStop([], snapshot, opts)
  );
}

export function activityLabel(tool) {
  const raw = String(tool || "").trim();
  if (TOOL_WORDS[raw]) return TOOL_WORDS[raw].label;
  if (SCREEN_TOOLS.has(raw)) return "Used the screen";
  return raw || "Used this Mac";
}

export function activityIcon(tool) {
  const raw = String(tool || "").trim();
  if (TOOL_WORDS[raw]) return TOOL_WORDS[raw].icon;
  if (SCREEN_TOOLS.has(raw)) return "screen";
  return "clock";
}

export function activityRowTitle(item) {
  const label = activityLabel(item && item.tool);
  const count = Number(item && item.count) || 1;
  return count > 1 ? `${label} · ${count} times` : label;
}

export function activityReason(item) {
  if (!item) return "";
  const result = String(item.result || "");
  if (!result || result === "ok") return "";
  const known = RESULT_REASONS[result];
  if (known) return known;
  return result.replace(/_/g, " ");
}

export function activityBotLine(item) {
  if (!item) return "";
  const bot = String(item.bot || "").trim() || "A bot";
  const reason = activityReason(item);
  if (!reason) return bot;
  const sentence = reason.charAt(0).toLowerCase() + reason.slice(1);
  return `${bot}, ${sentence}`;
}

export function localDayKey(timestampMs) {
  const date = new Date(Number(timestampMs) || 0);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Local-midnight boundaries for `days` calendar days, oldest first. */
export function localDayStarts(nowMs, days = 31) {
  const now = new Date(Number(nowMs) || Date.now());
  const count = Math.max(1, Math.floor(Number(days) || 1));
  const starts = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    starts.push(
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset).getTime()
    );
  }
  return starts;
}

export function dayLabel(timestampMs, nowMs) {
  const then = new Date(Number(timestampMs) || 0);
  const now = new Date(Number(nowMs) || Date.now());
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfThen = new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime();
  const days = Math.round((startOfToday - startOfThen) / 86400000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) {
    return then.toLocaleDateString(undefined, { weekday: "long" });
  }
  const sameYear = then.getFullYear() === now.getFullYear();
  return then.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/** Newest-first items grouped by local day, each group with a readable heading. */
export function activityGroups(items, nowMs = Date.now()) {
  const groups = [];
  const byKey = new Map();
  const sorted = (Array.isArray(items) ? items : [])
    .filter((item) => item && Number.isFinite(Number(item.timestamp_ms)))
    .slice()
    .sort((left, right) => Number(right.timestamp_ms) - Number(left.timestamp_ms));
  for (const item of sorted) {
    const key = localDayKey(item.timestamp_ms);
    let group = byKey.get(key);
    if (!group) {
      group = { key, label: dayLabel(item.timestamp_ms, nowMs), items: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

/**
 * Heading and groups for the activity list. When the newest group is today the
 * heading already says "today", so that first label is dropped; older labels
 * and a non-today list keep their day headings.
 */
export function activityView(items, nowMs = Date.now()) {
  const groups = activityGroups(items, nowMs);
  if (groups.length === 0) {
    return { heading: "What they did today", groups: [] };
  }
  const startsToday = groups[0].key === localDayKey(nowMs);
  return {
    heading: startsToday ? "What they did today" : "What they did",
    groups: groups.map((group, index) => ({
      ...group,
      showLabel: !(startsToday && index === 0),
    })),
  };
}

// Who stands in the window. A bot stays for HOLD_MS after its last call so
// back-to-back calls do not flicker, and the centre changes hands between two
// present bots at most once per SWITCH_COOLDOWN_MS.
export const HOLD_MS = 4000;
export const SWITCH_COOLDOWN_MS = 1800;

export const IDLE_SCENE = Object.freeze({
  mode: "idle",
  botId: null,
  name: "",
  avatar: null,
  extra: 0,
  switchedAt: 0,
});

/** `presence` is the `bot_presence` list, most recently started first. */
export function actorScene(previous, presence, nowMs) {
  const present = (presence || []).filter((bot) => bot.busy || bot.idle_ms < HOLD_MS);
  if (present.length === 0) return IDLE_SCENE;
  const current = present.find((bot) => bot.id === previous.botId);
  const cooling = nowMs - previous.switchedAt < SWITCH_COOLDOWN_MS;
  const bot = current && cooling ? current : present[0];
  return {
    mode: "working",
    botId: bot.id,
    name: bot.name,
    avatar: bot.avatar,
    extra: present.length - 1,
    switchedAt: current && bot.id === current.id ? previous.switchedAt : nowMs,
  };
}
