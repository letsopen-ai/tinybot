/**
 * Fixed wording for what a bot is doing. Built from the tool name the broker or
 * connector runtime recorded, never from arguments, so a path, message, URL or
 * secret can not reach the Deck this way.
 */

export type ToolTarget = "computer" | "connector" | "bot";

/** While the model writes, no tool is open. */
export const THINKING_ACTION = "Thinking";

const COMPUTER_ACTIONS: Record<string, string> = {
  agent_codex: "Working with Codex",
  agent_claude: "Working with Claude Code",
  agent_antigravity: "Working with Antigravity",
  agent_opencode: "Working with OpenCode",
  agent_pi: "Working with Pi",
  run: "Running a command",
  fs_list: "Looking through files",
  fs_read: "Reading a file",
  fs_write: "Writing a file",
  launch_app: "Opening an app",
  kill_app: "Closing an app",
  click: "Clicking",
  double_click: "Clicking",
  right_click: "Clicking",
  drag: "Dragging",
  type_text: "Typing",
  set_value: "Typing",
  press_key: "Pressing a key",
  hotkey: "Pressing a key",
  scroll: "Scrolling",
  clipboard_read: "Reading the clipboard",
  clipboard_write: "Copying to the clipboard",
  invoke_menu: "Using a menu",
  browser_navigate: "Opening a page",
  browser_click: "Clicking on a page",
  browser_type: "Typing on a page",
  browser_select: "Choosing on a page",
  browser_download: "Downloading a file",
  browser_set_input_files: "Choosing a file to upload",
  get_browser_state: "Reading a page",
  list_apps: "Looking at the screen",
  list_windows: "Looking at the screen",
  get_window_state: "Looking at the screen",
  get_desktop_state: "Looking at the screen",
  get_accessibility_tree: "Looking at the screen",
  verify_state: "Looking at the screen",
  zoom: "Looking at the screen",
};

const BOT_ACTIONS: Record<string, string> = {
  current_time: "Checking the time",
  artifact_read: "Reading a result",
  memory_save: "Remembering something",
  memory_forget: "Forgetting something",
  soul_propose: "Updating my soul",
  show_image: "Showing a picture",
  request_secret: "Asking for a key",
  ask_owner_first: "Waiting for your okay",
  routine_create: "Setting up a schedule",
  routine_list: "Checking the schedule",
  routine_update: "Changing the schedule",
  routine_delete: "Changing the schedule",
  list_computers: "Checking computers",
  machine_note_add: "Writing a computer note",
};

/** A display name or tool name as one short plain line. */
export function plainLabel(value: string, max = 60): string {
  const text = value
    .replace(/[\p{Cc}\p{Cf}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

/** The current step. A connector only says its own name. */
export function toolAction(toolName: string, target: ToolTarget, name?: string | null): string {
  if (target === "connector") return `Using ${plainLabel(name ?? "") || "a connector"}`;
  if (target === "computer") {
    // Drop what the broker adds when two computers or tools share a name.
    const base = toolName.replace(/^computer_/, "").replace(/^cua_/, "").replace(/__.*$/, "");
    return COMPUTER_ACTIONS[base] ?? "Using the computer";
  }
  return BOT_ACTIONS[toolName] ?? "Working";
}

/** What an unknown result was about, e.g. "Send email in Gmail". */
export function unknownSummary(
  toolName: string,
  target: "computer" | "connector",
  name: string,
): string {
  const place = plainLabel(name) || (target === "computer" ? "a computer" : "a connector");
  if (target === "computer") return `${toolAction(toolName, "computer")} on ${place}`;
  const words = plainLabel(toolName.replace(/[^\p{L}\p{N}]+/gu, " "), 48);
  const step = words ? words[0]!.toUpperCase() + words.slice(1) : "A step";
  return `${step} in ${place}`;
}
