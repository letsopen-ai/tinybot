/**
 * Recursive delete check for `run_exec` parsed argument lists (never shell text).
 *
 * Allows temporary folders and folders created by this run, plus well-known
 * regenerated folders (`node_modules`, `dist`, etc.) when the path has no `..`,
 * is not a known symlink target, and is not at the top of home or disk.
 *
 * NOTE: The Hub cannot resolve symlinks on the computer itself. That limit is
 * documented honestly in `docs/decisions/ask-first.md`.
 */

const TEMP_ROOTS = ["/tmp/", "/var/tmp/", "/private/tmp/", "/private/var/tmp/"];

const REGENERATED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "target",
  ".next",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
]);

export interface CommandDeleteCheck {
  needsDeleteGrant: boolean;
  /** Human-readable command/target summary when a grant is needed. */
  target?: string;
}

function basename(cmd: string): string {
  const slash = Math.max(cmd.lastIndexOf("/"), cmd.lastIndexOf("\\"));
  return (slash >= 0 ? cmd.slice(slash + 1) : cmd).toLowerCase();
}

function normalizeAbsolute(rawPath: string, cwd: string | null): { normalized: string; hasDotDot: boolean } {
  const trimmed = rawPath.trim();
  const hasDotDot = trimmed.split("/").some((segment) => segment === "..");
  let full = trimmed;
  if (full === "~") {
    full = "~";
  } else if (!full.startsWith("/") && !full.startsWith("~/")) {
    const base = cwd && cwd.trim() ? cwd.trim().replace(/\/+$/, "") : "~";
    full = `${base}/${full}`;
  }
  const isHome = full === "~" || full.startsWith("~/");
  const rawParts = (isHome ? full.slice(2) : full).split("/");
  const stack: string[] = [];
  for (const part of rawParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(part);
  }
  const normalized = isHome
    ? stack.length > 0
      ? `~/${stack.join("/")}`
      : "~"
    : `/${stack.join("/")}`;
  return { normalized, hasDotDot };
}

function isUnderTempRoot(normalized: string, extraTempRoots: readonly string[]): boolean {
  const allRoots = [...TEMP_ROOTS, ...extraTempRoots];
  for (const root of allRoots) {
    const cleanRoot = root.endsWith("/") ? root : `${root}/`;
    if (normalized.startsWith(cleanRoot) && normalized.length > cleanRoot.length) {
      return true;
    }
  }
  return false;
}

function isInsideRunDir(normalized: string, runCreatedDirs: readonly string[]): boolean {
  for (const rawDir of runCreatedDirs) {
    const { normalized: dir } = normalizeAbsolute(rawDir, null);
    if (normalized === dir || normalized.startsWith(dir.endsWith("/") ? dir : `${dir}/`)) {
      return true;
    }
  }
  return false;
}

function isSafeRegeneratedDir(normalized: string): boolean {
  if (normalized.startsWith("~/")) {
    const parts = normalized.slice(2).split("/").filter(Boolean);
    // Reject ~/node_modules (top of home folder); require at least one parent folder.
    if (parts.length < 2) return false;
    return REGENERATED_DIRS.has(parts[parts.length - 1]!);
  }
  if (normalized.startsWith("/")) {
    const parts = normalized.slice(1).split("/").filter(Boolean);
    // Reject /build, /Users/name/build, /home/name/build.
    if (parts.length < 2) return false;
    if ((parts[0] === "Users" || parts[0] === "home") && parts.length < 4) return false;
    return REGENERATED_DIRS.has(parts[parts.length - 1]!);
  }
  return false;
}

function isPathAllowedForDelete(
  rawPath: string,
  cwd: string | null,
  options: {
    runCreatedDirs?: readonly string[];
    tempRoots?: readonly string[];
    knownSymlinks?: readonly string[];
  },
): boolean {
  if (!rawPath || rawPath === "/" || rawPath === "~" || rawPath === ".") return false;
  const { normalized, hasDotDot } = normalizeAbsolute(rawPath, cwd);
  if (hasDotDot) return false;
  if (normalized === "/" || normalized === "~") return false;
  if (options.knownSymlinks && options.knownSymlinks.some((link) => {
    const { normalized: linkNorm } = normalizeAbsolute(link, cwd);
    return normalized === linkNorm || normalized.startsWith(`${linkNorm}/`);
  })) {
    return false;
  }
  if (isUnderTempRoot(normalized, options.tempRoots ?? [])) return true;
  if (isInsideRunDir(normalized, options.runCreatedDirs ?? [])) return true;
  if (isSafeRegeneratedDir(normalized)) return true;
  return false;
}

function unwrapCommand(
  cmd: string,
  args: readonly string[],
): { cmd: string; args: string[] } {
  let currentCmd = cmd;
  let currentArgs = [...args];
  for (let depth = 0; depth < 6; depth += 1) {
    const base = basename(currentCmd);
    if (base === "sudo") {
      let i = 0;
      while (i < currentArgs.length) {
        const arg = currentArgs[i]!;
        if (arg === "--") {
          i += 1;
          break;
        }
        if (["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U"].includes(arg)) {
          i += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "env") {
      let i = 0;
      while (i < currentArgs.length) {
        const arg = currentArgs[i]!;
        if (arg === "--") {
          i += 1;
          break;
        }
        if (arg === "-u" || arg === "-C" || arg === "-S") {
          i += 2;
          continue;
        }
        if (arg.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
          i += 1;
          continue;
        }
        break;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "nice") {
      let i = 0;
      while (i < currentArgs.length) {
        const arg = currentArgs[i]!;
        if (arg === "--") {
          i += 1;
          break;
        }
        if (arg === "-n" || arg === "--adjustment") {
          i += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "xargs") {
      let i = 0;
      while (i < currentArgs.length) {
        const arg = currentArgs[i]!;
        if (arg === "--") {
          i += 1;
          break;
        }
        if (["-n", "-I", "-i", "-d", "-P", "-L", "-l", "-s", "-E", "-a"].includes(arg)) {
          i += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    break;
  }
  return { cmd: currentCmd, args: currentArgs };
}

function checkRm(
  args: readonly string[],
  cwd: string | null,
  options: {
    runCreatedDirs?: readonly string[];
    tempRoots?: readonly string[];
    knownSymlinks?: readonly string[];
  },
): CommandDeleteCheck {
  let recursive = false;
  let endOfFlags = false;
  const targets: string[] = [];
  for (const arg of args) {
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && arg.startsWith("--")) {
      if (arg === "--recursive") recursive = true;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-") && arg.length > 1) {
      if (/[rR]/.test(arg.slice(1))) recursive = true;
      continue;
    }
    targets.push(arg);
  }
  if (!recursive) return { needsDeleteGrant: false };
  // xargs rm -rf (no paths in args): target comes from stdin, so we cannot prove it is safe.
  if (targets.length === 0) {
    return { needsDeleteGrant: true, target: "rm -r (dynamic targets)" };
  }
  const blocked = targets.filter((target) => !isPathAllowedForDelete(target, cwd, options));
  if (blocked.length === 0) return { needsDeleteGrant: false };
  return { needsDeleteGrant: true, target: `rm -r ${blocked.join(" ")}` };
}

function checkFind(
  args: readonly string[],
  cwd: string | null,
  options: {
    runCreatedDirs?: readonly string[];
    tempRoots?: readonly string[];
    knownSymlinks?: readonly string[];
  },
): CommandDeleteCheck {
  const hasDelete = args.includes("-delete");
  if (!hasDelete) return { needsDeleteGrant: false };
  const roots: string[] = [];
  for (const arg of args) {
    if (arg === "!" || arg === "(" || arg === ")" || arg.startsWith("-")) break;
    roots.push(arg);
  }
  const checkRoots = roots.length > 0 ? roots : [cwd ?? "."];
  const blocked = checkRoots.filter((root) => !isPathAllowedForDelete(root, cwd, options));
  if (blocked.length === 0) return { needsDeleteGrant: false };
  return { needsDeleteGrant: true, target: `find ${blocked.join(" ")} -delete` };
}

function checkGitClean(
  args: readonly string[],
  cwd: string | null,
  options: {
    runCreatedDirs?: readonly string[];
    tempRoots?: readonly string[];
    knownSymlinks?: readonly string[];
  },
): CommandDeleteCheck {
  let effectiveCwd = cwd;
  let i = 0;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "-C" && i + 1 < args.length) {
      effectiveCwd = args[i + 1]!;
      i += 2;
      continue;
    }
    if (arg === "-c" && i + 1 < args.length) {
      i += 2;
      continue;
    }
    if (arg.startsWith("-")) {
      i += 1;
      continue;
    }
    break;
  }
  if (args[i] !== "clean") return { needsDeleteGrant: false };
  const rest = args.slice(i + 1);
  let hasForce = false;
  let hasDirs = false;
  for (const flag of rest) {
    if (flag === "--") break;
    if (flag === "--force") hasForce = true;
    else if (flag === "--dry-run" || flag === "-n") return { needsDeleteGrant: false };
    else if (flag.startsWith("-") && !flag.startsWith("--")) {
      if (flag.includes("n")) return { needsDeleteGrant: false };
      if (flag.includes("f")) hasForce = true;
      if (flag.includes("d")) hasDirs = true;
    }
  }
  if (!hasForce || !hasDirs) return { needsDeleteGrant: false };
  if (effectiveCwd && isPathAllowedForDelete(effectiveCwd, null, options)) {
    return { needsDeleteGrant: false };
  }
  return {
    needsDeleteGrant: true,
    target: `git clean -fd${effectiveCwd ? ` in ${effectiveCwd}` : ""}`,
  };
}

/**
 * Checks a `run_exec` parsed argument list (`cmd`, `args`, `cwd`).
 * Returns `{ needsDeleteGrant: true, target }` when a recursive delete targets
 * anything outside temp folders, run-created folders, or safe regenerated dirs.
 */
export function inspectCommandForRecursiveDelete(
  input: {
    cmd: string;
    args: readonly string[];
    cwd?: string | null;
  },
  options: {
    runCreatedDirs?: readonly string[];
    tempRoots?: readonly string[];
    knownSymlinks?: readonly string[];
  } = {},
): CommandDeleteCheck {
  const unwrapped = unwrapCommand(input.cmd, input.args);
  const base = basename(unwrapped.cmd);
  const cwd = input.cwd ?? null;
  if (base === "rm") return checkRm(unwrapped.args, cwd, options);
  if (base === "find") return checkFind(unwrapped.args, cwd, options);
  if (base === "git") return checkGitClean(unwrapped.args, cwd, options);
  return { needsDeleteGrant: false };
}

/** Extracts directory paths created by `fs_write` or `mkdir` calls in a run. */
export function extractCreatedDir(
  toolName: string,
  args: Record<string, unknown>,
): string | null {
  if (toolName === "fs_write" && typeof args.path === "string") {
    const slash = args.path.lastIndexOf("/");
    if (slash > 0) return args.path.slice(0, slash);
  }
  if (toolName === "run_exec" && typeof args.cmd === "string" && basename(args.cmd) === "mkdir") {
    const rawArgs = Array.isArray(args.args)
      ? args.args.filter((entry): entry is string => typeof entry === "string" && !entry.startsWith("-"))
      : [];
    if (rawArgs.length === 1) {
      const cwd = typeof args.cwd === "string" ? args.cwd : null;
      return normalizeAbsolute(rawArgs[0]!, cwd).normalized;
    }
  }
  return null;
}
