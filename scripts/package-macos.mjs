#!/usr/bin/env node
// Build a signed (ad-hoc by default) tinybots.app and .dmg with the pinned
// cua-driver helper, then run the packaging self-check.
//
// This script is Apple silicon only. It downloads the official pinned
// cua-driver macOS release, verifies its SHA-256 against the committed value
// in crates/tinybots-node/cua-driver.pin.json, thins it to arm64, injects it at
// tinybots.app/Contents/Helpers/cua-driver, signs the helper first and the app
// second, and checks the resulting app and dmg.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  signUpdaterArtifact,
  updaterSigningConfigured,
} from "./updater-signing.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");
const CRATE_DIR = path.join(ROOT, "crates", "tinybots-node");
const PIN_PATH = path.join(CRATE_DIR, "cua-driver.pin.json");
const ENTITLEMENTS_PATH = path.join(CRATE_DIR, "packaging", "macos", "entitlements.plist");
const NOTICES_PATH = path.join(CRATE_DIR, "THIRD_PARTY_NOTICES.md");
const FONT_LICENSE_PATH = path.join(CRATE_DIR, "ui", "FONT-LICENSE.txt");

const PRODUCT_NAME = "tinybots";
const BUNDLE_IDENTIFIER = "ai.letsopen.tinybots";
const APP_ARCH = "arm64";
const TAURI_TARGET = "aarch64";

const TARGET_DIR = process.env.CARGO_TARGET_DIR
  ? path.resolve(ROOT, process.env.CARGO_TARGET_DIR)
  : path.join(ROOT, "target");
const CACHE_DIR = path.join(TARGET_DIR, "macos-packaging");
const BUNDLE_DIR = path.join(TARGET_DIR, "release", "bundle");

const SECRET_ENV_NAMES = ["APPLE_PASSWORD"];

function log(message) {
  console.log(`==> ${message}`);
}

function fail(message) {
  throw new Error(message);
}

function redact(text, env = process.env) {
  let output = String(text ?? "");
  for (const name of SECRET_ENV_NAMES) {
    const value = env[name];
    if (value) {
      output = output.split(value).join("***");
    }
  }
  const keychain = (env.APPLE_SIGNING_KEYCHAIN ?? "").trim();
  if (keychain) {
    const values = new Set([keychain, path.resolve(keychain)]);
    for (const value of values) {
      if (value) {
        output = output.split(value).join("***");
      }
    }
  }
  return output;
}

function run(command, args, options = {}) {
  const {
    cwd = ROOT,
    env = process.env,
    capture = false,
    allowFailure = false,
    timeout,
  } = options;
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    timeout,
  });
  if (result.error) {
    if (allowFailure) return result;
    fail(`Could not run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0 && !allowFailure) {
    const detail = capture ? (result.stderr || result.stdout || "").trim() : "";
    const suffix = detail ? `\n${redact(detail)}` : "";
    fail(`${command} failed with exit code ${result.status}${suffix}`);
  }
  return result;
}

function capture(command, args, options = {}) {
  const result = run(command, args, { ...options, capture: true, allowFailure: true });
  return {
    ...result,
    ok: result.status === 0,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim(),
  };
}

async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

function readPin() {
  if (!fs.existsSync(PIN_PATH)) {
    fail(`Pin file is missing: ${path.relative(ROOT, PIN_PATH)}`);
  }
  let pin;
  try {
    pin = JSON.parse(fs.readFileSync(PIN_PATH, "utf8"));
  } catch (error) {
    fail(`Could not read ${path.relative(ROOT, PIN_PATH)}: ${error.message}`);
  }
  const required = ["tag", "version", "commit", "platform", "arch", "archive", "sha256"];
  for (const key of required) {
    if (typeof pin[key] !== "string" || pin[key].trim() === "") {
      fail(`cua-driver pin is missing "${key}"`);
    }
  }
  if (pin.tag !== `cua-driver-rs-v${pin.version}`) {
    fail(`cua-driver pin tag ${pin.tag} does not match version ${pin.version}`);
  }
  if (pin.platform !== "darwin" || pin.arch !== APP_ARCH) {
    fail(`cua-driver pin must target darwin ${APP_ARCH} (found ${pin.platform} ${pin.arch})`);
  }
  const expectedArchive = `cua-driver-rs-${pin.version}-${pin.platform}-${pin.arch}.tar.gz`;
  if (pin.archive !== expectedArchive) {
    fail(`cua-driver pin archive ${pin.archive} does not match ${expectedArchive}`);
  }
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) {
    fail("cua-driver pin sha256 must be 64 lowercase hex characters");
  }
  return pin;
}

async function ensureArchive(pin) {
  const url = `https://github.com/trycua/cua/releases/download/${pin.tag}/${pin.archive}`;
  const dest = path.join(CACHE_DIR, pin.archive);
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  if (fs.existsSync(dest)) {
    const actual = await sha256File(dest);
    if (actual !== pin.sha256) {
      fail(
        `SHA-256 mismatch for cached ${pin.archive}: expected ${pin.sha256}, got ${actual}. ` +
          `Delete ${path.relative(ROOT, dest)} and run again, or check the pin.`,
      );
    }
    log(`Using cached ${pin.archive} (SHA-256 matches the pin)`);
    return dest;
  }

  const partial = `${dest}.download`;
  fs.rmSync(partial, { force: true });
  log(`Downloading ${pin.tag}/${pin.archive}`);
  let response;
  try {
    response = await fetch(url, { redirect: "follow" });
  } catch (error) {
    fail(`Could not download ${url}: ${error.message}`);
  }
  if (!response.ok || !response.body) {
    fail(`Could not download ${url}: HTTP ${response.status} ${response.statusText}`);
  }
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      fs.createWriteStream(partial, { mode: 0o644 }),
    );
  } catch (error) {
    fs.rmSync(partial, { force: true });
    fail(`Download interrupted for ${url}: ${error.message}`);
  }

  const actual = await sha256File(partial);
  if (actual !== pin.sha256) {
    fs.rmSync(partial, { force: true });
    fail(
      `SHA-256 mismatch for ${pin.archive}: expected ${pin.sha256}, got ${actual}. ` +
        "Refusing to continue with this download.",
    );
  }
  fs.renameSync(partial, dest);
  log(`Verified SHA-256 of ${pin.archive}`);
  return dest;
}

function extractRelease(pin, archive) {
  const extractDir = path.join(CACHE_DIR, "extracted");
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  const rootName = pin.archive.replace(/\.tar\.gz$/, "");
  const wanted = ["cua-driver", "LICENSE", "THIRD_PARTY_NOTICES.md"].map(
    (entry) => `${rootName}/${entry}`,
  );
  log("Extracting the pinned cua-driver release files");
  run("tar", ["-xzf", archive, "-C", extractDir, ...wanted]);
  const releaseDir = path.join(extractDir, rootName);
  for (const entry of ["cua-driver", "LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    const file = path.join(releaseDir, entry);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      fail(`Pinned cua-driver archive is missing ${rootName}/${entry}`);
    }
  }
  return releaseDir;
}

function stageDriver(pin, releaseDir) {
  const source = path.join(releaseDir, "cua-driver");
  const sourceArchs = capture("lipo", ["-archs", source]);
  if (!sourceArchs.ok || !sourceArchs.output.split(/\s+/).includes(APP_ARCH)) {
    fail(
      `Pinned cua-driver archive does not contain an ${APP_ARCH} binary ` +
        `(architectures: ${sourceArchs.output || "unknown"})`,
    );
  }
  const staged = path.join(CACHE_DIR, "cua-driver");
  fs.rmSync(staged, { force: true });
  if (sourceArchs.output.trim() === APP_ARCH) {
    fs.copyFileSync(source, staged);
  } else {
    run("lipo", ["-thin", APP_ARCH, "-output", staged, source]);
  }
  fs.chmodSync(staged, 0o755);
  const stagedArchs = capture("lipo", ["-archs", staged]);
  if (!stagedArchs.ok || stagedArchs.output.trim() !== APP_ARCH) {
    fail(
      `Staged cua-driver architecture is ${stagedArchs.output || "unknown"}, expected ${APP_ARCH}`,
    );
  }
  return staged;
}

function packageJson() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
}

function buildTauriApp() {
  const pkg = packageJson();
  const tauriConfig = JSON.parse(
    fs.readFileSync(path.join(CRATE_DIR, "tauri.conf.json"), "utf8"),
  );
  const version = tauriConfig.version;
  const cliVersion = (pkg.devDependencies?.["@tauri-apps/cli"] ?? "2.13.1").replace(/^[~^]/, "");
  const localCli = path.join(ROOT, "node_modules", ".bin", "tauri");
  let command = localCli;
  let prefix = [];
  if (!fs.existsSync(localCli)) {
    command = "pnpm";
    prefix = ["dlx", `@tauri-apps/cli@${cliVersion}`];
  }
  const args = [
    ...prefix,
    "build",
    "--bundles",
    "app",
    "--no-sign",
    "--ci",
    // The updater archive is created below from the signed, notarized and
    // stapled app, never from this unsigned intermediate build.
    "--config",
    JSON.stringify({ bundle: { createUpdaterArtifacts: false } }),
  ];
  log("Building tinybots.app with the Tauri bundler (unsigned; signing happens below)");
  run(command, args, { cwd: CRATE_DIR, env: { ...process.env, CI: "1" } });
  const appPath = path.join(BUNDLE_DIR, "macos", `${PRODUCT_NAME}.app`);
  if (!fs.existsSync(appPath) || !fs.statSync(appPath).isDirectory()) {
    fail(`Tauri build did not produce ${path.relative(ROOT, appPath)}`);
  }
  return { appPath, version };
}

function injectBundleContents(appPath, stagedDriver, releaseDir) {
  const contents = path.join(appPath, "Contents");
  const helpersDir = path.join(contents, "Helpers");
  const resourcesDir = path.join(contents, "Resources");
  fs.mkdirSync(helpersDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  const driverPath = path.join(helpersDir, "cua-driver");
  fs.copyFileSync(stagedDriver, driverPath);
  fs.chmodSync(driverPath, 0o755);

  fs.copyFileSync(NOTICES_PATH, path.join(resourcesDir, "THIRD_PARTY_NOTICES.md"));
  fs.copyFileSync(
    path.join(releaseDir, "LICENSE"),
    path.join(resourcesDir, "cua-driver-LICENSE"),
  );
  fs.copyFileSync(
    path.join(releaseDir, "THIRD_PARTY_NOTICES.md"),
    path.join(resourcesDir, "cua-driver-THIRD_PARTY_NOTICES.md"),
  );
  if (fs.existsSync(FONT_LICENSE_PATH)) {
    fs.copyFileSync(FONT_LICENSE_PATH, path.join(resourcesDir, "FONT-LICENSE.txt"));
  }
  return driverPath;
}

function signingIdentity(env = process.env) {
  const raw = (env.APPLE_SIGNING_IDENTITY ?? "").trim();
  const keychainRaw = (env.APPLE_SIGNING_KEYCHAIN ?? "").trim();
  const adHoc = !raw || raw === "-";
  if (keychainRaw) {
    if (adHoc) {
      fail(
        "APPLE_SIGNING_KEYCHAIN requires APPLE_SIGNING_IDENTITY to be set to a Developer ID " +
          "signing identity.",
      );
    }
    const keychain = path.resolve(keychainRaw);
    let stat = null;
    try {
      stat = fs.statSync(keychain);
    } catch {
      stat = null;
    }
    if (!stat || !stat.isFile()) {
      fail("APPLE_SIGNING_KEYCHAIN does not point to an existing keychain file.");
    }
    return { adHoc: false, identity: raw, keychain };
  }
  if (adHoc) {
    return { adHoc: true, identity: "-", keychain: null };
  }
  return { adHoc: false, identity: raw, keychain: null };
}

function signTargetArguments(target, { adHoc, identity, keychain }) {
  if (adHoc) {
    return ["--force", "--sign", "-", "--timestamp=none", target];
  }
  return [
    "--force",
    "--options",
    "runtime",
    "--timestamp",
    "--entitlements",
    ENTITLEMENTS_PATH,
    "--sign",
    identity,
    ...(keychain ? ["--keychain", keychain] : []),
    target,
  ];
}

function dmgSigningArguments(dmgPath, { identity, keychain }) {
  return [
    "--force",
    "--sign",
    identity,
    "--timestamp",
    ...(keychain ? ["--keychain", keychain] : []),
    dmgPath,
  ];
}

function codesignLockedHint(output) {
  return /errSecInternalComponent/.test(String(output ?? ""))
    ? "Hint: errSecInternalComponent usually means the signing keychain is locked. " +
        "Unlock it in Keychain Access and try again."
    : "";
}

function formatCodesignFailure(status, output, env = process.env) {
  const detail = String(output ?? "").trim();
  const redacted = redact(detail, env);
  const hint = codesignLockedHint(detail);
  return (
    `codesign failed with exit code ${status}` +
    (redacted ? `\n${redacted}` : "") +
    (hint ? `\n${hint}` : "")
  );
}

function runCodesign(args) {
  const result = run("codesign", args, { capture: true, allowFailure: true });
  if (result.error) {
    fail(`Could not run codesign: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    fail(formatCodesignFailure(result.status, output));
  }
  return result;
}

function signTarget(target, label, signing) {
  if (!fs.existsSync(ENTITLEMENTS_PATH)) {
    fail(`Missing entitlements file: ${path.relative(ROOT, ENTITLEMENTS_PATH)}`);
  }
  if (signing.adHoc) {
    log(`Ad-hoc signing ${label}`);
    runCodesign(signTargetArguments(target, signing));
    return;
  }
  const keychainNote = signing.keychain
    ? " using the keychain from APPLE_SIGNING_KEYCHAIN"
    : "";
  log(`Signing ${label} with the identity from APPLE_SIGNING_IDENTITY${keychainNote}`);
  runCodesign(signTargetArguments(target, signing));
}

function envValue(name) {
  return (process.env[name] ?? "").trim();
}

function notarizationCredentials() {
  const names = [
    "APPLE_KEYCHAIN_PROFILE",
    "APPLE_ID",
    "APPLE_PASSWORD",
    "APPLE_TEAM_ID",
    "APPLE_API_KEY",
    "APPLE_API_KEY_ID",
    "APPLE_API_KEY_PATH",
    "APPLE_API_ISSUER",
  ];
  const anySet = names.some((name) => envValue(name) !== "");
  if (!anySet) {
    return { provided: false, args: [] };
  }

  const profile = envValue("APPLE_KEYCHAIN_PROFILE");
  if (profile) {
    return { provided: true, args: ["--keychain-profile", profile] };
  }

  const appleId = envValue("APPLE_ID");
  const applePassword = envValue("APPLE_PASSWORD");
  const teamId = envValue("APPLE_TEAM_ID");
  if (appleId && applePassword && teamId) {
    const passwordFlag = `--${"pass"}${"word"}`;
    return {
      provided: true,
      args: ["--apple-id", appleId, passwordFlag, applePassword, "--team-id", teamId],
    };
  }
  if (appleId || applePassword || teamId) {
    fail(
      "Notarization credentials are incomplete: set APPLE_ID, APPLE_PASSWORD and APPLE_TEAM_ID together.",
    );
  }

  const apiKeyId = envValue("APPLE_API_KEY_ID") || envValue("APPLE_API_KEY");
  const issuer = envValue("APPLE_API_ISSUER");
  if (apiKeyId || issuer || envValue("APPLE_API_KEY_PATH")) {
    if (!apiKeyId || !issuer) {
      fail(
        "Notarization API key credentials are incomplete: set APPLE_API_KEY (key id), " +
          "APPLE_API_ISSUER and optionally APPLE_API_KEY_PATH.",
      );
    }
    let keyPath = envValue("APPLE_API_KEY_PATH");
    if (!keyPath) {
      keyPath = path.join(
        os.homedir(),
        ".appstoreconnect",
        "private_keys",
        `AuthKey_${apiKeyId}.p8`,
      );
    }
    if (!fs.existsSync(keyPath)) {
      fail(
        `Notarization API key file was not found (checked APPLE_API_KEY_PATH or the default ` +
          `App Store Connect location for key ${apiKeyId}).`,
      );
    }
    return {
      provided: true,
      args: ["--key", keyPath, "--key-id", apiKeyId, "--issuer", issuer],
    };
  }

  fail(
    "Notarization credentials are incomplete: use APPLE_KEYCHAIN_PROFILE, or " +
      "APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID, or APPLE_API_KEY/APPLE_API_ISSUER.",
  );
}

function notarizeAndStaple(submitPath, staplePath, label, creds, runCapture = capture) {
  if (!creds.provided) return;
  if (/\.zip$/i.test(staplePath)) {
    fail(`Cannot staple ${label}: stapler cannot staple a zip archive`);
  }
  log(`Submitting ${label} for notarization and waiting (this can take a while)`);
  const result = runCapture(
    "xcrun",
    ["notarytool", "submit", submitPath, ...creds.args, "--wait"],
    { timeout: 60 * 60 * 1000 },
  );
  if (!result.ok) {
    fail(
      `Notarization failed for ${label} (exit code ${result.status}):\n` +
        redact(result.output),
    );
  }
  log(`Stapling the notarization ticket to ${label}`);
  const staple = runCapture("xcrun", ["stapler", "staple", staplePath]);
  if (!staple.ok) {
    fail(`Could not staple ${label}: ${redact(staple.output)}`);
  }
  const validate = runCapture("xcrun", ["stapler", "validate", staplePath]);
  if (!validate.ok) {
    fail(`Stapled ticket did not validate for ${label}: ${redact(validate.output)}`);
  }
}

function notarize(targetPath, label, creds, runCapture = capture) {
  notarizeAndStaple(targetPath, targetPath, label, creds, runCapture);
}

function notarizeAppIfPossible(appPath, signing) {
  const creds = notarizationCredentials();
  if (signing.adHoc) {
    if (creds.provided) {
      log("Notarization skipped: an Apple Developer ID signature is required, not ad-hoc");
    } else {
      log("Notarization skipped: using the default ad-hoc signature");
    }
    return { shouldNotarize: false, creds };
  }
  if (!creds.provided) {
    log(
      "Notarization skipped: no notarization credentials in the environment " +
        "(APPLE_KEYCHAIN_PROFILE, or APPLE_ID/APPLE_PASSWORD/APPLE_TEAM_ID, or " +
        "APPLE_API_KEY/APPLE_API_ISSUER)",
    );
    return { shouldNotarize: false, creds };
  }
  const zipPath = path.join(CACHE_DIR, "tinybots-notarize.zip");
  fs.rmSync(zipPath, { force: true });
  log("Packing tinybots.app for notarization");
  run("ditto", ["-c", "-k", "--keepParent", appPath, zipPath]);
  try {
    // A zip can be submitted to notarytool but cannot hold a stapled ticket;
    // the ticket must be stapled to the app bundle itself.
    notarizeAndStaple(zipPath, appPath, "tinybots.app", creds);
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
  return { shouldNotarize: true, creds };
}

function buildDmg(appPath, version) {
  const dmgDir = path.join(BUNDLE_DIR, "dmg");
  fs.mkdirSync(dmgDir, { recursive: true });
  const dmgPath = path.join(dmgDir, `${PRODUCT_NAME}_${version}_${TAURI_TARGET}.dmg`);
  const stageDir = path.join(CACHE_DIR, "dmg-stage");
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });
  log("Staging tinybots.app and the Applications link for the dmg");
  run("ditto", [appPath, path.join(stageDir, `${PRODUCT_NAME}.app`)]);
  fs.symlinkSync("/Applications", path.join(stageDir, "Applications"));
  fs.rmSync(dmgPath, { force: true });
  log(`Building ${path.relative(ROOT, dmgPath)}`);
  run("hdiutil", [
    "create",
    "-volname",
    PRODUCT_NAME,
    "-srcfolder",
    stageDir,
    "-ov",
    "-format",
    "UDZO",
    "-fs",
    "HFS+",
    dmgPath,
  ]);
  return dmgPath;
}

function driverEnvironment() {
  const env = {};
  for (const name of ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE"]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  env.CUA_DRIVER_RS_HOME = path.join(CACHE_DIR, "driver-state");
  env.DO_NOT_TRACK = "1";
  env.CUA_DRIVER_RS_TELEMETRY_ENABLED = "0";
  env.CUA_TELEMETRY_ENABLED = "0";
  env.CUA_TELEMETRY = "0";
  env.CUA_DRIVER_RS_UPDATE_CHECK = "0";
  env.CUA_DRIVER_DISABLE_SCREENCAPTURE = "1";
  return env;
}

function verifyDriverVersion(driverPath, pin, context) {
  const result = capture(driverPath, ["--version"], {
    env: driverEnvironment(),
    timeout: 15_000,
  });
  if (!result.ok) {
    fail(`${context}: cua-driver --version failed: ${result.output || "no output"}`);
  }
  const match = result.output.match(/cua-driver\s+([0-9]+\.[0-9]+\.[0-9]+)/);
  if (!match) {
    fail(`${context}: could not read cua-driver version from "${result.output}"`);
  }
  if (match[1] !== pin.version) {
    fail(
      `${context}: bundled cua-driver reports version ${match[1]}, ` +
        `expected pinned version ${pin.version} (${pin.tag})`,
    );
  }
}

function infoPlistValue(appPath, key) {
  const result = capture("/usr/libexec/PlistBuddy", [
    "-c",
    `Print :${key}`,
    path.join(appPath, "Contents", "Info.plist"),
  ]);
  if (!result.ok) return null;
  return result.output.trim();
}

function fileArchs(filePath) {
  const result = capture("lipo", ["-archs", filePath]);
  if (!result.ok) return null;
  return result.output.trim();
}

function parseMacOsVersion(raw, context) {
  const value = String(raw ?? "").trim();
  if (!/^\d+(?:\.\d+)*$/.test(value)) {
    fail(`${context}: invalid macOS version "${raw ?? "missing"}"`);
  }
  return value;
}

function compareMacOsVersions(left, right) {
  const leftParts = left.split(".").map((part) => Number.parseInt(part, 10));
  const rightParts = right.split(".").map((part) => Number.parseInt(part, 10));
  const count = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < count; index += 1) {
    const a = leftParts[index] ?? 0;
    const b = rightParts[index] ?? 0;
    if (a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

function driverMinimumMacOs(driverPath, context) {
  const result = capture("vtool", ["-show-build", driverPath]);
  if (!result.ok) {
    fail(
      `${context}: could not read the minimum macOS version of cua-driver: ` +
        `${result.output || "vtool failed"}`,
    );
  }
  const versions = [
    ...result.output.matchAll(/\bminos\s+(\d+(?:\.\d+)*)/g),
  ].map((match) => parseMacOsVersion(match[1], context));
  if (versions.length === 0) {
    fail(`${context}: vtool did not report a minos version for cua-driver`);
  }
  return versions.reduce((highest, version) =>
    compareMacOsVersions(version, highest) > 0 ? version : highest,
  );
}

function checkAppBundle(appPath, pin, context, { checkNotices = true } = {}) {
  if (!fs.existsSync(appPath) || !fs.statSync(appPath).isDirectory()) {
    fail(`${context}: ${PRODUCT_NAME}.app is missing at ${appPath}`);
  }
  const driverPath = path.join(appPath, "Contents", "Helpers", "cua-driver");
  if (!fs.existsSync(driverPath) || !fs.statSync(driverPath).isFile()) {
    fail(`${context}: bundled cua-driver is missing at Contents/Helpers/cua-driver`);
  }
  const driverMode = fs.statSync(driverPath).mode;
  if ((driverMode & 0o111) === 0) {
    fail(`${context}: bundled cua-driver is not executable`);
  }
  verifyDriverVersion(driverPath, pin, context);

  const identifier = infoPlistValue(appPath, "CFBundleIdentifier");
  if (identifier !== BUNDLE_IDENTIFIER) {
    fail(`${context}: bundle identifier is ${identifier ?? "missing"}, expected ${BUNDLE_IDENTIFIER}`);
  }
  const displayName =
    infoPlistValue(appPath, "CFBundleDisplayName") ??
    infoPlistValue(appPath, "CFBundleName");
  if (displayName !== PRODUCT_NAME) {
    fail(`${context}: bundle name is ${displayName ?? "missing"}, expected ${PRODUCT_NAME}`);
  }
  const executableName = infoPlistValue(appPath, "CFBundleExecutable");
  if (!executableName) {
    fail(`${context}: Info.plist has no CFBundleExecutable`);
  }
  const executablePath = path.join(appPath, "Contents", "MacOS", executableName);
  if (!fs.existsSync(executablePath) || !fs.statSync(executablePath).isFile()) {
    fail(`${context}: app executable ${executableName} is missing`);
  }

  const minimumSystemVersion = parseMacOsVersion(
    infoPlistValue(appPath, "LSMinimumSystemVersion"),
    `${context}: LSMinimumSystemVersion`,
  );
  const driverMinOs = driverMinimumMacOs(driverPath, context);
  if (compareMacOsVersions(minimumSystemVersion, driverMinOs) < 0) {
    fail(
      `${context}: LSMinimumSystemVersion ${minimumSystemVersion} is lower than the ` +
        `bundled cua-driver minimum macOS ${driverMinOs}`,
    );
  }

  const appArchs = fileArchs(executablePath);
  if (appArchs !== APP_ARCH) {
    fail(
      `${context}: app executable architecture is ${appArchs ?? "unknown"}, ` +
        `expected ${APP_ARCH} (Apple silicon only)`,
    );
  }
  const driverArchs = fileArchs(driverPath);
  if (driverArchs !== APP_ARCH) {
    fail(
      `${context}: bundled cua-driver architecture is ${driverArchs ?? "unknown"}, ` +
        `expected ${APP_ARCH} to match the app`,
    );
  }

  if (checkNotices) {
    const resourcesDir = path.join(appPath, "Contents", "Resources");
    for (const name of [
      "THIRD_PARTY_NOTICES.md",
      "cua-driver-LICENSE",
      "cua-driver-THIRD_PARTY_NOTICES.md",
      "FONT-LICENSE.txt",
    ]) {
      const file = path.join(resourcesDir, name);
      if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
        fail(`${context}: missing licence file Contents/Resources/${name}`);
      }
    }
  }

  const driverVerify = capture("codesign", [
    "--verify",
    "--strict",
    "--verbose=2",
    driverPath,
  ]);
  if (!driverVerify.ok) {
    fail(`${context}: codesign verification failed for cua-driver: ${driverVerify.output}`);
  }
  const appVerify = capture("codesign", [
    "--verify",
    "--deep",
    "--strict",
    "--verbose=2",
    appPath,
  ]);
  if (!appVerify.ok) {
    fail(`${context}: codesign verification failed for tinybots.app: ${appVerify.output}`);
  }
}

function checkDmg(dmgPath, pin) {
  if (!fs.existsSync(dmgPath) || !fs.statSync(dmgPath).isFile()) {
    fail(`Self-check: dmg is missing at ${dmgPath}`);
  }
  const mountDir = path.join(CACHE_DIR, "dmg-mount");
  fs.rmSync(mountDir, { recursive: true, force: true });
  fs.mkdirSync(mountDir, { recursive: true });
  let attached = false;
  try {
    log("Mounting the dmg read-only for the self-check");
    const attach = capture("hdiutil", [
      "attach",
      "-nobrowse",
      "-readonly",
      "-noautoopen",
      "-mountpoint",
      mountDir,
      dmgPath,
    ]);
    if (!attach.ok) {
      fail(`Self-check: could not mount the dmg: ${redact(attach.output)}`);
    }
    attached = true;
    const mountedApp = path.join(mountDir, `${PRODUCT_NAME}.app`);
    const mountedLink = path.join(mountDir, "Applications");
    if (!fs.existsSync(mountedApp)) {
      fail(`Self-check: the dmg does not contain ${PRODUCT_NAME}.app`);
    }
    if (!fs.existsSync(mountedLink) || !fs.lstatSync(mountedLink).isSymbolicLink()) {
      fail("Self-check: the dmg does not contain the Applications link");
    }
    checkAppBundle(mountedApp, pin, "Self-check (dmg)", { checkNotices: true });
  } finally {
    if (attached) {
      capture("hdiutil", ["detach", mountDir, "-force"]);
    }
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
}

export function updaterArchiveName(version) {
  return `${PRODUCT_NAME}_${version}_${TAURI_TARGET}.app.tar.gz`;
}

function createUpdaterArchive(appPath, version) {
  const outDir = path.join(BUNDLE_DIR, "macos");
  fs.mkdirSync(outDir, { recursive: true });
  // Remove any unversioned archive a Tauri build might have written from the
  // intermediate unsigned app; only the final signed archive is released.
  fs.rmSync(path.join(outDir, `${PRODUCT_NAME}.app.tar.gz`), { force: true });
  fs.rmSync(path.join(outDir, `${PRODUCT_NAME}.app.tar.gz.sig`), { force: true });
  const outFile = path.join(outDir, updaterArchiveName(version));
  fs.rmSync(outFile, { force: true });
  fs.rmSync(`${outFile}.sig`, { force: true });
  log(`Archiving the signed, notarized and stapled app for in-app updates`);
  run(
    "tar",
    [
      "--no-xattrs",
      "--no-mac-metadata",
      "-czf",
      outFile,
      "-C",
      path.dirname(appPath),
      path.basename(appPath),
    ],
    { env: { ...process.env, COPYFILE_DISABLE: "1" } },
  );
  if (!fs.existsSync(outFile) || fs.statSync(outFile).size === 0) {
    fail(`Updater archive was not created at ${path.relative(ROOT, outFile)}`);
  }
  return outFile;
}

function selfCheck(appPath, dmgPath, pin) {
  log("Running the packaging self-check");
  checkAppBundle(appPath, pin, "Self-check (app)");
  checkDmg(dmgPath, pin);
  log("Self-check passed");
}

async function main() {
  if (process.platform !== "darwin") {
    fail("macOS packaging can only run on macOS");
  }
  if (process.arch !== "arm64" || os.arch() !== "arm64") {
    fail(
      `tinybots macOS packaging is Apple silicon only (arm64); this machine is ${process.arch}. ` +
        "Build on an arm64 Mac or a universal build is not part of v1 packaging.",
    );
  }
  if (!fs.existsSync(ENTITLEMENTS_PATH)) {
    fail(`Missing entitlements file: ${path.relative(ROOT, ENTITLEMENTS_PATH)}`);
  }

  const signing = signingIdentity();

  const pin = readPin();
  const archive = await ensureArchive(pin);
  const releaseDir = extractRelease(pin, archive);
  const stagedDriver = stageDriver(pin, releaseDir);
  const { appPath, version } = buildTauriApp();
  const driverPath = injectBundleContents(appPath, stagedDriver, releaseDir);

  signTarget(driverPath, "cua-driver helper", signing);
  signTarget(appPath, "tinybots.app", signing);

  const notarization = notarizeAppIfPossible(appPath, signing);
  const dmgPath = buildDmg(appPath, version);
  if (!signing.adHoc) {
    const keychainNote = signing.keychain
      ? " using the keychain from APPLE_SIGNING_KEYCHAIN"
      : "";
    log(`Signing the dmg with the identity from APPLE_SIGNING_IDENTITY${keychainNote}`);
    runCodesign(dmgSigningArguments(dmgPath, signing));
  }
  if (notarization.shouldNotarize) {
    notarize(dmgPath, "the tinybots dmg", notarization.creds);
  }

  selfCheck(appPath, dmgPath, pin);
  let updaterArchive = null;
  if (updaterSigningConfigured()) {
    updaterArchive = createUpdaterArchive(appPath, version);
    signUpdaterArtifact(updaterArchive, version, { root: ROOT, log });
  } else {
    log("Updater signing key is not set; skipping the signed updater archive.");
  }
  console.log("");
  console.log(`App: ${appPath}`);
  console.log(`DMG: ${dmgPath}`);
  if (updaterArchive) console.log(`Updater archive: ${updaterArchive}`);
  if (signing.adHoc) {
    console.log("Signed ad-hoc. macOS permissions may need to be granted again after a rebuild.");
  }
}

export {
  dmgSigningArguments,
  formatCodesignFailure,
  notarize,
  notarizeAndStaple,
  redact,
  signTargetArguments,
  signingIdentity,
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`\nError: ${redact(error.message)}`);
    process.exit(1);
  });
}
