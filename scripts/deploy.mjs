#!/usr/bin/env node
/**
 * One-command self-host deploy for tinyBot (issue #8, design v7 §10).
 * Runs from the repository root; safe to run again.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLOUD_CONFIG = "packages/cloud/wrangler.jsonc";

const SECRETS = {
  session: "SESSION_SIGNING_KEY",
  connector: "CONNECTOR_MASTER_KEY",
  customApi: "CUSTOM_API_KEY",
  bootstrap: "BOOTSTRAP_CODE_HASH",
};

function usage() {
  process.stdout.write(`Usage: pnpm run deploy -- [options]

Options:
  --host <hostname>            Public hostname (for example hub.example.com)
  --custom-api-key <key>       Optional custom OpenAI-compatible API key
  --dry-run                    Check and print the plan without changing anything
  --new-bootstrap              Generate and store a new one-time bootstrap code
  --rotate-session-key         Replace SESSION_SIGNING_KEY (signs devices out)
  --rotate-connector-key       Replace CONNECTOR_MASTER_KEY
  --replace-custom-api-key     Replace an existing CUSTOM_API_KEY
  -h, --help                   Show this help
`);
}

function parseArgs(argv) {
  const options = {
    host: null,
    customApiKey: undefined,
    dryRun: false,
    newBootstrap: false,
    rotateSessionKey: false,
    rotateConnectorKey: false,
    replaceCustomApiKey: false,
    help: false,
  };
  const valueFor = (index, flag) => {
    const next = argv[index + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`Missing value for ${flag}`);
    }
    return next;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--new-bootstrap") {
      options.newBootstrap = true;
    } else if (arg === "--rotate-session-key") {
      options.rotateSessionKey = true;
    } else if (arg === "--rotate-connector-key") {
      options.rotateConnectorKey = true;
    } else if (arg === "--replace-custom-api-key") {
      options.replaceCustomApiKey = true;
    } else if (arg === "--host") {
      options.host = valueFor(i, arg);
      i += 1;
    } else if (arg.startsWith("--host=")) {
      options.host = arg.slice("--host=".length);
    } else if (arg === "--custom-api-key") {
      options.customApiKey = valueFor(i, arg);
      i += 1;
    } else if (arg.startsWith("--custom-api-key=")) {
      options.customApiKey = arg.slice("--custom-api-key=".length);
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function resolveWrangler() {
  if (process.env.WRANGLER_BIN) {
    return process.env.WRANGLER_BIN;
  }
  const executable = process.platform === "win32" ? "wrangler.cmd" : "wrangler";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = path.join(dir, executable);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  const local = path.join(ROOT, "packages/cloud/node_modules/.bin", executable);
  if (existsSync(local)) {
    return local;
  }
  return "wrangler";
}

const wranglerBin = resolveWrangler();

function runWrangler(args, { input, withConfig = true } = {}) {
  const fullArgs = withConfig ? [...args, "--config", CLOUD_CONFIG] : [...args];
  return spawnSync(wranglerBin, fullArgs, {
    cwd: ROOT,
    input,
    encoding: "utf8",
    stdio: input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
  });
}

function runBuild() {
  const pnpm = process.env.PNPM_BIN || "pnpm";
  const result = spawnSync(pnpm, ["run", "build:web"], {
    cwd: ROOT,
    stdio: "inherit",
  });
  if (result.error || result.status !== 0) {
    console.error("Failed to build the web app with `pnpm run build:web`.");
    process.exit(1);
  }
}

function validateHost(raw) {
  const host = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (
    !host ||
    host.includes("/") ||
    host.includes("://") ||
    host.includes("?") ||
    host.includes("#") ||
    /\s/.test(host) ||
    !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)
  ) {
    throw new Error("Enter a hostname like hub.example.com (no scheme, path or port).");
  }
  if (host === "workers.dev" || host.endsWith(".workers.dev")) {
    throw new Error("workers.dev is blocked in some regions; use your own domain instead.");
  }
  return host;
}

let pipedLines = null;
let rl = null;

async function askLine(question) {
  process.stdout.write(question);
  if (!process.stdin.isTTY) {
    if (pipedLines === null) {
      const text = await new Promise((resolve) => {
        let data = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => {
          data += chunk;
        });
        process.stdin.on("end", () => resolve(data));
        process.stdin.on("error", () => resolve(data));
      });
      pipedLines = text.split(/\r?\n/);
    }
    const line = pipedLines.length > 0 ? pipedLines.shift() : "";
    process.stdout.write("\n");
    return String(line ?? "").trim();
  }
  if (!rl) {
    rl = createInterface({ input: process.stdin, output: process.stdout });
  }
  const answer = await rl.question("");
  return answer.trim();
}

function randomBase64Url(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function checkAccount() {
  const result = runWrangler(["whoami", "--json"], { withConfig: false });
  if (result.error || result.status !== 0) {
    console.error("Cloudflare login check failed. Run `pnpm --filter @tinybot/cloud exec wrangler login` first.");
    const detail = String(result.stderr ?? "").trim();
    if (detail) {
      console.error(detail);
    }
    process.exit(1);
  }
  let info;
  try {
    info = JSON.parse(String(result.stdout ?? "").trim());
  } catch {
    console.error("Could not read `wrangler whoami --json` output.");
    process.exit(1);
  }
  if (!info || info.loggedIn !== true) {
    console.error("Not logged in to Cloudflare. Run `pnpm --filter @tinybot/cloud exec wrangler login` first.");
    process.exit(1);
  }
  const accounts = Array.isArray(info.accounts) ? info.accounts : [];
  if (accounts.length === 0) {
    console.error("No Cloudflare account is available for this login.");
    process.exit(1);
  }
  const label = [info.email, info.authType].filter(Boolean).join(" · ");
  const names = accounts
    .map((account) => [account?.name, account?.id ? `(${account.id})` : null].filter(Boolean).join(" "))
    .filter(Boolean)
    .join(", ");
  if (accounts.length > 1 && !String(process.env.CLOUDFLARE_ACCOUNT_ID ?? "").trim()) {
    console.error(
      `This Cloudflare login has several accounts: ${names}. Set CLOUDFLARE_ACCOUNT_ID to the account ID you want to deploy to; wrangler cannot ask which account to use in this mode.`,
    );
    process.exit(1);
  }
  console.log(`Cloudflare account: ${names}${label ? ` — ${label}` : ""}`);
}

function listExistingSecrets() {
  const result = runWrangler(["secret", "list", "--format", "json"]);
  if (result.error || result.status !== 0) {
    const detail = `${String(result.stdout ?? "")}\n${String(result.stderr ?? "")}`;
    if (
      !result.error &&
      /not found|doesn't seem to be a worker|does not exist|new worker|not deployed|10007/i.test(
        detail,
      )
    ) {
      console.log("No existing Worker secrets found (first deploy).");
      return new Set();
    }
    console.error(
      "Could not list existing Worker secrets; stopping before any secret could be replaced.",
    );
    const trimmed = detail.trim();
    if (trimmed) {
      console.error(trimmed);
    }
    process.exit(1);
  }
  try {
    const parsed = JSON.parse(String(result.stdout ?? "").trim() || "[]");
    if (!Array.isArray(parsed)) {
      return new Set();
    }
    return new Set(
      parsed
        .map((entry) => (entry && typeof entry.name === "string" ? entry.name : null))
        .filter(Boolean),
    );
  } catch {
    return new Set();
  }
}

function putSecret(name, value, failureHint) {
  const result = runWrangler(["secret", "put", name], { input: `${value}\n` });
  if (result.error || result.status !== 0) {
    console.error(`Failed to store secret ${name}.`);
    if (failureHint) {
      console.error(failureHint);
    }
    const detail = String(result.stderr ?? "").trim();
    if (detail) {
      console.error(detail);
    }
    process.exit(1);
  }
  console.log(`Stored secret ${name}.`);
}

function deploy(host) {
  const result = runWrangler([
    "deploy",
    "--domain",
    host,
    "--var",
    `PUBLIC_HOST:${host}`,
  ]);
  if (result.error || result.status !== 0) {
    console.error("Deployment failed.");
    const detail = String(result.stderr ?? "").trim();
    if (detail) {
      console.error(detail);
    }
    process.exit(1);
  }
  console.log(`Deployed ${host} with workers.dev disabled.`);
}

function printSpendingReminder() {
  console.log(
    "Reminder: Workers Paid is required for SQLite Durable Objects. Set a spending limit in the Cloudflare dashboard under Billing → Limits.",
  );
}

function printLink(host, code) {
  console.log("");
  console.log("Open this one-time setup link on your phone or browser:");
  console.log(`  https://${host}/setup#${code}`);
  console.log("");
  console.log("Only the code's hash was stored in Workers Secrets. Keep this link private; it works once.");
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    usage();
    process.exit(1);
  }
  if (options.help) {
    usage();
    return;
  }

  console.log("tinyBot deploy — checking Cloudflare login and account...");
  checkAccount();

  let hostInput = options.host;
  if (!hostInput) {
    hostInput = await askLine("Public hostname (for example hub.example.com): ");
  }
  let host;
  try {
    host = validateHost(hostInput);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }

  if (options.dryRun) {
    const existing = listExistingSecrets();
    console.log("");
    console.log("Dry run: nothing will be built, stored, or deployed.");
    console.log(`- Host: ${host}`);
    console.log("- Would build the web app with `pnpm run build:web`");
    for (const [key, name] of Object.entries(SECRETS)) {
      if (key === "customApi") {
        const wanted = options.customApiKey ?? process.env.CUSTOM_API_KEY;
        if (existing.has(name)) {
          console.log(
            options.replaceCustomApiKey
              ? `- ${name}: would replace with the provided key (if any)`
              : `- ${name}: keep existing`,
          );
        } else if (wanted) {
          console.log(`- ${name}: would store the provided key`);
        } else {
          console.log(`- ${name}: skipped (optional)`);
        }
        continue;
      }
      const rotate =
        key === "session"
          ? options.rotateSessionKey
          : key === "connector"
            ? options.rotateConnectorKey
            : options.newBootstrap;
      console.log(`- ${name}: ${existing.has(name) && !rotate ? "keep existing" : "would generate and store"}`);
    }
    console.log(`- Would deploy on https://${host} with workers.dev disabled`);
    console.log("- Would generate a one-time bootstrap code locally and print the setup link after deploy");
    printSpendingReminder();
    return;
  }

  console.log("Building the web app...");
  runBuild();

  const existing = listExistingSecrets();

  let customApiKey = options.customApiKey;
  if (customApiKey === undefined && process.env.CUSTOM_API_KEY) {
    customApiKey = process.env.CUSTOM_API_KEY;
  }
  if (customApiKey !== undefined) {
    customApiKey = String(customApiKey).trim();
    if (!customApiKey) {
      customApiKey = undefined;
    }
  }
  const customExists = existing.has(SECRETS.customApi);
  if (customApiKey === undefined && process.stdin.isTTY) {
    if (customExists && options.replaceCustomApiKey) {
      customApiKey = (await askLine("New custom OpenAI-compatible API key: ")) || undefined;
    } else if (!customExists) {
      customApiKey =
        (await askLine("Custom OpenAI-compatible API key (optional, leave blank to skip): ")) ||
        undefined;
    }
  }

  let newBootstrapCode = null;

  if (!existing.has(SECRETS.session) || options.rotateSessionKey) {
    if (options.rotateSessionKey && existing.has(SECRETS.session)) {
      console.log("Rotating SESSION_SIGNING_KEY signs out every signed-in device.");
    }
    putSecret(SECRETS.session, randomBase64Url(32));
  } else {
    console.log(`Keeping existing ${SECRETS.session}.`);
  }

  if (!existing.has(SECRETS.connector) || options.rotateConnectorKey) {
    putSecret(SECRETS.connector, randomBase64Url(32));
  } else {
    console.log(`Keeping existing ${SECRETS.connector}.`);
  }

  if (customApiKey !== undefined && (!customExists || options.replaceCustomApiKey)) {
    putSecret(SECRETS.customApi, customApiKey);
  } else if (customExists) {
    console.log(
      `Keeping existing ${SECRETS.customApi}${customApiKey !== undefined ? " (pass --replace-custom-api-key to replace it)." : "."}`,
    );
  } else {
    console.log(`Skipping optional ${SECRETS.customApi}.`);
  }

  deploy(host);
  printSpendingReminder();

  const bootstrapExists = existing.has(SECRETS.bootstrap);
  if (!bootstrapExists || options.newBootstrap) {
    const code = randomBase64Url(32);
    const hash = sha256Hex(code);
    putSecret(
      SECRETS.bootstrap,
      hash,
      "Rerun with --new-bootstrap to store a new bootstrap code and print a setup link.",
    );
    newBootstrapCode = code;
  } else {
    console.log(
      `Keeping existing ${SECRETS.bootstrap}; no setup link is printed. Use --new-bootstrap to generate a new one.`,
    );
  }

  if (newBootstrapCode) {
    printLink(host, newBootstrapCode);
  } else {
    console.log(
      "Existing bootstrap code kept; signed-in devices were not changed. Run with --new-bootstrap to create a fresh setup link.",
    );
  }
}

try {
  await main();
} finally {
  if (rl) {
    rl.close();
  }
}
