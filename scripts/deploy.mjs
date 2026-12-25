#!/usr/bin/env node
/**
 * One-command self-host deploy for tinybots (issue #8, design v7 §10).
 * Runs from the repository root; safe to run again.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLOUD_DIR = path.join(ROOT, "packages/cloud");
// Fresh Worker for the tinybots rebrand (Option B): deploying under this name
// creates its own clean Durable Object namespaces. The hosted legacy Worker is
// retired only after the new hostname is verified and its 301 redirect is live.
const WORKER_NAME = "tinybots-cloud";

const SECRETS = {
  session: "SESSION_SIGNING_KEY",
  connector: "CONNECTOR_MASTER_KEY",
  customApi: "CUSTOM_API_KEY",
  bootstrap: "BOOTSTRAP_CODE_HASH",
};
/** Only --reset-passkeys writes this one; a normal deploy leaves it alone. */
const PASSKEY_RESET_SECRET = "PASSKEY_RESET_CODE";
const PASSKEY_RESET_MINUTES = 15;
const PASSKEY_RESET_PHRASE = "reset passkeys";

function usage() {
  process.stdout.write(`Usage: pnpm run deploy -- [options]

Options:
  --host <hostname>            Public hostname (for example hub.example.com)
  --custom-api-key <key>       Optional API key (prefer the CUSTOM_API_KEY env)
  --dry-run                    Check and print the plan without changing anything
  --new-bootstrap              Generate and store a new one-time bootstrap code
  --reset-passkeys             Take tinybots back: print a link that removes every
                               passkey and signs every device out. Does not build
                               or deploy anything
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
    resetPasskeys: false,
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
    } else if (arg === "--reset-passkeys") {
      options.resetPasskeys = true;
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
  const alone = ["newBootstrap", "rotateSessionKey", "rotateConnectorKey", "replaceCustomApiKey"];
  if (options.resetPasskeys && alone.some((name) => options[name])) {
    throw new Error("--reset-passkeys deploys nothing, so use it without the other options.");
  }
  return options;
}

function resolveCf() {
  if (process.env.CF_BIN) {
    return process.env.CF_BIN;
  }
  const executable = process.platform === "win32" ? "cf.cmd" : "cf";
  for (const local of [
    path.join(ROOT, "node_modules/.bin", executable),
    path.join(CLOUD_DIR, "node_modules/.bin", executable),
  ]) {
    if (existsSync(local)) {
      return local;
    }
  }
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) {
      continue;
    }
    const candidate = path.join(dir, executable);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return "cf";
}

const cfBin = resolveCf();

function runCf(args, { input, env } = {}) {
  return spawnSync(cfBin, args, {
    cwd: CLOUD_DIR,
    input,
    encoding: "utf8",
    stdio: input === undefined ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
    env: { ...process.env, ...env },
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
  const result = runCf(["auth", "whoami", "--json"]);
  if (result.error || result.status !== 0) {
    console.error("Cloudflare login check failed. Run `cf auth login` first.");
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
    console.error("Could not read `cf auth whoami --json` output.");
    process.exit(1);
  }
  if (!info || info.authenticated !== true) {
    console.error("Not logged in to Cloudflare. Run `cf auth login` first.");
    process.exit(1);
  }
  const accounts = Array.isArray(info.accounts) ? info.accounts : [];
  if (accounts.length === 0) {
    console.error("No Cloudflare account is available for this login.");
    process.exit(1);
  }
  const label = [info.email, info.authSource ?? info.authType].filter(Boolean).join(" · ");
  const names = accounts
    .map((account) => [account?.name, account?.id ? `(${account.id})` : null].filter(Boolean).join(" "))
    .filter(Boolean)
    .join(", ");
  if (accounts.length > 1 && !String(process.env.CLOUDFLARE_ACCOUNT_ID ?? "").trim()) {
    console.error(
      `This Cloudflare login has several accounts: ${names}. Set CLOUDFLARE_ACCOUNT_ID to the account ID you want to deploy to; cf cannot ask which account to use in this mode.`,
    );
    process.exit(1);
  }
  console.log(`Cloudflare account: ${names}${label ? ` — ${label}` : ""}`);
}

function listExistingSecrets() {
  const result = runCf(["workers", "secrets", "list", "--worker", WORKER_NAME]);
  if (result.error || result.status !== 0) {
    const detail = `${String(result.stdout ?? "")}\n${String(result.stderr ?? "")}`;
    if (
      !result.error &&
      /not found|doesn't seem to be a worker|does not exist|new worker|not deployed|10007|no such worker|script_not_found/i.test(
        detail,
      )
    ) {
      console.log("No existing Worker secrets found (first deploy).");
      return { exists: false, names: new Set() };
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
  const unreadable = () => {
    console.error(
      "Could not read the existing Worker secrets list; stopping before any secret could be replaced.",
    );
    process.exit(1);
  };
  let parsed;
  try {
    parsed = JSON.parse(String(result.stdout ?? "").trim());
  } catch {
    unreadable();
  }
  const entries = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray(parsed.result)
      ? parsed.result
      : null;
  if (entries === null) {
    unreadable();
  }
  const names = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || typeof entry.name !== "string") {
      unreadable();
    }
    names.add(entry.name);
  }
  return { exists: true, names };
}

function putSecret(name, value, failureHint) {
  const result = runCf(
    ["workers", "secrets", "update", name, "--worker", WORKER_NAME, "--type", "secret_text"],
    { input: `${value}\n` },
  );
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

function writeSecretsFile(secrets) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tinybots-deploy-"));
  const file = path.join(dir, "secrets.json");
  writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
  chmodSync(file, 0o600);
  return {
    file,
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

let pendingCleanup = null;
process.on("exit", () => {
  if (pendingCleanup) {
    pendingCleanup();
    pendingCleanup = null;
  }
});

function deploy(host, secretsFile) {
  const args = ["deploy"];
  if (secretsFile) {
    args.push("--secrets-file", secretsFile);
  }
  const result = runCf(args, { env: { PUBLIC_HOST: host } });
  return {
    ok: !result.error && result.status === 0,
    stderr: String(result.stderr ?? "").trim(),
  };
}

function printSpendingReminder() {
  console.log(
    "Reminder: tinybots expects Workers Paid. Workers Free caps CPU time at 10 ms per invocation and has daily Durable Object limits, while the agent loop runs in Workers and Durable Objects. Set a spending limit in the Cloudflare dashboard under Billing → Limits.",
  );
}

function printLink(host, code) {
  console.log("");
  console.log("Open this one-time setup link on your phone or browser:");
  console.log(`  https://${host}/setup#${code}`);
  console.log("");
  console.log("Only the code's hash was stored in Workers Secrets. Keep this link private; it works once.");
}

/**
 * Asks the running version whether it knows the reset page. Its clock sets the
 * expiry, because this computer's may be wrong.
 */
async function checkResetSupport(host) {
  const base = process.env.TINYBOTS_HEALTH_ORIGIN || `https://${host}`;
  let response;
  let health;
  try {
    response = await fetch(`${base}/healthz`, { signal: AbortSignal.timeout(15_000) });
    health = await response.json();
  } catch {
    console.error(`Could not reach https://${host}. Nothing was changed.`);
    process.exit(1);
  }
  if (health?.passkeyReset !== true) {
    console.error(
      `The version running on https://${host} is too old for this. Nothing was changed. Run \`pnpm run deploy\` first, then this command again.`,
    );
    process.exit(1);
  }
  const serverNow = Date.parse(response.headers.get("date") ?? "");
  return Number.isFinite(serverNow) ? serverNow : Date.now();
}

/** Changes one secret on the version that is already running. No build, no deploy. */
async function resetPasskeys(host, dryRun) {
  await checkResetSupport(host);
  console.log("");
  console.log(`This makes a link that takes back https://${host}. Whoever opens it and confirms:`);
  console.log("- removes every passkey and signs out every device");
  console.log("- cancels open invites and setup links");
  console.log("- is signed in, and adds a new passkey");
  console.log("Bots, chats, settings, memories and computers stay. The running version stays too.");
  if (dryRun) {
    console.log("");
    console.log(`Dry run: ${PASSKEY_RESET_SECRET} was not stored and no link was made.`);
    return;
  }
  const typed = await askLine(`Type "${PASSKEY_RESET_PHRASE}" to make the link: `);
  if (typed.toLowerCase() !== PASSKEY_RESET_PHRASE) {
    console.error("That did not match. Nothing was changed.");
    process.exit(1);
  }
  // Read the clock again: the owner may have taken a while to type.
  const expiresAt = (await checkResetSupport(host)) + PASSKEY_RESET_MINUTES * 60 * 1000;
  const code = randomBase64Url(32);
  putSecret(
    PASSKEY_RESET_SECRET,
    `v1.${expiresAt}.${sha256Hex(code)}`,
    "No link was made. Run the command again.",
  );
  console.log("");
  console.log(`Open this link within ${PASSKEY_RESET_MINUTES} minutes, on the device you want to use:`);
  console.log(`  https://${host}/reset-passkeys#${code}`);
  console.log("");
  console.log(
    "It shows what it will do, and nothing changes until you confirm there. It works once. Only the code's hash was stored. Keep the link private.",
  );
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

  console.log("tinybots deploy — checking Cloudflare login and account...");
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

  if (options.resetPasskeys) {
    if (!listExistingSecrets().exists) {
      console.error("tinybots is not deployed on this Cloudflare account yet. Nothing was changed.");
      process.exit(1);
    }
    await resetPasskeys(host, options.dryRun);
    return;
  }

  if (options.dryRun) {
    const existing = listExistingSecrets().names;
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

  const existingInfo = listExistingSecrets();
  const existing = existingInfo.names;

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

  const newSecrets = {};
  if (!existing.has(SECRETS.session) || options.rotateSessionKey) {
    if (options.rotateSessionKey && existing.has(SECRETS.session)) {
      console.log("Rotating SESSION_SIGNING_KEY signs out every signed-in device.");
    }
    newSecrets[SECRETS.session] = randomBase64Url(32);
  }
  if (!existing.has(SECRETS.connector) || options.rotateConnectorKey) {
    newSecrets[SECRETS.connector] = randomBase64Url(32);
  }
  if (customApiKey !== undefined && (!customExists || options.replaceCustomApiKey)) {
    newSecrets[SECRETS.customApi] = customApiKey;
  }

  let deployResult;
  if (existingInfo.exists) {
    for (const name of [SECRETS.session, SECRETS.connector, SECRETS.customApi]) {
      if (Object.hasOwn(newSecrets, name)) {
        putSecret(name, newSecrets[name]);
      }
    }
    if (!Object.hasOwn(newSecrets, SECRETS.session)) {
      console.log(`Keeping existing ${SECRETS.session}.`);
    }
    if (!Object.hasOwn(newSecrets, SECRETS.connector)) {
      console.log(`Keeping existing ${SECRETS.connector}.`);
    }
    if (Object.hasOwn(newSecrets, SECRETS.customApi)) {
      // Already stored above.
    } else if (customExists) {
      console.log(
        `Keeping existing ${SECRETS.customApi}${customApiKey !== undefined ? " (pass --replace-custom-api-key to replace it)." : "."}`,
      );
    } else {
      console.log(`Skipping optional ${SECRETS.customApi}.`);
    }
    deployResult = deploy(host);
  } else {
    if (!Object.hasOwn(newSecrets, SECRETS.customApi)) {
      console.log(`Skipping optional ${SECRETS.customApi}.`);
    }
    const secretsFile = writeSecretsFile(newSecrets);
    pendingCleanup = secretsFile.cleanup;
    try {
      deployResult = deploy(host, secretsFile.file);
    } finally {
      secretsFile.cleanup();
      pendingCleanup = null;
    }
    if (deployResult.ok) {
      for (const name of [SECRETS.session, SECRETS.connector, SECRETS.customApi]) {
        if (Object.hasOwn(newSecrets, name)) {
          console.log(`Stored secret ${name}.`);
        }
      }
    }
  }

  if (!deployResult.ok) {
    console.error("Deployment failed.");
    if (deployResult.stderr) {
      console.error(deployResult.stderr);
    }
    process.exit(1);
  }
  console.log(`Deployed ${host} with workers.dev disabled.`);
  printSpendingReminder();

  const bootstrapExists = existing.has(SECRETS.bootstrap);
  let newBootstrapCode = null;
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
