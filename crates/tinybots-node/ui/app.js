// The tinybots desktop window. Plain DOM: no framework and no build step.
// Every user or bot supplied string is written with textContent, never HTML.

import { DEFAULT_BOT_ID, buildBotActor } from "./bot-actor.js";
import { createIcon } from "./icons.js";
import {
  IDLE_SCENE,
  LOCAL_AGENTS,
  TILE_KEYS,
  activityBotLine,
  activityIcon,
  activityRowTitle,
  activityView,
  actorScene,
  canStartWindowDrag,
  denyList,
  localDayKey,
  localDayStarts,
  panelState,
  settingGroupAndField,
  settingValue,
  tileName,
  tileStatus,
  tileTone,
} from "./state.js";

const POLL_MS = 2000;
const PRESENCE_MS = 700;
const STATUS_MS = 5000;
const TOP_BAND_PX = 40;

function windowCommand(win, command) {
  const internals = win.__TAURI_INTERNALS__;
  if (internals && typeof internals.invoke === "function") {
    return internals.invoke(`plugin:window|${command}`);
  }
  const core = win.__TAURI__ && win.__TAURI__.core;
  if (core && typeof core.invoke === "function") {
    return core.invoke(`plugin:window|${command}`);
  }
  return Promise.resolve();
}

function bridgeInvoke(win, command, args) {
  const core = win.__TAURI__ && win.__TAURI__.core;
  if (!core || typeof core.invoke !== "function") {
    return Promise.reject(new Error("The tinybots desktop bridge is unavailable."));
  }
  return core.invoke(command, args || {});
}

function errorText(err) {
  if (typeof err === "string") return err;
  if (err && typeof err.message === "string") return err.message;
  return String(err || "Something went wrong.");
}

function cloneSettings(settings) {
  return JSON.parse(JSON.stringify(settings));
}

function hasPeriod(text) {
  return /[.!?]$/.test(text);
}

export function createApp(options = {}) {
  const doc = options.doc || (typeof document !== "undefined" ? document : null);
  const win = options.win || (typeof window !== "undefined" ? window : null);
  if (!doc || !win) throw new Error("tinybots needs a document and a window.");

  const call = options.invoke || ((command, args) => bridgeInvoke(win, command, args));
  const windowAction = options.invokeWindow || ((command) => windowCommand(win, command));
  const $ = (id) => doc.getElementById(id);

  let state = null;
  let busy = false;
  let stopping = false;
  let polling = false;
  let statusTimer = null;
  let pollTimer = null;
  let presenceTimer = null;
  let presencePolling = false;
  let scene = IDLE_SCENE;
  let actorSignature = "";
  let focused = true;
  let noticesLoaded = false;
  let showAllFolders = false;
  let fdaOpenedSettings = false;
  let commandDraft = "";
  let currentView = "main";
  let lastTile = null;
  let panelActionsSignature = "";
  let announceSignature = "";
  let activitySignature = "";
  let activityDay = "";
  const expandedActivity = new Set();
  const permissionsSentToSettings = new Set();
  const permissionsReturned = new Set();
  let detailSignatureCache = "";
  let updateView = null;
  let updateSignature = "";
  let updateBusy = false;

  function runWindowAction(command) {
    try {
      const result = windowAction(command);
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch (_) {
      // A failed native window command must not break the UI.
    }
  }

  function make(tag, className, text) {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function putIcon(el, name, size) {
    if (!el) return;
    el.textContent = "";
    el.appendChild(createIcon(doc, name, size));
  }

  function showGlobalError(text) {
    const el = $("globalMessage");
    if (!el) return;
    $("globalMessageText").textContent = text;
    el.hidden = !text;
    if (text) clearStatusMessage();
  }

  function clearGlobalError() {
    const el = $("globalMessage");
    if (!el) return;
    $("globalMessageText").textContent = "";
    el.hidden = true;
  }

  function showStatusMessage(text) {
    const el = $("statusMessage");
    if (!el) return;
    $("statusMessageText").textContent = text;
    el.hidden = !text;
    if (statusTimer) clearTimeout(statusTimer);
    if (text) {
      statusTimer = win.setTimeout(() => {
        el.hidden = true;
        $("statusMessageText").textContent = "";
        statusTimer = null;
      }, STATUS_MS);
    }
  }

  function clearStatusMessage() {
    const el = $("statusMessage");
    if (!el) return;
    el.hidden = true;
    $("statusMessageText").textContent = "";
    if (statusTimer) {
      clearTimeout(statusTimer);
      statusTimer = null;
    }
  }

  function setMessage(el, text, kind) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "message" + (kind ? ` ${kind}` : "");
  }

  function handleActionError(err, target) {
    const text = errorText(err);
    if (target) setMessage(target, text, "error");
    else showGlobalError(text);
  }

  function confirmAction({ title, message, confirmLabel, danger = false }) {
    return new Promise((resolve) => {
      const dialog = $("confirmDialog");
      if (!dialog || typeof dialog.showModal !== "function") {
        resolve(false);
        return;
      }
      $("confirmTitle").textContent = title;
      $("confirmMessage").textContent = message;
      const okButton = $("confirmOkBtn");
      okButton.textContent = confirmLabel || "Confirm";
      okButton.className = `btn ${danger ? "danger" : "primary"}`;
      let settled = false;
      const finish = (confirmed) => {
        if (settled) return;
        settled = true;
        if (dialog.open) dialog.close();
        resolve(confirmed);
      };
      $("confirmCancelBtn").onclick = () => finish(false);
      okButton.onclick = () => finish(true);
      dialog.oncancel = () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      };
      dialog.showModal();
      $("confirmCancelBtn").focus();
    });
  }

  async function withBusy(fn, errorTarget) {
    if (busy) return undefined;
    busy = true;
    renderPanel();
    updateControls();
    clearGlobalError();
    try {
      return await fn();
    } catch (err) {
      handleActionError(err, errorTarget);
      return undefined;
    } finally {
      busy = false;
      renderPanel();
      updateControls();
    }
  }

  function updateActionButtons() {
    const paired = Boolean(state && state.paired);
    const paused = Boolean(state && state.paused);
    for (const button of $("panelActions").querySelectorAll("button[data-action]")) {
      const action = button.dataset.action;
      if (action === "stop") {
        button.disabled = !state || paused || stopping || (!paired && !busy);
      } else {
        button.disabled = busy;
      }
    }
  }

  function updateControls() {
    const ids = [
      "pairBtn",
      "unpairBtn",
      "autostartSwitch",
      "showNoticesBtn",
      "notNowFdaBtn",
      "reopenFdaStepBtn",
    ];
    for (const id of ids) {
      const el = $(id);
      if (el) el.disabled = busy;
    }
    for (const el of doc.querySelectorAll(".sw")) {
      if (el.id !== "autostartSwitch") el.disabled = busy;
    }
    renderUpdateSettings();
  }

  function showViews() {
    const tileView = TILE_KEYS.includes(currentView);
    $("mainView").hidden = currentView !== "main";
    $("detailView").hidden = !tileView;
    $("settingsView").hidden = currentView !== "settings";
    $("fdaView").hidden = currentView !== "fda";
    $("pairView").hidden = currentView !== "pair";
  }

  function syncViewToState() {
    if (!state) return;
    const panel = panelState(state, { busy, stopping });
    if (panel.view === "fda") {
      currentView = "fda";
    } else if (panel.view === "pair") {
      currentView = "pair";
    } else if (currentView === "fda" || currentView === "pair") {
      currentView = "main";
    }
  }

  function focusCurrentView(keyboard) {
    if (TILE_KEYS.includes(currentView)) {
      if (keyboard) $("backBtn").focus();
      else $("detailTitle").focus();
    } else if (currentView === "settings") {
      if (keyboard) $("settingsBackBtn").focus();
      else $("settingsTitle").focus();
    }
  }

  function openDetail(key, keyboard = false) {
    if (!TILE_KEYS.includes(key)) return;
    lastTile = key;
    currentView = key;
    showViews();
    renderDetail(true);
    focusCurrentView(keyboard);
  }

  function openSettings(keyboard = false) {
    lastTile = "settings";
    currentView = "settings";
    showViews();
    renderSettings();
    focusCurrentView(keyboard);
  }

  function backFromDetail() {
    const target = lastTile;
    currentView = "main";
    showViews();
    renderActor();
    renderMain();
    if (target && target !== "settings") {
      const tile = $(`tile-${target}`);
      if (tile) tile.focus();
      else $("settingsBtn").focus();
    } else {
      $("settingsBtn").focus();
    }
  }

  function withFocusPreserved(fn) {
    const scroller = $("stageScroll");
    const scrollTop = scroller ? scroller.scrollTop : 0;
    const active = doc.activeElement;
    const focusKey = active && active.dataset ? active.dataset.focusKey : "";
    fn();
    if (scroller) scroller.scrollTop = scrollTop;
    if (focusKey && (!doc.activeElement || doc.activeElement === doc.body)) {
      const next = [...doc.querySelectorAll("[data-focus-key]")].find(
        (el) => el.dataset.focusKey === focusKey
      );
      if (next) next.focus();
    }
  }

  function applyState(next) {
    if (!next) return;
    state = next;
    for (const kind of [...permissionsSentToSettings]) {
      if (!permissionStillOff(kind)) {
        permissionsSentToSettings.delete(kind);
        permissionsReturned.delete(kind);
      }
    }
    $("testBuildBanner").hidden = !next.test_build;
    if (next.notice) showGlobalError(next.notice);
    if (next.conversion_notice) {
      $("conversionNoticeText").textContent = next.conversion_notice;
      $("conversionNotice").hidden = false;
    }
    if (!next.show_full_disk_access_step) fdaOpenedSettings = false;
    withFocusPreserved(() => {
      syncViewToState();
      showViews();
      renderPanel();
      renderMain();
      renderDetail(false);
      renderSettings();
      renderFda();
      renderPair();
      updateControls();
    });
  }

  const permissionHintText =
    "Switch on tinybots in the list. If it is already on, turn it off and on again.";
  const permissionReopenHintText =
    "Switch on tinybots in the list. If it is already on, reopen tinybots.";

  function permissionStillOff(kind) {
    const permissions = (state && state.permissions) || {};
    return kind === "screen_recording"
      ? !permissions.screen_recording
      : !permissions.accessibility;
  }

  function permissionHint(kind) {
    if (!permissionsSentToSettings.has(kind) || !permissionStillOff(kind)) return "";
    return permissionReopenReady(kind) ? permissionReopenHintText : permissionHintText;
  }

  function permissionReopenReady(kind) {
    return (
      kind === "screen_recording" &&
      permissionsReturned.has(kind) &&
      permissionStillOff(kind)
    );
  }

  function panelPermissionKind(panel) {
    if (panel.actions.some((action) => action.id === "allow_accessibility")) {
      return "accessibility";
    }
    if (panel.actions.some((action) => action.id === "allow_screen_recording")) {
      return "screen_recording";
    }
    return "";
  }

  function reopenButton(focusKey, className = "btn sm quiet", asPanelAction = false) {
    const button = make("button", className, "Reopen tinybots");
    button.type = "button";
    button.dataset.focusKey = focusKey;
    if (asPanelAction) {
      button.dataset.action = "reopen_app";
    } else {
      button.addEventListener("click", () => {
        void withBusy(async () => {
          await call("reopen_app");
        });
      });
    }
    return button;
  }

  async function allowPermission(kind) {
    const command =
      kind === "screen_recording" ? "request_screen_recording" : "request_accessibility";
    const updated = await call(command);
    if (updated.permissions && updated.permissions[kind]) {
      permissionsSentToSettings.delete(kind);
      permissionsReturned.delete(kind);
    } else {
      permissionsSentToSettings.add(kind);
      permissionsReturned.delete(kind);
    }
    applyState(updated);
  }

  // Idle motion rests when the window is in the background. A working bot is
  // usually watched while another app has focus, so it only rests when hidden.
  // A panel asking for help holds the character still.
  function updateActorPause() {
    const { mode, still } = heroPose();
    const paused = still || doc.hidden || (!focused && mode === "idle");
    $("panelHero").dataset.actorPaused = String(paused);
  }

  // Only the mint pane follows the bots. Every other pane has the default
  // character: busy while connecting, calm otherwise.
  function heroPose() {
    const panel = panelState(state, { busy, stopping });
    if (panel.tone === "mint") return { mode: scene.mode, live: true, still: false };
    if (panel.key === "loading" || panel.key === "offline") {
      return { mode: "working", live: false, still: false };
    }
    const still = panel.tone === "apricot" || panel.tone === "honey";
    return { mode: "idle", live: false, still };
  }

  function renderActor() {
    const { mode, live } = heroPose();
    const working = live && mode === "working";
    const botId = working ? scene.avatar || "obsidian" : DEFAULT_BOT_ID;
    const signature = `${mode}:${botId}:${live ? scene.botId || "" : ""}`;
    if (signature !== actorSignature) {
      const actor = buildBotActor(doc, { botId, mode });
      if (actorSignature) actor.classList.add("pop");
      actorSignature = signature;
      $("actorFrame").replaceChildren(actor);
    }
    $("actorPill").hidden = !working;
    setText($("actorPillText"), working ? `Working · ${scene.name}` : "");
    $("actorPlus").hidden = !(working && scene.extra > 0);
    setText($("actorPlus"), working && scene.extra > 0 ? `+${scene.extra}` : "");
    updateActorPause();
  }

  async function pollPresence() {
    if (presencePolling || doc.hidden) return;
    presencePolling = true;
    try {
      scene = actorScene(scene, await call("bot_presence"), Date.now());
      renderActor();
    } catch (_) {
      // Retried on the next tick; the character just stays as it is.
    } finally {
      presencePolling = false;
    }
  }

  function renderPanel() {
    const panel = panelState(state, { busy, stopping });
    const permissionKind = panelPermissionKind(panel);
    const hint = permissionKind ? permissionHint(permissionKind) : "";
    const showReopen = permissionKind !== "" && permissionReopenReady(permissionKind);
    $("panel").dataset.tone = panel.tone;
    setText($("panelHeadline"), panel.headline);
    setText($("panelBody"), panel.body);
    renderActor();

    const signature = JSON.stringify({ actions: panel.actions, hint, showReopen });
    if (signature !== panelActionsSignature) {
      panelActionsSignature = signature;
      const box = $("panelActions");
      box.textContent = "";
      for (const action of panel.actions) {
        const button = make("button", `panelBtn ${action.primary ? "primary" : "secondary"}`);
        button.type = "button";
        button.dataset.action = action.id;
        button.dataset.focusKey = `action-${action.id}`;
        if (action.id === "stop") button.appendChild(createIcon(doc, "stop", action.primary ? 16 : 14));
        if (action.id === "resume") button.appendChild(createIcon(doc, "play", 15));
        button.appendChild(make("span", "panelBtnLabel", action.label));
        box.appendChild(button);
        if (action.id === "allow_accessibility" || action.id === "allow_screen_recording") {
          const hintEl = make("p", "panelHint", hint);
          hintEl.id = "panelHint";
          hintEl.hidden = !hint;
          box.appendChild(hintEl);
        }
      }
      if (showReopen) {
        box.appendChild(reopenButton("action-reopen_app", "panelBtn secondary", true));
      }
    }
    updateActionButtons();

    if (panel.key !== announceSignature) {
      announceSignature = panel.key;
      $("srStatus").textContent = `${panel.headline} ${panel.body}`;
    }
  }

  function renderMain() {
    for (const key of TILE_KEYS) {
      const tile = $(`tile-${key}`);
      if (!tile) continue;
      const status = tileStatus(state, key);
      tile.className = `tile ${tileTone(state, key)}`;
      tile.setAttribute("aria-label", `${tileName(key)}: ${status}`);
      setText($(`tile-${key}-state`), status);
    }
    const broken = Boolean(state && state.settings_broken);
    $("brokenBanner").hidden = !broken;
    if (broken) {
      const reason = (state && state.settings_error) || "The file is invalid.";
      $("brokenReason").textContent = hasPeriod(reason) ? reason : `${reason}.`;
    } else {
      $("brokenReason").textContent = "";
    }
  }

  function formatTime(timestampMs) {
    return new Date(Number(timestampMs)).toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    });
  }

  function renderActivity(items) {
    const list = Array.isArray(items) ? items : [];
    const now = Date.now();
    const dayKey = localDayKey(now);
    const signature = JSON.stringify(list);
    if (signature === activitySignature && dayKey === activityDay) return;
    activitySignature = signature;
    activityDay = dayKey;

    const view = activityView(list, now);
    setText($("activityTitle"), view.heading);
    withFocusPreserved(() => {
      const box = $("activity");
      box.textContent = "";
      if (list.length === 0) {
        box.appendChild(make("p", "empty", "Nothing yet."));
        return;
      }
      for (const group of view.groups) {
        if (group.showLabel) box.appendChild(make("h3", "day", group.label));
        const ul = make("ul", "acts");
        for (const item of group.items) {
          const actKey = `${item.timestamp_ms}-${item.tool}-${item.bot}`;
          const row = make("li", "actRow");
          row.dataset.focusKey = `act-${actKey}`;
          const icon = make("span", "actIcon");
          icon.appendChild(createIcon(doc, activityIcon(item.tool), 16));
          const main = make("span", "actMain");
          main.appendChild(make("b", "actTitle", activityRowTitle(item)));
          main.appendChild(make("small", "actBot", activityBotLine(item)));
          if (item.error) {
            const open = expandedActivity.has(actKey);
            const more = make("button", "actMore", open ? "Hide details" : "Show details");
            more.type = "button";
            more.setAttribute("aria-expanded", open ? "true" : "false");
            more.dataset.focusKey = `act-more-${actKey}`;
            const error = make("p", "actError", String(item.error));
            error.hidden = !open;
            more.addEventListener("click", () => {
              const nextOpen = more.getAttribute("aria-expanded") !== "true";
              if (nextOpen) expandedActivity.add(actKey);
              else expandedActivity.delete(actKey);
              more.setAttribute("aria-expanded", nextOpen ? "true" : "false");
              more.textContent = nextOpen ? "Hide details" : "Show details";
              error.hidden = !nextOpen;
            });
            main.appendChild(more);
            main.appendChild(error);
          }
          const time = doc.createElement("time");
          time.className = "actTime";
          time.textContent = formatTime(item.timestamp_ms);
          row.append(icon, main, time);
          ul.appendChild(row);
        }
        box.appendChild(ul);
      }
    });
  }

  function detailSignature(key) {
    if (!state) return "";
    return JSON.stringify({
      key,
      showAllFolders,
      settings: state.settings,
      screen: state.screen,
      permissions: state.permissions,
      is_macos: state.is_macos,
      paused: state.paused,
      codex_found: state.codex_found,
      claude_found: state.claude_found,
      antigravity_found: state.antigravity_found,
      opencode_found: state.opencode_found,
      pi_found: state.pi_found,
      permissionSent: [...permissionsSentToSettings].sort(),
      permissionReturned: [...permissionsReturned].sort(),
    });
  }

  function createSwitch(key, label) {
    const checked = settingValue(state, key);
    const button = make("button", "sw");
    button.type = "button";
    button.setAttribute("role", "switch");
    button.setAttribute("aria-checked", checked ? "true" : "false");
    button.setAttribute("aria-label", label || tileName(key));
    button.dataset.focusKey = `switch-${key}`;
    button.appendChild(doc.createElement("i"));
    button.addEventListener("click", () => {
      void toggleSetting(key);
    });
    return button;
  }

  function renderDetailChrome(key) {
    setText($("detailTitle"), tileName(key));
    const box = $("detailSwitch");
    box.textContent = "";
    // AI Agents carries one switch per agent in its detail body instead of a
    // single group switch in the header.
    if (key !== "agents") box.appendChild(createSwitch(key));
  }

  function addRow(list, name, removeLabel, onRemove, focusKey) {
    const row = make("li");
    const code = make("code", "", name);
    const remove = make("button", "removeQuiet");
    remove.type = "button";
    remove.setAttribute("aria-label", removeLabel);
    remove.dataset.focusKey = focusKey;
    remove.appendChild(createIcon(doc, "x", 14));
    remove.addEventListener("click", onRemove);
    row.append(code, remove);
    list.appendChild(row);
    return row;
  }

  function permissionPlainRow(name, value) {
    const dl = make("dl", "rows permissionRows");
    const row = doc.createElement("div");
    row.appendChild(make("dt", "", name));
    row.appendChild(make("dd", "", value));
    dl.appendChild(row);
    return dl;
  }

  function missingPermissionBlock(name, buttonLabel, kind, focusKey) {
    const block = make("div", "permBlock");
    const row = make("div", "permRow");
    row.appendChild(make("span", "permName", name));
    row.appendChild(make("span", "tag missing", "Off"));
    const button = make("button", "btn sm", buttonLabel);
    button.type = "button";
    button.dataset.focusKey = focusKey;
    button.addEventListener("click", () => {
      void withBusy(async () => {
        await allowPermission(kind);
      });
    });
    row.appendChild(button);
    block.appendChild(row);
    const hint = permissionHint(kind);
    if (hint) block.appendChild(make("p", "hint", hint));
    if (permissionReopenReady(kind)) {
      const actions = make("div", "fixActions");
      actions.appendChild(reopenButton(`reopen-${focusKey}`));
      block.appendChild(actions);
    }
    return block;
  }

  function renderScreenDetail(body) {
    body.appendChild(
      make("p", "lead", "When this is on, a bot can do anything on this Mac that you can.")
    );
    const screen = (state && state.screen) || {};
    let line = "Screen is off.";
    if (state && state.settings.screen && state.settings.screen.enabled) {
      switch (screen.state) {
        case "ready":
          line = "Screen is ready.";
          break;
        case "starting":
          line = "Screen is starting…";
          break;
        case "needs_permission":
          line = "Screen needs macOS permission.";
          break;
        case "unavailable":
          line = "Screen isn’t available on this computer.";
          break;
        case "failed":
          line = "Screen couldn’t start.";
          break;
        case "off":
          line = state.paused
            ? "Screen is off while paused. Press Resume to start it again."
            : "Screen is off.";
          break;
        default:
          line = "Screen is off.";
      }
    }
    body.appendChild(make("p", "stateLine", line));
    if (screen.state === "unavailable" && screen.reason) {
      body.appendChild(make("p", "hint", screen.reason));
    }
    const problem = screen.driver_problem || "";
    if (problem) {
      body.appendChild(make("p", "problemText", problem));
    }
    if (state && state.is_macos) {
      const permissions = state.permissions || {};
      const granted = [];
      if (permissions.accessibility) granted.push(["Accessibility", "Allowed"]);
      if (permissions.screen_recording) granted.push(["Screen Recording", "Allowed"]);
      if (granted.length) {
        const dl = make("dl", "rows permissionRows");
        for (const [name, value] of granted) {
          const row = doc.createElement("div");
          row.appendChild(make("dt", "", name));
          row.appendChild(make("dd", "", value));
          dl.appendChild(row);
        }
        body.appendChild(dl);
      }
      if (!permissions.accessibility) {
        body.appendChild(
          missingPermissionBlock(
            "Accessibility",
            "Allow…",
            "accessibility",
            "allow-accessibility"
          )
        );
      }
      if (!permissions.screen_recording) {
        body.appendChild(
          missingPermissionBlock(
            "Screen Recording",
            "Allow…",
            "screen_recording",
            "allow-screen-recording"
          )
        );
      }
    }
  }

  function renderFilesDetail(body) {
    body.appendChild(
      make("p", "lead", "Bots can open any file, except in these places.")
    );
    if (state && state.is_macos) {
      const fda = Boolean(state.permissions && state.permissions.full_disk_access);
      if (fda) {
        body.appendChild(permissionPlainRow("Full Disk Access", "Allowed"));
      } else {
        const fix = make("div", "fix");
        const copy = make("div", "fixCopy");
        copy.appendChild(make("b", "", "Full Disk Access is off"));
        copy.appendChild(
          make(
            "span",
            "",
            "macOS blocks bots from some folders, such as Desktop, Documents and Mail."
          )
        );
        const actions = make("div", "fixActions");
        const open = make("button", "btn sm", "Open System Settings");
        open.type = "button";
        open.dataset.focusKey = "open-fda";
        open.addEventListener("click", () => {
          void withBusy(async () => {
            const updated = await call("open_full_disk_access");
            showStatusMessage("System Settings opened at Full Disk Access.");
            applyState(updated);
          });
        });
        const reopen = make("button", "btn sm quiet", "Reopen tinybots");
        reopen.type = "button";
        reopen.dataset.focusKey = "reopen-app";
        reopen.addEventListener("click", () => {
          void withBusy(async () => {
            await call("reopen_app");
          });
        });
        actions.append(open, reopen);
        fix.append(copy, actions);
        body.appendChild(fix);
        body.appendChild(
          make(
            "p",
            "note",
            "If it still says off after you switch it on, reopen tinybots."
          )
        );
      }
    }

    const head = make("div", "h3");
    head.appendChild(make("h3", "", "Blocked places"));
    const add = make("button", "btn sm", "Add folder…");
    add.type = "button";
    add.dataset.focusKey = "add-folder";
    add.addEventListener("click", () => {
      void addFolder();
    });
    head.appendChild(add);
    body.appendChild(head);

    const deny = denyList(state, "files");
    if (deny.length === 0) {
      body.appendChild(make("p", "none", "Nothing blocked."));
    } else {
      const list = make("ul", "deny");
      const visible = showAllFolders ? deny : deny.slice(0, 5);
      visible.forEach((folderPath, index) => {
        addRow(
          list,
          folderPath,
          `Remove folder ${folderPath}`,
          () => {
            void withBusy(async () => {
              await mutateSettings((next) => {
                next.files.deny.splice(index, 1);
              });
            });
          },
          `remove-folder-${index}`
        );
      });
      body.appendChild(list);
      if (deny.length > 5) {
        const toggle = make(
          "button",
          "more",
          showAllFolders ? "Show fewer" : `Show all ${deny.length}`
        );
        toggle.type = "button";
        toggle.dataset.focusKey = "files-toggle";
        toggle.setAttribute("aria-expanded", showAllFolders ? "true" : "false");
        toggle.addEventListener("click", () => {
          showAllFolders = !showAllFolders;
          detailSignatureCache = "";
          renderDetail(false);
          const next = doc.querySelector('[data-focus-key="files-toggle"]');
          if (next) next.focus();
        });
        body.appendChild(toggle);
      }
    }
    body.appendChild(
      make(
        "p",
        "note",
        "tinybots always blocks its own data folder, which holds its key and these settings."
      )
    );
    body.appendChild(
      make(
        "p",
        "note",
        "A program a bot runs can still reach a blocked place by itself, so treat this list as a guardrail, not a lock."
      )
    );
  }

  function renderCommandsDetail(body) {
    body.appendChild(make("p", "lead", "Bots can run any command, except these."));
    body.appendChild(make("h3", "h3", "Blocked commands"));
    const deny = denyList(state, "commands");
    if (deny.length === 0) {
      body.appendChild(make("p", "none", "Nothing blocked."));
    } else {
      const list = make("ul", "deny");
      deny.forEach((name, index) => {
        addRow(
          list,
          name,
          `Remove command ${name}`,
          () => {
            void withBusy(async () => {
              await mutateSettings((next) => {
                next.commands.deny.splice(index, 1);
              });
            });
          },
          `remove-command-${index}`
        );
      });
      body.appendChild(list);
    }
    const form = make("form", "add");
    const input = doc.createElement("input");
    input.type = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = "Command name, such as git";
    input.setAttribute("aria-label", "Command bots can’t run");
    input.dataset.focusKey = "command-input";
    input.value = commandDraft;
    input.addEventListener("input", () => {
      commandDraft = input.value;
    });
    const submit = make("button", "btn sm", "Block");
    submit.type = "submit";
    submit.dataset.focusKey = "block-command";
    const message = make("p", "message", "");
    message.dataset.message = "commands";
    form.append(input, submit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) {
        setMessage(message, "Enter a command name.", "error");
        return;
      }
      if (denyList(state, "commands").includes(name)) {
        setMessage(message, "That command is already blocked.", "error");
        return;
      }
      void withBusy(async () => {
        const saved = await mutateSettings(
          (next) => {
            next.commands.deny.unshift(name);
          },
          message
        );
        if (saved) {
          commandDraft = "";
          input.value = "";
          setMessage(message, "", "");
        }
      });
    });
    body.append(form, message);
    body.appendChild(
      make(
        "p",
        "note",
        "A program a bot runs can still start a blocked command by itself, so treat this list as a guardrail, not a lock."
      )
    );
  }

  function agentRow(name, key, found) {
    const dl = make("dl", "rows agentRows");
    const row = doc.createElement("div");
    row.appendChild(make("dt", "", name));
    const dd = make("dd");
    dd.appendChild(make("span", "", found ? "Found on this Mac" : "Not found on this Mac"));
    dd.appendChild(createSwitch(key, name));
    row.appendChild(dd);
    dl.appendChild(row);
    return dl;
  }

  function renderAgentsDetail(body) {
    body.appendChild(
      make(
        "p",
        "lead",
        "Bots can hand work to local coding CLIs on this Mac. Each agent uses your own subscription and quota; tinybots never reads or stores your login. Agents run in any folder that isn’t denied and can still read files you can read."
      )
    );
    for (const agent of LOCAL_AGENTS) {
      body.appendChild(agentRow(agent.label, agent.key, state && state[agent.foundKey]));
    }
  }

  function renderDetail(force) {
    const key = currentView;
    if (!TILE_KEYS.includes(key) || !state) return;
    setText($("detailTitle"), tileName(key));
    const signature = detailSignature(key);
    if (!force && signature === detailSignatureCache) return;
    detailSignatureCache = signature;
    renderDetailChrome(key);
    const body = $("detailBody");
    body.textContent = "";
    if (key === "screen") renderScreenDetail(body);
    else if (key === "files") renderFilesDetail(body);
    else if (key === "commands") renderCommandsDetail(body);
    else renderAgentsDetail(body);
    updateControls();
  }

  function updateStatusLabel(view) {
    if (!view) return "Automatic";
    switch (view.status) {
      case "checking":
        return "Checking…";
      case "available":
        return view.available_version ? `${view.available_version} available` : "Update available";
      case "downloading":
      case "installing":
      case "restarting":
        return "Updating…";
      case "waiting":
        return "Waiting for bot work…";
      case "up_to_date":
        return "Up to date";
      case "error":
        return "Check failed";
      case "unsupported":
        return "Managed by your package manager";
      default:
        return "Automatic";
    }
  }

  function renderUpdateSettings() {
    const label = $("updatesStatus");
    const button = $("checkUpdatesBtn");
    if (label) setText(label, updateStatusLabel(updateView));
    if (button) {
      const active = updateView && ["checking", "downloading", "waiting", "installing", "restarting"].includes(updateView.status);
      button.disabled = busy || updateBusy || Boolean(active);
    }
  }

  function closeUpdateDialog() {
    const dialog = $("updateDialog");
    if (dialog && dialog.open) dialog.close();
  }

  function renderUpdateDialog(view) {
    const dialog = $("updateDialog");
    if (!dialog) return;
    if (!view) {
      closeUpdateDialog();
      return;
    }
    const status = view.status;
    let mode = "closed";
    if (status === "available") mode = view.from_web ? "progress" : "available";
    else if (["downloading", "waiting", "installing"].includes(status)) mode = "progress";
    else if (status === "checking" && view.from_web) mode = "progress";
    // Stays until dismissed: a check from the menu bar must visibly answer.
    else if (status === "up_to_date" && view.manual) mode = "current";
    else if (status === "restarting") mode = "restarting";
    else if (status === "error") mode = "error";
    else if (status === "unsupported" && view.manual) mode = "info";

    if (mode === "closed") {
      closeUpdateDialog();
      return;
    }

    const version = view.available_version || "";
    const title = $("updateTitle");
    const message = $("updateMessage");
    const error = $("updateError");
    const progressWrap = $("updateProgressWrap");
    const progressBar = $("updateProgressBar");
    const later = $("updateLaterBtn");
    const install = $("updateInstallBtn");
    const ok = $("updateOkBtn");

    const showProgress = mode === "progress";
    const showButtons = ["available", "error", "info", "current"].includes(mode);
    const showLater = mode === "available";
    const showInstall = mode === "available";
    const showOk = ["error", "info", "current"].includes(mode);

    if (mode === "available") {
      setText(title, "Update available");
      setText(
        message,
        `tinybots ${version} is ready to install. Installing will restart tinybots.`
      );
      error.hidden = true;
      error.textContent = "";
    } else if (mode === "progress") {
      setText(title, "Updating tinybots");
      const name = version ? `tinybots ${version}` : "the update";
      const step =
        status === "installing"
          ? `Installing ${name}…`
          : status === "waiting"
            ? "Waiting for bot work to finish before installing…"
            : status === "downloading"
              ? `Downloading ${name}…`
              : "Checking for the update…";
      setText(
        message,
        view.from_web ? `Started from the tinybots web app. ${step}` : step
      );
      error.hidden = true;
      error.textContent = "";
    } else if (mode === "restarting") {
      setText(title, "Restarting tinybots");
      setText(
        message,
        view.message || `tinybots ${version} is installed. Restarting now.`
      );
      error.hidden = true;
      error.textContent = "";
    } else if (mode === "current") {
      setText(title, "No update needed");
      setText(message, view.message || `tinybots ${view.current_version} is up to date.`);
      error.hidden = true;
      error.textContent = "";
    } else if (mode === "error") {
      setText(title, view.available_version ? "Update failed" : "Update check failed");
      setText(message, "");
      error.textContent = view.error || "Could not check for updates. Try again later.";
      error.hidden = false;
    } else {
      setText(title, "Updates not available here");
      setText(message, view.message || "");
      error.hidden = true;
      error.textContent = "";
    }

    progressWrap.hidden = !showProgress;
    progressWrap.setAttribute("aria-valuenow", String(view.progress ?? 0));
    progressBar.style.width = `${Math.max(0, Math.min(100, Number(view.progress) || 0))}%`;
    later.hidden = !showLater;
    install.hidden = !showInstall;
    ok.hidden = !showOk;
    if (showButtons) {
      later.disabled = updateBusy;
      install.disabled = updateBusy || !view.supported;
      ok.disabled = updateBusy;
    }

    if (!dialog.open) dialog.showModal();
  }

  function applyUpdateView(view, options = {}) {
    if (!view) return;
    updateView = view;
    const signature = JSON.stringify(view);
    if (signature === updateSignature && !options.announce) {
      renderUpdateSettings();
      return;
    }
    updateSignature = signature;
    renderUpdateSettings();
    renderUpdateDialog(view);
  }

  async function loadUpdateState() {
    try {
      applyUpdateView(await call("get_update_state"));
    } catch (_) {
      // The update poll is best effort; the window works without the bridge.
    }
  }

  async function checkForUpdates() {
    if (updateBusy) return;
    updateBusy = true;
    renderUpdateSettings();
    try {
      const view = await call("check_for_updates", { manual: true });
      applyUpdateView(view, { announce: true });
    } catch (err) {
      showGlobalError(errorText(err));
    } finally {
      updateBusy = false;
      renderUpdateSettings();
      renderUpdateDialog(updateView);
    }
  }

  async function dismissUpdate() {
    if (updateBusy) return;
    updateBusy = true;
    renderUpdateDialog(updateView);
    try {
      const view = await call("dismiss_update");
      updateBusy = false;
      applyUpdateView(view);
      renderUpdateDialog(updateView);
    } catch (err) {
      updateBusy = false;
      showGlobalError(errorText(err));
    } finally {
      renderUpdateSettings();
      renderUpdateDialog(updateView);
    }
  }

  async function installUpdate() {
    if (updateBusy) return;
    updateBusy = true;
    if (updateView) {
      applyUpdateView({
        ...updateView,
        status: "downloading",
        progress: 0,
        error: null,
        message: null,
      });
    }
    try {
      const view = await call("install_update");
      updateBusy = false;
      applyUpdateView(view);
    } catch (_) {
      updateBusy = false;
      try {
        applyUpdateView(await call("get_update_state"));
      } catch (err) {
        showGlobalError(errorText(err));
      }
    } finally {
      renderUpdateSettings();
      renderUpdateDialog(updateView);
    }
  }

  function renderSettings() {
    if (!state) return;
    setText($("settingsHub"), state.hub_address || "Not connected");
    setText($("settingsComputer"), state.hostname || "This Mac");
    setText($("settingsMachine"), state.machine_id || "—");
    setText($("settingsVersion"), state.version || "Unavailable");
    $("autostartSwitch").setAttribute("aria-checked", state.autostart_enabled ? "true" : "false");
    const problem = $("keyProblem");
    if (state.key_status === "unavailable" && state.key_error) {
      problem.textContent = state.key_error;
      problem.hidden = false;
    } else {
      problem.textContent = "";
      problem.hidden = true;
    }
    renderUpdateSettings();
  }

  function renderFda() {
    const fda = Boolean(state && state.permissions && state.permissions.full_disk_access);
    $("fdaReopenHint").hidden = !(fdaOpenedSettings && !fda);
  }

  function renderPair() {
    const pairing = Boolean(state && !state.paired);
    $("pairBtn").disabled = busy || !pairing;
  }

  function liveMessageTarget(el) {
    if (!el) return null;
    if (el.isConnected) return el;
    const key = el.dataset && el.dataset.message;
    if (!key) return null;
    return [...doc.querySelectorAll("[data-message]")].find(
      (candidate) => candidate.dataset.message === key
    ) || null;
  }

  async function commitSettings(next, overwriteBroken = false, errorEl = null) {
    try {
      const updated = await call("save_settings", { settings: next, overwriteBroken });
      applyState(updated);
      return true;
    } catch (err) {
      const text = errorText(err);
      if (!overwriteBroken && text.startsWith("broken_settings:")) {
        const reason = text.replace(/^broken_settings:\s*/, "");
        const overwrite = await confirmAction({
          title: "Overwrite broken settings?",
          message: `${reason}\n\nOverwrite settings.toml with your changes? The broken file will be replaced.`,
          confirmLabel: "Overwrite settings",
          danger: true,
        });
        if (overwrite) return await commitSettings(next, true, errorEl);
        try {
          applyState(await call("get_state"));
        } catch (_) {}
        showGlobalError("settings.toml was not changed.");
        return false;
      }
      try {
        applyState(await call("get_state"));
      } catch (_) {}
      const target = liveMessageTarget(errorEl);
      if (target) setMessage(target, text, "error");
      else showGlobalError(text);
      return false;
    }
  }

  async function mutateSettings(mutator, errorEl = null) {
    if (!state) return false;
    const next = cloneSettings(state.settings);
    mutator(next);
    detailSignatureCache = "";
    return await commitSettings(next, false, errorEl);
  }

  async function toggleSetting(key) {
    const pair = settingGroupAndField(key);
    if (!pair) return;
    await withBusy(async () => {
      await mutateSettings((next) => {
        next[pair[0]][pair[1]] = !next[pair[0]][pair[1]];
      });
    });
  }

  async function addFolder() {
    await withBusy(async () => {
      const picked = await call("pick_folder");
      if (!picked) return;
      if (denyList(state, "files").includes(picked)) {
        showGlobalError("That folder is already blocked.");
        return;
      }
      showAllFolders = true;
      await mutateSettings((next) => {
        next.files.deny.unshift(picked);
      });
    });
  }

  function stopAll() {
    if (stopping || !state || state.paused) return;
    stopping = true;
    clearGlobalError();
    renderPanel();
    void (async () => {
      try {
        const updated = await call("stop");
        applyState(updated);
        showStatusMessage(
          "Stopped. Everything is paused on this Mac. Press Resume to allow calls again."
        );
      } catch (err) {
        try {
          applyState(await call("get_state"));
        } catch (_) {}
        handleActionError(err);
      } finally {
        stopping = false;
        renderPanel();
      }
    })();
  }

  function resume() {
    void withBusy(async () => {
      try {
        const updated = await call("resume");
        applyState(updated);
        showStatusMessage("Resumed. This Mac can accept calls again.");
      } catch (err) {
        try {
          applyState(await call("get_state"));
        } catch (_) {}
        handleActionError(err);
      }
    });
  }

  function runAction(id, keyboard = false) {
    switch (id) {
      case "stop":
        stopAll();
        break;
      case "resume":
        resume();
        break;
      case "retry_key":
        void withBusy(async () => {
          applyState(await call("retry_key"));
        });
        break;
      case "open_fda":
        void withBusy(async () => {
          const updated = await call("open_full_disk_access");
          fdaOpenedSettings = true;
          setMessage($("fdaStepMessage"), "", "");
          applyState(updated);
          renderFda();
        });
        break;
      case "reload_settings":
        void withBusy(async () => {
          const updated = await call("reload_settings");
          detailSignatureCache = "";
          applyState(updated);
          showStatusMessage("Reloaded settings.toml.");
        });
        break;
      case "allow_accessibility":
        void withBusy(async () => {
          await allowPermission("accessibility");
        });
        break;
      case "allow_screen_recording":
        void withBusy(async () => {
          await allowPermission("screen_recording");
        });
        break;
      case "reopen_app":
        void withBusy(async () => {
          await call("reopen_app");
        });
        break;
      case "open_screen":
        openDetail("screen", keyboard);
        break;
      default:
        break;
    }
  }

  function activityArgs() {
    return { dayStarts: localDayStarts(Date.now(), 31) };
  }

  async function loadActivity(quiet = false) {
    try {
      const items = await call("recent_activity", activityArgs());
      renderActivity(items);
    } catch (err) {
      if (!quiet) showGlobalError(errorText(err));
    }
  }

  async function loadVersion() {
    try {
      const value = await call("get_version");
      if (typeof value === "string" && value.trim()) {
        setText($("settingsVersion"), value);
        return;
      }
      throw new Error("The version was not returned.");
    } catch (_) {
      setText($("settingsVersion"), "Version unavailable");
    }
  }

  async function loadNotices() {
    if (noticesLoaded) return true;
    const notices = $("aboutNotices");
    const button = $("showNoticesBtn");
    notices.hidden = false;
    notices.textContent = "Loading notices…";
    button.textContent = "Loading…";
    button.disabled = true;
    button.setAttribute("aria-expanded", "true");
    try {
      const about = await call("get_about");
      noticesLoaded = true;
      notices.textContent = about.notices;
      if (typeof about.version === "string" && about.version.trim()) {
        setText($("settingsVersion"), about.version);
      }
      button.textContent = "Hide notices";
      button.disabled = false;
      return true;
    } catch (err) {
      noticesLoaded = false;
      notices.textContent = `Third-party notices could not be loaded: ${errorText(err)}`;
      button.textContent = "Try notices again";
      button.disabled = false;
      return false;
    }
  }

  async function refreshPermissionsOnFocus() {
    if (busy) return;
    try {
      const updated = await call("refresh_permissions");
      for (const kind of [...permissionsSentToSettings]) {
        if (updated.permissions && updated.permissions[kind]) {
          permissionsSentToSettings.delete(kind);
          permissionsReturned.delete(kind);
        } else {
          permissionsReturned.add(kind);
        }
      }
      applyState(updated);
    } catch (_) {}
    await loadUpdateState();
    await loadActivity(true);
  }

  async function refreshAll() {
    try {
      applyState(await call("get_state"));
    } catch (err) {
      showGlobalError(errorText(err));
      return;
    }
    await loadUpdateState();
    await loadActivity();
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = win.setInterval(() => {
      if (polling || busy || doc.hidden) return;
      polling = true;
      void (async () => {
        try {
          applyState(await call("get_state"));
          applyUpdateView(await call("get_update_state"));
          renderActivity(await call("recent_activity", activityArgs()));
        } catch (_) {
          // A poll is retried; a transient bridge error is not a user action.
        } finally {
          polling = false;
        }
      })();
    }, POLL_MS);
  }

  function bindEvents() {
    doc.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      if (!canStartWindowDrag(event.target, { clientX: event.clientX, clientY: event.clientY })) {
        return;
      }
      // A double-click must not start a second drag.
      if (event.detail !== 1) return;
      event.preventDefault();
      runWindowAction("start_dragging");
    });

    doc.addEventListener("dblclick", (event) => {
      if (event.button !== 0 || event.clientY > TOP_BAND_PX) return;
      if (!canStartWindowDrag(event.target, { clientX: event.clientX, clientY: event.clientY })) {
        return;
      }
      event.preventDefault();
      runWindowAction("internal_toggle_maximize");
    });

    $("tiles").addEventListener("click", (event) => {
      const tile = event.target.closest("[data-view]");
      if (tile) openDetail(tile.dataset.view, event.detail === 0);
    });
    $("panelActions").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-action]");
      if (!button || button.disabled) return;
      runAction(button.dataset.action, event.detail === 0);
    });
    $("settingsBtn").addEventListener("click", (event) => openSettings(event.detail === 0));
    $("settingsBackBtn").addEventListener("click", backFromDetail);
    $("backBtn").addEventListener("click", backFromDetail);

    $("pairForm").addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy) return;
      setMessage($("pairMessage"), "", "");
      void withBusy(
        async () => {
          const link = $("pairingLink").value.trim();
          const updated = await call("pair", {
            hubAddress: link || $("hubAddress").value,
            code: link ? "" : $("pairingCode").value,
          });
          applyState(updated);
          $("pairingLink").value = "";
          $("pairingCode").value = "";
          showStatusMessage("Paired. tinybots is connecting now.");
        },
        $("pairMessage")
      );
    });

    $("unpairBtn").addEventListener("click", () => {
      if (busy) return;
      void (async () => {
        const confirmed = await confirmAction({
          title: "Unpair this Mac?",
          message:
            "This stops tinybots on this Mac and removes its local credentials. Also remove this Mac in the tinybots web app; otherwise it will stay listed there.",
          confirmLabel: "Unpair",
          danger: true,
        });
        if (!confirmed) return;
        await withBusy(async () => {
          const updated = await call("unpair");
          applyState(updated);
          showStatusMessage("This Mac is unpaired. Remove it in the tinybots web app too.");
        });
      })();
    });

    $("autostartSwitch").addEventListener("click", () => {
      void withBusy(async () => {
        const updated = await call("set_autostart", {
          enabled: !(state && state.autostart_enabled),
        });
        applyState(updated);
      });
    });

    $("notNowFdaBtn").addEventListener("click", () => {
      void withBusy(async () => {
        const updated = await call("dismiss_full_disk_access_step");
        applyState(updated);
        $("hubAddress").focus();
      });
    });

    $("reopenFdaStepBtn").addEventListener("click", () => {
      void withBusy(async () => {
        await call("reopen_app");
      }, $("fdaStepMessage"));
    });

    $("dismissConversionBtn").addEventListener("click", () => {
      $("conversionNotice").hidden = true;
    });

    $("showNoticesBtn").addEventListener("click", () => {
      const notices = $("aboutNotices");
      const button = $("showNoticesBtn");
      if (!noticesLoaded) {
        void loadNotices();
        return;
      }
      const show = notices.hidden;
      notices.hidden = !show;
      button.textContent = show ? "Hide notices" : "Third-party notices";
      button.setAttribute("aria-expanded", String(show));
    });

    $("checkUpdatesBtn").addEventListener("click", () => {
      void checkForUpdates();
    });
    $("updateLaterBtn").addEventListener("click", () => {
      void dismissUpdate();
    });
    $("updateOkBtn").addEventListener("click", () => {
      void dismissUpdate();
    });
    $("updateInstallBtn").addEventListener("click", () => {
      void installUpdate();
    });
    $("updateDialog").addEventListener("cancel", (event) => {
      event.preventDefault();
      const status = updateView && updateView.status;
      if (["checking", "downloading", "waiting", "installing", "restarting"].includes(status)) return;
      void dismissUpdate();
    });

    win.addEventListener("blur", () => {
      focused = false;
      updateActorPause();
    });
    win.addEventListener("focus", () => {
      focused = true;
      updateActorPause();
      void refreshPermissionsOnFocus();
    });
    doc.addEventListener("visibilitychange", () => {
      updateActorPause();
      if (!doc.hidden) {
        void pollPresence();
        void refreshPermissionsOnFocus();
      }
    });
  }

  function start() {
    doc.documentElement.classList.toggle(
      "mac",
      /Macintosh|Mac OS X/.test(win.navigator && win.navigator.userAgent ? win.navigator.userAgent : "")
    );
    for (const host of doc.querySelectorAll("[data-icon]")) {
      host.appendChild(createIcon(doc, host.dataset.icon, 22));
    }
    putIcon($("backBtn"), "back", 20);
    putIcon($("settingsBackBtn"), "back", 20);
    bindEvents();
    showViews();
    renderPanel();
    renderMain();
    void loadVersion();
    void refreshAll();
    startPolling();
    void pollPresence();
    presenceTimer = win.setInterval(() => void pollPresence(), PRESENCE_MS);
  }

  function stop() {
    if (pollTimer) clearInterval(pollTimer);
    if (presenceTimer) clearInterval(presenceTimer);
    if (statusTimer) clearTimeout(statusTimer);
    presenceTimer = null;
    pollTimer = null;
    statusTimer = null;
  }

  return { start, stop, refresh: refreshAll, openDetail, openSettings };
}
