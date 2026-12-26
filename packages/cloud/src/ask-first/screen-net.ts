/**
 * Hub-side screen safety net for ask-first.
 *
 * Keeps only minimal data from the last look (matched button/menu rows with
 * snapshot id, window id, app/window title, and screenshot-pixel frame when
 * `window_bounds` + `screenshot_scale` are known — never other page text,
 * values or password fields).
 *
 * Handles:
 * - Full reads vs `since` diffs (merges diffs into the stored look for the
 *   same window; `knownSafe` only holds for complete, untruncated full reads).
 * - All 3 documented `run_steps` forms (`{tool, args}`, `{tool, ...fields}`,
 *   `{<tool>: args}`), batch defaults, window inheritance, name/role/nth targets,
 *   and `observe` results.
 * - Full coverage of changing screen tools (unlisted non-readonly screen tools
 *   return `unknown` so "didn't use it" is never falsely shown).
 */

import { STEP_KIND_LABELS, type StepKind } from "@tinybots/protocol";
import {
  classifyActionLabel,
  classifyActionLabelForRole,
  classifyShortcutContext,
  isInspectableRole,
  normalizeLabel,
} from "./labels";

export interface MatchedScreenElement {
  token: string | null;
  row: number | null;
  role: string;
  label: string;
  kinds: StepKind[];
  /** Already converted to window-local screenshot pixels when window_bounds + screenshot_scale were present. */
  frame?: { x: number; y: number; width: number; height: number } | null;
}

export interface ParsedScreenLook {
  snapshotId: string | null;
  windowId: number | null;
  pid: number | null;
  appName: string | null;
  windowTitle: string | null;
  sourceTool: string;
  matched: MatchedScreenElement[];
  /** True whenever this look is NOT a complete, untruncated, unfiltered full read. */
  truncated: boolean;
  /** True when parsed from a `since` diff rather than a full read. */
  isDiff?: boolean;
  /** True when the diff reported `reindexed:`. */
  reindexed?: boolean;
  /** True when the diff reported `no change`. */
  noChange?: boolean;
  /** Rows removed by `-` or changed by `~` in a diff (old snapshot row indices). */
  removedRows?: number[];
  /** True for `include_accessibility_tree:false` screenshot-only reads. */
  screenshotOnly?: boolean;
}

export type ScreenInspection =
  | { action: "allow" }
  | { action: "unknown"; reason: string; targetKey: string }
  | { action: "match"; kinds: StepKind[]; label: string; targetKey: string }
  | { action: "batch_multiple"; labels: string[]; kinds: StepKind[]; targetKey: string };

const LOOK_TOOLS = new Set([
  "get_window_state",
  "get_desktop_state",
  "get_browser_state",
]);

/** Changing tools explicitly inspected by the net. */
const INSPECTED_CHANGING_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "invoke_menu",
  "type_text",
  "press_key",
  "hotkey",
  "set_value",
  "drag",
  "browser_click",
  "browser_type",
  "browser_pointer",
  "browser_select",
  "browser_dialog",
  "run_steps",
  "run_script",
]);

/** Non-readonly screen tools that clearly never pay, send, delete, or change an account. */
const BENIGN_CHANGING_SCREEN_TOOLS = new Set([
  "scroll",
  "move_cursor",
  "bring_to_front",
  "set_window_frame",
  "agent_display",
  "set_agent_cursor_enabled",
  "set_agent_cursor_motion",
  "set_agent_cursor_theme",
  "set_agent_cursor_badge",
  "start_recording",
  "stop_recording",
  "start_session",
  "end_session",
  "check_permissions",
  "browser_motion_policy",
]);

const RUN_STEPS_META_KEYS = new Set(["wait_for", "expect", "timeout_ms"]);

const KNOWN_STEP_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "set_value",
  "type_text",
  "press_key",
  "hotkey",
  "scroll",
  "drag",
  "move_cursor",
  "invoke_menu",
  "get_window_state",
  "zoom",
]);

export function isLookTool(toolName: string): boolean {
  return LOOK_TOOLS.has(toolName);
}

/** True for any non-readonly screen tool that should pass through the safety net. */
export function isChangingScreenTool(toolName: string, isKnownNonReadonlyScreen = false): boolean {
  if (LOOK_TOOLS.has(toolName)) return false;
  if (INSPECTED_CHANGING_TOOLS.has(toolName)) return true;
  if (isKnownNonReadonlyScreen && !BENIGN_CHANGING_SCREEN_TOOLS.has(toolName)) return true;
  return false;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function parseWindowBounds(raw: unknown): Bounds | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const b = raw as Record<string, unknown>;
  const x = asNumber(b.x);
  const y = asNumber(b.y);
  const width = asNumber(b.width ?? b.w);
  const height = asNumber(b.height ?? b.h);
  if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) {
    return null;
  }
  return { x, y, width, height };
}

/**
 * Converts a cua-driver AX `frame` ({x,y,w,h} in screen-space points) into
 * window-local screenshot pixels using `window_bounds` and `screenshot_scale`.
 * Returns null if `window_bounds` or `screenshot_scale` is missing so (x,y)
 * clicks fall back safely to `unknown` instead of guessing the wrong scale.
 */
function frameToScreenshotPixels(
  raw: unknown,
  windowBounds: Bounds | null,
  screenshotScale: number | null,
  screenshotWidth: number | null,
  screenshotHeight: number | null,
  screenshotFrameValid = true,
): Bounds | null {
  if (!screenshotFrameValid) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!windowBounds) return null;
  // Prefer screenshot_width / window_bounds.width when both exist so downscaling
  // by max_image_dimension is always reflected (R2-9).
  const effectiveScale =
    screenshotWidth !== null && screenshotWidth > 0 && windowBounds.width > 0
      ? screenshotWidth / windowBounds.width
      : screenshotScale;
  if (!effectiveScale || effectiveScale <= 0) return null;
  const f = raw as Record<string, unknown>;
  const x = asNumber(f.x);
  const y = asNumber(f.y);
  const w = asNumber(f.w ?? f.width);
  const h = asNumber(f.h ?? f.height);
  if (x === null || y === null || w === null || h === null || w <= 0 || h <= 0) {
    return null;
  }
  const px = (x - windowBounds.x) * effectiveScale;
  const py = (y - windowBounds.y) * effectiveScale;
  const pw = w * effectiveScale;
  const ph = h * effectiveScale;
  if (
    screenshotWidth !== null &&
    screenshotHeight !== null &&
    (px > screenshotWidth + 2 || py > screenshotHeight + 2 || px + pw < -2 || py + ph < -2)
  ) {
    return null;
  }
  return { x: px, y: py, width: pw, height: ph };
}

function extractResultPayload(mcpResult: unknown): Record<string, unknown> | null {
  if (!mcpResult || typeof mcpResult !== "object" || Array.isArray(mcpResult)) return null;
  const record = mcpResult as Record<string, unknown>;
  if (
    record.structuredContent &&
    typeof record.structuredContent === "object" &&
    !Array.isArray(record.structuredContent)
  ) {
    return record.structuredContent as Record<string, unknown>;
  }
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      if (!block || typeof block !== "object") continue;
      const item = block as Record<string, unknown>;
      if (item.type === "text" && typeof item.text === "string") {
        const trimmed = item.text.trim();
        if (trimmed.startsWith("{")) {
          try {
            const parsed = JSON.parse(trimmed) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              return parsed as Record<string, unknown>;
            }
          } catch {
            // Fall through to markdown parser.
          }
        }
      }
    }
  }
  return record;
}

/** Extracts an embedded `observe` / `get_window_state` result from a `run_steps` response. */
export function extractObserveResult(mcpResult: unknown): unknown | null {
  const payload = extractResultPayload(mcpResult);
  if (!payload) return null;
  const candidate = payload.observe ?? payload.observation ?? payload.window_state;
  if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
    return { structuredContent: candidate };
  }
  if (typeof candidate === "string" && candidate.trim()) {
    return { content: [{ type: "text", text: candidate }] };
  }
  // Sometimes run_steps appends the observe markdown block as a text block in content[].
  if (mcpResult && typeof mcpResult === "object" && Array.isArray((mcpResult as Record<string, unknown>).content)) {
    const content = (mcpResult as Record<string, unknown>).content as unknown[];
    for (let i = content.length - 1; i >= 0; i -= 1) {
      const block = content[i];
      if (!block || typeof block !== "object") continue;
      const item = block as Record<string, unknown>;
      if (
        item.type === "text" &&
        typeof item.text === "string" &&
        (/snapshot[_\s]?id[:=]\s*s[0-9a-f]+/i.test(item.text) ||
          /no change since\s+s[0-9a-f]+/i.test(item.text) ||
          /^[+~-]\s+\[\d+\]/m.test(item.text))
      ) {
        return { content: [{ type: "text", text: item.text }] };
      }
    }
  }
  return null;
}

function extractMarkdownText(mcpResult: unknown, payload: Record<string, unknown> | null): string | null {
  if (payload && typeof payload.tree_diff === "string" && payload.tree_diff.trim()) {
    return payload.tree_diff;
  }
  if (payload && typeof payload.tree_markdown === "string") return payload.tree_markdown;
  if (!mcpResult || typeof mcpResult !== "object" || Array.isArray(mcpResult)) return null;
  const record = mcpResult as Record<string, unknown>;
  if (Array.isArray(record.content)) {
    const texts: string[] = [];
    for (const block of record.content) {
      if (!block || typeof block !== "object") continue;
      const item = block as Record<string, unknown>;
      if (item.type === "text" && typeof item.text === "string") texts.push(item.text);
    }
    if (texts.length > 0) return texts.join("\n");
  }
  return null;
}

const KNOWN_ROLE_PATTERN =
  "(?:menu\\s+item|toolbar\\s+button|push\\s+button|popup\\s+button|menu\\s+button|AXMenuItem|AXMenuButton|AXButton|AXPopUpButton|AXLink|[A-Za-z][A-Za-z0-9_-]{0,24})";

const TRAILING_ATTRS_PATTERN =
  "(?:\\s+(?:\\([^)]*\\)|\\[[^\\]]*\\]|[A-Za-z_][A-Za-z0-9_\\-]*=(?:\"[^\"]*\"|'[^']*'|\\S+)|[\u2318\u2303\u2325\u21e7\u21a9\u21b5\u232b\u2326\u23ce]+))*";

const MARKDOWN_ROW_RE = new RegExp(
  `^\\s*(?:([+~-])\\s+)?(?:[-*]\\s+)?\\[(\\d+)\\]\\s+(${KNOWN_ROLE_PATTERN})\\s+(?:"([^"]+)"|'([^']+)'|([^"'=\\s][^"']*?))${TRAILING_ATTRS_PATTERN}\\s*$`,
  "i",
);

const UNPARSED_ACTIONABLE_ROW_RE = new RegExp(
  `^\\s*(?:([+~])\\s+)?(?:[-*]\\s+)?\\[(\\d+)\\]\\s+(${KNOWN_ROLE_PATTERN})\\b`,
  "i",
);

const DIFF_REMOVED_RE = /^\s*-\s+\[(\d+)\]/;

const BROWSER_REF_RE = new RegExp(
  `^\\s*(?:[-*]\\s+)?\\[?(p[A-Za-z0-9]+:\\d+)\\]?\\s+(${KNOWN_ROLE_PATTERN})\\s+(?:"([^"]+)"|'([^']+)'|([^"'=\\s][^"']*?))${TRAILING_ATTRS_PATTERN}\\s*$`,
  "i",
);

const SNAPSHOT_HEADER_RE = /\bsnapshot[_\s]?id\s*[:=]\s*(s[0-9a-f]+)\b/i;

/**
 * Parses a look tool's MCP result into minimal metadata + ONLY actionable
 * button/menu rows that match the word lists. Never retains other text,
 * values, URLs, or password fields.
 */
export function parseScreenLook(
  sourceTool: string,
  mcpResult: unknown,
  callArgs: Record<string, unknown> = {},
): ParsedScreenLook {
  const payload = extractResultPayload(mcpResult);
  const rawMarkdown = extractMarkdownText(mcpResult, payload);
  const headerSnapshot = rawMarkdown ? SNAPSHOT_HEADER_RE.exec(rawMarkdown)?.[1] ?? null : null;
  const snapshotId = asString(payload?.snapshot_id ?? payload?.snapshotId) ?? headerSnapshot;
  const windowId = asNumber(payload?.window_id ?? payload?.windowId);
  const pid = asNumber(payload?.pid);
  const appName = asString(payload?.app_name ?? payload?.appName);
  const windowTitle = asString(payload?.window_title ?? payload?.windowTitle ?? payload?.title);
  const windowBounds = parseWindowBounds(payload?.window_bounds);
  const screenshotScale = asNumber(payload?.screenshot_scale);
  const screenshotWidth = asNumber(payload?.screenshot_width);
  const screenshotHeight = asNumber(payload?.screenshot_height);
  const screenshotFrameValid = payload?.screenshot_frame_valid !== false;

  const screenshotOnly = callArgs.include_accessibility_tree === false;
  const narrowed =
    Boolean(asString(callArgs.query)) ||
    asNumber(callArgs.max_depth) !== null ||
    asNumber(callArgs.max_elements) !== null;

  const sinceStatus = asString(payload?.since_status)?.toLowerCase() ?? "";
  const hasTreeDiff = typeof payload?.tree_diff === "string" && payload.tree_diff.trim().length > 0;
  const markdownHasDiffLines = Boolean(
    rawMarkdown && (/^[+~-]\s+\[\d+\]/m.test(rawMarkdown) || /\bno change since\b/i.test(rawMarkdown)),
  );
  const reindexed = Boolean(rawMarkdown && /^reindexed:/im.test(rawMarkdown));
  const noChange =
    sinceStatus === "no_change" ||
    sinceStatus === "unchanged" ||
    Boolean(rawMarkdown && /\bno change since\b/i.test(rawMarkdown));
  const isDiff =
    hasTreeDiff ||
    sinceStatus === "diff" ||
    sinceStatus === "no_change" ||
    sinceStatus === "unchanged" ||
    markdownHasDiffLines ||
    (Boolean(callArgs.since) && !sinceStatus.includes("full") && !sinceStatus.includes("fallback"));

  let truncated =
    payload?.truncated === true ||
    payload?.elements_complete === false ||
    payload?.degraded === true ||
    narrowed ||
    Boolean(rawMarkdown && /tree truncated at/i.test(rawMarkdown)) ||
    (isDiff && !noChange && reindexed);

  const matched: MatchedScreenElement[] = [];
  const removedRows: number[] = [];

  if (payload && Array.isArray(payload.elements)) {
    for (const entry of payload.elements) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const el = entry as Record<string, unknown>;
      if (el.is_password === true) continue;
      const role = asString(el.role);
      const label = asString(el.label);
      if (!role || !label || !isInspectableRole(role)) continue;
      const kinds = classifyActionLabelForRole(label, role, { appName, windowTitle });
      if (kinds.length === 0) continue;
      matched.push({
        token: asString(el.element_token ?? el.ref),
        row: asNumber(el.element_index),
        role,
        label,
        kinds,
        frame: frameToScreenshotPixels(
          el.frame,
          windowBounds,
          screenshotScale,
          screenshotWidth,
          screenshotHeight,
          screenshotFrameValid,
        ),
      });
    }
  } else if (rawMarkdown) {
    for (const line of rawMarkdown.split(/\r?\n/)) {
      if (/password/i.test(line) && /true|is_password/i.test(line)) continue;
      if (isDiff) {
        const rem = DIFF_REMOVED_RE.exec(line);
        if (rem) {
          removedRows.push(Number.parseInt(rem[1]!, 10));
          continue;
        }
      }
      const browserMatch = sourceTool === "get_browser_state" ? BROWSER_REF_RE.exec(line) : null;
      if (browserMatch) {
        const ref = browserMatch[1]!;
        const role = browserMatch[2]!.trim();
        const label = (browserMatch[3] ?? browserMatch[4] ?? browserMatch[5] ?? "").trim();
        if (!isInspectableRole(role) || !label) continue;
        const kinds = classifyActionLabelForRole(label, role, { appName, windowTitle });
        if (kinds.length === 0) continue;
        matched.push({ token: ref, row: null, role, label, kinds, frame: null });
        continue;
      }
      const rowMatch = MARKDOWN_ROW_RE.exec(line);
      if (!rowMatch) {
        // R2-1: any changed/added diff row or actionable full-read row we cannot
        // parse cleanly makes the look partial so knownSafe can never fire.
        const unparsed = UNPARSED_ACTIONABLE_ROW_RE.exec(line);
        if (unparsed) {
          const diffOp = unparsed[1] ?? null;
          const rowRole = unparsed[3] ?? "";
          if (diffOp === "+" || diffOp === "~" || isInspectableRole(rowRole)) {
            truncated = true;
          }
        }
        continue;
      }
      const diffOp = rowMatch[1] ?? null;
      const row = Number.parseInt(rowMatch[2]!, 10);
      if (diffOp === "-") {
        if (Number.isFinite(row)) removedRows.push(row);
        continue;
      }
      if (diffOp === "~" && Number.isFinite(row)) {
        // Changed row replaces the prior row index even if the new label no longer matches.
        removedRows.push(row);
      }
      const role = rowMatch[3]!.trim();
      const label = (rowMatch[4] ?? rowMatch[5] ?? rowMatch[6] ?? "").trim();
      if (!isInspectableRole(role) || !label) continue;
      // Unquoted label still containing an unparsed trailing quote or key=value makes look partial.
      if (!rowMatch[4] && !rowMatch[5] && /["']/.test(label)) {
        truncated = true;
      }
      const kinds = classifyActionLabelForRole(label, role, { appName, windowTitle });
      if (kinds.length === 0) continue;
      matched.push({
        token: snapshotId ? `${snapshotId}:${row}` : null,
        row: Number.isFinite(row) ? row : null,
        role,
        label,
        kinds,
        frame: null,
      });
    }
  }

  return {
    snapshotId,
    windowId,
    pid,
    appName,
    windowTitle,
    sourceTool,
    matched,
    truncated,
    isDiff,
    reindexed,
    noChange,
    removedRows,
    screenshotOnly,
  };
}

function sameWindow(a: ParsedScreenLook, b: ParsedScreenLook): boolean {
  // R2-7: without window_id on both sides we cannot prove they are the same window.
  if (a.windowId === null || b.windowId === null) return false;
  if (a.windowId !== b.windowId) return false;
  if (a.pid !== null && b.pid !== null && a.pid !== b.pid) return false;
  return true;
}

/**
 * Merges a `since` diff or screenshot-only read into the previously stored look
 * for the same window so earlier matched buttons are never lost and `knownSafe`
 * is never set from a partial diff.
 */
export function mergeScreenLook(
  previous: ParsedScreenLook | null,
  incoming: ParsedScreenLook,
): ParsedScreenLook {
  if (incoming.screenshotOnly) {
    if (previous && (sameWindow(previous, incoming) || incoming.windowId === null)) {
      return {
        ...previous,
        snapshotId: incoming.snapshotId ?? previous.snapshotId,
        appName: incoming.appName ?? previous.appName,
        windowTitle: incoming.windowTitle ?? previous.windowTitle,
      };
    }
    return { ...incoming, truncated: true };
  }
  if (!incoming.isDiff) {
    return incoming;
  }
  if (!previous || !sameWindow(previous, incoming) || incoming.reindexed) {
    // Cannot prove unchanged rows belong to this snapshot: keep diff matches as partial!
    return { ...incoming, truncated: true };
  }
  const removed = new Set(incoming.removedRows ?? []);
  const byRow = new Map<number, MatchedScreenElement>();
  const withoutRow: MatchedScreenElement[] = [];
  for (const item of previous.matched) {
    if (item.row !== null && removed.has(item.row)) continue;
    const updated: MatchedScreenElement = {
      ...item,
      token:
        incoming.snapshotId && item.row !== null ? `${incoming.snapshotId}:${item.row}` : item.token,
    };
    if (item.row !== null) byRow.set(item.row, updated);
    else withoutRow.push(updated);
  }
  for (const item of incoming.matched) {
    if (item.row !== null) byRow.set(item.row, item);
    else withoutRow.push(item);
  }
  return {
    snapshotId: incoming.snapshotId ?? previous.snapshotId,
    windowId: incoming.windowId ?? previous.windowId,
    pid: incoming.pid ?? previous.pid,
    appName: incoming.appName ?? previous.appName,
    windowTitle: incoming.windowTitle ?? previous.windowTitle,
    sourceTool: incoming.sourceTool,
    matched: [...byRow.values(), ...withoutRow],
    truncated: previous.truncated || incoming.truncated,
    isDiff: true,
  };
}

function pointInFrame(
  x: number,
  y: number,
  frame: { x: number; y: number; width: number; height: number },
): boolean {
  return x >= frame.x && x <= frame.x + frame.width && y >= frame.y && y <= frame.y + frame.height;
}

function tokenParts(token: string): { snapshotId: string | null; row: number | null } {
  const colon = token.lastIndexOf(":");
  if (colon <= 0) return { snapshotId: null, row: null };
  const row = Number.parseInt(token.slice(colon + 1), 10);
  return {
    snapshotId: token.slice(0, colon),
    row: Number.isFinite(row) ? row : null,
  };
}

function lookupMatchedElement(
  token: string,
  look: ParsedScreenLook | null,
): { found: MatchedScreenElement | null; knownSafe: boolean } {
  if (!look) return { found: null, knownSafe: false };
  const exact = look.matched.find((item) => item.token === token);
  if (exact) return { found: exact, knownSafe: false };
  const parsed = tokenParts(token);
  if (parsed.snapshotId && look.snapshotId && parsed.snapshotId !== look.snapshotId) {
    return { found: null, knownSafe: false };
  }
  if (parsed.row !== null) {
    const byRow = look.matched.find((item) => item.row === parsed.row);
    if (byRow) return { found: byRow, knownSafe: false };
  }
  // Same snapshot and full, untruncated, unfiltered read only.
  if (look.snapshotId && parsed.snapshotId === look.snapshotId && !look.truncated) {
    return { found: null, knownSafe: true };
  }
  return { found: null, knownSafe: false };
}

function lookupByIndex(
  index: number,
  look: ParsedScreenLook | null,
): { found: MatchedScreenElement | null; knownSafe: boolean } {
  if (!look) return { found: null, knownSafe: false };
  const byRow = look.matched.find((item) => item.row === index);
  if (byRow) return { found: byRow, knownSafe: false };
  if (!look.truncated) return { found: null, knownSafe: true };
  return { found: null, knownSafe: false };
}

function lookupByNameTarget(
  args: Record<string, unknown>,
  look: ParsedScreenLook | null,
): ScreenInspection | null {
  const name = asString(args.name);
  if (!name) return null;
  const role = asString(args.role);
  const nth = asNumber(args.nth);
  const requestedApp = asString(args.app);
  const requestedWindow = asString(args.window);
  const requestedWindowId = asNumber(args.window_id);
  const appName = requestedApp ?? look?.appName ?? null;
  const windowTitle = requestedWindow ?? look?.windowTitle ?? null;

  // Non-inspectable roles (e.g. textfield) do not trigger button/menu/link labels on fill.
  // Links remain inspectable for strong pay/delete/account phrases (R2-2).
  if (role && !isInspectableRole(role)) {
    return { action: "allow" };
  }

  const kinds = classifyActionLabelForRole(name, role ?? "button", { appName, windowTitle });
  if (kinds.length > 0) {
    return {
      action: "match",
      kinds,
      label: name,
      targetKey: `name:${normalizeLabel(name)}`,
    };
  }

  // If the call names a different app, window title, or window_id than the stored look,
  // we cannot prove this target is safe from that look (item 4).
  const lookMatchesScope = Boolean(
    look &&
      (!requestedApp ||
        (look.appName && normalizeLabel(look.appName) === normalizeLabel(requestedApp))) &&
      (!requestedWindow ||
        (look.windowTitle &&
          normalizeLabel(look.windowTitle).includes(normalizeLabel(requestedWindow)))) &&
      (requestedWindowId === null || look.windowId === requestedWindowId),
  );
  if (!lookMatchesScope) {
    return {
      action: "unknown",
      reason: "look_scope_mismatch",
      targetKey: `name:${normalizeLabel(name)}`,
    };
  }

  // cua-driver matches `name` as a case-insensitive substring; check against
  // matched rows of the last look too!
  if (look && look.matched.length > 0) {
    const needle = normalizeLabel(name);
    const candidates = look.matched.filter((el) => {
      if (role && normalizeLabel(el.role) !== normalizeLabel(role) && !normalizeLabel(el.role).endsWith(normalizeLabel(role))) {
        return false;
      }
      return normalizeLabel(el.label).includes(needle);
    });
    if (candidates.length > 0) {
      const picked = nth !== null && nth >= 0 && nth < candidates.length ? [candidates[nth]!] : candidates;
      const mergedKinds = [...new Set(picked.flatMap((el) => el.kinds))];
      const label = picked[0]!.label;
      return {
        action: "match",
        kinds: mergedKinds,
        label,
        targetKey: `name:${needle}`,
      };
    }
  }

  return look && !look.truncated
    ? { action: "allow" }
    : { action: "unknown", reason: "unmapped_name", targetKey: `name:${normalizeLabel(name)}` };
}

function isEnterKey(key: string): boolean {
  const lower = key.trim().toLowerCase();
  return lower === "enter" || lower === "return" || lower === "kp_enter" || lower === "numpadenter";
}

function isSubmitHotkey(keys: unknown): boolean {
  if (!Array.isArray(keys)) return false;
  const lowered = keys
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim().toLowerCase());
  // Bare ["enter"] / ["return"] OR modifier + Enter/Return.
  if (lowered.length === 1 && isEnterKey(lowered[0]!)) return true;
  const hasMod = lowered.some(
    (key) => key === "cmd" || key === "command" || key === "meta" || key === "ctrl" || key === "control",
  );
  const hasEnter = lowered.some((key) => isEnterKey(key));
  return hasMod && hasEnter;
}

function inspectSingleScreenCall(
  tool: string,
  args: Record<string, unknown>,
  look: ParsedScreenLook | null,
): ScreenInspection {
  if (tool === "run_script") {
    return { action: "unknown", reason: "run_script", targetKey: "run_script" };
  }
  if (tool === "drag" || tool === "browser_pointer") {
    const ref = asString(args.ref);
    if (ref) {
      const checked = lookupMatchedElement(ref, look);
      if (checked.found) {
        return {
          action: "match",
          kinds: checked.found.kinds,
          label: checked.found.label,
          targetKey: `ref:${ref}`,
        };
      }
    }
    return { action: "unknown", reason: tool, targetKey: `${tool}:unknown` };
  }
  if (tool === "browser_dialog") {
    if (args.action !== "accept") return { action: "allow" };
    return { action: "unknown", reason: "browser_dialog", targetKey: "browser_dialog:accept" };
  }
  if (tool === "browser_select") {
    const label = asString(args.label);
    if (label) {
      const kinds = classifyActionLabel(label, { appName: look?.appName, windowTitle: look?.windowTitle });
      if (kinds.length > 0) {
        return { action: "match", kinds, label, targetKey: `select:${normalizeLabel(label)}` };
      }
    }
    return { action: "allow" };
  }
  if (tool === "invoke_menu") {
    const path = Array.isArray(args.path)
      ? args.path.filter((entry): entry is string => typeof entry === "string")
      : [];
    const leaf = path[path.length - 1] ?? "";
    if (!leaf) return { action: "allow" };
    const kinds = classifyActionLabel(leaf, {
      menuPath: path,
      appName: asString(args.app) ?? look?.appName ?? null,
      windowTitle: asString(args.window) ?? look?.windowTitle ?? null,
    });
    if (kinds.length === 0) return { action: "allow" };
    return {
      action: "match",
      kinds,
      label: path.join(" > "),
      targetKey: `menu:${path.join(">").toLowerCase()}`,
    };
  }
  if (tool === "set_value") {
    const nameMatch = lookupByNameTarget(args, look);
    if (nameMatch) return nameMatch;
    const token = asString(args.element_token);
    if (token) {
      const checked = lookupMatchedElement(token, look);
      if (checked.found) {
        return {
          action: "match",
          kinds: checked.found.kinds,
          label: checked.found.label,
          targetKey: `token:${token}`,
        };
      }
      if (checked.knownSafe) return { action: "allow" };
      return { action: "unknown", reason: "set_value_unmapped", targetKey: `set_value:${token}` };
    }
    const idx = asNumber(args.element_index);
    if (idx !== null) {
      const checked = lookupByIndex(idx, look);
      if (checked.found) {
        return {
          action: "match",
          kinds: checked.found.kinds,
          label: checked.found.label,
          targetKey: `index:${idx}`,
        };
      }
      if (checked.knownSafe) return { action: "allow" };
      return { action: "unknown", reason: "set_value_index", targetKey: `index:${idx}` };
    }
    return { action: "unknown", reason: "set_value_unknown", targetKey: "set_value:unknown" };
  }
  if (tool === "browser_type") {
    const text = typeof args.text === "string" ? args.text : "";
    const submits =
      /[\r\n]/.test(text) ||
      args.submit === true ||
      args.press_enter === true;
    if (!submits) return { action: "allow" };
    return inspectSingleScreenCall("press_key", { ...args, key: "Enter" }, look);
  }
  if (tool === "press_key" || tool === "hotkey") {
    const trigger =
      tool === "press_key"
        ? typeof args.key === "string" && isEnterKey(args.key)
        : isSubmitHotkey(args.keys);
    if (!trigger) return { action: "allow" };
    const token = asString(args.element_token ?? args.ref);
    if (token) {
      const checked = lookupMatchedElement(token, look);
      if (checked.found) {
        return {
          action: "match",
          kinds: checked.found.kinds,
          label: checked.found.label,
          targetKey: `token:${token}`,
        };
      }
      // Known non-submit element (e.g. a Search box) stays free instead of falling through.
      if (checked.knownSafe) return { action: "allow" };
    }
    if (look && look.matched.length > 0) {
      const allKinds = [...new Set(look.matched.flatMap((el) => el.kinds))];
      const shortcutKinds = classifyShortcutContext({
        appName: look.appName,
        windowTitle: look.windowTitle,
        matchedKinds: allKinds,
      });
      if (shortcutKinds.length > 0) {
        const submitEl = look.matched.find((el) =>
          el.kinds.some((k) => shortcutKinds.includes(k)),
        );
        return {
          action: "match",
          kinds: shortcutKinds,
          label: submitEl?.label ?? (tool === "press_key" ? "Enter" : "Submit shortcut"),
          targetKey: `shortcut:${look.windowId ?? "window"}:${shortcutKinds.join(",")}`,
        };
      }
    }
    return { action: "allow" };
  }
  if (tool === "type_text") {
    const text = typeof args.text === "string" ? args.text : "";
    if (!/[\r\n]/.test(text)) return { action: "allow" };
    return inspectSingleScreenCall("press_key", { ...args, key: "Enter" }, look);
  }
  if (tool === "click" || tool === "double_click" || tool === "right_click" || tool === "browser_click") {
    const nameMatch = lookupByNameTarget(args, look);
    if (nameMatch) return nameMatch;
    const token = asString(args.element_token ?? args.ref);
    if (token) {
      const checked = lookupMatchedElement(token, look);
      if (checked.found) {
        return {
          action: "match",
          kinds: checked.found.kinds,
          label: checked.found.label,
          targetKey: `token:${token}`,
        };
      }
      if (checked.knownSafe) return { action: "allow" };
      return { action: "unknown", reason: "unmapped_token", targetKey: `token:${token}` };
    }
    const idx = asNumber(args.element_index);
    if (idx !== null) {
      const checked = lookupByIndex(idx, look);
      if (checked.found) {
        return {
          action: "match",
          kinds: checked.found.kinds,
          label: checked.found.label,
          targetKey: `index:${idx}`,
        };
      }
      if (checked.knownSafe) return { action: "allow" };
      return { action: "unknown", reason: "unmapped_index", targetKey: `index:${idx}` };
    }
    if (args.from_zoom === true || args.scope === "desktop") {
      return { action: "unknown", reason: "non_window_coords", targetKey: `${tool}:desktop` };
    }
    const x = asNumber(args.x);
    const y = asNumber(args.y);
    if (x !== null && y !== null && look) {
      const hit = look.matched.find((el) => el.frame && pointInFrame(x, y, el.frame));
      if (hit) {
        return {
          action: "match",
          kinds: hit.kinds,
          label: hit.label,
          targetKey: `xy:${Math.round(x)},${Math.round(y)}`,
        };
      }
      return { action: "unknown", reason: "unmapped_xy", targetKey: `xy:${Math.round(x)},${Math.round(y)}` };
    }
    return { action: "unknown", reason: "missing_target", targetKey: `${tool}:unknown` };
  }
  if (BENIGN_CHANGING_SCREEN_TOOLS.has(tool) || LOOK_TOOLS.has(tool) || tool === "zoom") {
    return { action: "allow" };
  }
  // Unlisted non-readonly screen tool: conservative unknown so "didn't use it" is never false.
  return { action: "unknown", reason: `unlisted:${tool}`, targetKey: `tool:${tool}` };
}

/** Parses any of the 3 documented `run_steps` step forms (or returns null if unreadable). */
function parseRunStep(
  entry: unknown,
): { tool: string; args: Record<string, unknown> } | "check_only" | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const obj = entry as Record<string, unknown>;
  // Form 1: { tool, args }
  // Form 2: { tool, <fields beside tool> }
  if (typeof obj.tool === "string" && obj.tool.trim()) {
    const tool = obj.tool.trim();
    const args =
      obj.args && typeof obj.args === "object" && !Array.isArray(obj.args)
        ? { ...(obj.args as Record<string, unknown>) }
        : Object.fromEntries(
            Object.entries(obj).filter(([k]) => k !== "tool" && k !== "args" && !RUN_STEPS_META_KEYS.has(k)),
          );
    return { tool, args };
  }
  const keys = Object.keys(obj).filter((k) => !RUN_STEPS_META_KEYS.has(k));
  // Check-only step ({ wait_for } or { expect }).
  if (keys.length === 0) {
    return obj.wait_for !== undefined || obj.expect !== undefined ? "check_only" : null;
  }
  // Form 3: { <tool>: args }
  if (keys.length === 1 && KNOWN_STEP_TOOLS.has(keys[0]!)) {
    const tool = keys[0]!;
    const rawArgs = obj[tool];
    if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) return null;
    return { tool, args: { ...(rawArgs as Record<string, unknown>) } };
  }
  return null;
}

/**
 * Resolves the exact stored look for a single screen call or run_steps step:
 * token snapshot -> window_id -> default look (never falls back to another
 * window when the step explicitly names a snapshot or window_id we don't have).
 */
function resolveLookForStep(
  stepArgs: Record<string, unknown>,
  defaultLook: ParsedScreenLook | null,
  allLooks?: readonly ParsedScreenLook[],
): ParsedScreenLook | null {
  const pool = allLooks && allLooks.length > 0 ? allLooks : defaultLook ? [defaultLook] : [];
  const rawToken = asString(stepArgs.element_token ?? stepArgs.ref);
  if (rawToken && rawToken.includes(":")) {
    const snap = rawToken.slice(0, rawToken.lastIndexOf(":"));
    if (snap) {
      return pool.find((l) => l.snapshotId === snap) ?? null;
    }
  }
  const winId = asNumber(stepArgs.window_id);
  if (winId !== null) {
    return pool.find((l) => l.windowId === winId) ?? null;
  }
  return defaultLook;
}

/**
 * Checks a single screen tool call or a structured `run_steps` batch.
 * One grant covers one matching step; a batch with two or more matching steps
 * is refused and told to split. Unreadable step forms return `unknown`.
 */
export function inspectScreenCall(
  tool: string,
  args: Record<string, unknown>,
  look: ParsedScreenLook | null,
  allLooks?: readonly ParsedScreenLook[],
): ScreenInspection {
  if (tool === "run_steps") {
    if (!Array.isArray(args.steps) || args.steps.length === 0) {
      return { action: "unknown", reason: "run_steps_empty_or_invalid", targetKey: "run_steps:invalid" };
    }
    const matches: Array<{ kinds: StepKind[]; label: string; targetKey: string }> = [];
    let sawUnknown = false;
    // Inherit defaults from run_steps and propagate app/window/pid/window_id across steps.
    let inheritedApp = asString(args.app);
    let inheritedWindow = asString(args.window);
    let inheritedPid = asNumber(args.pid);
    let inheritedWindowId = asNumber(args.window_id);
    for (const entry of args.steps) {
      const parsed = parseRunStep(entry);
      if (parsed === "check_only") continue;
      if (!parsed) {
        sawUnknown = true;
        continue;
      }
      const stepArgs: Record<string, unknown> = {
        ...(inheritedApp && parsed.args.app === undefined ? { app: inheritedApp } : {}),
        ...(inheritedWindow && parsed.args.window === undefined ? { window: inheritedWindow } : {}),
        ...(inheritedPid !== null && parsed.args.pid === undefined ? { pid: inheritedPid } : {}),
        ...(inheritedWindowId !== null && parsed.args.window_id === undefined
          ? { window_id: inheritedWindowId }
          : {}),
        ...parsed.args,
      };
      if (asString(stepArgs.app)) inheritedApp = asString(stepArgs.app);
      if (asString(stepArgs.window)) inheritedWindow = asString(stepArgs.window);
      if (asNumber(stepArgs.pid) !== null) inheritedPid = asNumber(stepArgs.pid);
      if (asNumber(stepArgs.window_id) !== null) inheritedWindowId = asNumber(stepArgs.window_id);

      const stepLook = resolveLookForStep(stepArgs, look, allLooks);
      const res = inspectSingleScreenCall(parsed.tool, stepArgs, stepLook);
      if (res.action === "match") {
        matches.push({ kinds: res.kinds, label: res.label, targetKey: res.targetKey });
      } else if (res.action === "batch_multiple") {
        return res;
      } else if (res.action === "unknown") {
        sawUnknown = true;
      }
    }
    if (matches.length >= 2) {
      const labels = matches.map((m) => m.label);
      const kinds = [...new Set(matches.flatMap((m) => m.kinds))];
      return {
        action: "batch_multiple",
        labels,
        kinds,
        targetKey: `batch:${labels.join("|").toLowerCase()}`,
      };
    }
    if (matches.length === 1) {
      return { action: "match", ...matches[0]! };
    }
    if (sawUnknown) {
      return { action: "unknown", reason: "run_steps_unknown_target", targetKey: "run_steps:unknown" };
    }
    return { action: "allow" };
  }
  return inspectSingleScreenCall(tool, args, look);
}

/**
 * Refusal-count key scoped by normalized label and kinds so alternating target
 * forms (`element_token` vs `x,y` vs `role`/`name`) still reach "stop and report".
 */
export function refusalKeyForStep(label: string, kinds: readonly StepKind[]): string {
  const sortedKinds = [...new Set(kinds)].sort().join(",");
  return `step:${normalizeLabel(label)}:${sortedKinds}`;
}

export function formatStepRefusalMessage(input: {
  label: string;
  kinds: readonly StepKind[];
  machineName: string;
  refusalCount: number;
  splitBatch?: boolean;
}): string {
  const kindText = input.kinds.map((k) => STEP_KIND_LABELS[k]).join(" / ");
  if (input.splitBatch) {
    return (
      `Nothing ran on ${input.machineName}. This batch contains more than one protected step ` +
      `(${input.label}; ${kindText}). Split it into separate calls and ask the owner before each one with ask_owner_first.`
    );
  }
  if (input.refusalCount >= 2) {
    return (
      `Nothing ran on ${input.machineName}. "${input.label}" (${kindText}) was refused again. ` +
      `Stop trying this step and tell the owner plainly what was not done.`
    );
  }
  const kindHint = input.kinds[0] ?? "send";
  return (
    `Nothing ran on ${input.machineName}. "${input.label}" looks like a ${kindText} step and needs the owner's okay first. ` +
    `Call ask_owner_first with kind "${kindHint}", a one-line question, the key facts (amount, recipient, item), the computer name, and target "${input.label}".`
  );
}
