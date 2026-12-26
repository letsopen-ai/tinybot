/**
 * Hub-side screen safety net for ask-first.
 *
 * Keeps only minimal data from the last look (matched button/menu rows with
 * snapshot id, window id, app/window title, and frame when present — never
 * other page text, values or password fields). Checks single screen actions
 * and structured `run_steps` batches before dispatch.
 */

import { STEP_KIND_LABELS, type StepKind } from "@tinybots/protocol";
import {
  classifyActionLabel,
  classifyShortcutContext,
  isActionableRole,
} from "./labels";

export interface MatchedScreenElement {
  token: string | null;
  row: number | null;
  role: string;
  label: string;
  kinds: StepKind[];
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
  truncated: boolean;
}

export type ScreenInspection =
  | { action: "allow" }
  | { action: "unknown"; reason: string; targetKey: string }
  | { action: "match"; kinds: StepKind[]; label: string; targetKey: string }
  | { action: "batch_multiple"; labels: string[]; kinds: StepKind[]; targetKey: string };

const CHANGING_SCREEN_TOOLS = new Set([
  "click",
  "double_click",
  "right_click",
  "invoke_menu",
  "type_text",
  "press_key",
  "hotkey",
  "browser_click",
  "browser_dialog",
  "run_steps",
  "run_script",
]);

const LOOK_TOOLS = new Set([
  "get_window_state",
  "get_desktop_state",
  "get_browser_state",
]);

export function isLookTool(toolName: string): boolean {
  return LOOK_TOOLS.has(toolName);
}

export function isChangingScreenTool(toolName: string): boolean {
  return CHANGING_SCREEN_TOOLS.has(toolName);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseFrame(raw: unknown): { x: number; y: number; width: number; height: number } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  const x = asNumber(f.x);
  const y = asNumber(f.y);
  const width = asNumber(f.width ?? f.w);
  const height = asNumber(f.height ?? f.h);
  if (x === null || y === null || width === null || height === null || width <= 0 || height <= 0) {
    return null;
  }
  return { x, y, width, height };
}

function extractResultPayload(mcpResult: unknown): Record<string, unknown> | null {
  if (!mcpResult || typeof mcpResult !== "object" || Array.isArray(mcpResult)) return null;
  const record = mcpResult as Record<string, unknown>;
  if (record.structuredContent && typeof record.structuredContent === "object" && !Array.isArray(record.structuredContent)) {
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

function extractMarkdownText(mcpResult: unknown, payload: Record<string, unknown> | null): string | null {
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

const MARKDOWN_ROW_RE =
  /^\s*(?:[-*]\s+)?\[(\d+)\]\s+([A-Za-z][A-Za-z0-9_ -]{0,24}?)\s+(?:"([^"]+)"|'([^']+)'|(.+?))(?:\s+\([^)]*\))*\s*$/;

const BROWSER_REF_RE =
  /^\s*(?:[-*]\s+)?\[?(p[A-Za-z0-9]+:\d+)\]?\s+([A-Za-z][A-Za-z0-9_ -]{0,24}?)\s+(?:"([^"]+)"|'([^']+)'|(.+?))(?:\s+\([^)]*\))*\s*$/;

/**
 * Parses a look tool's MCP result into minimal metadata + ONLY actionable
 * button/menu rows that match the word lists. Never retains other text,
 * values, URLs, or password fields.
 */
export function parseScreenLook(sourceTool: string, mcpResult: unknown): ParsedScreenLook {
  const payload = extractResultPayload(mcpResult);
  const snapshotId = asString(payload?.snapshot_id ?? payload?.snapshotId);
  const windowId = asNumber(payload?.window_id ?? payload?.windowId);
  const pid = asNumber(payload?.pid);
  const appName = asString(payload?.app_name ?? payload?.appName);
  const windowTitle = asString(payload?.window_title ?? payload?.windowTitle ?? payload?.title);
  const truncated = payload?.truncated === true;
  const matched: MatchedScreenElement[] = [];

  if (payload && Array.isArray(payload.elements)) {
    for (const entry of payload.elements) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const el = entry as Record<string, unknown>;
      if (el.is_password === true) continue;
      const role = asString(el.role);
      const label = asString(el.label);
      if (!role || !label || !isActionableRole(role)) continue;
      const kinds = classifyActionLabel(label, { appName, windowTitle });
      if (kinds.length === 0) continue;
      matched.push({
        token: asString(el.element_token ?? el.ref),
        row: asNumber(el.element_index),
        role,
        label,
        kinds,
        frame: parseFrame(el.frame),
      });
    }
  } else {
    const markdown = extractMarkdownText(mcpResult, payload);
    if (markdown) {
      for (const line of markdown.split(/\r?\n/)) {
        if (/password/i.test(line) && /true|is_password/i.test(line)) continue;
        const browserMatch = sourceTool === "get_browser_state" ? BROWSER_REF_RE.exec(line) : null;
        if (browserMatch) {
          const ref = browserMatch[1]!;
          const role = browserMatch[2]!.trim();
          const label = (browserMatch[3] ?? browserMatch[4] ?? browserMatch[5] ?? "").trim();
          if (!isActionableRole(role) || !label) continue;
          const kinds = classifyActionLabel(label, { appName, windowTitle });
          if (kinds.length === 0) continue;
          matched.push({ token: ref, row: null, role, label, kinds, frame: null });
          continue;
        }
        const rowMatch = MARKDOWN_ROW_RE.exec(line);
        if (!rowMatch) continue;
        const row = Number.parseInt(rowMatch[1]!, 10);
        const role = rowMatch[2]!.trim();
        const label = (rowMatch[3] ?? rowMatch[4] ?? rowMatch[5] ?? "").trim();
        if (!isActionableRole(role) || !label) continue;
        const kinds = classifyActionLabel(label, { appName, windowTitle });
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
  // Same snapshot and tree wasn't truncated: the element wasn't on the word list.
  if (look.snapshotId && parsed.snapshotId === look.snapshotId && !look.truncated) {
    return { found: null, knownSafe: true };
  }
  return { found: null, knownSafe: false };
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

  if (tool === "invoke_menu") {
    const path = Array.isArray(args.path)
      ? args.path.filter((entry): entry is string => typeof entry === "string")
      : [];
    const leaf = path[path.length - 1] ?? "";
    if (!leaf) return { action: "allow" };
    const kinds = classifyActionLabel(leaf, {
      menuPath: path,
      appName: look?.appName ?? null,
      windowTitle: look?.windowTitle ?? null,
    });
    if (kinds.length === 0) return { action: "allow" };
    return {
      action: "match",
      kinds,
      label: path.join(" > "),
      targetKey: `menu:${path.join(">").toLowerCase()}`,
    };
  }

  if (tool === "browser_dialog") {
    if (args.action !== "accept") return { action: "allow" };
    return { action: "unknown", reason: "browser_dialog", targetKey: "browser_dialog:accept" };
  }

  if (tool === "press_key" || tool === "hotkey") {
    const trigger =
      tool === "press_key"
        ? typeof args.key === "string" && isEnterKey(args.key)
        : isSubmitHotkey(args.keys);
    if (!trigger) return { action: "allow" };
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
    if (!text.endsWith("\n") && !text.endsWith("\r")) return { action: "allow" };
    return inspectSingleScreenCall("press_key", { ...args, key: "Enter" }, look);
  }

  if (tool === "click" || tool === "double_click" || tool === "right_click" || tool === "browser_click") {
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

  return { action: "allow" };
}

/**
 * Checks a single screen tool call or a structured `run_steps` batch.
 * One grant covers one matching step; a batch with two or more matching steps
 * is refused and told to split.
 */
export function inspectScreenCall(
  tool: string,
  args: Record<string, unknown>,
  look: ParsedScreenLook | null,
): ScreenInspection {
  if (tool === "run_steps") {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    const matches: Array<{ kinds: StepKind[]; label: string; targetKey: string }> = [];
    let sawUnknown = false;
    for (const entry of steps) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const stepObj = entry as Record<string, unknown>;
      const stepTool = asString(stepObj.tool);
      if (!stepTool) continue;
      const stepArgs =
        stepObj.args && typeof stepObj.args === "object" && !Array.isArray(stepObj.args)
          ? (stepObj.args as Record<string, unknown>)
          : Object.fromEntries(
              Object.entries(stepObj).filter(([key]) => key !== "tool" && key !== "args"),
            );
      const res = inspectSingleScreenCall(stepTool, stepArgs, look);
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
