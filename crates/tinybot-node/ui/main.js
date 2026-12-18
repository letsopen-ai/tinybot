(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const sectionCache = new Map();
  let state = null;
  let busy = false;
  let statusTimer = null;
  let noticesLoaded = false;

  function invoke(command, args) {
    const core = window.__TAURI__ && window.__TAURI__.core;
    if (!core || typeof core.invoke !== "function") {
      return Promise.reject(new Error("The tinyBot desktop bridge is unavailable."));
    }
    return core.invoke(command, args || {});
  }

  function errorText(err) {
    if (typeof err === "string") return err;
    if (err && typeof err.message === "string") return err.message;
    return String(err || "Something went wrong.");
  }

  function cloneSettings() {
    return JSON.parse(JSON.stringify(state.settings));
  }

  function sectionChanged(key, data) {
    const json = JSON.stringify(data);
    if (sectionCache.get(key) === json) return false;
    sectionCache.set(key, json);
    return true;
  }

  function showError(text) {
    const el = $("globalMessage");
    el.textContent = text;
    el.hidden = !text;
    if (text) clearStatusMessage();
  }

  function clearError() {
    const el = $("globalMessage");
    el.textContent = "";
    el.hidden = true;
  }

  function showStatusMessage(text) {
    const el = $("statusMessage");
    el.textContent = text;
    el.hidden = !text;
    if (statusTimer) clearTimeout(statusTimer);
    if (text) {
      statusTimer = setTimeout(() => {
        el.hidden = true;
        el.textContent = "";
      }, 5000);
    }
  }

  function clearStatusMessage() {
    const el = $("statusMessage");
    el.textContent = "";
    el.hidden = true;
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
    else showError(text);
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
    updateButtons();
    clearError();
    try {
      return await fn();
    } catch (err) {
      handleActionError(err, errorTarget);
      return undefined;
    } finally {
      busy = false;
      updateButtons();
    }
  }

  function updateButtons() {
    const paired = Boolean(state && state.paired);
    const paused = Boolean(state && state.paused);
    $("stopBtn").disabled = busy || !paired || paused;
    $("resumeBtn").disabled = busy || !paused;
    $("pairBtn").disabled = busy;
    $("unpairBtn").disabled = busy;
    $("addFolderBtn").disabled = busy;
    $("addCommandBtn").disabled = busy;
    $("reloadSettingsBtn").disabled = busy;
    $("axBtn").disabled = busy;
    $("srBtn").disabled = busy;
    $("activityRefreshBtn").disabled = busy;
    for (const id of [
      "screenSwitch",
      "commandsSwitch",
      "codexSwitch",
      "claudeSwitch",
      "autostartSwitch",
    ]) {
      $(id).disabled = busy;
    }
  }

  function applyState(next) {
    if (!next) return;
    state = next;
    if (next.notice) showError(next.notice);
    renderHeader();
    renderConnection();
    renderBroken();
    renderScreen();
    renderFolders();
    renderCommands();
    renderAgents();
    renderLogin();
    const version = $("aboutVersion");
    if (version && next.version) version.textContent = next.version;
    updateButtons();
  }

  function renderHeader() {
    const data = {
      paired: state.paired,
      paused: state.paused,
      connected: state.connected,
      tray_state: state.tray_state,
      tray_text: state.tray_text,
      tray_detail: state.tray_detail,
      working_bots: state.working_bots,
    };
    if (!sectionChanged("header", data)) return;
    const pill = $("statusPill");
    let text = state.tray_text || "Loading…";
    if (state.tray_state === "working" && state.working_bots && state.working_bots.length) {
      text = `Working: ${state.working_bots.join(", ")}`;
    }
    pill.textContent = text;
    pill.className = `pill status ${state.tray_state || ""}`.trim();
  }

  function renderConnection() {
    const data = {
      paired: state.paired,
      hub_address: state.hub_address,
      machine_id: state.machine_id,
      hostname: state.hostname,
      paused: state.paused,
      connected: state.connected,
      tray_text: state.tray_text,
      working_bots: state.working_bots,
    };
    if (!sectionChanged("connection", data)) return;
    const pairPane = $("pairPane");
    const pairedPane = $("pairedPane");
    if (state.paired) {
      pairPane.hidden = true;
      pairedPane.hidden = false;
      $("pairedHub").textContent = state.hub_address || "—";
      const computer = [state.hostname, state.machine_id].filter(Boolean).join(" · ");
      $("pairedMachine").textContent = computer || "—";
      let statusText = state.tray_text || "Online";
      if (state.tray_state === "working" && state.working_bots && state.working_bots.length) {
        statusText = `Working: ${state.working_bots.join(", ")}`;
      }
      $("pairedStatus").textContent = statusText;
    } else {
      pairPane.hidden = false;
      pairedPane.hidden = true;
    }
  }

  function renderBroken() {
    const data = { broken: state.settings_broken, error: state.settings_error };
    if (!sectionChanged("broken", data)) return;
    const banner = $("brokenBanner");
    banner.hidden = !state.settings_broken;
    $("brokenReason").textContent = state.settings_broken
      ? ` ${state.settings_error || "The file is invalid."}`
      : "";
  }

  function renderScreen() {
    const data = {
      enabled: Boolean(state.settings.screen && state.settings.screen.enabled),
      screen: state.screen,
      permissions: state.permissions,
      is_macos: state.is_macos,
      paired: state.paired,
    };
    if (!sectionChanged("screen", data)) return;
    $("screenSwitch").setAttribute("aria-checked", data.enabled ? "true" : "false");
    const stateLine = $("screenState");
    if (!data.enabled) {
      stateLine.hidden = true;
    } else {
      stateLine.hidden = false;
      let text = "Screen is enabled.";
      if (!state.paired) text = "Screen starts after this computer is paired.";
      else {
        switch (state.screen.state) {
          case "ready":
            text = "Screen driver is ready.";
            break;
          case "starting":
            text = "Screen driver is starting…";
            break;
          case "needs_permission":
            text = "Screen driver needs macOS permissions.";
            break;
          case "failed":
            text = "Screen driver failed.";
            break;
          case "off":
            text = state.paused
              ? "Screen is off while paused. Press Resume to start it again."
              : "Screen driver is off.";
            break;
        }
      }
      stateLine.textContent = text;
    }
    const problem = $("screenProblem");
    const problemText = state.screen.driver_problem || "";
    problem.textContent = problemText;
    problem.hidden = !problemText;
    const box = $("macPermissions");
    box.hidden = !state.is_macos;
    if (state.is_macos) {
      const ax = Boolean(state.permissions.accessibility);
      const sr = Boolean(state.permissions.screen_recording);
      const axStatus = $("axStatus");
      axStatus.textContent = ax ? "Granted" : "Missing";
      axStatus.className = `tag ${ax ? "granted" : "missing"}`;
      const srStatus = $("srStatus");
      srStatus.textContent = sr ? "Granted" : "Missing";
      srStatus.className = `tag ${sr ? "granted" : "missing"}`;
    }
  }

  function validateAlias(alias) {
    if (!alias) return "Alias cannot be empty.";
    if (alias.trim() !== alias || /\s/.test(alias)) return "Alias cannot contain spaces.";
    if (/[:/\\]/.test(alias)) return "Alias cannot contain ':' or path separators.";
    return "";
  }

  function suggestAlias(path, existing) {
    const parts = String(path).split(/[\\/]/).filter(Boolean);
    let base = (parts[parts.length - 1] || "folder")
      .replace(/[^a-zA-Z0-9._-]/g, "-")
      .replace(/^[-.]+|[-.]+$/g, "");
    if (!base) base = "folder";
    if (!existing.includes(base)) return base;
    for (let i = 2; i < 1000; i += 1) {
      const candidate = `${base}-${i}`;
      if (!existing.includes(candidate)) return candidate;
    }
    return base;
  }

  function renderFolders() {
    const folders = state.settings.folders || [];
    if (!sectionChanged("folders", folders)) return;
    $("foldersEmpty").hidden = folders.length > 0;
    const list = $("folderList");
    list.textContent = "";
    folders.forEach((folder, index) => {
      const row = document.createElement("div");
      row.className = "item folderItem";
      row.setAttribute("role", "listitem");

      const aliasLabel = document.createElement("label");
      aliasLabel.className = "sr-only";
      aliasLabel.htmlFor = `folderAlias-${index}`;
      aliasLabel.textContent = `Alias for ${folder.path}`;
      const aliasInput = document.createElement("input");
      aliasInput.id = `folderAlias-${index}`;
      aliasInput.className = "folderAlias";
      aliasInput.type = "text";
      aliasInput.value = folder.alias;
      aliasInput.autocomplete = "off";
      aliasInput.spellcheck = false;
      aliasInput.setAttribute("aria-label", `Alias for ${folder.path}`);
      aliasInput.addEventListener("change", () => {
        const alias = aliasInput.value.trim();
        const problem = validateAlias(alias);
        if (problem) {
          showError(problem);
          sectionCache.delete("folders");
          applyState(state);
          return;
        }
        if (folders.some((other, otherIndex) => otherIndex !== index && other.alias === alias)) {
          showError("That folder alias is already used.");
          sectionCache.delete("folders");
          applyState(state);
          return;
        }
        void withBusy(async () => {
          const saved = await mutateSettings((next) => {
            next.folders[index].alias = alias;
          });
          if (!saved) {
            sectionCache.delete("folders");
            applyState(state);
          }
        });
      });

      const pathSpan = document.createElement("span");
      pathSpan.className = "folderPath";
      pathSpan.textContent = folder.path;
      pathSpan.title = folder.path;

      const modeLabel = document.createElement("label");
      modeLabel.className = "sr-only";
      modeLabel.htmlFor = `folderMode-${index}`;
      modeLabel.textContent = `Access for ${folder.alias}`;
      const modeSelect = document.createElement("select");
      modeSelect.id = `folderMode-${index}`;
      modeSelect.className = "folderMode";
      modeSelect.setAttribute("aria-label", `Access for ${folder.alias}`);
      for (const [value, text] of [
        ["ro", "Read-only"],
        ["rw", "Read-write"],
      ]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        modeSelect.appendChild(option);
      }
      modeSelect.value = folder.mode;
      modeSelect.addEventListener("change", () => {
        void withBusy(async () => {
          await mutateSettings((next) => {
            next.folders[index].mode = modeSelect.value;
          });
        });
      });

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "btn small danger folderRemove";
      removeBtn.textContent = "Remove";
      removeBtn.setAttribute("aria-label", `Remove folder ${folder.alias}`);
      removeBtn.addEventListener("click", () => {
        void withBusy(async () => {
          await mutateSettings((next) => {
            next.folders.splice(index, 1);
          });
        });
      });

      row.append(aliasLabel, aliasInput, pathSpan, modeLabel, modeSelect, removeBtn);
      list.appendChild(row);
    });
  }

  function renderCommands() {
    const data = {
      enabled: Boolean(state.settings.run && state.settings.run.enabled),
      allow: (state.settings.run && state.settings.run.allow) || [],
    };
    if (!sectionChanged("commands", data)) return;
    $("commandsSwitch").setAttribute("aria-checked", data.enabled ? "true" : "false");
    $("commandsEmpty").hidden = data.allow.length > 0;
    const list = $("commandList");
    list.textContent = "";
    data.allow.forEach((name, index) => {
      const row = document.createElement("div");
      row.className = "item";
      row.setAttribute("role", "listitem");
      const code = document.createElement("code");
      code.className = "commandName";
      code.textContent = name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "btn small danger";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove command ${name}`);
      remove.addEventListener("click", () => {
        void withBusy(async () => {
          await mutateSettings((next) => {
            next.run.allow.splice(index, 1);
          });
        });
      });
      row.append(code, remove);
      list.appendChild(row);
    });
  }

  function renderAgents() {
    const data = {
      codex: Boolean(state.settings.agents && state.settings.agents.codex),
      claude: Boolean(state.settings.agents && state.settings.agents.claude),
      codex_found: Boolean(state.codex_found),
      claude_found: Boolean(state.claude_found),
    };
    if (!sectionChanged("agents", data)) return;
    $("codexSwitch").setAttribute("aria-checked", data.codex ? "true" : "false");
    $("claudeSwitch").setAttribute("aria-checked", data.claude ? "true" : "false");
    const codex = $("codexFound");
    codex.textContent = data.codex_found
      ? "Found on this computer"
      : "Not found on this computer";
    codex.className = `stateLine ${data.codex_found ? "found" : "missing"}`;
    const claude = $("claudeFound");
    claude.textContent = data.claude_found
      ? "Found on this computer"
      : "Not found on this computer";
    claude.className = `stateLine ${data.claude_found ? "found" : "missing"}`;
  }

  function renderLogin() {
    const enabled = Boolean(state.autostart_enabled);
    if (!sectionChanged("login", enabled)) return;
    $("autostartSwitch").setAttribute("aria-checked", enabled ? "true" : "false");
  }

  async function commitSettings(next, overwriteBroken = false, errorEl = null) {
    try {
      const updated = await invoke("save_settings", {
        settings: next,
        overwriteBroken,
      });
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
        if (overwrite) {
          return await commitSettings(next, true, errorEl);
        }
        sectionCache.clear();
        try {
          applyState(await invoke("get_state"));
        } catch (_) {}
        showError("settings.toml was not changed.");
        return false;
      }
      sectionCache.clear();
      try {
        applyState(await invoke("get_state"));
      } catch (_) {}
      if (errorEl) setMessage(errorEl, text, "error");
      else showError(text);
      return false;
    }
  }

  async function mutateSettings(mutator, errorEl = null) {
    if (!state) return false;
    const next = cloneSettings();
    mutator(next);
    return await commitSettings(next, false, errorEl);
  }

  async function loadActivity() {
    try {
      const items = await invoke("recent_activity");
      renderActivity(items);
    } catch (err) {
      showError(errorText(err));
    }
  }

  function renderActivity(items) {
    const table = $("activityTable");
    const body = $("activityBody");
    const empty = $("activityEmpty");
    body.textContent = "";
    if (!items || items.length === 0) {
      table.hidden = true;
      empty.hidden = false;
      return;
    }
    table.hidden = false;
    empty.hidden = true;
    for (const item of items) {
      const row = document.createElement("tr");
      const time = document.createElement("td");
      time.className = "timeCell";
      time.textContent = new Date(item.timestamp_ms).toLocaleString();
      const bot = document.createElement("td");
      bot.textContent = item.bot;
      const tool = document.createElement("td");
      tool.textContent = item.tool;
      const result = document.createElement("td");
      const resultSpan = document.createElement("span");
      resultSpan.className = `resultValue ${item.result}`;
      resultSpan.textContent = item.result;
      if (item.error) resultSpan.title = item.error;
      result.appendChild(resultSpan);
      row.append(time, bot, tool, result);
      body.appendChild(row);
    }
  }

  async function loadVersion() {
    const version = $("aboutVersion");
    try {
      const value = await invoke("get_version");
      if (typeof value !== "string" || !value.trim()) {
        throw new Error("The version was not returned.");
      }
      version.textContent = value;
      version.title = "";
    } catch (err) {
      version.textContent = "Version unavailable";
      version.title = errorText(err);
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
      const about = await invoke("get_about");
      noticesLoaded = true;
      notices.textContent = about.notices;
      if (typeof about.version === "string" && about.version.trim()) {
        $("aboutVersion").textContent = about.version;
      }
      button.textContent = "Hide notices";
      button.disabled = false;
      return true;
    } catch (err) {
      noticesLoaded = false;
      notices.textContent = `Third-party notices could not be loaded: ${errorText(err)}`;
      button.textContent = "Retry notices";
      button.disabled = false;
      return false;
    }
  }

  async function refreshPermissionsOnFocus() {
    if (busy) return;
    try {
      const snap = await invoke("refresh_permissions");
      applyState(snap);
    } catch (_) {}
  }

  async function refreshAll() {
    try {
      const snap = await invoke("get_state");
      applyState(snap);
    } catch (err) {
      showError(errorText(err));
    }
    await loadActivity();
  }

  function bindEvents() {
    $("pairForm").addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy) return;
      setMessage($("pairMessage"), "", "");
      void withBusy(
        async () => {
          const updated = await invoke("pair", {
            hubAddress: $("hubAddress").value,
            code: $("pairingCode").value,
          });
          applyState(updated);
          $("pairingCode").value = "";
          showStatusMessage("Paired. The node is connecting now.");
        },
        $("pairMessage")
      );
    });

    $("unpairBtn").addEventListener("click", () => {
      if (busy) return;
      void (async () => {
        const confirmed = await confirmAction({
          title: "Unpair this computer?",
          message:
            "This stops the node and removes its local credentials. Also remove this computer in the tinyBot web app; otherwise it will stay listed there.",
          confirmLabel: "Unpair",
          danger: true,
        });
        if (!confirmed) return;
        await withBusy(async () => {
          const updated = await invoke("unpair");
          applyState(updated);
          showStatusMessage(
            "This computer is unpaired. Remove it in the tinyBot web app too."
          );
        });
      })();
    });

    $("stopBtn").addEventListener("click", () => {
      void withBusy(async () => {
        try {
          const updated = await invoke("stop");
          applyState(updated);
          showStatusMessage(
            "Stopped. Everything is paused on this computer. Press Resume to allow calls again."
          );
        } catch (err) {
          try {
            applyState(await invoke("get_state"));
          } catch (_) {}
          handleActionError(err);
        }
      });
    });

    $("resumeBtn").addEventListener("click", () => {
      void withBusy(async () => {
        try {
          const updated = await invoke("resume");
          applyState(updated);
          showStatusMessage("Resumed. This computer can accept calls again.");
        } catch (err) {
          try {
            applyState(await invoke("get_state"));
          } catch (_) {}
          handleActionError(err);
        }
      });
    });

    $("screenSwitch").addEventListener("click", () => {
      void withBusy(async () => {
        await mutateSettings((next) => {
          next.screen.enabled = !next.screen.enabled;
        });
      });
    });

    $("axBtn").addEventListener("click", () => {
      void withBusy(async () => {
        const updated = await invoke("request_accessibility");
        applyState(updated);
      });
    });

    $("srBtn").addEventListener("click", () => {
      void withBusy(async () => {
        const updated = await invoke("request_screen_recording");
        applyState(updated);
      });
    });

    $("addFolderBtn").addEventListener("click", () => {
      void withBusy(async () => {
        const path = await invoke("pick_folder");
        if (!path) return;
        if (state.settings.folders.some((folder) => folder.path === path)) {
          showError("That folder is already in the list.");
          return;
        }
        const alias = suggestAlias(
          path,
          state.settings.folders.map((folder) => folder.alias)
        );
        const saved = await mutateSettings((next) => {
          next.folders.push({ alias, path, mode: "ro" });
        });
        if (!saved) sectionCache.delete("folders");
      });
    });

    $("commandsSwitch").addEventListener("click", () => {
      void withBusy(async () => {
        await mutateSettings((next) => {
          next.run.enabled = !next.run.enabled;
        });
      });
    });

    $("commandForm").addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy) return;
      const input = $("commandInput");
      const name = input.value.trim();
      if (!name) {
        setMessage($("commandsMessage"), "Enter a command name.", "error");
        return;
      }
      if (state.settings.run.allow.includes(name)) {
        setMessage($("commandsMessage"), "That command is already listed.", "error");
        return;
      }
      void withBusy(async () => {
        const saved = await mutateSettings(
          (next) => {
            next.run.allow.push(name);
          },
          $("commandsMessage")
        );
        if (saved) {
          input.value = "";
          setMessage($("commandsMessage"), "", "");
        }
      });
    });

    $("codexSwitch").addEventListener("click", () => {
      void withBusy(async () => {
        await mutateSettings((next) => {
          next.agents.codex = !next.agents.codex;
        });
      });
    });

    $("claudeSwitch").addEventListener("click", () => {
      void withBusy(async () => {
        await mutateSettings((next) => {
          next.agents.claude = !next.agents.claude;
        });
      });
    });

    $("autostartSwitch").addEventListener("click", () => {
      void withBusy(async () => {
        const updated = await invoke("set_autostart", {
          enabled: !state.autostart_enabled,
        });
        applyState(updated);
      });
    });

    $("reloadSettingsBtn").addEventListener("click", () => {
      void withBusy(async () => {
        const updated = await invoke("reload_settings");
        sectionCache.clear();
        applyState(updated);
        showStatusMessage("Reloaded settings.toml.");
      });
    });

    $("activityRefreshBtn").addEventListener("click", () => {
      void withBusy(async () => {
        await loadActivity();
      });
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
      button.textContent = show ? "Hide notices" : "Show notices";
      button.setAttribute("aria-expanded", String(show));
    });

    window.addEventListener("focus", () => {
      void refreshPermissionsOnFocus();
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void refreshPermissionsOnFocus();
    });
  }

  function startPolling() {
    setInterval(() => {
      if (busy || !state || document.hidden) return;
      invoke("get_state")
        .then((snap) => applyState(snap))
        .catch(() => {});
    }, 2000);
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    void loadVersion();
    void refreshAll();
    startPolling();
  });
})();
