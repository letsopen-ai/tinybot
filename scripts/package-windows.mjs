#!/usr/bin/env node
// Build the unsigned per-user Windows installer for the tinybots desktop node.
//
// The installer is produced with NSIS, runs in the signed-in user's session,
// never asks for elevation and never registers a Windows service. The pinned
// cua-driver for windows x86_64 is downloaded, checked against
// crates/tinybots-node/cua-driver.pin.windows.json, checked again after staging,
// and installed beside tinybots.exe. Nothing is uploaded.
//
// Usage:
//   node scripts/package-windows.mjs

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  signUpdaterArtifact,
  updaterSigningConfigured,
} from "./updater-signing.mjs";
import {
  CRATE_DIR,
  ROOT,
  copyDriverFiles,
  copyLicences,
  packageVersion,
  readPin,
  stageDriverRelease,
} from "./cua-driver-release.mjs";

const TARGET_DIR = process.env.CARGO_TARGET_DIR
  ? path.resolve(ROOT, process.env.CARGO_TARGET_DIR)
  : path.join(ROOT, "target");
const CACHE_DIR = path.join(TARGET_DIR, "windows-packaging");
const STAGE_DIR = path.join(CACHE_DIR, "stage");
const BUNDLE_DIR = path.join(TARGET_DIR, "release", "bundle", "nsis");
const NSI_TEMPLATE = path.join(CRATE_DIR, "packaging", "windows", "tinybots.nsi");
const ICON = path.join(CRATE_DIR, "icons", "icon.ico");
const ARCH = "x86_64";

function log(message) {
  console.log(`==> ${message}`);
}

function fail(message) {
  throw new Error(message);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  if (result.error) {
    fail(
      `could not run ${command}: ${result.error.message}. ` +
        "On Windows, install NSIS first (choco install nsis).",
    );
  }
  if (result.status !== 0) {
    fail(
      `${command} failed with exit code ${result.status}: ` +
        `${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  return result;
}

function buildNodeBinary() {
  log("Building tinybots for Windows (release, no bundle step)");
  run("cargo", ["build", "--release", "-p", "tinybots-node"]);
  for (const name of ["tinybots-node.exe", "tinybots.exe"]) {
    const candidate = path.join(TARGET_DIR, "release", name);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  fail("cargo build did not produce tinybots-node.exe or tinybots.exe");
}

async function stage(pin, nodeBinary) {
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  fs.copyFileSync(nodeBinary, path.join(STAGE_DIR, "tinybots.exe"));
  const { releaseDir } = await stageDriverRelease(pin, CACHE_DIR);
  const driverFiles = await copyDriverFiles(pin, releaseDir, STAGE_DIR);
  copyLicences(releaseDir, STAGE_DIR, "windows");
  log(
    `Staged tinybots.exe with cua-driver ${pin.version} (${driverFiles.join(", ")}), ` +
      "each checked against the pin",
  );
}

function renderInstallerScript(version, outFile) {
  if (!fs.existsSync(NSI_TEMPLATE)) {
    fail(`missing NSIS template: ${path.relative(ROOT, NSI_TEMPLATE)}`);
  }
  if (!fs.existsSync(ICON)) {
    fail(`missing installer icon: ${path.relative(ROOT, ICON)}`);
  }
  const template = fs.readFileSync(NSI_TEMPLATE, "utf8");
  const script = template
    .replaceAll("@@VERSION@@", version)
    .replaceAll("@@STAGE@@", STAGE_DIR.replaceAll("\\", "/"))
    .replaceAll("@@OUTFILE@@", outFile.replaceAll("\\", "/"))
    .replaceAll("@@ICON@@", ICON.replaceAll("\\", "/"));
  const scriptPath = path.join(CACHE_DIR, "tinybots-installer.nsi");
  fs.writeFileSync(scriptPath, script);
  return scriptPath;
}

function checkStage(pin) {
  for (const name of ["tinybots.exe", "cua-driver.exe", "cua_driver_sdk.dll", ...Object.keys(pin.files)]) {
    const file = path.join(STAGE_DIR, name);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      fail(`packaging self-check: staged ${name} is missing or empty`);
    }
  }
  for (const name of [
    "THIRD_PARTY_NOTICES.md",
    "cua-driver-LICENSE",
    "cua-driver-THIRD_PARTY_NOTICES.md",
    "FONT-LICENSE.txt",
  ]) {
    const file = path.join(STAGE_DIR, name);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
      fail(`packaging self-check: licence file ${name} is missing or empty`);
    }
  }
}

function findMakensis() {
  const explicit = (process.env.MAKENSIS ?? "").trim();
  const candidates = [
    explicit,
    "makensis",
    "C:/Program Files (x86)/NSIS/makensis.exe",
    "C:/Program Files/NSIS/makensis.exe",
    "C:/ProgramData/chocolatey/bin/makensis.exe",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate === "makensis" || fs.existsSync(candidate)) {
      const probe = spawnSync(candidate, ["/VERSION"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      if (!probe.error && probe.status === 0) {
        return candidate;
      }
    }
  }
  return null;
}

function main() {
  if (process.platform !== "win32") {
    fail("the Windows installer can only be built on Windows");
  }
  if (process.arch !== "x64") {
    fail(`the Windows preview is x86_64 only; this machine is ${process.arch}`);
  }
  const version = packageVersion();
  const pin = readPin("windows", ARCH);
  const nodeBinary = buildNodeBinary();
  return stage(pin, nodeBinary).then(() => {
    checkStage(pin);
    fs.mkdirSync(BUNDLE_DIR, { recursive: true });
    const outFile = path.join(BUNDLE_DIR, `tinybots_${version}_${ARCH}-setup.exe`);
    fs.rmSync(outFile, { force: true });
    const scriptPath = renderInstallerScript(version, outFile);
    const makensis = findMakensis();
    if (!makensis) {
      fail(
        "NSIS was not found. Install it with `choco install nsis` and run again, or set MAKENSIS to its path.",
      );
    }
    log("Building the unsigned per-user NSIS installer");
    run(makensis, [scriptPath]);
    if (!fs.existsSync(outFile) || fs.statSync(outFile).size === 0) {
      fail(`NSIS did not produce ${path.relative(ROOT, outFile)}`);
    }
    if (updaterSigningConfigured()) {
      signUpdaterArtifact(outFile, version, { root: ROOT, log });
    } else {
      log("Updater signing key is not set; skipping the updater signature.");
    }
    log(`Installer ready: ${path.relative(ROOT, outFile)} (unsigned, per-user)`);
  });
}

main().catch((error) => {
  console.error(`\nError: ${error.message}`);
  process.exit(1);
});
