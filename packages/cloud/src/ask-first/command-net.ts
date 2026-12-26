/**
 * Recursive delete check for `run_exec` parsed argument lists, plus simple
 * `sh`/`bash`/`zsh`/`dash -c` pipelines (per review amendment).
 *
 * Allows temporary folders and folders genuinely created by this run (`mkdir`
 * without `-p` that exited 0 — never `fs_write`!), plus well-known regenerated
 * folders (`node_modules`, `dist`, etc.) when the path has no `..`, is not a
 * known symlink target, and is not at the top of home, disk, or a volume.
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

const LOCK_FILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "Cargo.lock",
]);

const SHELL_NAMES = new Set(["sh", "bash", "zsh", "dash"]);

export interface CommandDeleteCheck {
  needsDeleteGrant: boolean;
  /** Human-readable command/target summary when a grant is needed. */
  target?: string;
}

export interface CommandDeleteOptions {
  runCreatedDirs?: readonly string[];
  tempRoots?: readonly string[];
  knownSymlinks?: readonly string[];
}

function basename(cmd: string): string {
  const slash = Math.max(cmd.lastIndexOf("/"), cmd.lastIndexOf("\\"));
  return (slash >= 0 ? cmd.slice(slash + 1) : cmd).toLowerCase();
}

function normalizeAbsolute(
  rawPath: string,
  cwd: string | null,
): { normalized: string; hasDotDot: boolean } {
  // Normalize Windows backslashes so `\..\` is caught as `..` too.
  const trimmed = rawPath.trim().replace(/\\/g, "/");
  const hasDotDot = trimmed.split("/").some((segment) => segment === "..");
  const driveMatch = /^([A-Za-z]:)(\/.*|$)/.exec(trimmed);
  let full = trimmed;
  if (driveMatch) {
    full = `${driveMatch[1]!.toUpperCase()}${driveMatch[2] || "/"}`;
  } else if (full === "~") {
    full = "~";
  } else if (!full.startsWith("/") && !full.startsWith("~/")) {
    const base = cwd && cwd.trim() ? cwd.trim().replace(/\\/g, "/").replace(/\/+$/, "") : "~";
    full = `${base}/${full}`;
  }
  const drivePrefix = /^([A-Za-z]:)/.exec(full)?.[1] ?? null;
  const isHome = !drivePrefix && (full === "~" || full.startsWith("~/"));
  const body = drivePrefix ? full.slice(drivePrefix.length) : isHome ? full.slice(2) : full;
  const rawParts = body.split("/");
  const stack: string[] = [];
  for (const part of rawParts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(part);
  }
  const normalized = drivePrefix
    ? stack.length > 0
      ? `${drivePrefix}/${stack.join("/")}`
      : `${drivePrefix}/`
    : isHome
      ? stack.length > 0
        ? `~/${stack.join("/")}`
        : "~"
      : `/${stack.join("/")}`;
  return { normalized, hasDotDot };
}

function isTopOfHomeDiskOrVolume(normalized: string): boolean {
  if (normalized === "/" || normalized === "~") return true;
  if (/^[A-Za-z]:\/?$/.test(normalized)) return true;
  if (/^[A-Za-z]:\/Users\/[^/]+(?:\/[^/]+)?$/i.test(normalized)) return true;
  if (normalized.startsWith("~/")) {
    return normalized.slice(2).split("/").filter(Boolean).length <= 1;
  }
  if (normalized.startsWith("/")) {
    const parts = normalized.slice(1).split("/").filter(Boolean);
    if (parts.length <= 1) return true;
    if (parts[0] === "root" && parts.length <= 2) return true;
    if ((parts[0] === "Users" || parts[0] === "home") && parts.length <= 3) return true;
    if ((parts[0] === "Volumes" || parts[0] === "mnt" || parts[0] === "media") && parts.length <= 3) {
      return true;
    }
  }
  return false;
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

function pathSegmentsOf(normalized: string): { prefix: string; parts: string[] } {
  const drive = /^([A-Za-z]:)/.exec(normalized)?.[1];
  if (drive) {
    return {
      prefix: drive,
      parts: normalized.slice(drive.length).split("/").filter(Boolean),
    };
  }
  if (normalized.startsWith("~/")) {
    return { prefix: "~", parts: normalized.slice(2).split("/").filter(Boolean) };
  }
  if (normalized === "~") return { prefix: "~", parts: [] };
  return { prefix: "", parts: normalized.slice(1).split("/").filter(Boolean) };
}

function isSafeRegeneratedDir(normalized: string): boolean {
  if (isTopOfHomeDiskOrVolume(normalized)) return false;
  const { prefix, parts } = pathSegmentsOf(normalized);
  if (parts.length === 0) return false;
  // Allow a regenerated folder itself AND anything inside it (including a plain trailing `*`)
  // as long as the regenerated ancestor is not at the top of home, disk, or a volume.
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (!REGENERATED_DIRS.has(part)) continue;
    const ancestorParts = parts.slice(0, i + 1);
    const ancestor = prefix
      ? `${prefix}/${ancestorParts.join("/")}`
      : `/${ancestorParts.join("/")}`;
    if (isTopOfHomeDiskOrVolume(ancestor)) continue;
    return true;
  }
  return false;
}

function isSafeLockFile(normalized: string): boolean {
  if (isTopOfHomeDiskOrVolume(normalized)) return false;
  const { parts } = pathSegmentsOf(normalized);
  if (parts.length === 0) return false;
  const name = parts[parts.length - 1]!;
  return LOCK_FILES.has(name);
}

function isPathAllowedForDelete(
  rawPath: string,
  cwd: string | null,
  options: CommandDeleteOptions,
): boolean {
  if (!rawPath || rawPath === "/" || rawPath === "~" || rawPath === ".") return false;
  const { normalized, hasDotDot } = normalizeAbsolute(rawPath, cwd);
  if (hasDotDot) return false;
  if (normalized === "/" || normalized === "~") return false;
  if (
    options.knownSymlinks &&
    options.knownSymlinks.some((link) => {
      const { normalized: linkNorm } = normalizeAbsolute(link, cwd);
      return normalized === linkNorm || normalized.startsWith(`${linkNorm}/`);
    })
  ) {
    return false;
  }
  if (isUnderTempRoot(normalized, options.tempRoots ?? [])) return true;
  if (isInsideRunDir(normalized, options.runCreatedDirs ?? [])) return true;
  if (isSafeRegeneratedDir(normalized)) return true;
  if (isSafeLockFile(normalized)) return true;
  return false;
}

function splitSimpleTokens(input: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < input.length) {
        current += input[i + 1]!;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "\\" && i + 1 < input.length) {
      current += input[i + 1]!;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

function unwrapCommand(
  cmd: string,
  args: readonly string[],
  cwd: string | null = null,
): { cmd: string; args: string[]; cwd: string | null; viaXargs: boolean } {
  let currentCmd = cmd;
  let currentArgs = [...args];
  let currentCwd = cwd;
  let viaXargs = false;
  for (let depth = 0; depth < 10; depth += 1) {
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
          if (arg === "-D" && i + 1 < currentArgs.length) {
            currentCwd = currentArgs[i + 1]!;
          }
          i += 2;
          continue;
        }
        if (arg.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
          i += 1;
          continue;
        }
        break;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "doas") {
      let i = 0;
      while (i < currentArgs.length) {
        const arg = currentArgs[i]!;
        if (arg === "--") {
          i += 1;
          break;
        }
        if (["-u", "-C", "-a"].includes(arg)) {
          i += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "exec") {
      let i = 0;
      while (i < currentArgs.length) {
        const arg = currentArgs[i]!;
        if (arg === "--") {
          i += 1;
          break;
        }
        if (arg === "-a") {
          i += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "env") {
      let i = 0;
      let splitString: string | null = null;
      while (i < currentArgs.length) {
        const arg = currentArgs[i]!;
        if (arg === "--") {
          i += 1;
          break;
        }
        if (arg === "-S" || arg === "--split-string") {
          if (i + 1 < currentArgs.length) {
            splitString = currentArgs[i + 1]!;
            i += 2;
            break;
          }
          i += 1;
          continue;
        }
        if (arg.startsWith("-S") && arg.length > 2) {
          splitString = arg.slice(2);
          i += 1;
          break;
        }
        if (arg === "-C" || arg === "--chdir") {
          if (i + 1 < currentArgs.length) {
            currentCwd = currentArgs[i + 1]!;
          }
          i += 2;
          continue;
        }
        if (arg.startsWith("--chdir=")) {
          currentCwd = arg.slice("--chdir=".length);
          i += 1;
          continue;
        }
        if (arg === "-u") {
          i += 2;
          continue;
        }
        if (arg.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
          i += 1;
          continue;
        }
        break;
      }
      if (splitString !== null) {
        const split = splitSimpleTokens(splitString);
        const rest = [...split, ...currentArgs.slice(i)];
        // Skip leading KEY=VAL inside -S.
        let j = 0;
        while (j < rest.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[j]!)) j += 1;
        if (j >= rest.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
        currentCmd = rest[j]!;
        currentArgs = rest.slice(j + 1);
        continue;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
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
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "timeout") {
      let i = 0;
      while (i < currentArgs.length) {
        const arg = currentArgs[i]!;
        if (arg === "--") {
          i += 1;
          break;
        }
        if (arg === "-k" || arg === "-s" || arg === "--kill-after" || arg === "--signal") {
          i += 2;
          continue;
        }
        if (arg.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      // Skip the duration positional argument after flags.
      if (i < currentArgs.length) i += 1;
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "nohup") {
      let i = 0;
      while (i < currentArgs.length && currentArgs[i]!.startsWith("-")) {
        if (currentArgs[i] === "--") {
          i += 1;
          break;
        }
        i += 1;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "command") {
      let i = 0;
      while (i < currentArgs.length) {
        const arg = currentArgs[i]!;
        if (arg === "--") {
          i += 1;
          break;
        }
        if (arg === "-v" || arg === "-V") return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
        if (arg.startsWith("-")) {
          i += 1;
          continue;
        }
        break;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    if (base === "time") {
      let i = 0;
      while (i < currentArgs.length && currentArgs[i]!.startsWith("-")) {
        if (currentArgs[i] === "--") {
          i += 1;
          break;
        }
        i += 1;
      }
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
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
      if (i >= currentArgs.length) return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
      viaXargs = true;
      currentCmd = currentArgs[i]!;
      currentArgs = currentArgs.slice(i + 1);
      continue;
    }
    break;
  }
  return { cmd: currentCmd, args: currentArgs, cwd: currentCwd, viaXargs };
}

function isRecursiveRmFlags(args: readonly string[]): { recursive: boolean; targets: string[] } {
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
  return { recursive, targets };
}

function checkRm(
  args: readonly string[],
  cwd: string | null,
  options: CommandDeleteOptions,
): CommandDeleteCheck {
  const { recursive, targets } = isRecursiveRmFlags(args);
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
  options: CommandDeleteOptions,
): CommandDeleteCheck {
  // Skip leading find flags (-H, -L, -P, -E, -X, -d, -s, -x, -O*, -D x) before starting roots.
  let i = 0;
  const roots: string[] = [];
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "-D") {
      i += 2;
      continue;
    }
    if (arg === "-f" && i + 1 < args.length) {
      roots.push(args[i + 1]!);
      i += 2;
      continue;
    }
    if (/^-(?:H|L|P|E|X|d|s|x|O\d*)$/.test(arg)) {
      i += 1;
      continue;
    }
    break;
  }
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === "!" || arg === "(" || arg === ")" || arg.startsWith("-")) break;
    roots.push(arg);
    i += 1;
  }
  const checkRoots = roots.length > 0 ? roots : [cwd ?? "."];
  const rest = args.slice(i);
  const hasDelete = rest.includes("-delete");
  if (hasDelete) {
    const blocked = checkRoots.filter((root) => !isPathAllowedForDelete(root, cwd, options));
    if (blocked.length > 0) {
      return { needsDeleteGrant: true, target: `find ${blocked.join(" ")} -delete` };
    }
  }
  // Check -exec / -execdir / -ok / -okdir invoking recursive rm.
  for (let j = 0; j < rest.length; j += 1) {
    const tok = rest[j]!;
    if (tok !== "-exec" && tok !== "-execdir" && tok !== "-ok" && tok !== "-okdir") continue;
    const execCmd: string[] = [];
    for (let k = j + 1; k < rest.length; k += 1) {
      const part = rest[k]!;
      if (part === ";" || part === "+") break;
      execCmd.push(part);
    }
    if (execCmd.length === 0) continue;
    const unwrapped = unwrapCommand(execCmd[0]!, execCmd.slice(1));
    if (basename(unwrapped.cmd) === "rm") {
      const { recursive } = isRecursiveRmFlags(unwrapped.args);
      if (recursive) {
        const blocked = checkRoots.filter((root) => !isPathAllowedForDelete(root, cwd, options));
        if (blocked.length > 0) {
          return { needsDeleteGrant: true, target: `find ${blocked.join(" ")} ${tok} rm -r` };
        }
      }
    }
  }
  return { needsDeleteGrant: false };
}

function checkGitClean(
  args: readonly string[],
  cwd: string | null,
  options: CommandDeleteOptions,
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
  for (let idx = 0; idx < rest.length; idx += 1) {
    const flag = rest[idx]!;
    if (flag === "--") break;
    if (flag === "--force") {
      hasForce = true;
      continue;
    }
    if (flag === "--dry-run") return { needsDeleteGrant: false };
    if (flag === "--exclude" || flag === "-e") {
      idx += 1;
      continue;
    }
    if (flag.startsWith("--exclude=")) continue;
    if (flag.startsWith("-") && !flag.startsWith("--")) {
      // Parse short flags character-by-character so `-en` consumes `n` as `-e`'s pattern.
      for (let c = 1; c < flag.length; c += 1) {
        const ch = flag[c]!;
        if (ch === "e") {
          if (c === flag.length - 1) idx += 1;
          break;
        }
        if (ch === "n") return { needsDeleteGrant: false };
        if (ch === "f") hasForce = true;
        if (ch === "d") hasDirs = true;
      }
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

function hasOpaqueShellSyntax(segment: string): boolean {
  return /[$`*?[\]]/.test(segment) || /\$\(/.test(segment);
}

/** True if an rm argument is only a plain trailing `/*` inside a safe regenerated directory. */
function isSafeRegeneratedTrailingStar(
  rawTarget: string,
  cwd: string | null,
  options: CommandDeleteOptions,
): boolean {
  if (!rawTarget.endsWith("/*")) return false;
  const parent = rawTarget.slice(0, -2);
  if (!parent || /[$`*?[\]]/.test(parent)) return false;
  const { normalized, hasDotDot } = normalizeAbsolute(parent, cwd);
  if (hasDotDot) return false;
  if (
    options.knownSymlinks &&
    options.knownSymlinks.some((link) => {
      const { normalized: linkNorm } = normalizeAbsolute(link, cwd);
      return normalized === linkNorm || normalized.startsWith(`${linkNorm}/`);
    })
  ) {
    return false;
  }
  return isSafeRegeneratedDir(normalized);
}

type ShellSep = "" | "&&" | ";" | "||" | "|" | "&" | "\n";

/** Strips unquoted `# ...` shell comments from a single line or segment (R2-4). */
function stripUnquotedComment(segment: string): string {
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < segment.length) {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "\\" && i + 1 < segment.length) {
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(segment[i - 1]!))) {
      return segment.slice(0, i).trim();
    }
  }
  return segment.trim();
}

interface ShellSegment {
  text: string;
  sepBefore: ShellSep;
}

/** Splits a simple shell script on `;`, `&`, `|`, `&&`, `||`, and newlines outside quotes. */
function splitShellSegments(script: string): ShellSegment[] {
  const segments: ShellSegment[] = [];
  let current = "";
  let sepBefore: ShellSep = "";
  let quote: "'" | '"' | null = null;
  let parenDepth = 0;
  for (let i = 0; i < script.length; i += 1) {
    const ch = script[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < script.length) {
        current += ch + script[i + 1]!;
        i += 1;
      } else {
        if (ch === quote) quote = null;
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < script.length) {
      current += ch + script[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === "(") {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ")" && parenDepth > 0) {
      parenDepth -= 1;
      current += ch;
      continue;
    }
    if (parenDepth === 0 && (ch === ";" || ch === "\n" || ch === "\r" || ch === "|" || ch === "&")) {
      if (current.trim()) segments.push({ text: current.trim(), sepBefore });
      current = "";
      if ((ch === "|" || ch === "&") && script[i + 1] === ch) {
        sepBefore = ch === "&" ? "&&" : "||";
        i += 1;
      } else if (ch === "\n" || ch === "\r") {
        sepBefore = "\n";
      } else {
        sepBefore = ch as ShellSep;
      }
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push({ text: current.trim(), sepBefore });
  return segments;
}

/** Extracts command substitutions `$(...)` and backticks `` `...` `` outside single quotes. */
function extractCommandSubstitutions(script: string): string[] {
  const subs: string[] = [];
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < script.length; i += 1) {
    const ch = script[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === "\\" && i + 1 < script.length) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      quote = quote === '"' ? null : '"';
      continue;
    }
    if (ch === "'" && !quote) {
      quote = "'";
      continue;
    }
    if (ch === "$" && script[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      while (j < script.length && depth > 0) {
        if (script[j] === "\\" && j + 1 < script.length) {
          j += 2;
          continue;
        }
        if (script[j] === "(") depth += 1;
        else if (script[j] === ")") depth -= 1;
        j += 1;
      }
      if (depth === 0) {
        subs.push(script.slice(i + 2, j - 1));
        i = j - 1;
      }
      continue;
    }
    if (ch === "`") {
      const end = script.indexOf("`", i + 1);
      if (end > i) {
        subs.push(script.slice(i + 1, end));
        i = end;
      }
    }
  }
  return subs;
}

const SHELL_PREFIX_KEYWORDS = new Set([
  "if",
  "then",
  "elif",
  "else",
  "do",
  "while",
  "until",
  "then",
  "fi",
  "done",
  "esac",
]);

/** Strips leading shell keywords, `!`, `{`, `(`, `for ... in ...`, and `VAR=val` assignments. */
function stripShellPrefixes(raw: string): string {
  let s = raw.trim();
  for (let step = 0; step < 12; step += 1) {
    const prev = s;
    // Trailing closing keywords/braces/parens attached to a simple command.
    s = s.replace(/\s+(?:fi|done|esac)\s*$/i, "").replace(/[;}]+$/g, "").trim();
    if (s.startsWith("!") || s.startsWith("{") || s.startsWith("(")) {
      const open = s[0]!;
      s = s.slice(1).trim();
      if (open === "(" && s.endsWith(")")) s = s.slice(0, -1).trim();
      if (open === "{" && s.endsWith("}")) s = s.slice(0, -1).trim();
      continue;
    }
    const kw = /^([A-Za-z_][A-Za-z0-9_]*)\s+([\s\S]*)$/.exec(s);
    if (kw && SHELL_PREFIX_KEYWORDS.has(kw[1]!.toLowerCase())) {
      s = kw[2]!.trim();
      continue;
    }
    if (/^for\s+[A-Za-z_][A-Za-z0-9_]*\s+in\b/i.test(s)) {
      // Nothing to execute until after `; do` — strip header safely.
      return "";
    }
    const assign = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]*)\s+([\s\S]*)$/.exec(s);
    if (assign) {
      s = assign[1]!.trim();
      continue;
    }
    if (s === prev) break;
  }
  return s;
}

const MAX_POSSIBLE_CWDS = 8;
const MAX_SHELL_DEPTH = 8;
const MAX_SHELL_WORK = 256;
const MAX_SHELL_SCRIPT_BYTES = 64 * 1024;

interface ShellBudget {
  remaining: number;
}

const RECURSIVE_DELETE_CMD_RE = /\b(?:rm|find|rmdir|rd|remove-item)\b/i;
const RECURSIVE_DELETE_FLAG_RE =
  /(?:^|\s)(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive|-delete|-exec(?:dir)?|\/[sS]|-recurse)(?=\s|$|['";)&|])/;

function looksLikeRecursiveDelete(script: string): boolean {
  return RECURSIVE_DELETE_CMD_RE.test(script) && RECURSIVE_DELETE_FLAG_RE.test(script);
}

function isScriptOverLimit(script: string): boolean {
  if (script.length > MAX_SHELL_SCRIPT_BYTES) return true;
  if (script.length <= Math.floor(MAX_SHELL_SCRIPT_BYTES / 3)) return false;
  return new TextEncoder().encode(script).byteLength > MAX_SHELL_SCRIPT_BYTES;
}

function checkShellScript(
  script: string,
  cwd: string | null,
  options: CommandDeleteOptions,
  depth = 0,
  budget: ShellBudget = { remaining: MAX_SHELL_WORK },
): CommandDeleteCheck {
  // Scripts over 64 KB are not parsed; ask if they contain a recursive delete.
  if (isScriptOverLimit(script)) {
    return looksLikeRecursiveDelete(script)
      ? { needsDeleteGrant: true, target: "oversized script with recursive delete" }
      : { needsDeleteGrant: false };
  }
  // Bound nesting depth and total work across $(...), backticks, eval, and sh -c.
  if (depth > MAX_SHELL_DEPTH || budget.remaining <= 0) {
    return looksLikeRecursiveDelete(script)
      ? { needsDeleteGrant: true, target: "nested shell script with recursive delete" }
      : { needsDeleteGrant: false };
  }
  budget.remaining -= 1;

  // First inspect any nested command substitutions $(...) and backticks `...`.
  for (const sub of extractCommandSubstitutions(script)) {
    const subCheck = checkShellScript(sub, cwd, options, depth + 1, budget);
    if (subCheck.needsDeleteGrant) return subCheck;
  }

  // Track possible working directories up to MAX_POSSIBLE_CWDS (8); above that,
  // collapse to unknown ([null]) so relative recursive deletes ask while
  // absolute ones are still judged normally.
  let possibleCwds: Array<string | null> = [cwd];
  let pendingCdTarget: { target: string | null; prevCwds: Array<string | null> } | null = null;
  const capCwds = (list: Array<string | null>): Array<string | null> => {
    const seen = new Set<string>();
    const out: Array<string | null> = [];
    for (const item of list) {
      if (item === null) return [null];
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
        if (out.length > MAX_POSSIBLE_CWDS) return [null];
      }
    }
    return out.length > 0 ? out : [null];
  };

  for (const seg of splitShellSegments(script)) {
    if (budget.remaining <= 0) {
      return looksLikeRecursiveDelete(script)
        ? { needsDeleteGrant: true, target: "complex shell script with recursive delete" }
        : { needsDeleteGrant: false };
    }
    budget.remaining -= 1;

    // Finalize any pending `cd` using the separator BEFORE this segment!
    if (pendingCdTarget) {
      const nextCwds =
        pendingCdTarget.target === null
          ? [null]
          : pendingCdTarget.prevCwds.map((base) =>
              normalizeAbsolute(pendingCdTarget!.target!, base).normalized,
            );
      if (seg.sepBefore === "&&") {
        // Only `&&` guarantees `cd` succeeded before this command runs.
        possibleCwds = capCwds(nextCwds);
      } else {
        // `;`, `||`, `&`, `|`, `\n` do NOT guarantee `cd` succeeded in this shell.
        possibleCwds = capCwds([...pendingCdTarget.prevCwds, ...nextCwds]);
      }
      pendingCdTarget = null;
    }

    const cleaned = stripShellPrefixes(seg.text);
    if (!cleaned) continue;
    const rawTrimmed = seg.text.trim();
    // If the segment itself is a grouped subshell or brace block containing nested separators, recurse.
    if (
      ((rawTrimmed.startsWith("(") && rawTrimmed.endsWith(")")) ||
        (rawTrimmed.startsWith("{") && rawTrimmed.endsWith("}"))) &&
      cleaned.length > 0 &&
      /[;&|\n]/.test(cleaned)
    ) {
      const inner = checkShellScript(
        cleaned,
        possibleCwds.length === 1 ? possibleCwds[0]! : null,
        options,
        depth + 1,
        budget,
      );
      if (inner.needsDeleteGrant) return inner;
      continue;
    }

    const tokens = splitSimpleTokens(stripUnquotedComment(cleaned));
    if (tokens.length === 0) continue;
    // Dynamic command name from substitution like `$(echo rm) -rf x` (R2-4).
    if (hasOpaqueShellSyntax(tokens[0]!)) {
      const rest = tokens.slice(1);
      if (
        isRecursiveRmFlags(rest).recursive ||
        rest.some((a) => /^-[a-z]*[rR]/.test(a) || a === "--recursive") ||
        /\brm\b/.test(tokens[0]!)
      ) {
        return { needsDeleteGrant: true, target: `opaque cmd (${cleaned.slice(0, 60)})` };
      }
    }
    if (tokens[0] === "cd") {
      // Bare `cd` goes to `~`; `cd -` goes to an unknown previous dir; `cd $VAR` is unknown (R2-4).
      if (tokens.length === 1) {
        pendingCdTarget = { target: "~", prevCwds: possibleCwds };
      } else if (tokens[1] === "-" || hasOpaqueShellSyntax(tokens[1]!)) {
        pendingCdTarget = { target: null, prevCwds: possibleCwds };
      } else {
        pendingCdTarget = { target: tokens[1]!, prevCwds: possibleCwds };
      }
      continue;
    }
    if (tokens[0] === "eval") {
      const evalScript = tokens.slice(1).join(" ").trim();
      if (!evalScript || hasOpaqueShellSyntax(evalScript)) {
        if (/\brm\b/.test(evalScript) || /\$/.test(evalScript)) {
          return { needsDeleteGrant: true, target: `eval (${evalScript.slice(0, 60)})` };
        }
        continue;
      }
      const evalCheck = checkShellScript(
        evalScript,
        possibleCwds.length === 1 ? possibleCwds[0]! : null,
        options,
        depth + 1,
        budget,
      );
      if (evalCheck.needsDeleteGrant) return evalCheck;
      continue;
    }

    // Check against EVERY possible working directory!
    for (const candidateCwd of possibleCwds) {
      const unwrapped = unwrapCommand(tokens[0]!, tokens.slice(1), candidateCwd);
      const base = basename(unwrapped.cmd);
      if (base === "rm") {
        const { recursive, targets } = isRecursiveRmFlags(unwrapped.args);
        if (unwrapped.viaXargs && recursive) {
          return { needsDeleteGrant: true, target: "xargs rm -r" };
        }
        if (recursive) {
          const hasOpaqueNonRegen = targets.some(
            (t) =>
              hasOpaqueShellSyntax(t) &&
              !isSafeRegeneratedTrailingStar(t, unwrapped.cwd, options),
          );
          if (
            hasOpaqueNonRegen ||
            targets.length === 0 ||
            (!unwrapped.cwd && !targets.every((a) => a.startsWith("/") || a.startsWith("~")))
          ) {
            return { needsDeleteGrant: true, target: `rm -r (${cleaned.slice(0, 60)})` };
          }
          // Verify every target (handling safe trailing `/*` inside regenerated folders).
          const blocked = targets.filter(
            (t) =>
              !isSafeRegeneratedTrailingStar(t, unwrapped.cwd, options) &&
              !isPathAllowedForDelete(t, unwrapped.cwd, options),
          );
          if (blocked.length > 0) {
            return { needsDeleteGrant: true, target: `rm -r ${blocked.join(" ")}` };
          }
          continue;
        }
      }
      if (
        base === "find" &&
        hasOpaqueShellSyntax(cleaned) &&
        /-delete|-exec\b/.test(cleaned) &&
        /\brm\b/.test(cleaned)
      ) {
        return { needsDeleteGrant: true, target: `find (${cleaned.slice(0, 60)})` };
      }
      const res = inspectCommandInternal(
        { cmd: unwrapped.cmd, args: unwrapped.args, cwd: unwrapped.cwd },
        options,
        depth + 1,
        budget,
      );
      if (res.needsDeleteGrant) return res;
    }
  }
  return { needsDeleteGrant: false };
}

function shellScriptArg(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (arg === "-c" || (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("c"))) {
      return args[i + 1] ?? null;
    }
  }
  return null;
}

function checkWindowsRmdir(
  args: readonly string[],
  cwd: string | null,
  options: CommandDeleteOptions,
): CommandDeleteCheck {
  const recursive = args.some((a) => /^[/\-]s$/i.test(a.trim()));
  if (!recursive) return { needsDeleteGrant: false };
  const targets = args.filter((a) => !/^[/\-][a-z]$/i.test(a.trim()));
  if (targets.length === 0) return { needsDeleteGrant: true, target: "rmdir /s" };
  const blocked = targets.filter((t) => !isPathAllowedForDelete(t, cwd, options));
  if (blocked.length === 0) return { needsDeleteGrant: false };
  return { needsDeleteGrant: true, target: `rmdir /s ${blocked.join(" ")}` };
}

function checkPowerShellScript(
  script: string,
  cwd: string | null,
  options: CommandDeleteOptions,
): CommandDeleteCheck {
  const removeRe = /\b(?:remove-item|ri|rm|del|erase|rd|rmdir)\b/i;
  const recurseRe = /(?:^|\s)-(?:recurse|r)\b/i;
  for (const piece of script.split(/[;\r\n]+/)) {
    const trimmed = piece.trim();
    if (!trimmed || !removeRe.test(trimmed) || !recurseRe.test(trimmed)) continue;
    const tokens = splitSimpleTokens(trimmed);
    const targets: string[] = [];
    for (let i = 1; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      if (/^-(?:path|literalpath)$/i.test(tok) && i + 1 < tokens.length) {
        targets.push(tokens[i + 1]!);
        i += 1;
        continue;
      }
      if (tok.startsWith("-")) continue;
      targets.push(tok);
    }
    if (targets.length === 0 || hasOpaqueShellSyntax(trimmed)) {
      return { needsDeleteGrant: true, target: trimmed.slice(0, 60) };
    }
    const blocked = targets.filter((t) => !isPathAllowedForDelete(t, cwd, options));
    if (blocked.length > 0) {
      return { needsDeleteGrant: true, target: `Remove-Item -Recurse ${blocked.join(" ")}` };
    }
  }
  return { needsDeleteGrant: false };
}

function cmdExeScriptArg(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    if (/^\/c$/i.test(args[i]!)) return args.slice(i + 1).join(" ").trim() || null;
  }
  return null;
}

function powershellScriptArg(args: readonly string[]): string | null {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!.toLowerCase();
    if (arg === "-command" || arg === "-c") return args.slice(i + 1).join(" ").trim() || null;
  }
  return null;
}

/**
 * Checks a `run_exec` parsed argument list (`cmd`, `args`, `cwd`), including
 * common wrappers (`sudo`, `doas`, `env -C/-S`, `exec`, `nice`, `timeout`,
 * `nohup`, `command`, `time`, `xargs`), Windows `rmdir`/`rd`/`cmd.exe`/PowerShell
 * forms, and simple `sh`/`bash`/`zsh`/`dash -c` scripts.
 */
export function inspectCommandForRecursiveDelete(
  input: {
    cmd: string;
    args: readonly string[];
    cwd?: string | null;
  },
  options: CommandDeleteOptions = {},
): CommandDeleteCheck {
  return inspectCommandInternal(input, options, 0, { remaining: MAX_SHELL_WORK });
}

function inspectCommandInternal(
  input: {
    cmd: string;
    args: readonly string[];
    cwd?: string | null;
  },
  options: CommandDeleteOptions,
  depth: number,
  budget: ShellBudget,
): CommandDeleteCheck {
  if (depth > MAX_SHELL_DEPTH || budget.remaining <= 0) {
    const joined = `${input.cmd} ${input.args.join(" ")}`;
    return looksLikeRecursiveDelete(joined)
      ? { needsDeleteGrant: true, target: "nested shell command with recursive delete" }
      : { needsDeleteGrant: false };
  }
  budget.remaining -= 1;
  const unwrapped = unwrapCommand(input.cmd, input.args, input.cwd ?? null);
  const base = basename(unwrapped.cmd);
  const cwd = unwrapped.cwd;
  if (base === "rm") {
    // Per ruling (F12): xargs with recursive rm always asks, even with prefix paths.
    if (unwrapped.viaXargs && isRecursiveRmFlags(unwrapped.args).recursive) {
      return { needsDeleteGrant: true, target: "xargs rm -r" };
    }
    return checkRm(unwrapped.args, cwd, options);
  }
  if (base === "rmdir" || base === "rd") return checkWindowsRmdir(unwrapped.args, cwd, options);
  if (base === "cmd" || base === "cmd.exe") {
    const script = cmdExeScriptArg(unwrapped.args);
    if (script !== null) {
      if (isScriptOverLimit(script)) {
        return looksLikeRecursiveDelete(script)
          ? { needsDeleteGrant: true, target: "oversized script with recursive delete" }
          : { needsDeleteGrant: false };
      }
      const tokens = splitSimpleTokens(script);
      if (tokens.length > 0) {
        return inspectCommandInternal(
          { cmd: tokens[0]!, args: tokens.slice(1), cwd },
          options,
          depth + 1,
          budget,
        );
      }
    }
    return { needsDeleteGrant: false };
  }
  if (base === "powershell" || base === "powershell.exe" || base === "pwsh" || base === "pwsh.exe") {
    const script = powershellScriptArg(unwrapped.args);
    if (script !== null) {
      if (isScriptOverLimit(script)) {
        return looksLikeRecursiveDelete(script)
          ? { needsDeleteGrant: true, target: "oversized script with recursive delete" }
          : { needsDeleteGrant: false };
      }
      return checkPowerShellScript(script, cwd, options);
    }
    return { needsDeleteGrant: false };
  }
  if (base === "find") return checkFind(unwrapped.args, cwd, options);
  if (base === "git") return checkGitClean(unwrapped.args, cwd, options);
  if (SHELL_NAMES.has(base)) {
    const script = shellScriptArg(unwrapped.args);
    if (script !== null) return checkShellScript(script, cwd, options, depth, budget);
  }
  return { needsDeleteGrant: false };
}

/**
 * Extracts directory paths genuinely created by `mkdir` (NEVER `mkdir -p` and
 * NEVER `fs_write`!). Caller must also verify `exit_code: 0` on the result and
 * that the run is still active before storing them.
 */
export function extractCreatedDirsFromMkdir(
  toolName: string,
  args: Record<string, unknown>,
): string[] {
  if (toolName !== "run_exec" || typeof args.cmd !== "string") return [];
  const rawArgs = Array.isArray(args.args)
    ? args.args.filter((entry): entry is string => typeof entry === "string")
    : [];
  const unwrapped = unwrapCommand(args.cmd, rawArgs);
  if (basename(unwrapped.cmd) !== "mkdir") return [];
  const cwd = typeof args.cwd === "string" ? args.cwd : null;
  let endOfFlags = false;
  const targets: string[] = [];
  for (let i = 0; i < unwrapped.args.length; i += 1) {
    const arg = unwrapped.args[i]!;
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && arg.startsWith("--")) {
      if (arg === "--parents") return [];
      if (arg === "--mode") {
        i += 1;
        continue;
      }
      continue;
    }
    if (!endOfFlags && arg.startsWith("-") && arg.length > 1) {
      if (arg.slice(1).includes("p")) return [];
      // R2-5: `-m 755` takes a mode argument; do not treat `"755"` as a created directory.
      if (arg === "-m") {
        i += 1;
        continue;
      }
      continue;
    }
    targets.push(arg);
  }
  const safe: string[] = [];
  for (const rawTarget of targets) {
    const { normalized, hasDotDot } = normalizeAbsolute(rawTarget, cwd);
    if (hasDotDot) continue;
    if (isTopOfHomeDiskOrVolume(normalized)) continue;
    safe.push(normalized);
  }
  return safe;
}
