(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const sectionCache = new Map();
  let state = null;
  let busy = false;
  let stopping = false;
  let statusTimer = null;
  let noticesLoaded = false;
  let showAllFolders = false;
  let fdaOpenedSettings = false;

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
    // Stop must stay usable while Unpair or Pair waits on the keychain.
    $("stopBtn").disabled = !state || paused || stopping || (!paired && !busy);
    $("resumeBtn").disabled = busy || !paused;
    $("pairBtn").disabled = busy;
    $("unpairBtn").disabled = busy;
    $("retryKeyBtn").disabled = busy;
    $("addFolderBtn").disabled = busy;
    $("folderToggleBtn").disabled = busy;
    $("addCommandBtn").disabled = busy;
    $("reloadSettingsBtn").disabled = busy;
    $("axBtn").disabled = busy;
    $("srBtn").disabled = busy;
    $("openFdaStepBtn").disabled = busy;
    $("reopenFdaStepBtn").disabled = busy;
    $("notNowFdaBtn").disabled = busy;
    $("fdaBtn").disabled = busy;
    $("fdaReopenBtn").disabled = busy;
    $("activityRefreshBtn").disabled = busy;
    for (const id of [
      "screenSwitch",
      "filesSwitch",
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
    if (next.conversion_notice) {
      $("conversionNoticeText").textContent = next.conversion_notice;
      $("conversionNotice").hidden = false;
    }
    renderHeader();
    renderConnection();
    renderBroken();
    renderScreen();
    renderFullDiskAccess();
    renderFiles();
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
      key_status: state.key_status,
      tray_state: state.tray_state,
      tray_text: state.tray_text,
      tray_detail: state.tray_detail,
      working_bots: state.working_bots,
    };
    if (!sectionChanged("header", data)) return;
    const pill = $("statusPill");
    let text = state.tray_text || "Loading…";
    let pillState = state.tray_state || "";
    if (state.paired && state.key_status === "pending") {
      text = state.paused ? "Paused · waiting for keychain access" : "Waiting for keychain access";
      pillState = "offline";
    } else if (state.paired && state.key_status === "unavailable") {
      text = "Key unavailable";
      pillState = "unavailable";
    } else if (state.tray_state === "working" && state.working_bots && state.working_bots.length) {
      text = `Working: ${state.working_bots.join(", ")}`;
    }
    pill.textContent = text;
    pill.className = `pill status ${pillState}`.trim();
  }

  function renderConnection() {
    const data = {
      paired: state.paired,
      hub_address: state.hub_address,
      machine_id: state.machine_id,
      hostname: state.hostname,
      paused: state.paused,
      connected: state.connected,
      key_status: state.key_status,
      key_error: state.key_error,
      tray_text: state.tray_text,
      working_bots: state.working_bots,
    };
    if (!sectionChanged("connection", data)) return;
    const pairPane = $("pairPane");
    const pairedPane = $("pairedPane");
    const notice = $("keyNotice");
    const noticeText = $("keyNoticeText");
    const retry = $("retryKeyBtn");
    if (state.paired) {
      pairPane.hidden = true;
      pairedPane.hidden = false;
      $("pairedHub").textContent = state.hub_address || "—";
      const computer = [state.hostname, state.machine_id].filter(Boolean).join(" · ");
      $("pairedMachine").textContent = computer || "—";
      let statusText = state.tray_text || "Online";
      if (state.key_status === "pending") {
        statusText = "Waiting for keychain access";
      } else if (state.key_status === "unavailable") {
        statusText = "Key unavailable";
      } else if (state.tray_state === "working" && state.working_bots && state.working_bots.length) {
        statusText = `Working: ${state.working_bots.join(", ")}`;
      }
      $("pairedStatus").textContent = statusText;
      notice.title = state.key_error || "";
      if (state.key_status === "pending") {
        notice.hidden = false;
        notice.className = "banner info";
        notice.setAttribute("role", "status");
        noticeText.textContent =
          "Waiting for keychain access. Answer the macOS dialog to connect.";
        retry.hidden = true;
      } else if (state.key_status === "unavailable") {
        notice.hidden = false;
        notice.className = "banner error";
        notice.setAttribute("role", "alert");
        noticeText.textContent =
          "This computer can't connect because its key isn't available. Allow keychain access if asked, then Retry, or Unpair.";
        retry.hidden = false;
      } else {
        notice.hidden = true;
        notice.className = "banner";
        noticeText.textContent = "";
        notice.title = "";
        retry.hidden = true;
      }
    } else {
      pairPane.hidden = false;
      pairedPane.hidden = true;
      notice.hidden = true;
      retry.hidden = true;
    }
  }

  function renderBroken() {
    const data = { broken: state.settings_broken, error: state.settings_error };
    if (!sectionChanged("broken", data)) return;
    const banner = $("brokenBanner");
    banner.hidden = !state.settings_broken;
    if (state.settings_broken) {
      const reason = state.settings_error || "The file is invalid.";
      const end = /[.!?]$/.test(reason) ? "" : ".";
      $("brokenReason").textContent = ` ${reason}${end}`;
    } else {
      $("brokenReason").textContent = "";
    }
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

  function renderFullDiskAccess() {
    const fda = Boolean(state.permissions && state.permissions.full_disk_access);
    const step = Boolean(state.show_full_disk_access_step);
    const isMacos = Boolean(state.is_macos);
    const reopenHint = step && !fda && fdaOpenedSettings;
    const data = { is_macos: isMacos, fda, step, reopenHint };
    if (!sectionChanged("fda", data)) return;
    $("fdaStepCard").hidden = !step;
    $("connectionCard").hidden = step;
    document.querySelector(".layout").hidden = step;
    $("fdaReopenHint").hidden = !reopenHint;
    $("filesPermissions").hidden = !isMacos;
    if (isMacos) {
      const tag = $("fdaStatus");
      tag.textContent = fda ? "Granted" : "Missing";
      tag.className = `tag ${fda ? "granted" : "missing"}`;
      $("fdaHelp").hidden = fda;
    }
  }

  function renderFiles() {
    const files = (state.settings && state.settings.files) || { enabled: false, deny: [] };
    const enabled = Boolean(files.enabled);
    const deny = Array.isArray(files.deny) ? files.deny : [];
    const data = { enabled, deny, showAllFolders };
    if (!sectionChanged("files", data)) return;
    $("filesSwitch").setAttribute("aria-checked", enabled ? "true" : "false");
    $("filesEmpty").hidden = deny.length > 0;
    const list = $("folderList");
    list.textContent = "";
    list.hidden = deny.length === 0;
    const visible = showAllFolders ? deny : deny.slice(0, 5);
    visible.forEach((folderPath, index) => {
      const row = document.createElement("div");
      row.className = "denyRow";
      row.setAttribute("role", "listitem");

      const pathSpan = document.createElement("span");
      pathSpan.className = "folderPath";
      pathSpan.textContent = folderPath;
      pathSpan.title = folderPath;

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "removeQuiet";
      removeBtn.textContent = "Remove";
      removeBtn.setAttribute("aria-label", `Remove folder ${folderPath}`);
      removeBtn.addEventListener("click", () => {
        void withBusy(async () => {
          await mutateSettings((next) => {
            next.files.deny.splice(index, 1);
          });
        });
      });

      row.append(pathSpan, removeBtn);
      list.appendChild(row);
    });
    const toggle = $("folderToggleBtn");
    if (deny.length > 5) {
      toggle.hidden = false;
      toggle.textContent = showAllFolders ? "Show fewer" : `Show all ${deny.length}`;
      toggle.setAttribute("aria-expanded", showAllFolders ? "true" : "false");
    } else {
      toggle.hidden = true;
      showAllFolders = false;
      toggle.setAttribute("aria-expanded", "false");
    }
  }

  function renderCommands() {
    const commands = (state.settings && state.settings.commands) || { enabled: false, deny: [] };
    const deny = Array.isArray(commands.deny) ? commands.deny : [];
    const data = { enabled: Boolean(commands.enabled), deny };
    if (!sectionChanged("commands", data)) return;
    $("commandsSwitch").setAttribute("aria-checked", data.enabled ? "true" : "false");
    $("commandsEmpty").hidden = deny.length > 0;
    const list = $("commandList");
    list.textContent = "";
    list.hidden = deny.length === 0;
    deny.forEach((name, index) => {
      const row = document.createElement("div");
      row.className = "denyRow";
      row.setAttribute("role", "listitem");
      const code = document.createElement("code");
      code.className = "commandName";
      code.textContent = name;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "removeQuiet";
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove command ${name}`);
      remove.addEventListener("click", () => {
        void withBusy(async () => {
          await mutateSettings((next) => {
            next.commands.deny.splice(index, 1);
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

    $("retryKeyBtn").addEventListener("click", () => {
      void withBusy(async () => {
        const updated = await invoke("retry_key");
        applyState(updated);
      });
    });

    $("stopBtn").addEventListener("click", () => {
      if (stopping || !state || state.paused) return;
      stopping = true;
      clearError();
      updateButtons();
      void (async () => {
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
        } finally {
          stopping = false;
          updateButtons();
        }
      })();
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

    $("filesSwitch").addEventListener("click", () => {
      void withBusy(async () => {
        await mutateSettings((next) => {
          next.files.enabled = !next.files.enabled;
        });
      });
    });

    $("dismissConversionBtn").addEventListener("click", () => {
      $("conversionNotice").hidden = true;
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

    $("folderToggleBtn").addEventListener("click", () => {
      showAllFolders = !showAllFolders;
      renderFiles();
    });


    $("openFdaStepBtn").addEventListener("click", () => {
      void withBusy(
        async () => {
          const updated = await invoke("open_full_disk_access");
          fdaOpenedSettings = true;
          setMessage($("fdaStepMessage"), "", "");
          applyState(updated);
        },
        $("fdaStepMessage")
      );
    });

    $("fdaBtn").addEventListener("click", () => {
      void withBusy(async () => {
        const updated = await invoke("open_full_disk_access");
        applyState(updated);
        showStatusMessage("System Settings opened at Full Disk Access.");
      });
    });

    $("reopenFdaStepBtn").addEventListener("click", () => {
      void withBusy(async () => {
        await invoke("reopen_app");
      }, $("fdaStepMessage"));
    });

    $("fdaReopenBtn").addEventListener("click", () => {
      void withBusy(async () => {
        await invoke("reopen_app");
      });
    });

    $("notNowFdaBtn").addEventListener("click", () => {
      void withBusy(async () => {
        const updated = await invoke("dismiss_full_disk_access_step");
        applyState(updated);
        $("hubAddress").focus();
      });
    });

    $("addFolderBtn").addEventListener("click", () => {
      void withBusy(async () => {
        const path = await invoke("pick_folder");
        if (!path) return;
        if (state.settings.files.deny.includes(path)) {
          showError("That folder is already blocked.");
          return;
        }
        const saved = await mutateSettings((next) => {
          next.files.deny.unshift(path);
        });
        if (!saved) sectionCache.delete("files");
      });
    });

    $("commandsSwitch").addEventListener("click", () => {
      void withBusy(async () => {
        await mutateSettings((next) => {
          next.commands.enabled = !next.commands.enabled;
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
      if (state.settings.commands.deny.includes(name)) {
        setMessage($("commandsMessage"), "That command is already blocked.", "error");
        return;
      }
      void withBusy(async () => {
        const saved = await mutateSettings(
          (next) => {
            next.commands.deny.unshift(name);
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
