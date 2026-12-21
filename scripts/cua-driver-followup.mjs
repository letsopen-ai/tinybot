#!/usr/bin/env node
// Daily development-side follow-up for the pinned cua-driver (design v7 §7.5).
//
// Checks trycua/cua for a newer stable cua-driver-rs-v* release, verifies the
// Apple silicon archive against the digest GitHub reports, checks its
// --version, compares the MCP tool list and schemas with the pinned binary
// (using `list-tools` and `describe`, which need no macOS permissions), and
// builds the macOS package with the new pin in this workspace only. The result
// is written to one open issue titled "cua-driver update available". It never
// opens a pull request, changes the committed pin, signs in to anything or
// merges.

import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(SCRIPT_DIR, "..");
export const PIN_PATH = path.join(ROOT, "crates", "tinybots-node", "cua-driver.pin.json");
export const HOST_CONSTANTS_PATH = path.join(
  ROOT,
  "crates",
  "tinybots-node",
  "src",
  "screen",
  "host.rs",
);
export const ISSUE_TITLE = "cua-driver update available";
export const UPSTREAM_REPO = "trycua/cua";
const DRIVER_TAG_RE = /^cua-driver-rs-v(\d+)\.(\d+)\.(\d+)$/;
// trycua/cua marks every stable CUA Driver release as a GitHub "Pre-release" so
// the monorepo's single "Latest" pointer does not jump between products. Its
// release notes explicitly explain that convention. A GitHub prerelease flag
// without that note is treated as an ordinary pre-release and skipped.
const UPSTREAM_MONOREPO_PRERELEASE_NOTE = /Why GitHub says\s+[“"']?Pre-release/i;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]*$/;
const DRIVER_ENV_ALLOW = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
];
const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_RETRY_DELAY_MS = 500;

function fail(message) {
  throw new Error(message);
}

function log(message) {
  console.log(message);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function describeErrorCause(error) {
  const parts = [];
  const seen = new Set();
  let current = error?.cause;
  while (current && !seen.has(current) && parts.length < 5) {
    seen.add(current);
    let text = "";
    if (
      current instanceof AggregateError &&
      Array.isArray(current.errors) &&
      current.errors.length > 0
    ) {
      text = current.errors
        .map((item) => `${item?.code ? `${item.code}: ` : ""}${item?.message ?? String(item)}`)
        .join("; ");
    } else {
      const message = current.message ?? String(current);
      const code = current.code ? String(current.code) : "";
      text = code && !message.includes(code) ? `${code}: ${message}` : message;
    }
    if (text) parts.push(text);
    current = current.cause;
  }
  return parts.length > 0 ? ` (cause: ${parts.join(" -> ")})` : "";
}

function makeRequestError(message, { cause, status, retryable } = {}) {
  const canRetry =
    retryable ?? (status === undefined ? true : status >= 500 && status < 600);
  const error = new Error(message, cause ? { cause } : undefined);
  error.status = status;
  error.retryable = canRetry;
  return error;
}

function apiBase(options = {}) {
  return String(options.apiBase ?? process.env.GITHUB_API_BASE_URL ?? "https://api.github.com")
    .replace(/\/+$/, "");
}

export function readPin(pinPath = PIN_PATH) {
  const pin = JSON.parse(fs.readFileSync(pinPath, "utf8"));
  const required = ["tag", "version", "commit", "platform", "arch", "archive", "sha256"];
  for (const key of required) {
    if (typeof pin[key] !== "string" || pin[key].trim() === "") {
      fail(`cua-driver pin is missing "${key}"`);
    }
  }
  if (pin.tag !== `cua-driver-rs-v${pin.version}`) {
    fail(`cua-driver pin tag ${pin.tag} does not match version ${pin.version}`);
  }
  if (pin.platform !== "darwin" || pin.arch !== "arm64") {
    fail(`cua-driver pin must target darwin arm64 (found ${pin.platform} ${pin.arch})`);
  }
  const expectedArchive = `cua-driver-rs-${pin.version}-darwin-arm64.tar.gz`;
  if (pin.archive !== expectedArchive) {
    fail(`cua-driver pin archive ${pin.archive} does not match ${expectedArchive}`);
  }
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) {
    fail("cua-driver pin sha256 must be 64 lowercase hex characters");
  }
  if (!/^[0-9a-f]{40}$/.test(pin.commit)) {
    fail("cua-driver pin commit must be a 40-character lowercase hex SHA");
  }
  return pin;
}

export function parseSemver(version) {
  if (typeof version !== "string") return null;
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
  };
}

export function compareSemver(left, right) {
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  return 0;
}

export function isStableDriverRelease(release) {
  if (!release || release.draft === true) return false;
  if (typeof release.tag_name !== "string") return false;
  if (!DRIVER_TAG_RE.test(release.tag_name)) return false;
  if (release.prerelease === true) {
    return UPSTREAM_MONOREPO_PRERELEASE_NOTE.test(String(release.body ?? ""));
  }
  return true;
}

export function releaseVersion(release) {
  const match = DRIVER_TAG_RE.exec(String(release?.tag_name ?? ""));
  if (!match) return null;
  return parseSemver(`${match[1]}.${match[2]}.${match[3]}`);
}

// Returns the newest stable release object when it is newer than the pin, or
// null when the pin is current (or only drafts/pre-releases are newer).
export function findUpdate(releases, pin) {
  const pinVersion = parseSemver(pin.version);
  if (!pinVersion) fail(`invalid pinned cua-driver version: ${pin.version}`);
  const candidates = [];
  for (const release of releases) {
    if (!isStableDriverRelease(release)) continue;
    const version = releaseVersion(release);
    if (!version) continue;
    candidates.push({ release, version });
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => compareSemver(b.version, a.version));
  const newest = candidates[0];
  if (compareSemver(newest.version, pinVersion) <= 0) return null;
  return newest;
}

export function expectedAssetName(version) {
  return `cua-driver-rs-${version}-darwin-arm64.tar.gz`;
}

export function parseAssetDigest(asset) {
  const digest = asset?.digest;
  if (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
    fail(
      `release asset ${asset?.name ?? "(unknown)"} has no usable sha256 digest ` +
        `(GitHub reported ${JSON.stringify(digest ?? null)})`,
    );
  }
  return digest.slice("sha256:".length);
}

export function verifyDigest(expectedSha256, actualSha256, label = "archive") {
  const expected = String(expectedSha256).toLowerCase();
  const actual = String(actualSha256).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    fail(`${label}: expected SHA-256 is malformed`);
  }
  if (expected !== actual) {
    fail(`${label}: SHA-256 mismatch: expected ${expected}, got ${actual}`);
  }
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

async function githubRequestOnce(url, options = {}) {
  const { token, method = "GET", body, headers: extraHeaders } = options;
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "tinybots-cua-driver-followup",
    "X-GitHub-Api-Version": "2022-11-28",
    ...extraHeaders,
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    const action = method === "GET" ? "fetch" : `call ${method}`;
    throw makeRequestError(
      `Could not ${action} ${url}: ${error.message}${describeErrorCause(error)}`,
      { cause: error },
    );
  }
  let text;
  try {
    text = await response.text();
  } catch (error) {
    throw makeRequestError(
      `Could not read response from ${method} ${url}: ${error.message}${describeErrorCause(error)}`,
      { cause: error },
    );
  }
  if (!response.ok) {
    const action = method === "GET" ? "fetch" : `call ${method}`;
    const detail = text ? `: ${text.slice(0, 300)}` : "";
    throw makeRequestError(`GitHub API ${response.status} for ${action} ${url}${detail}`, {
      status: response.status,
    });
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch (error) {
    throw makeRequestError(
      `Invalid JSON in GitHub response from ${method} ${url}: ${error.message}`,
      { cause: error, retryable: false },
    );
  }
}

export async function githubRequest(url, options = {}) {
  const {
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    retryDelayMs = DEFAULT_RETRY_DELAY_MS,
    ...requestOptions
  } = options;
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await githubRequestOnce(url, requestOptions);
    } catch (error) {
      lastError = error;
      if (!error.retryable || attempt >= maxAttempts) throw error;
      const wait = retryDelayMs * attempt;
      if (wait > 0) await delay(wait);
    }
  }
  throw lastError;
}

async function fetchJson(url, token, options = {}) {
  return githubRequest(url, { ...options, token, method: "GET" });
}

async function writeJson(url, token, method, payload, options = {}) {
  const attempts =
    method === "PATCH" ? (options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS) : 1;
  return githubRequest(url, {
    ...options,
    token,
    method,
    body: payload,
    maxAttempts: attempts,
  });
}

async function fetchUpstreamReleases(token, options = {}) {
  const releases = [];
  for (let page = 1; page <= 5; page += 1) {
    const batch = await fetchJson(
      `${apiBase(options)}/repos/${UPSTREAM_REPO}/releases?per_page=100&page=${page}`,
      token,
      options,
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    releases.push(...batch);
    if (batch.some(isStableDriverRelease)) break;
    if (batch.length < 100) break;
  }
  return releases;
}

async function downloadArchive({ url, dest, expectedSha256, token, label }) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const headers = { "User-Agent": "tinybots-cua-driver-followup" };
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(url, {
      redirect: "follow",
      headers,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    fail(`Could not download ${label} from ${url}: ${error.message}${describeErrorCause(error)}`);
  }
  if (!response.ok || !response.body) {
    fail(`Could not download ${label} from ${url}: HTTP ${response.status} ${response.statusText}`);
  }
  const partial = `${dest}.download`;
  fs.rmSync(partial, { force: true });
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      fs.createWriteStream(partial, { mode: 0o644 }),
    );
  } catch (error) {
    fs.rmSync(partial, { force: true });
    fail(`Download interrupted for ${label}: ${error.message}`);
  }
  const actual = await sha256File(partial);
  try {
    verifyDigest(expectedSha256, actual, label);
  } catch (error) {
    fs.rmSync(partial, { force: true });
    throw error;
  }
  fs.rmSync(dest, { force: true });
  fs.renameSync(partial, dest);
  return actual;
}

function extractDriver(archivePath, version, extractDir) {
  const rootName = `cua-driver-rs-${version}-darwin-arm64`;
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  const result = spawnSync(
    "tar",
    ["-xzf", archivePath, "-C", extractDir, `${rootName}/cua-driver`],
    { encoding: "utf8", timeout: 120_000 },
  );
  if (result.error) fail(`Could not extract ${archivePath}: ${result.error.message}`);
  if (result.status !== 0) {
    fail(
      `Could not extract ${rootName}/cua-driver from ${archivePath}: ` +
        `${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  const binary = path.join(extractDir, rootName, "cua-driver");
  if (!fs.existsSync(binary) || !fs.statSync(binary).isFile()) {
    fail(`Archive is missing ${rootName}/cua-driver`);
  }
  fs.chmodSync(binary, 0o755);
  return binary;
}

function driverEnvironment(stateHome) {
  const env = {};
  for (const name of DRIVER_ENV_ALLOW) {
    if (process.env[name]) env[name] = process.env[name];
  }
  env.CUA_DRIVER_RS_HOME = stateHome;
  env.DO_NOT_TRACK = "1";
  env.CUA_DRIVER_RS_TELEMETRY_ENABLED = "0";
  env.CUA_TELEMETRY_ENABLED = "0";
  env.CUA_TELEMETRY = "0";
  env.CUA_DRIVER_RS_UPDATE_CHECK = "0";
  env.CUA_DRIVER_DISABLE_SCREENCAPTURE = "1";
  return env;
}

function runDriver(binary, args, stateHome, timeout = 30_000) {
  const result = spawnSync(binary, args, {
    encoding: "utf8",
    env: driverEnvironment(stateHome),
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) fail(`Could not run cua-driver ${args.join(" ")}: ${result.error.message}`);
  if (result.status !== 0) {
    fail(
      `cua-driver ${args.join(" ")} failed with exit code ${result.status}: ` +
        `${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  return result.stdout ?? "";
}

export function checkDriverVersion(binary, expectedVersion, stateHome) {
  const output = runDriver(binary, ["--version"], stateHome, 15_000).trim();
  const match = /cua-driver\s+(\d+\.\d+\.\d+)/.exec(output);
  if (!match) fail(`Could not read cua-driver version from "${output}"`);
  if (match[1] !== expectedVersion) {
    fail(`cua-driver reports version ${match[1]}, expected ${expectedVersion}`);
  }
  return output;
}

export function parseDescribeOutput(name, output) {
  const text = String(output);
  const firstLine = text.split("\n", 1)[0] ?? "";
  if (firstLine.trim() !== `name: ${name}`) {
    fail(`cua-driver describe ${name} returned an unexpected name line`);
  }
  const descriptionMarker = "\ndescription:\n";
  const schemaMarker = "\ninput_schema:\n";
  const descStart = text.indexOf(descriptionMarker);
  if (descStart === -1) fail(`cua-driver describe ${name} has no description section`);
  const descBodyStart = descStart + descriptionMarker.length;
  const schemaStart = text.indexOf(schemaMarker, descBodyStart);
  if (schemaStart === -1) fail(`cua-driver describe ${name} has no input_schema section`);
  const description = text.slice(descBodyStart, schemaStart).trim();
  const schemaText = text.slice(schemaStart + schemaMarker.length).trim();
  let inputSchema;
  try {
    inputSchema = JSON.parse(schemaText);
  } catch (error) {
    fail(`cua-driver describe ${name} returned invalid input_schema JSON: ${error.message}`);
  }
  return { name, description, inputSchema };
}

export function readDriverTools(binary, stateHome) {
  const listed = runDriver(binary, ["list-tools"], stateHome);
  const names = [];
  for (const rawLine of listed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) fail(`Unexpected list-tools line: ${line.slice(0, 160)}`);
    const name = line.slice(0, colon).trim();
    if (!TOOL_NAME_RE.test(name)) fail(`Unsafe cua-driver tool name: ${JSON.stringify(name)}`);
    if (names.includes(name)) fail(`Duplicate tool name in list-tools: ${name}`);
    names.push(name);
  }
  if (names.length === 0) fail("cua-driver list-tools returned no tools");
  names.sort();
  return names.map((name) => parseDescribeOutput(name, runDriver(binary, ["describe", name], stateHome)));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function summarizeSchemaChanges(oldSchema, newSchema) {
  const changes = [];
  const oldProps = asObject(oldSchema?.properties);
  const newProps = asObject(newSchema?.properties);
  for (const key of Object.keys(newProps)) {
    if (!(key in oldProps)) changes.push(`property ${key} added`);
  }
  for (const key of Object.keys(oldProps)) {
    if (!(key in newProps)) changes.push(`property ${key} removed`);
  }
  for (const key of Object.keys(oldProps)) {
    if (key in newProps && canonicalJson(oldProps[key]) !== canonicalJson(newProps[key])) {
      changes.push(`property ${key} changed`);
    }
  }
  const oldRequired = Array.isArray(oldSchema?.required) ? oldSchema.required : [];
  const newRequired = Array.isArray(newSchema?.required) ? newSchema.required : [];
  for (const key of newRequired) {
    if (!oldRequired.includes(key)) changes.push(`required ${key} added`);
  }
  for (const key of oldRequired) {
    if (!newRequired.includes(key)) changes.push(`required ${key} removed`);
  }
  const otherKeys = new Set([
    ...Object.keys(asObject(oldSchema)),
    ...Object.keys(asObject(newSchema)),
  ]);
  otherKeys.delete("properties");
  otherKeys.delete("required");
  for (const key of [...otherKeys].sort()) {
    if (canonicalJson(oldSchema?.[key]) !== canonicalJson(newSchema?.[key])) {
      changes.push(`${key} changed`);
    }
  }
  return changes;
}

export function compareToolInventories(oldTools, newTools) {
  const oldByName = new Map();
  const newByName = new Map();
  for (const tool of oldTools) {
    if (!tool || typeof tool.name !== "string") fail("Invalid old tool fixture entry");
    if (oldByName.has(tool.name)) fail(`Duplicate old tool name: ${tool.name}`);
    oldByName.set(tool.name, tool);
  }
  for (const tool of newTools) {
    if (!tool || typeof tool.name !== "string") fail("Invalid new tool fixture entry");
    if (newByName.has(tool.name)) fail(`Duplicate new tool name: ${tool.name}`);
    newByName.set(tool.name, tool);
  }
  const added = [...newByName.keys()].filter((name) => !oldByName.has(name)).sort();
  const removed = [...oldByName.keys()].filter((name) => !newByName.has(name)).sort();
  const changed = [];
  for (const name of [...newByName.keys()].filter((key) => oldByName.has(key)).sort()) {
    const before = oldByName.get(name);
    const after = newByName.get(name);
    const descriptionChanged = String(before.description ?? "").trim() !== String(after.description ?? "").trim();
    const schemaChanged =
      canonicalJson(before.inputSchema ?? {}) !== canonicalJson(after.inputSchema ?? {});
    if (!descriptionChanged && !schemaChanged) continue;
    changed.push({
      name,
      descriptionChanged,
      schemaChanged,
      schemaChanges: schemaChanged
        ? summarizeSchemaChanges(before.inputSchema, after.inputSchema)
        : [],
    });
  }
  return {
    oldCount: oldByName.size,
    newCount: newByName.size,
    added,
    removed,
    changed,
  };
}

export function renderToolDiff(diff) {
  const lines = [];
  lines.push(`### Tool changes (${diff.oldCount} → ${diff.newCount} tools)`, "");
  lines.push(`**Added (${diff.added.length}):**`);
  if (diff.added.length === 0) {
    lines.push("", "None");
  } else {
    lines.push("");
    for (const name of diff.added) lines.push(`- \`${name}\``);
  }
  lines.push("", `**Removed (${diff.removed.length}):**`);
  if (diff.removed.length === 0) {
    lines.push("", "None");
  } else {
    lines.push("");
    for (const name of diff.removed) lines.push(`- \`${name}\``);
  }
  lines.push("", `**Changed (${diff.changed.length}):**`);
  if (diff.changed.length === 0) {
    lines.push("", "None");
  } else {
    lines.push("");
    for (const entry of diff.changed) {
      const reasons = [];
      if (entry.descriptionChanged) reasons.push("description changed");
      if (entry.schemaChanged) {
        reasons.push(
          entry.schemaChanges.length > 0
            ? `schema changed (${entry.schemaChanges.join(", ")})`
            : "schema changed",
        );
      }
      lines.push(`- \`${entry.name}\`: ${reasons.join("; ")}`);
    }
  }
  return lines.join("\n");
}

export function renderIssueBody({ pin, update, assetName, digest, versionOutput, diff, build, dryRun }) {
  const lines = [];
  lines.push(`## ${ISSUE_TITLE}`, "");
  lines.push(`A newer stable \`cua-driver\` release was found by the scheduled follow-up job.`);
  lines.push("");
  lines.push(`- New release: \`${update.tag}\` (\`${update.version}\`)`);
  lines.push(`- Pinned release: \`${pin.tag}\` (\`${pin.version}\`)`);
  lines.push(`- Release page: https://github.com/trycua/cua/releases/tag/${update.tag}`);
  lines.push(`- Commit: \`${update.commit}\``);
  lines.push(`- Archive: \`${assetName}\``);
  lines.push(`- SHA-256: \`${digest}\` (matches the digest GitHub reported for the asset)`);
  lines.push(`- \`cua-driver --version\`: \`${versionOutput}\``);
  lines.push(`- Package build with the new pin in the workspace: ${build}`);
  if (dryRun) lines.push("- Mode: dry run (no issue was written and the workspace was not changed)");
  lines.push("");
  lines.push(renderToolDiff(diff));
  lines.push("");
  lines.push("### Next step", "");
  lines.push(
    "A person decides whether to update the pin, run the macOS regression and telemetry checks, " +
      "and prepare a pull request. This workflow does not open pull requests, change the committed " +
      "pin, or merge anything.",
  );
  lines.push("");
  return `${lines.join("\n").trimEnd()}\n`;
}

function restoreFile(filePath, content) {
  if (content === null) fs.rmSync(filePath, { force: true });
  else fs.writeFileSync(filePath, content);
}

function updateHostConstants(hostPath, pin) {
  const original = fs.readFileSync(hostPath, "utf8");
  const tag = `pub const PINNED_CUA_TAG: &str = "${pin.tag}";`;
  const sha = `pub const PINNED_CUA_SHA: &str = "${pin.commit}";`;
  const version = `pub const PINNED_DRIVER_VERSION: &str = "${pin.version}";`;
  let updated = original
    .replace(/^pub const PINNED_CUA_TAG: &str = "[^"]+";$/m, tag)
    .replace(/^pub const PINNED_CUA_SHA: &str = "[^"]+";$/m, sha)
    .replace(/^pub const PINNED_DRIVER_VERSION: &str = "[^"]+";$/m, version);
  if (
    !updated.includes(tag) ||
    !updated.includes(sha) ||
    !updated.includes(version)
  ) {
    fail("Could not update the pinned cua-driver constants in host.rs");
  }
  fs.writeFileSync(hostPath, updated);
}

export async function buildPackageWithNewPin(pinPath, hostPath, newPin, options = {}) {
  const originalPin = fs.existsSync(pinPath) ? fs.readFileSync(pinPath) : null;
  const originalHost = fs.existsSync(hostPath) ? fs.readFileSync(hostPath) : null;
  try {
    fs.writeFileSync(pinPath, `${JSON.stringify(newPin, null, 2)}\n`);
    updateHostConstants(hostPath, newPin);
    const env = { ...process.env };
    delete env.GITHUB_TOKEN;
    delete env.GH_TOKEN;
    const command = options.command ?? "pnpm";
    const args = options.args ?? ["run", "package:macos"];
    const cwd = options.cwd ?? ROOT;
    const timeoutMs = options.timeoutMs ?? 35 * 60 * 1000;
    return await new Promise((resolve) => {
      let settled = false;
      let timedOut = false;
      let timer;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      let child;
      try {
        child = spawn(command, args, { cwd, env, stdio: "inherit" });
      } catch (error) {
        finish({ ok: false, detail: error.message });
        return;
      }
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        const killTimer = setTimeout(() => {
          if (!settled) child.kill("SIGKILL");
        }, 5000);
        killTimer.unref();
      }, timeoutMs);
      child.once("error", (error) => {
        finish({ ok: false, detail: error.message });
      });
      child.once("close", (code, signal) => {
        if (timedOut) {
          finish({ ok: false, detail: `timed out after ${timeoutMs}ms` });
        } else if (code === 0) {
          finish({ ok: true, detail: "passed" });
        } else if (signal) {
          finish({ ok: false, detail: `package:macos killed by ${signal}` });
        } else {
          finish({ ok: false, detail: `package:macos exited ${code}` });
        }
      });
    });
  } finally {
    restoreFile(pinPath, originalPin);
    restoreFile(hostPath, originalHost);
  }
}

export async function findOpenIssue(repo, token, title, options = {}) {
  for (let page = 1; page <= 10; page += 1) {
    const issues = await fetchJson(
      `${apiBase(options)}/repos/${repo}/issues?state=open&per_page=100&page=${page}`,
      token,
      options,
    );
    if (!Array.isArray(issues) || issues.length === 0) break;
    const match = issues.find(
      (issue) => !issue.pull_request && issue.title === title && typeof issue.number === "number",
    );
    if (match) return match;
    if (issues.length < 100) break;
  }
  return null;
}

export async function upsertIssue(repo, token, title, body, options = {}) {
  if (!token) fail("GITHUB_TOKEN is required to create or update the issue");
  const base = apiBase(options);
  const maxCreateAttempts = options.maxCreateAttempts ?? 3;
  const existing = await findOpenIssue(repo, token, title, options);
  if (existing) {
    const updated = await writeJson(
      `${base}/repos/${repo}/issues/${existing.number}`,
      token,
      "PATCH",
      { body },
      options,
    );
    return { number: updated.number ?? existing.number, created: false };
  }
  for (let attempt = 1; attempt <= maxCreateAttempts; attempt += 1) {
    try {
      const created = await writeJson(
        `${base}/repos/${repo}/issues`,
        token,
        "POST",
        { title, body },
        options,
      );
      return { number: created.number, created: true };
    } catch (error) {
      if (!error.retryable || attempt >= maxCreateAttempts) throw error;
      // A failed POST may still have created the issue. Look again before
      // retrying the create so the job never opens a duplicate issue.
      const found = await findOpenIssue(repo, token, title, options);
      if (found) {
        const updated = await writeJson(
          `${base}/repos/${repo}/issues/${found.number}`,
          token,
          "PATCH",
          { body },
          options,
        );
        return { number: updated.number ?? found.number, created: false, recovered: true };
      }
      const wait = (options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS) * attempt;
      if (wait > 0) await delay(wait);
    }
  }
  fail("Could not create the cua-driver update issue");
}

function parseArgs(argv) {
  const args = { dryRun: false, skipBuild: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--skip-build") args.skipBuild = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--issue-repo") {
      index += 1;
      if (!argv[index]) fail("--issue-repo needs owner/repo");
      args.issueRepo = argv[index];
    } else {
      fail(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function usage() {
  return `Usage: node scripts/cua-driver-followup.mjs [--dry-run] [--skip-build] [--issue-repo owner/repo]

Checks trycua/cua for a newer stable cua-driver-rs-v* release, verifies the
Apple silicon archive against GitHub's digest, compares its tool list and
schemas with the pinned version, and (unless --dry-run) builds the macOS
package with the new pin in the workspace only and writes one open issue.
`;
}

export async function appendStepSummary(markdown, summaryPath = process.env.GITHUB_STEP_SUMMARY) {
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, `${markdown}\n`);
}

export async function publishIssue({
  repo,
  token,
  title,
  body,
  summaryPath = process.env.GITHUB_STEP_SUMMARY,
  options = {},
}) {
  // Write the full result before attempting the issue call so a failed write
  // still leaves the complete result in the Actions step summary.
  await appendStepSummary(body, summaryPath);
  if (!repo) fail("GITHUB_REPOSITORY or --issue-repo is required to write the issue");
  return upsertIssue(repo, token, title, body, options);
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return 0;
  }
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
  const issueRepo = args.issueRepo || process.env.GITHUB_REPOSITORY || "";
  const pin = readPin();

  if (process.platform !== "darwin" || process.arch !== "arm64") {
    fail(
      `cua-driver follow-up runs on macOS Apple silicon (arm64); this machine is ` +
        `${process.platform} ${process.arch}`,
    );
  }

  log(`cua-driver follow-up${args.dryRun ? " (dry run)" : ""}`);
  log(`Pinned: ${pin.tag} (${pin.version})`);

  const releases = await fetchUpstreamReleases(token);
  const update = findUpdate(releases, pin);
  if (!update) {
    log(`No update: pinned ${pin.tag} is current (no newer stable cua-driver-rs-v* release).`);
    await appendStepSummary(`## cua-driver follow-up\n\nNo update: pinned ${pin.tag} is current.\n`);
    return 0;
  }

  const release = update.release;
  const version = `${update.version.major}.${update.version.minor}.${update.version.patch}`;
  const tag = release.tag_name;
  const commit = release.target_commitish;
  if (typeof commit !== "string" || !/^[0-9a-f]{40}$/.test(commit)) {
    fail(`Release ${tag} does not report a 40-character commit SHA`);
  }
  const assetName = expectedAssetName(version);
  const asset = (release.assets ?? []).find((entry) => entry.name === assetName);
  if (!asset) fail(`Release ${tag} has no ${assetName} asset`);
  const expectedDigest = parseAssetDigest(asset);

  log(`New stable release: ${tag} (${version})`);
  log(`Asset: ${assetName}`);

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-cua-followup-"));
  try {
    const newArchive = path.join(workDir, assetName);
    const downloadUrl = `https://github.com/${UPSTREAM_REPO}/releases/download/${tag}/${assetName}`;
    const actualDigest = await downloadArchive({
      url: downloadUrl,
      dest: newArchive,
      expectedSha256: expectedDigest,
      token,
      label: `new ${assetName}`,
    });
    log(`SHA-256 matches GitHub's digest: ${actualDigest}`);

    const newBinary = extractDriver(newArchive, version, path.join(workDir, "new"));
    const newVersionOutput = checkDriverVersion(
      newBinary,
      version,
      path.join(workDir, "new-state"),
    );
    log(`Version check: ${newVersionOutput}`);

    const pinnedArchive = path.join(workDir, pin.archive);
    const pinnedUrl = `https://github.com/${UPSTREAM_REPO}/releases/download/${pin.tag}/${pin.archive}`;
    await downloadArchive({
      url: pinnedUrl,
      dest: pinnedArchive,
      expectedSha256: pin.sha256,
      token,
      label: `pinned ${pin.archive}`,
    });
    const pinnedBinary = extractDriver(pinnedArchive, pin.version, path.join(workDir, "pinned"));
    checkDriverVersion(pinnedBinary, pin.version, path.join(workDir, "pinned-state"));

    const oldTools = readDriverTools(pinnedBinary, path.join(workDir, "pinned-tools-state"));
    const newTools = readDriverTools(newBinary, path.join(workDir, "new-tools-state"));
    const diff = compareToolInventories(oldTools, newTools);
    log(`Tools: ${diff.oldCount} → ${diff.newCount}`);
    log(renderToolDiff(diff));

    const newPin = {
      tag,
      version,
      commit,
      platform: "darwin",
      arch: "arm64",
      archive: assetName,
      sha256: actualDigest,
    };

    let buildStatus = "skipped (dry run)";
    if (args.dryRun) {
      log("Dry run: skipping package build, workspace pin update, and issue creation/update.");
    } else if (args.skipBuild) {
      buildStatus = "skipped (--skip-build)";
      log("Skipping package build because --skip-build was passed.");
    } else {
      log("Building the macOS package with the new pin in the workspace only");
      const build = await buildPackageWithNewPin(PIN_PATH, HOST_CONSTANTS_PATH, newPin);
      buildStatus = build.ok ? "passed" : `failed (${build.detail})`;
      log(`Package build: ${buildStatus}`);
    }

    const body = renderIssueBody({
      pin,
      update: { tag, version, commit },
      assetName,
      digest: actualDigest,
      versionOutput: newVersionOutput,
      diff,
      build: buildStatus,
      dryRun: args.dryRun,
    });

    if (!args.dryRun) {
      const issue = await publishIssue({
        repo: issueRepo,
        token,
        title: ISSUE_TITLE,
        body,
        summaryPath: process.env.GITHUB_STEP_SUMMARY,
      });
      log(
        issue.created
          ? `Created issue #${issue.number} "${ISSUE_TITLE}" in ${issueRepo}`
          : `Updated issue #${issue.number} "${ISSUE_TITLE}" in ${issueRepo}`,
      );
    } else {
      log("Dry run: would write or update the single open issue titled \"cua-driver update available\".");
      log("");
      log(body.trimEnd());
    }

    if (buildStatus.startsWith("failed")) {
      fail(`Package build with new pin failed: ${buildStatus}`);
    }
    return 0;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`Error: ${error.message}`);
      process.exitCode = 1;
    },
  );
}
