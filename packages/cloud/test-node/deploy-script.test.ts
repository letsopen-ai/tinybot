import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parsePasskeyResetCode } from "../src/auth/passkey-reset";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const DEPLOY_SCRIPT = path.join(ROOT, "scripts/deploy.mjs");

interface DeployRecord {
  args: string[];
  publicHost: string | null;
  secretsFile: string | null;
  secretsFileMode: string | null;
}

interface FakeState {
  workerExists: boolean;
  secrets: Record<string, string>;
  calls: string[][];
  deploys: DeployRecord[];
  secretsFiles: string[];
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

let tempDir: string;
let statePath: string;
let fakeCf: string;
let fakePnpm: string;
let pnpmLog: string;

function writeFakeTools(): void {
  fakeCf = path.join(tempDir, "fake-cf.cjs");
  writeFileSync(
    fakeCf,
    `#!/usr/bin/env node
const fs = require("node:fs");
const statePath = process.env.FAKE_CF_STATE;
const mode = process.env.FAKE_CF_MODE || "ok";
const args = process.argv.slice(2);
const state = fs.existsSync(statePath)
  ? JSON.parse(fs.readFileSync(statePath, "utf8"))
  : { workerExists: true, secrets: {}, calls: [], deploys: [], secretsFiles: [] };
state.calls.push(args);
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));

function findFlag(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

async function readStdin() {
  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) input += chunk;
  return input.endsWith("\\n") ? input.slice(0, -1) : input;
}

async function main() {
  if (args[0] === "auth" && args[1] === "whoami") {
    if (mode === "logged-out") {
      console.log(JSON.stringify({ authenticated: false, error: "Not logged in" }));
      save();
      return;
    }
    const accounts = mode === "multiple-accounts"
      ? [
          { id: "acc_one", name: "First Account" },
          { id: "acc_two", name: "Second Account" }
        ]
      : [{ id: "acc_test", name: "Example Account" }];
    console.log(JSON.stringify({
      authenticated: true,
      authSource: "OAuth token from test",
      tokenValid: true,
      email: "owner@example.com",
      accounts
    }));
    save();
    return;
  }
  if (args[0] === "workers" && args[1] === "secrets" && args[2] === "list") {
    if (!state.workerExists) {
      save();
      console.error("Worker not found (code 10007)");
      process.exit(1);
    }
    if (mode === "list-fails") {
      save();
      console.error("list failed");
      process.exit(1);
    }
    if (mode === "list-invalid-json") {
      save();
      console.log("not valid json");
      return;
    }
    if (mode === "list-unknown-shape") {
      save();
      console.log(JSON.stringify({ unexpected: true }));
      return;
    }
    console.log(JSON.stringify(Object.keys(state.secrets).map((name) => ({ name, type: "secret_text" }))));
    save();
    return;
  }
  if (args[0] === "workers" && args[1] === "secrets" && args[2] === "update") {
    const name = args[3];
    const type = findFlag("--type");
    if (!findFlag("--worker") || type !== "secret_text") {
      save();
      console.error("missing --worker or --type secret_text");
      process.exit(1);
    }
    const value = await readStdin();
    if (!state.workerExists) {
      save();
      console.error("Worker does not exist");
      process.exit(1);
    }
    if ((mode === "bootstrap-put-fails" && name === "BOOTSTRAP_CODE_HASH") ||
        (mode === "session-put-fails" && name === "SESSION_SIGNING_KEY")) {
      save();
      console.error("secret upload failed");
      process.exit(1);
    }
    state.secrets[name] = value;
    save();
    console.log("Updated");
    return;
  }
  if (args[0] === "deploy") {
    let secretsFile = findFlag("--secrets-file") || null;
    let secretsFileMode = null;
    let uploaded = {};
    if (secretsFile) {
      const stat = fs.statSync(secretsFile);
      secretsFileMode = (stat.mode & 0o777).toString(8);
      uploaded = JSON.parse(fs.readFileSync(secretsFile, "utf8"));
      state.secretsFiles.push(secretsFile);
    }
    state.deploys.push({
      args,
      publicHost: process.env.PUBLIC_HOST ?? null,
      secretsFile,
      secretsFileMode
    });
    if (mode === "deploy-fails") {
      save();
      console.error("domain is not on this account");
      process.exit(1);
    }
    state.workerExists = true;
    Object.assign(state.secrets, uploaded);
    save();
    console.log("Deployed");
    return;
  }
  save();
  console.error("unexpected cf command: " + args.join(" "));
  process.exit(1);
}
main().catch((error) => { console.error(error); process.exit(1); });
`,
  );
  chmodSync(fakeCf, 0o755);

  fakePnpm = path.join(tempDir, "fake-pnpm.cjs");
  writeFileSync(
    fakePnpm,
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(process.env.FAKE_PNPM_LOG, process.argv.slice(2).join(" ") + "\\n");
`,
  );
  chmodSync(fakePnpm, 0o755);
  pnpmLog = path.join(tempDir, "pnpm.log");
}

function resetState(
  secrets: Record<string, string> = {},
  workerExists = true,
): FakeState {
  const state: FakeState = {
    workerExists,
    secrets: { ...secrets },
    calls: [],
    deploys: [],
    secretsFiles: [],
  };
  writeFileSync(statePath, JSON.stringify(state));
  writeFileSync(pnpmLog, "");
  return state;
}

function readState(): FakeState {
  return JSON.parse(readFileSync(statePath, "utf8")) as FakeState;
}

function runDeploy(
  args: string[],
  options: { input?: string; mode?: string; env?: Record<string, string> } = {},
): ReturnType<typeof spawnSync> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CF_BIN: fakeCf,
    FAKE_CF_STATE: statePath,
    FAKE_CF_MODE: options.mode ?? "ok",
    PNPM_BIN: fakePnpm,
    FAKE_PNPM_LOG: pnpmLog,
  };
  delete env.CLOUDFLARE_ACCOUNT_ID;
  delete env.CUSTOM_API_KEY;
  delete env.PUBLIC_HOST;
  if (options.env) {
    Object.assign(env, options.env);
  }
  return spawnSync(process.execPath, [DEPLOY_SCRIPT, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    input: options.input,
    env,
  });
}

function secretPutCalls(state: FakeState): string[][] {
  return state.calls.filter(
    (args) => args[0] === "workers" && args[1] === "secrets" && args[2] === "update",
  );
}

function setupLink(stdout: string): { url: string; code: string } | null {
  const match = /https:\/\/([a-z0-9.-]+)\/setup#([A-Za-z0-9_-]+)/.exec(stdout);
  if (!match) {
    return null;
  }
  return { url: match[0], code: match[2]! };
}

function expectNoSecretsInArgumentsOrOutput(
  state: FakeState,
  result: ReturnType<typeof spawnSync>,
  secrets: { value: string; allowInLink?: boolean }[],
): void {
  const callText = JSON.stringify(state.calls);
  const stdout = String(result.stdout ?? "");
  const stderr = String(result.stderr ?? "");
  for (const secret of secrets) {
    expect(callText).not.toContain(secret.value);
    expect(stderr).not.toContain(secret.value);
    if (!secret.allowInLink) {
      expect(stdout).not.toContain(secret.value);
    }
  }
}

beforeEach(() => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), "tinybot-deploy-test-"));
  statePath = path.join(tempDir, "state.json");
  writeFakeTools();
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("deploy script", () => {
  it("prints a dry-run plan without building, storing secrets or deploying", () => {
    resetState();
    const result = runDeploy(["--dry-run"], { input: "hub.example.test\n" });
    expect(result.status).toBe(0);
    const stdout = String(result.stdout);
    expect(stdout).toContain("Dry run: nothing will be built, stored, or deployed.");
    expect(stdout).toContain("- Host: hub.example.test");
    expect(stdout).toContain("Would build the web app");
    expect(stdout).toContain("BOOTSTRAP_CODE_HASH");
    expect(stdout).toContain("Workers Paid");
    expect(stdout).toContain("10 ms");
    expect(stdout).toContain("spending limit");
    expect(setupLink(stdout)).toBeNull();
    const state = readState();
    expect(state.secrets).toEqual({});
    expect(secretPutCalls(state)).toHaveLength(0);
    expect(state.deploys).toHaveLength(0);
    expect(readFileSync(pnpmLog, "utf8")).toBe("");
  });

  it("deploys on the custom domain, stores secrets and prints the one-time link locally", () => {
    resetState();
    const result = runDeploy([
      "--host",
      "hub.example.test",
      "--custom-api-key",
      "custom-key-value-123",
    ]);
    expect(result.status).toBe(0);
    const stdout = String(result.stdout);
    const link = setupLink(stdout);
    expect(link).not.toBeNull();
    const state = readState();

    expect(Object.keys(state.secrets).sort()).toEqual([
      "BOOTSTRAP_CODE_HASH",
      "CONNECTOR_MASTER_KEY",
      "CUSTOM_API_KEY",
      "SESSION_SIGNING_KEY",
    ]);
    expect(state.secrets.BOOTSTRAP_CODE_HASH).toBe(sha256Hex(link!.code));
    expect(state.secrets.CUSTOM_API_KEY).toBe("custom-key-value-123");
    expect(state.secrets.SESSION_SIGNING_KEY!.length).toBeGreaterThanOrEqual(40);
    expect(state.secrets.CONNECTOR_MASTER_KEY!.length).toBeGreaterThanOrEqual(40);
    expect(JSON.stringify(state.secrets)).not.toContain(link!.code);
    expect(stdout).toContain("spending limit");
    expectNoSecretsInArgumentsOrOutput(state, result, [
      { value: "custom-key-value-123" },
      { value: state.secrets.SESSION_SIGNING_KEY! },
      { value: state.secrets.CONNECTOR_MASTER_KEY! },
      { value: state.secrets.BOOTSTRAP_CODE_HASH! },
      { value: link!.code, allowInLink: true },
    ]);

    expect(readFileSync(pnpmLog, "utf8").trim()).toBe("run build:web");
    expect(state.deploys).toHaveLength(1);
    const deployRecord = state.deploys[0]!;
    expect(deployRecord.args).toEqual(["deploy"]);
    expect(deployRecord.publicHost).toBe("hub.example.test");
    expect(deployRecord.secretsFile).toBeNull();
    expect(stdout).toContain("Deployed hub.example.test with workers.dev disabled.");
  });

  it("reads the custom API key from the CUSTOM_API_KEY environment", () => {
    resetState();
    const envKey = "env-key-12345";
    const result = runDeploy(["--host", "hub.example.test"], {
      env: { CUSTOM_API_KEY: envKey },
    });
    expect(result.status).toBe(0);
    const state = readState();
    expect(state.secrets.CUSTOM_API_KEY).toBe(envKey);
    expect(String(result.stdout)).not.toContain(envKey);
    expect(String(result.stderr)).not.toContain(envKey);
    expect(secretPutCalls(state).every((args) => !args.includes(envKey))).toBe(true);
  });

  it("makes the first deploy work when the Worker does not exist yet", () => {
    resetState({}, false);
    const result = runDeploy([
      "--host",
      "hub.example.test",
      "--custom-api-key",
      "custom-key-value-123",
    ]);
    expect(result.status).toBe(0);
    const stdout = String(result.stdout);
    const link = setupLink(stdout);
    expect(link).not.toBeNull();
    const state = readState();
    expect(state.workerExists).toBe(true);
    expect(Object.keys(state.secrets).sort()).toEqual([
      "BOOTSTRAP_CODE_HASH",
      "CONNECTOR_MASTER_KEY",
      "CUSTOM_API_KEY",
      "SESSION_SIGNING_KEY",
    ]);
    expect(state.secrets.BOOTSTRAP_CODE_HASH).toBe(sha256Hex(link!.code));
    expect(state.deploys).toHaveLength(1);
    const deployRecord = state.deploys[0]!;
    expect(deployRecord.publicHost).toBe("hub.example.test");
    expect(deployRecord.secretsFile).not.toBeNull();
    expect(deployRecord.args).toContain("--secrets-file");
    expect(deployRecord.secretsFileMode).toBe("600");
    expect(existsSync(deployRecord.secretsFile!)).toBe(false);
    expect(state.secretsFiles.every((file) => !existsSync(file))).toBe(true);
    expectNoSecretsInArgumentsOrOutput(state, result, [
      { value: "custom-key-value-123" },
      { value: state.secrets.SESSION_SIGNING_KEY! },
      { value: state.secrets.CONNECTOR_MASTER_KEY! },
      { value: state.secrets.BOOTSTRAP_CODE_HASH! },
      { value: link!.code, allowInLink: true },
    ]);
    const deployIndex = state.calls.findIndex((call) => call[0] === "deploy");
    const bootstrapPutIndex = state.calls.findLastIndex(
      (call) =>
        call[0] === "workers" &&
        call[1] === "secrets" &&
        call[2] === "update" &&
        call[3] === "BOOTSTRAP_CODE_HASH",
    );
    expect(deployIndex).toBeGreaterThan(-1);
    expect(bootstrapPutIndex).toBeGreaterThan(deployIndex);
  });

  it("does not store secrets or leave a file when the first deploy fails, and can retry", () => {
    resetState({}, false);
    const failed = runDeploy(["--host", "hub.example.test"], { mode: "deploy-fails" });
    expect(failed.status).not.toBe(0);
    expect(String(failed.stderr)).toContain("Deployment failed.");
    expect(setupLink(String(failed.stdout))).toBeNull();
    const afterFailure = readState();
    expect(afterFailure.workerExists).toBe(false);
    expect(afterFailure.secrets).toEqual({});
    expect(afterFailure.secretsFiles).toHaveLength(1);
    expect(existsSync(afterFailure.secretsFiles[0]!)).toBe(false);
    expect(secretPutCalls(afterFailure)).toHaveLength(0);

    const rerun = runDeploy(["--host", "hub.example.test"]);
    expect(rerun.status).toBe(0);
    const stdout = String(rerun.stdout);
    const link = setupLink(stdout);
    expect(link).not.toBeNull();
    const state = readState();
    expect(state.workerExists).toBe(true);
    expect(state.secrets.BOOTSTRAP_CODE_HASH).toBe(sha256Hex(link!.code));
  });

  it("deploys before storing the bootstrap hash, so a failed deploy can be retried normally", () => {
    resetState();
    const failed = runDeploy(["--host", "hub.example.test"], { mode: "deploy-fails" });
    expect(failed.status).not.toBe(0);
    expect(String(failed.stderr)).toContain("Deployment failed.");
    expect(setupLink(String(failed.stdout))).toBeNull();
    const afterFailure = readState();
    expect(afterFailure.deploys).toHaveLength(1);
    expect(afterFailure.secrets.BOOTSTRAP_CODE_HASH).toBeUndefined();
    expect(afterFailure.secrets.SESSION_SIGNING_KEY).toBeDefined();
    expect(afterFailure.secrets.CONNECTOR_MASTER_KEY).toBeDefined();

    const rerun = runDeploy(["--host", "hub.example.test"]);
    expect(rerun.status).toBe(0);
    const stdout = String(rerun.stdout);
    const link = setupLink(stdout);
    expect(link).not.toBeNull();
    expect(stdout).toContain("Deployed hub.example.test");
    const state = readState();
    expect(state.deploys).toHaveLength(2);
    expect(state.secrets.BOOTSTRAP_CODE_HASH).toBe(sha256Hex(link!.code));
    const deployIndex = state.calls.findLastIndex((call) => call[0] === "deploy");
    const bootstrapPutIndex = state.calls.findLastIndex(
      (call) =>
        call[0] === "workers" &&
        call[1] === "secrets" &&
        call[2] === "update" &&
        call[3] === "BOOTSTRAP_CODE_HASH",
    );
    expect(deployIndex).toBeGreaterThan(-1);
    expect(bootstrapPutIndex).toBeGreaterThan(deployIndex);
  });

  it("tells the user to rerun with --new-bootstrap when storing the bootstrap hash fails", () => {
    resetState();
    const result = runDeploy(["--host", "hub.example.test"], { mode: "bootstrap-put-fails" });
    expect(result.status).not.toBe(0);
    expect(String(result.stderr)).toContain("--new-bootstrap");
    expect(setupLink(String(result.stdout))).toBeNull();
    const state = readState();
    expect(state.deploys).toHaveLength(1);
    expect(state.secrets.BOOTSTRAP_CODE_HASH).toBeUndefined();
  });

  it("stops before deploying when a secret upload fails", () => {
    resetState();
    const result = runDeploy(["--host", "hub.example.test"], { mode: "session-put-fails" });
    expect(result.status).not.toBe(0);
    expect(String(result.stderr)).toContain("Failed to store secret SESSION_SIGNING_KEY");
    const state = readState();
    expect(state.deploys).toHaveLength(0);
    expect(state.secrets.SESSION_SIGNING_KEY).toBeUndefined();
    expect(state.secrets.BOOTSTRAP_CODE_HASH).toBeUndefined();
  });

  it("stops early when the login has several accounts and CLOUDFLARE_ACCOUNT_ID is not set", () => {
    const state = resetState();
    const result = runDeploy(["--host", "hub.example.test"], { mode: "multiple-accounts" });
    expect(result.status).not.toBe(0);
    const stderr = String(result.stderr);
    expect(stderr).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(stderr).toContain("First Account");
    expect(stderr).toContain("acc_one");
    expect(stderr).toContain("Second Account");
    expect(stderr).toContain("acc_two");
    expect(String(result.stdout)).not.toContain("Building the web app");
    expect(secretPutCalls(state)).toHaveLength(0);
    expect(state.deploys).toHaveLength(0);
    expect(readFileSync(pnpmLog, "utf8")).toBe("");
  });

  it("continues with several accounts when CLOUDFLARE_ACCOUNT_ID is set", () => {
    resetState();
    const result = runDeploy(["--host", "hub.example.test"], {
      mode: "multiple-accounts",
      env: { CLOUDFLARE_ACCOUNT_ID: "acc_two" },
    });
    expect(result.status).toBe(0);
    expect(setupLink(String(result.stdout))).not.toBeNull();
    const state = readState();
    expect(state.deploys).toHaveLength(1);
    expect(state.secrets.BOOTSTRAP_CODE_HASH).toBeDefined();
  });

  it("keeps existing secrets and signed-in devices on rerun unless asked", () => {
    resetState();
    expect(
      runDeploy(["--host", "hub.example.test", "--custom-api-key", "first-custom-key"]).status,
    ).toBe(0);
    const first = readState();
    const savedSecrets = { ...first.secrets };
    const putCount = secretPutCalls(first).length;
    expect(putCount).toBe(4);

    const rerun = runDeploy(["--host", "hub.example.test"]);
    expect(rerun.status).toBe(0);
    const stdout = String(rerun.stdout);
    expect(setupLink(stdout)).toBeNull();
    expect(stdout).toContain("Keeping existing SESSION_SIGNING_KEY");
    expect(stdout).toContain("not changed");
    const second = readState();
    expect(second.secrets).toEqual(savedSecrets);
    expect(secretPutCalls(second)).toHaveLength(putCount);
    expect(second.deploys).toHaveLength(2);

    const rotated = runDeploy([
      "--host",
      "hub.example.test",
      "--new-bootstrap",
      "--rotate-session-key",
    ]);
    expect(rotated.status).toBe(0);
    const rotatedStdout = String(rotated.stdout);
    expect(rotatedStdout).toContain("signs out");
    const rotatedLink = setupLink(rotatedStdout);
    expect(rotatedLink).not.toBeNull();
    const third = readState();
    expect(third.secrets.SESSION_SIGNING_KEY).not.toBe(savedSecrets.SESSION_SIGNING_KEY);
    expect(third.secrets.CONNECTOR_MASTER_KEY).toBe(savedSecrets.CONNECTOR_MASTER_KEY);
    expect(third.secrets.CUSTOM_API_KEY).toBe(savedSecrets.CUSTOM_API_KEY);
    expect(third.secrets.BOOTSTRAP_CODE_HASH).toBe(sha256Hex(rotatedLink!.code));
    expect(third.secrets.BOOTSTRAP_CODE_HASH).not.toBe(savedSecrets.BOOTSTRAP_CODE_HASH);
  });

  it("does not replace an existing custom API key unless asked", () => {
    resetState();
    expect(
      runDeploy(["--host", "hub.example.test", "--custom-api-key", "original-key"]).status,
    ).toBe(0);
    const original = readState().secrets.CUSTOM_API_KEY;

    const ignored = runDeploy([
      "--host",
      "hub.example.test",
      "--custom-api-key",
      "new-key-without-flag",
    ]);
    expect(ignored.status).toBe(0);
    expect(readState().secrets.CUSTOM_API_KEY).toBe(original);
    expect(String(ignored.stdout)).toContain("--replace-custom-api-key");
    expect(String(ignored.stdout)).not.toContain("new-key-without-flag");

    const replaced = runDeploy([
      "--host",
      "hub.example.test",
      "--custom-api-key",
      "replacement-key",
      "--replace-custom-api-key",
    ]);
    expect(replaced.status).toBe(0);
    expect(readState().secrets.CUSTOM_API_KEY).toBe("replacement-key");
    expect(String(replaced.stdout)).not.toContain("replacement-key");
  });

  it("stops when cf is not logged in and rejects invalid hostnames", () => {
    const state = resetState();
    const loggedOut = runDeploy(["--host", "hub.example.test"], { mode: "logged-out" });
    expect(loggedOut.status).not.toBe(0);
    expect(String(loggedOut.stderr)).toContain("cf auth login");
    expect(secretPutCalls(state)).toHaveLength(0);
    expect(state.deploys).toHaveLength(0);

    const badHost = runDeploy(["--host", "https://hub.example.test/path"]);
    expect(badHost.status).not.toBe(0);
    expect(String(badHost.stderr)).toContain("hostname");
    expect(readState().deploys).toHaveLength(0);

    const workersDev = runDeploy(["--host", "tinybot.workers.dev"]);
    expect(workersDev.status).not.toBe(0);
    expect(String(workersDev.stderr)).toContain("workers.dev");
    expect(existsSync(statePath)).toBe(true);
  });

  it("rejects a failed secret listing unless it means the Worker does not exist yet", () => {
    const state = resetState();
    const result = runDeploy(["--host", "hub.example.test"], { mode: "list-fails" });
    expect(result.status).not.toBe(0);
    expect(String(result.stderr)).toContain("Could not list existing Worker secrets");
    expect(secretPutCalls(state)).toHaveLength(0);
    expect(state.deploys).toHaveLength(0);
  });

  it("stops when the existing secrets list is invalid JSON or an unknown shape", () => {
    for (const mode of ["list-invalid-json", "list-unknown-shape"]) {
      const state = resetState();
      const result = runDeploy(["--host", "hub.example.test"], { mode });
      expect(result.status).not.toBe(0);
      expect(String(result.stderr)).toContain(
        "Could not read the existing Worker secrets list; stopping before any secret could be replaced.",
      );
      expect(secretPutCalls(state)).toHaveLength(0);
      expect(state.deploys).toHaveLength(0);
    }
  });
});

describe("deploy script --reset-passkeys", () => {
  /** The server's clock is an hour ahead, so a link made from this one is wrong. */
  const SERVER_AHEAD_MS = 60 * 60 * 1000;

  /** Runs against a fake /healthz, so it has to leave this process responsive. */
  async function runReset(
    args: string[],
    options: { input?: string; health?: unknown; mode?: string } = {},
  ): Promise<{ status: number | null; stdout: string; stderr: string; seen: string[] }> {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(`${request.method} ${request.url}`);
      response.setHeader("date", new Date(Date.now() + SERVER_AHEAD_MS).toUTCString());
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(options.health ?? { ok: true, passkeyReset: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    try {
      return await new Promise((resolve, reject) => {
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          CF_BIN: fakeCf,
          FAKE_CF_STATE: statePath,
          FAKE_CF_MODE: options.mode ?? "ok",
          PNPM_BIN: fakePnpm,
          FAKE_PNPM_LOG: pnpmLog,
          TINYBOTS_HEALTH_ORIGIN: `http://127.0.0.1:${port}`,
        };
        delete env.CLOUDFLARE_ACCOUNT_ID;
        const child = spawn(
          process.execPath,
          [DEPLOY_SCRIPT, "--host", "hub.example.test", "--reset-passkeys", ...args],
          { cwd: ROOT, env },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout, stderr, seen }));
        child.stdin.end(options.input ?? "");
      });
    } finally {
      server.close();
    }
  }

  const resetLink = (stdout: string) =>
    /https:\/\/hub\.example\.test\/reset-passkeys#([A-Za-z0-9_-]+)/.exec(stdout)?.[1] ?? null;

  const existing = {
    BOOTSTRAP_CODE_HASH: "old-hash",
    SESSION_SIGNING_KEY: "session",
    CONNECTOR_MASTER_KEY: "connector",
  };

  function expectNothingChanged(): void {
    const state = readState();
    expect(state.secrets).toEqual(existing);
    expect(secretPutCalls(state)).toHaveLength(0);
    expect(state.deploys).toHaveLength(0);
    expect(readFileSync(pnpmLog, "utf8")).toBe("");
  }

  it("changes one secret and neither builds nor deploys", async () => {
    resetState(existing);
    const result = await runReset([], { input: "reset passkeys\n" });
    expect(result.status).toBe(0);
    const code = resetLink(result.stdout)!;
    expect(code.length).toBeGreaterThanOrEqual(40);

    const state = readState();
    const { PASSKEY_RESET_CODE: stored, ...rest } = state.secrets;
    expect(rest).toEqual(existing);
    const parsed = parsePasskeyResetCode(stored)!;
    expect(parsed.codeHash).toBe(sha256Hex(code));
    // 15 minutes on the server's clock.
    const left = parsed.expiresAt - (Date.now() + SERVER_AHEAD_MS);
    expect(left).toBeGreaterThan(14 * 60_000);
    expect(left).toBeLessThanOrEqual(15 * 60_000);

    expect(secretPutCalls(state)).toHaveLength(1);
    expect(state.deploys).toHaveLength(0);
    expect(readFileSync(pnpmLog, "utf8")).toBe("");
    expect(JSON.stringify(state)).not.toContain(code);
    expect(result.stderr).not.toContain(code);
    expect(result.stdout).not.toContain(stored);
    // Only asks for the version. The link itself is never opened.
    expect(new Set(result.seen)).toEqual(new Set(["GET /healthz"]));
  });

  it.each(["", "yes\n", "reset\n"])("stops without the exact words: %j", async (input) => {
    resetState(existing);
    const result = await runReset([], { input });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Nothing was changed");
    expect(resetLink(result.stdout)).toBeNull();
    expectNothingChanged();
  });

  it("stops when the running version has no reset page", async () => {
    resetState(existing);
    const result = await runReset([], { input: "reset passkeys\n", health: { ok: true } });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("too old");
    expectNothingChanged();
  });

  it("only explains itself on a dry run", async () => {
    resetState(existing);
    const result = await runReset(["--dry-run"]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("removes every passkey and signs out every device");
    expect(resetLink(result.stdout)).toBeNull();
    expectNothingChanged();
  });

  it("does not mix with options that deploy, or run before the first deploy", async () => {
    resetState(existing);
    for (const other of ["--new-bootstrap", "--rotate-session-key", "--rotate-connector-key"]) {
      const mixed = await runReset([other], { input: "reset passkeys\n" });
      expect(mixed.status).not.toBe(0);
      expect(mixed.stderr).toContain("without the other options");
    }
    expectNothingChanged();
    resetState({}, false);
    const early = await runReset([], { input: "reset passkeys\n" });
    expect(early.status).not.toBe(0);
    expect(early.stderr).toContain("not deployed");
    expect(readState().secrets).toEqual({});
  });

  it("leaves a stored reset code out of a normal deploy", () => {
    resetState({ ...existing, PASSKEY_RESET_CODE: "v1.kept" });
    const result = runDeploy(["--host", "hub.example.test"]);
    expect(result.status).toBe(0);
    expect(readState().secrets.PASSKEY_RESET_CODE).toBe("v1.kept");
    expect(String(result.stdout)).not.toContain("reset-passkeys#");
  });
});
