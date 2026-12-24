#!/usr/bin/env node
// Build a Linux AppImage from the package tree that scripts/package-linux.mjs
// has already built and verified.
//
// package-linux.mjs owns the real packaging work: it builds the release node,
// downloads the pinned cua-driver, checks every file against the pin, stages
// the systemd user unit and desktop entry, and builds the .deb. This script
// only repacks that verified tree into an AppDir and calls appimagetool, so no
// binary, driver or licence file is produced by a second path. The AppImage
// carries the same cua-driver that sits next to the node binary, which is
// where the node looks for it.
//
// Run it after `pnpm run package:linux`:
//   node scripts/package-linux-appimage.mjs
//
// appimagetool is downloaded from its official GitHub release and checked
// against the SHA-256 committed below. Set APPIMAGE_TOOL to use a local copy
// instead (it is still hash-checked).

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { sha256File } from "./cua-driver-release.mjs";
import { readReleaseIdentity } from "./sync-version.mjs";
import {
  signUpdaterArtifact,
  updaterSigningConfigured,
} from "./updater-signing.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");

const ARCH = "x86_64";
const APPIMAGETOOL_VERSION = "1.9.1";
const APPIMAGETOOL_SHA256 =
  "ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0";
const APPIMAGETOOL_URL =
  `https://github.com/AppImage/appimagetool/releases/download/${APPIMAGETOOL_VERSION}/` +
  `appimagetool-${ARCH}.AppImage`;

const TARGET_DIR = process.env.CARGO_TARGET_DIR
  ? path.resolve(ROOT, process.env.CARGO_TARGET_DIR)
  : path.join(ROOT, "target");
const STAGE_DIR = path.join(TARGET_DIR, "linux-packaging", "pkg");
const CACHE_DIR = path.join(TARGET_DIR, "linux-packaging", "appimage");
const APP_DIR = path.join(CACHE_DIR, "AppDir");
const TOOL_PATH = path.join(CACHE_DIR, `appimagetool-${ARCH}.AppImage`);
const OUT_DIR = path.join(TARGET_DIR, "release", "bundle", "appimage");

function log(message) {
  console.log(`==> ${message}`);
}

function fail(message) {
  throw new Error(message);
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isDirectory(file) {
  try {
    return fs.statSync(file).isDirectory();
  } catch {
    return false;
  }
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(file));
    else out.push(file);
  }
  return out;
}

// Find the one installed program in the package tree. The .deb puts a symlink
// in usr/bin; the node binary and the driver live together under usr/lib.
export function readPackageLayout(stageDir) {
  if (!isDirectory(stageDir)) {
    fail(
      `the Linux package tree is missing at ${path.relative(ROOT, stageDir)}; ` +
        "run `pnpm run package:linux` first",
    );
  }
  const binDir = path.join(stageDir, "usr", "bin");
  if (!isDirectory(binDir)) fail("the package tree has no usr/bin");
  const links = fs
    .readdirSync(binDir, { withFileTypes: true })
    .filter((entry) => entry.isSymbolicLink())
    .map((entry) => path.join(binDir, entry.name));
  if (links.length !== 1) {
    fail(`expected one symlink in usr/bin, found ${links.length}`);
  }

  const linkPath = links[0];
  const linkTarget = fs.readlinkSync(linkPath);
  // The .deb symlink is absolute (/usr/lib/<name>/<node>). Resolve it inside
  // the staged root, not against the host, so reading a package tree works on
  // any build machine.
  const binaryPath = path.isAbsolute(linkTarget)
    ? path.join(stageDir, linkTarget)
    : path.resolve(path.dirname(linkPath), linkTarget);
  const binaryName = path.basename(binaryPath);
  const installRel = path.dirname(path.relative(stageDir, binaryPath));
  if (installRel.startsWith("..")) {
    fail(`the usr/bin symlink points outside the package tree: ${installRel}`);
  }
  if (!isFile(binaryPath)) {
    fail(`the package tree has no ${path.relative(stageDir, binaryPath)}`);
  }

  const driverName = process.platform === "win32" ? "cua-driver.exe" : "cua-driver";
  const driverPath = path.join(path.dirname(binaryPath), driverName);
  if (!isFile(driverPath)) {
    fail(
      `the package tree has no ${path.relative(stageDir, driverPath)}; ` +
        "package-linux.mjs must stage the pinned driver beside the node binary",
    );
  }

  const desktopDir = path.join(stageDir, "usr", "share", "applications");
  if (!isDirectory(desktopDir)) fail("the package tree has no usr/share/applications");
  const desktops = fs
    .readdirSync(desktopDir)
    .filter((name) => name.endsWith(".desktop"))
    .map((name) => path.join(desktopDir, name));
  if (desktops.length !== 1) {
    fail(`expected one desktop entry, found ${desktops.length}`);
  }
  const desktopPath = desktops[0];
  const desktopText = fs.readFileSync(desktopPath, "utf8");
  const iconMatch = /^Icon=(.+)$/m.exec(desktopText);
  if (!iconMatch) fail("the desktop entry has no Icon=");
  const nameMatch = /^Name=(.+)$/m.exec(desktopText);
  const appName = nameMatch ? nameMatch[1].trim() : path.basename(desktopPath, ".desktop");
  const iconName = iconMatch[1].trim();

  const iconDir = path.join(stageDir, "usr", "share", "icons");
  const icons = isDirectory(iconDir)
    ? walk(iconDir).filter(
        (file) =>
          path.basename(file) === `${iconName}.png` || path.basename(file) === `${iconName}.svg`,
      )
    : [];
  if (icons.length === 0) {
    fail(`the package tree has no icon named ${iconName}.png`);
  }
  // Prefer the largest bitmap so the AppImage icon is not a 32px thumbnail.
  const iconPath = icons.sort((left, right) => fs.statSync(right).size - fs.statSync(left).size)[0];
  const iconExt = path.extname(iconPath);

  return {
    stageDir,
    binLink: links[0],
    binaryPath,
    binaryName,
    installRel,
    driverPath,
    desktopPath,
    desktopText,
    desktopName: path.basename(desktopPath),
    appName,
    iconName,
    iconPath,
    iconExt,
  };
}

export function renderAppRun(layout) {
  // AppRun runs from the AppDir root. readlink resolves the runtime's own
  // symlink so the relative binary path works when mounted read-only.
  return [
    "#!/bin/sh",
    "set -e",
    'HERE="$(dirname "$(readlink -f "$0")")"',
    `exec "$HERE/${layout.installRel}/${layout.binaryName}" "$@"`,
    "",
  ].join("\n");
}

export function rewriteDesktopEntry(desktopText, layout, version) {
  const lines = desktopText.split("\n");
  const out = [];
  let sawExec = false;
  let sawIcon = false;
  let sawVersion = false;
  for (const line of lines) {
    if (line.startsWith("Exec=")) {
      // The .deb entry uses an absolute /usr path. AppImage desktop entries
      // must stay relative so desktop integration works after mounting.
      out.push(`Exec=${layout.binaryName}`);
      sawExec = true;
    } else if (line.startsWith("Icon=")) {
      out.push(`Icon=${layout.iconName}`);
      sawIcon = true;
    } else if (line.startsWith("X-AppImage-Version=")) {
      out.push(`X-AppImage-Version=${version}`);
      sawVersion = true;
    } else {
      out.push(line);
    }
  }
  if (!sawExec) out.push(`Exec=${layout.binaryName}`);
  if (!sawIcon) out.push(`Icon=${layout.iconName}`);
  if (!sawVersion) out.push(`X-AppImage-Version=${version}`);
  return `${out.join("\n").replace(/\n+$/, "")}\n`;
}

function buildAppDir(layout, version) {
  fs.rmSync(APP_DIR, { recursive: true, force: true });
  fs.mkdirSync(APP_DIR, { recursive: true });

  // Copy only usr/: it already contains the verified node, driver, licences,
  // desktop entry and icons. DEBIAN/ metadata is not part of an AppImage.
  fs.cpSync(path.join(layout.stageDir, "usr"), path.join(APP_DIR, "usr"), {
    recursive: true,
    dereference: false,
  });

  const binLink = path.join(APP_DIR, "usr", "bin", path.basename(layout.binLink));
  fs.rmSync(binLink, { force: true });
  fs.symlinkSync(
    path.relative(path.dirname(binLink), path.join(APP_DIR, layout.installRel, layout.binaryName)),
    binLink,
  );

  const appRun = path.join(APP_DIR, "AppRun");
  fs.writeFileSync(appRun, renderAppRun(layout));
  fs.chmodSync(appRun, 0o755);

  const desktopOut = path.join(APP_DIR, layout.desktopName);
  fs.writeFileSync(desktopOut, rewriteDesktopEntry(layout.desktopText, layout, version));

  const iconOut = path.join(APP_DIR, `${layout.iconName}${layout.iconExt}`);
  fs.copyFileSync(layout.iconPath, iconOut);
  fs.chmodSync(iconOut, 0o644);
  fs.copyFileSync(iconOut, path.join(APP_DIR, ".DirIcon"));
}

async function ensureAppImageTool() {
  const explicit = (process.env.APPIMAGE_TOOL ?? "").trim();
  const tool = explicit ? path.resolve(explicit) : TOOL_PATH;
  if (isFile(tool)) {
    const actual = await sha256File(tool);
    if (actual !== APPIMAGETOOL_SHA256) {
      fail(
        `SHA-256 mismatch for ${path.relative(ROOT, tool)}: expected ` +
          `${APPIMAGETOOL_SHA256}, got ${actual}. Delete it and run again, ` +
          "or point APPIMAGE_TOOL at the official release.",
      );
    }
    fs.chmodSync(tool, 0o755);
    return tool;
  }
  if (explicit) {
    fail(`APPIMAGE_TOOL does not point to a file: ${explicit}`);
  }

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const partial = `${TOOL_PATH}.download`;
  fs.rmSync(partial, { force: true });
  log(`Downloading appimagetool ${APPIMAGETOOL_VERSION}`);
  let response;
  try {
    response = await fetch(APPIMAGETOOL_URL, { redirect: "follow" });
  } catch (error) {
    fail(`could not download appimagetool: ${error.message}`);
  }
  if (!response.ok || !response.body) {
    fail(`could not download appimagetool: HTTP ${response.status} ${response.statusText}`);
  }
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      fs.createWriteStream(partial, { mode: 0o644 }),
    );
  } catch (error) {
    fs.rmSync(partial, { force: true });
    fail(`download of appimagetool was interrupted: ${error.message}`);
  }
  const actual = await sha256File(partial);
  if (actual !== APPIMAGETOOL_SHA256) {
    fs.rmSync(partial, { force: true });
    fail(
      `SHA-256 mismatch for appimagetool ${APPIMAGETOOL_VERSION}: expected ` +
        `${APPIMAGETOOL_SHA256}, got ${actual}. Refusing to use this download.`,
    );
  }
  fs.renameSync(partial, TOOL_PATH);
  fs.chmodSync(TOOL_PATH, 0o755);
  log(`Verified SHA-256 of appimagetool ${APPIMAGETOOL_VERSION}`);
  return TOOL_PATH;
}

function runTool(tool, appDir, outFile) {
  const result = spawnSync(tool, ["--no-appstream", appDir, outFile], {
    cwd: ROOT,
    stdio: "inherit",
    env: {
      ...process.env,
      // appimagetool is itself an AppImage. Extract and run instead of
      // requiring FUSE on CI and on minimal build hosts.
      APPIMAGE_EXTRACT_AND_RUN: "1",
      ARCH,
    },
  });
  if (result.error) {
    fail(`could not run appimagetool: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`appimagetool failed with exit code ${result.status}`);
  }
}

async function main() {
  if (process.platform !== "linux") {
    fail("the Linux AppImage can only be built on Linux");
  }
  if (process.arch !== "x64") {
    fail(`the Linux AppImage is x86_64 only; this machine is ${process.arch}`);
  }

  const { version } = readReleaseIdentity(ROOT);
  const layout = readPackageLayout(STAGE_DIR);
  log(
    `Repacking the verified ${path.relative(ROOT, STAGE_DIR)} tree ` +
      `(${layout.installRel}/${layout.binaryName}) as an AppImage`,
  );
  buildAppDir(layout, version);

  const tool = await ensureAppImageTool();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(
    OUT_DIR,
    `${layout.appName.replace(/\s+/g, "-")}_${version}_${ARCH}.AppImage`,
  );
  fs.rmSync(outFile, { force: true });
  log(`Building ${path.relative(ROOT, outFile)}`);
  runTool(tool, APP_DIR, outFile);

  if (!isFile(outFile) || fs.statSync(outFile).size === 0) {
    fail(`appimagetool did not produce ${path.relative(ROOT, outFile)}`);
  }
  const digest = await sha256File(outFile);
  if (updaterSigningConfigured()) {
    signUpdaterArtifact(outFile, version, { root: ROOT, log });
  } else {
    log("Updater signing key is not set; skipping the updater signature.");
  }
  log(`AppImage ready: ${path.relative(ROOT, outFile)} (unsigned)`);
  log(`SHA-256: ${digest}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    console.error(`\nError: ${error.message}`);
    process.exit(1);
  });
}
