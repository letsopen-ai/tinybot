// Shared helpers for signing Tauri updater artifacts with the updater keypair.
// The private key and password are only read from the environment; they are
// never printed, logged or passed as command line arguments.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(SCRIPT_DIR, "..");

export function updaterSigningConfigured(env = process.env) {
  const key = (env.TAURI_SIGNING_PRIVATE_KEY ?? "").trim();
  const keyPath = (env.TAURI_SIGNING_PRIVATE_KEY_PATH ?? "").trim();
  return Boolean(key || keyPath);
}

export function signingEnvironment(env = process.env) {
  const next = { ...env };
  // The CLI treats both variables as conflicting options; pick the one set.
  if ((next.TAURI_SIGNING_PRIVATE_KEY ?? "").trim()) {
    delete next.TAURI_SIGNING_PRIVATE_KEY_PATH;
  } else if ((next.TAURI_SIGNING_PRIVATE_KEY_PATH ?? "").trim()) {
    delete next.TAURI_SIGNING_PRIVATE_KEY;
  }
  return next;
}

function redact(text, env = process.env) {
  let output = String(text ?? "");
  for (const name of [
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
    "TAURI_PRIVATE_KEY",
    "TAURI_PRIVATE_KEY_PASSWORD",
  ]) {
    const value = env[name] ?? "";
    if (value.length > 0) {
      output = output.split(value).join("***");
    }
  }
  return output;
}

function tauriCli(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  const cliVersion = (pkg.devDependencies?.["@tauri-apps/cli"] ?? "2.13.1").replace(/^[~^]/, "");
  // Run the CLI through Node so the same command works on macOS, Linux and
  // Windows without spawning an extensionless shim or a .cmd file directly.
  const jsCli = path.join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
  if (fs.existsSync(jsCli)) {
    return { command: process.execPath, prefix: [jsCli], shell: false };
  }
  return {
    command: "pnpm",
    prefix: ["dlx", `@tauri-apps/cli@${cliVersion}`],
    shell: process.platform === "win32",
  };
}

export function signaturePathFor(file) {
  return `${file}.sig`;
}

export function signUpdaterArtifact(
  file,
  version,
  { root = ROOT, env = process.env, log = console.log, allowMissingKey = true } = {},
) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error(`cannot sign missing updater artifact: ${file}`);
  }
  if (!updaterSigningConfigured(env)) {
    if (allowMissingKey) {
      log("Updater signing key is not set; skipping the updater signature.");
      return null;
    }
    throw new Error(
      "Updater signing material is missing. Set TAURI_SIGNING_PRIVATE_KEY or " +
        "TAURI_SIGNING_PRIVATE_KEY_PATH and TAURI_SIGNING_PRIVATE_KEY_PASSWORD.",
    );
  }
  const { command, prefix, shell } = tauriCli(root);
  const result = spawnSync(
    command,
    [...prefix, "signer", "sign", "--app-version", String(version), file],
    {
      cwd: root,
      env: signingEnvironment(env),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
      shell,
    },
  );
  if (result.error) {
    throw new Error(`could not run the Tauri signer: ${redact(result.error.message, env)}`);
  }
  if (result.status !== 0) {
    const detail = redact(`${result.stderr ?? ""}${result.stdout ?? ""}`.trim(), env);
    throw new Error(
      `could not sign ${path.basename(file)} with the Tauri signer ` +
        `(exit code ${result.status})${detail ? `: ${detail}` : ""}`,
    );
  }
  const sigPath = signaturePathFor(file);
  if (!fs.existsSync(sigPath) || fs.statSync(sigPath).size === 0) {
    throw new Error(`the Tauri signer did not write ${path.basename(sigPath)}`);
  }
  log(`Signed updater artifact: ${path.basename(file)} (${path.basename(sigPath)})`);
  return sigPath;
}
