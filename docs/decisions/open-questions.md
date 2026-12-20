# Open questions

Updated 18 December 2026 (Asia/Shanghai). The four high-impact decision groups from the [16 December 2026 addendum](../design/addendum-2026-12-16.md) and [SkyDive research v3](../research/skydive/tinybot-skydive-research-v3.md) are now locked in [Phase 0 decisions](phase0-decisions.md). This page records which questions those locks resolved and which secondary questions remain genuinely open. A recommendation that was not part of the four locked groups is still not a decision.

## Resolved by Phase 0 decisions

The authoritative record, rationale, and Phase 0 report citations are in [Phase 0 decisions](phase0-decisions.md).

### Interactive reply and control authority (Phase 1)

Resolved in [Phase 0 decisions §1](phase0-decisions.md#1-interactive-reply-and-control-authority-phase-1):

- Opus’s authority rule is adopted. Approvals, Pause/Stop, Undo/Restore, blocked-send notices, task cards, and receipts render only from Bot DO and Hub DO events and never come from the model.
- The `json-render` catalog is restricted to presentational content. The Bot DO rejects `watch`, `onSuccess`, `onError` action chains, and every action except `REPLY_ACTION`; clicks are checked against the stored reply and treated as user messages; failures fall back to prose.

This resolves the corresponding “Interactive replies” questions in the [addendum](../design/addendum-2026-12-16.md#open-questions-for-chen) and the Opus authority and reply-validation recommendations in [addendum, “Open recommendations (not decisions)”](../design/addendum-2026-12-16.md#open-recommendations-not-decisions).

### Desktop window, UI shell details, and platform order (Phase 2)

Resolved in [Phase 0 decisions §2](phase0-decisions.md#2-desktop-window-ui-shell-details-and-platform-order-phase-2):

- Desktop v1 is a tray-only Tauri v2 (`2.13.x`) single-process node. **Open tinybots** launches the owner’s live tinybots URL in the browser or installed PWA; there is no bundled chat UI and no v1 desktop chat window.
- The Rust host launches `cua-driver` directly, without `cua-driver-sdk::EmbeddedCuaDriverHost` and without Tauri’s shell plugin, and passes `CUA_DRIVER_RS_UPDATE_CHECK=0` alongside `DO_NOT_TRACK=1` and `CUA_DRIVER_RS_TELEMETRY_ENABLED=0`.
- The mobile bottom sheet uses React Aria’s own `Sheet` (not Vaul or Base UI).
- The computer icon row cap is locked at **4 icons + `+N`** overflow.
- Platform order is **macOS first**, **Windows second**, **Linux in preview**.

This resolves the addendum interface and desktop questions on Tauri version, live-site versus bundled UI, tray item versus desktop chat window, icon cap and overflow, mobile picker implementation, and platform order. It does not settle the unasked secondary details listed under [Still open](#still-open).

### Model connections and wire defaults (Phase 0 and Phase 1)

Resolved in [Phase 0 decisions §3](phase0-decisions.md#3-model-connections-and-wire-defaults-phase-0-and-phase-1):

- Cloudflare AI Gateway settings allow `@cf/...` model IDs alongside `provider/model`.
- The ChatGPT legacy subscription token is reserved for OpenAI models only, as a separate fallback.
- The screenshot downsampler cap stays at `<= 1 MiB` pre-base64 raw bytes plus a `<= 1.6 MiB` post-JSON frame guard.
- Idle 30-second heartbeats MUST send static `{"t":"ping"}` with no `ts` for zero-wakeup DO Hibernation (`setWebSocketAutoResponse`), and Hub union assembly strips `outputSchema` and `annotations` and truncates tool descriptions to `<= 1 KiB`.
- The Codex local CLI template passes `-c 'approval_policy="never"'`, `-c 'sandbox_workspace_write.exclude_slash_tmp=true'`, `-c 'sandbox_workspace_write.exclude_tmpdir_env_var=true'`, and `--ignore-user-config --ignore-rules`; the tray UI warns about Codex Seatbelt’s read-side scope.

This resolves SkyDive v3’s `@cf/...` and legacy-token Phase 0 questions and the associated Phase 0 measurement-driven defaults, with citations in [G-pi](../validation/g-pi-deepseek-report.md), [G-net](../validation/g-net-wss-report.md), and [G-agent](../validation/g-agent-cli-report.md).

### SkyDive v3 scope for v1

Resolved in [Phase 0 decisions §4](phase0-decisions.md#4-skydive-v3-scope-for-v1):

- v1 ships v7 plus the 16 December addendum plus the Phase 0 engineering locks first.
- SkyDive v3’s Phase 1 proposals — short 3–5 action `cua_act` batches, phone and desktop pill approvals, read-only Guide, and labelled Background cursors — are staged as the immediate post-v1 iteration.
- Live Mode remains in research.

This resolves the v1 scope question. It does not adopt the staged SkyDive proposals as v1 requirements or settle their detailed designs.

## Still open

These secondary items were outside the four locked groups and are not decided by [Phase 0 decisions](phase0-decisions.md).

### Owner validation and release sign-off

- **Consumer CLI subscription terms before public release.** Confirm whether interactive tinybots-triggered `claude -p` and `codex exec` use fits Anthropic’s and OpenAI’s current terms, including the higher risk of unattended scheduled Routines calling `agent_claude`; see [G-agent report, §5 “Policy, Terms & Subscription Compliance Notes for Owner Review”](../validation/g-agent-cli-report.md) and the addendum’s local CLI delegation note.
- **Live DeepSeek 4.1 Flash 1214 peak/off-peak measurements.** The three live routes were skipped for missing credentials. Run the documented benchmark with real keys during Shanghai peak and off-peak windows to capture latency, served model version, vision, native `tool_calls`, `parallel_tool_calls: false`, streaming, and `json-render` compliance; see [G-pi report, §3 “Three-Route Matrix Table”](../validation/g-pi-deepseek-report.md) and [§4 item 3](../validation/g-pi-deepseek-report.md).
- **Post-deploy live-domain Clash soak.** After deploying `HubDO` to the owner’s Cloudflare custom domain, soak 1–2 nodes under Clash (`DOMAIN-SUFFIX,<domain>,PROXY`) across a macOS sleep/wake cycle and verify automatic reconnect plus `status` re-sync within the backoff window; see [G-net report, §6.3 “Remaining Owner-Side Live Verification”](../validation/g-net-wss-report.md) and criterion 11 in [§2](../validation/g-net-wss-report.md).
- **macOS production packaging sign-off.** After building and notarizing the Developer ID-signed `tinybots.app`, grant Accessibility and Screen Recording once to `tinybots.app`, verify only tinybots appears in System Settings, and confirm live pixels and the agent cursor; see [G-cua report, §4.6 “Self-Check Raw JSON Outputs”](../validation/g-cua-macos-report.md).

### Prototype details not covered by the locks

- Should never-used computers stay last in pairing order, and should paused work count as active? See [addendum, “Implementation choices awaiting confirmation”](../design/addendum-2026-12-16.md#implementation-choices-awaiting-confirmation) and [computer icons note](../prototype/notes/BOT-COMPUTER-ICONS.md).
- Should sessions sort by last opened time, and should drafts and blocked-send notices stay separate per session? See [bot sessions note](../prototype/notes/BOT-SESSIONS.md).
- Should the demo’s one-task-per-bot behaviour, task visibility across every session, and receipts returning to the starting session remain the product rule? See [addendum, “Implementation choices awaiting confirmation”](../design/addendum-2026-12-16.md#implementation-choices-awaiting-confirmation) and [notes](../prototype/notes/NOTES.md).

### Product and model-connection questions

These were listed in the addendum’s [“Open questions for Chen”](../design/addendum-2026-12-16.md#open-questions-for-chen) and [model connection note](../prototype/notes/MODEL-CONNECTIONS.md), and the Phase 0 locks did not answer them:

- Must the node also support running headless, without a GUI?
- Does “lighter” mean a smaller download, lower memory use, or both?
- What should happen to a desktop action already in progress when the owner removes that bot’s access? See [Agents and machines](../prototype/notes/AGENTS-AND-MACHINES.md).
- Should a future release offer “use only this computer” as a separate option alongside the preference pin? See [Chat pin and machine notes](../prototype/notes/CHAT-PIN-AND-MACHINE-NOTES.md).
- Should users be able to opt into automatic fallback between connections?
- Should one account support multiple gateways or key aliases beyond `default`?
- Which token refresh failures should be retried before requiring reconnection?
- Should tunnels ever allow plain HTTP? What rules should govern private addresses and redirects for custom endpoints?
- Should custom headers vary by bot? How should tinybots choose between Responses and Chat Completions?

### SkyDive v3 proposals deferred to post-v1

The v1 scope is settled, but the detailed SkyDive v3 proposals are not v1 requirements. These remain staged for the immediate post-v1 iteration or, for Live Mode, research; see [SkyDive research v3, §7–§9](../research/skydive/tinybot-skydive-research-v3.md):

- Short `cua_act` batches capped at 3–5 actions, with Bot DO checks and node rules.
- Phone and desktop pill approvals, including the approval hold/timeout policy and whether to add bounded task-scoped pre-authorization; local safety checks and guaranteed prompts for send, pay, delete, and credential actions.
- Optional observation with action results, coordinate-space field if justified, read-only Guide and its overlay approach, and labelled Background cursors; the G-cua report notes native labelled multi-cursors already exist while Guide drawings would need a separate same-process overlay.
- Local speech and vision options, fixed Bot DO commands with a clear machine target and Hub dispatch, and permission to modify `cua-driver` or port MIT Freefall checks.
- Live Mode’s open conditions: desktop collaboration scope, realtime transport choice, and reconciliation with the bot-level model rule.
