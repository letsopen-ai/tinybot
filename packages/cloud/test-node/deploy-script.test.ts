import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const DEPLOY_SCRIPT = path.join(ROOT, "scripts/deploy.mjs");

interface FakeState {
  secrets: Record<string, string>;
  calls: string[][];
  deploys: string[][];
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

let tempDir: string;
let statePath: string;
let fakeWrangler: string;
let fakePnpm: string;
let pnpmLog: string;

function writeFakeTools(): void {
  fakeWrangler = path.join(tempDir, "fake-wrangler.cjs");
  writeFileSync(
    fakeWrangler,
    `#!/usr/bin/env node
const fs = require("node:fs");
const statePath = process.env.FAKE_WRANGLER_STATE;
const mode = process.env.FAKE_WRANGLER_MODE || "ok";
const args = process.argv.slice(2);
const state = fs.existsSync(statePath)
  ? JSON.parse(fs.readFileSync(statePath, "utf8"))
  : { secrets: {}, calls: [], deploys: [] };
state.calls.push(args);
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));

async function main() {
  if (args[0] === "whoami") {
    if (mode === "logged-out") {
      console.error("not logged in");
      process.exit(1);
    }
    if (args.includes("--json")) {
      const accounts = mode === "multiple-accounts"
        ? [
            { id: "acc_one", name: "First Account" },
            { id: "acc_two", name: "Second Account" }
          ]
        : [{ id: "acc_test", name: "Example Account" }];
      console.log(JSON.stringify({
        loggedIn: true,
        email: "owner@example.com",
        authType: "OAuth Token",
        accounts
      }));
    } else {
      console.log("owner@example.com");
    }
    save();
    return;
  }
  if (args[0] === "secret" && args[1] === "list") {
    console.log(JSON.stringify(Object.keys(state.secrets).map((name) => ({ name, type: "secret_text" }))));
    save();
    return;
  }
  if (args[0] === "secret" && args[1] === "put") {
    const name = args[2];
    let input = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) input += chunk;
    if (mode === "bootstrap-put-fails" && name === "BOOTSTRAP_CODE_HASH") {
      save();
      console.error("secret put failed");
      process.exit(1);
    }
    state.secrets[name] = input.trim();
    save();
    console.log("stored");
    return;
  }
  if (args[0] === "deploy") {
    state.deploys.push(args);
    save();
    if (mode === "deploy-fails") {
      console.error("domain is not on this account");
      process.exit(1);
    }
    console.log("deployed");
    return;
  }
  console.error("unexpected wrangler command: " + args.join(" "));
  process.exit(1);
}
main().catch((error) => { console.error(error); process.exit(1); });
`,
  );
  chmodSync(fakeWrangler, 0o755);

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

function resetState(secrets: Record<string, string> = {}): FakeState {
  const state: FakeState = { secrets: { ...secrets }, calls: [], deploys: [] };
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
    WRANGLER_BIN: fakeWrangler,
    FAKE_WRANGLER_STATE: statePath,
    FAKE_WRANGLER_MODE: options.mode ?? "ok",
    PNPM_BIN: fakePnpm,
    FAKE_PNPM_LOG: pnpmLog,
  };
  delete env.CLOUDFLARE_ACCOUNT_ID;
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
  return state.calls.filter((args) => args[0] === "secret" && args[1] === "put");
}

function setupLink(stdout: string): { url: string; code: string } | null {
  const match = /https:\/\/([a-z0-9.-]+)\/setup#([A-Za-z0-9_-]+)/.exec(stdout);
  if (!match) {
    return null;
  }
  return { url: match[0], code: match[2]! };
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
    expect(stdout).not.toContain(state.secrets.SESSION_SIGNING_KEY!);
    expect(stdout).not.toContain(state.secrets.CONNECTOR_MASTER_KEY!);
    expect(stdout).not.toContain("custom-key-value-123");
    expect(stdout).toContain("spending limit");

    expect(readFileSync(pnpmLog, "utf8").trim()).toBe("run build:web");
    expect(state.deploys).toHaveLength(1);
    const deployArgs = state.deploys[0]!;
    expect(deployArgs).toContain("deploy");
    expect(deployArgs).toContain("--domain");
    expect(deployArgs).toContain("hub.example.test");
    expect(deployArgs).toContain("--var");
    expect(deployArgs).toContain("PUBLIC_HOST:hub.example.test");
    expect(deployArgs).toContain("packages/cloud/wrangler.jsonc");
  });

  it("deploys before storing the bootstrap hash, so a failed first deploy can be retried normally", () => {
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
      (call) => call[0] === "secret" && call[1] === "put" && call[2] === "BOOTSTRAP_CODE_HASH",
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

  it("stops early when the login has several accounts and CLOUDFLARE_ACCOUNT_ID is not set", () => {
    const state = resetState();
    const result = runDeploy(["--host", "hub.example.test"], { mode: "multiple-accounts" });
    expect(result.status).not.toBe(0);
    expect(String(result.stderr)).toContain("CLOUDFLARE_ACCOUNT_ID");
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

  it("stops when wrangler is not logged in and rejects invalid hostnames", () => {
    const state = resetState();
    const loggedOut = runDeploy(["--host", "hub.example.test"], { mode: "logged-out" });
    expect(loggedOut.status).not.toBe(0);
    expect(String(loggedOut.stderr)).toContain("wrangler login");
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
});
