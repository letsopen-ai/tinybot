# Open questions

Collected from the [16 December 2026 addendum](../design/addendum-2026-12-16.md) and from [SkyDive research v3](../research/skydive/tinybot-skydive-research-v3.md). Each item is still undecided. A recommendation is not a decision, and nothing below is marked accepted.

SkyDive v3 states: “Recommendations only. Chen has made no decisions on these proposals. Design v7 stays locked.”

## From the 16 December 2026 addendum

### Prototype behaviour awaiting confirmation

The addendum says these describe the prototype and that Chen has not confirmed the details. Source: [addendum, “Implementation choices awaiting confirmation”](../design/addendum-2026-12-16.md#implementation-choices-awaiting-confirmation).

- The prototype shows up to four computer icons, then `+N`. Chen asked for a cap and did not specify the number or the overflow control.
- The demo places never-used computers last in pairing order and counts paused work as active.
- The prototype sorts sessions by last opened time and keeps separate drafts and blocked-send notices.
- The demo allows one task per bot, shows it in every session, and returns receipts to the starting session.

### Recommendations Chen has not adopted

Source: [addendum, “Open recommendations (not decisions)”](../design/addendum-2026-12-16.md#open-recommendations-not-decisions). These are Opus recommendations, not decisions.

- Use React Aria’s own `Sheet` for the mobile bottom sheet. The shadcn Aria `Drawer` uses Base UI. The Radix `Drawer` uses Vaul, which the review found unmaintained. Opus measured about 9 KB more gzipped JavaScript for the Aria chat and sheet components than for Radix with Vaul (54.3 versus 45.8 KB).
- Pin the node’s GUI layer to Tauri v2 `2.13.x`.
- For v1, the tray could offer **Open tinyBot** in the browser or the installed PWA. An optional desktop chat window would have no native permissions. Keep phones on the PWA.
- Load chat from the owner’s live tinyBot URL learned at pairing, rather than bundling the chat UI.
- Have the Rust main process launch `cua-driver` directly, without Tauri’s shell plugin.
- Render approvals, Pause/Stop, Undo/Restore, blocked-send notices, task cards and receipts only from Bot DO and Hub events. Do not let the model generate those controls or records. Opus, round 1, repeated in round 4.
- Limit the `json-render` catalog to presentational content. In the Bot DO, reject `watch`, `onSuccess` and `onError` action chains, and every action except `REPLY_ACTION`. Check clicks against the stored reply and treat them as user messages. Fall back to prose if the interactive content fails.

### Questions for Chen

Source: [addendum, “Open questions for Chen”](../design/addendum-2026-12-16.md#open-questions-for-chen).

**Interface and desktop**

- Should the icon cap be four with `+N` for overflow?
- Should the mobile picker use React Aria `Sheet` or shadcn’s Aria `Drawer`?
- Does v1 need a desktop chat window, or is the **Open tinyBot** tray item enough?
- Should a chat window load the owner’s live site or bundled UI assets?
- Must the node also support running headless, without a GUI?
- Which platforms come first? Should the order be macOS, Windows, then Linux in preview?
- Does “lighter” mean a smaller download, lower memory use, or both?

**Interactive replies**

- Should tinyBot adopt the authority rule for controls, notices and receipts?
- Should the Bot DO enforce the proposed `json-render` catalog, single-action restriction, validation and text fallback?

**Computers and model connections**

- What should happen to a desktop action already in progress when the owner removes that bot’s access? The addendum points at [Agents and machines](../prototype/notes/AGENTS-AND-MACHINES.md).
- Should a future release offer “use only this computer” as a separate option alongside the preference pin? The addendum points at [Chat pin and machine notes](../prototype/notes/CHAT-PIN-AND-MACHINE-NOTES.md).
- Should users be able to opt into automatic fallback between connections?
- Should one account support multiple gateways or key aliases beyond `default`?
- Which token refresh failures should be retried before requiring reconnection?
- Should tunnels ever allow plain HTTP? What rules should govern private addresses and redirects for custom endpoints?
- Should custom headers vary by bot? How should tinyBot choose between Responses and Chat Completions?

The last five are left open by the [model connection note](../prototype/notes/MODEL-CONNECTIONS.md), as the addendum says.

## From SkyDive research v3

Source: [tinybot-skydive-research-v3.md](../research/skydive/tinybot-skydive-research-v3.md), 17 December 2026. Section 7 uses **[needs Chen]** for open decisions. Section 9 lists seven decisions for Chen. None of them is recorded as made.

### Phase 0

- Allow `@cf/...` IDs alongside `provider/model` in Gateway settings. (§7, route B)
- Test the ChatGPT legacy token only with an OpenAI model, as a separate fallback. (§7)
- If no DeepSeek route supports a workable loop, reopen the model question. (§7)

### Phase 1

- Approval and control: key screenshots in `json-render` cards, receipts, and Pause/Stop, shown on the desktop pill and the phone PWA, with the Hub arbitrating explicit approvals. (§7)
- Hold until the owner responds or the task times out, then fail closed. Without push, work may stall until the PWA reopens. Task-scoped pre-authorization is a separate consideration, not a decision. (§7)
- Return an optional observation with the action result. Cache frames locally during active work and send no unsolicited frames. Add a coordinate-space field only if testing warrants it. (§7)
- Short `cua_act` batches, capped at 3–5 actions, with the Bot DO checks and the node rules in §7.
- Local safety rules: deny dangerous commands, always ask for sensitive shortcuts, use local heuristics if scoring fails, and check risk words in multiple languages, including Chinese. Keep approvals mandatory for send, pay, delete and credential actions. (§7)
- Guide and modes: if accessible, extend the macOS driver overlay. Background bots get labelled, coloured cursors. Only the user’s selected read-only Guide may point, label, highlight and clear annotations. (§7)

### Phase 1b and Live Mode

- Apply one rule to local speech and vision: in-process Rust with pinned, checksummed models, or a user-installed loopback service that tinyBot never starts. Review any new bundled non-Rust helper separately. (§7)
- Let Bot DO TypeScript match fixed commands before inference only with an explicit target or one unambiguous accessible or pinned online machine, preserving Hub dispatch. (§7)
- Live Mode stays research until five conditions hold. Three of them are marked needs Chen: define desktop collaboration scope given the PRD’s remote-streaming exclusion; approve a realtime connection if the existing one cannot carry it; reconcile the realtime model with the bot-level model rule. (§7)

### Seven decisions v3 leaves with Chen

Source: [v3 §9](../research/skydive/tinybot-skydive-research-v3.md). Quoted as questions, not as outcomes.

1. Accept an OpenAI-only legacy token and allow `@cf/...` Gateway IDs?
2. Lead Phase 1 and public positioning with the phone owner, omit Drive, and keep shared use with user-selected Guide and voice focus?
3. Review the v7 tool changes together or separately? The proposed changes are observations with action results, rechecked accessibility numbers, short batches, a coordinate field if justified, explicit Background scope changes, and node-enforced read-only Guide.
4. Hold approvals until task timeout and accept the no-push stall, or add bounded pre-authorization? Require send, pay, delete and credential prompts? Allow tested URL cues and escalation-only model input?
5. Can tinyBot modify `cua-driver` and its overlay, and port small MIT Freefall checks and tables with attribution and a pinned commit?
6. Allow fixed Bot DO commands with a clear machine target and Hub dispatch? Keep vision in the cloud, or allow the local speech options for both, reviewing each bundled non-Rust helper separately?
7. Keep local desktop collaboration on the five-condition research track, or rule it out permanently?

### Shared recommendations that remain proposals

Source: [v3 §8](../research/skydive/tinybot-skydive-research-v3.md). v3 presents these as overlap between Neon and Opus, not as Chen’s decisions.

- Lead with remote control of paired machines. Keep planning in Pi, dispatch in the Hub, and screen capture tied to steps.
- Test the two DeepSeek connections first. Keep the legacy token for OpenAI.
- Put phone approvals, Background, read-only Guide and short checked batches ahead of voice and fixed commands. Keep irreversible actions protected. Models can only add a pause.
- Prefer the same two local options for speech and vision. Keep Live Mode in research.

v3 also records points the reviewers did not settle with each other: bundled non-Rust helpers, whether Background is one app per session or may switch apps through a checked change of scope, and Round E details that Opus had not yet reviewed. Those remain reviewer positions.
