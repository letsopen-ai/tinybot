#!/usr/bin/env node
// Build the Linux preview package (.deb) for the tinybots desktop node.
//
// The package bundles the pinned cua-driver for linux x86_64, checks the
// release archive and each staged file against
// crates/tinybots-node/cua-driver.pin.linux.json, installs a systemd user unit
// and a desktop entry, and writes a SHA-256 checksum beside the .deb. It is
// labelled a preview because screen control is only offered on X11 for now.
// Nothing is uploaded.
//
// Usage:
//   node scripts/package-linux.mjs

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import {
  CRATE_DIR,
  ROOT,
  copyDriverFiles,
  copyLicences,
  packageVersion,
  readPin,
  sha256File,
  stageDriverRelease,
} from "./cua-driver-release.mjs";

const TARGET_DIR = process.env.CARGO_TARGET_DIR
  ? path.resolve(ROOT, process.env.CARGO_TARGET_DIR)
  : path.join(ROOT, "target");
const CACHE_DIR = path.join(TARGET_DIR, "linux-packaging");
const STAGE_DIR = path.join(CACHE_DIR, "pkg");
const BUNDLE_DIR = path.join(TARGET_DIR, "release", "bundle", "deb");
const ARCH = "x86_64";
const DEB_ARCH = "amd64";
const INSTALL_DIR = "usr/lib/tinybots";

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
    fail(`could not run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(
      `${command} ${args.join(" ")} failed with exit code ${result.status}: ` +
        `${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  return result;
}

function buildNodeBinary() {
  log("Building tinybots for Linux (release)");
  run("cargo", ["build", "--release", "-p", "tinybots-node"]);
  const binary = path.join(TARGET_DIR, "release", "tinybots-node");
  if (!fs.existsSync(binary) || !fs.statSync(binary).isFile()) {
    fail("cargo build did not produce target/release/tinybots-node");
  }
  return binary;
}

function copyIntoTree(source, relativeTarget, mode = 0o755) {
  const target = path.join(STAGE_DIR, relativeTarget);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(source, target);
  fs.chmodSync(target, mode);
  return target;
}

function writeText(relativeTarget, text, mode = 0o644) {
  const target = path.join(STAGE_DIR, relativeTarget);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
  fs.chmodSync(target, mode);
  return target;
}

async function stage(pin, nodeBinary, version) {
  fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGE_DIR, { recursive: true });

  copyIntoTree(nodeBinary, `${INSTALL_DIR}/tinybots-node`);
  const { releaseDir } = await stageDriverRelease(pin, CACHE_DIR);
  const driverDir = path.join(STAGE_DIR, INSTALL_DIR);
  await copyDriverFiles(pin, releaseDir, driverDir);

  const docsDir = path.join(STAGE_DIR, "usr/share/doc/tinybots");
  copyLicences(releaseDir, docsDir, "linux");
  writeText(
    "usr/share/doc/tinybots/copyright",
    "tinybots desktop node\n\n" +
      "Copyright (c) 2026 tinybots\n" +
      "License: MIT (see THIRD_PARTY_NOTICES.md and the cua-driver licence files)\n",
  );

  const service = path.join(CRATE_DIR, "packaging", "linux", "tinybots.service");
  const desktop = path.join(CRATE_DIR, "packaging", "linux", "tinybots.desktop");
  for (const file of [service, desktop]) {
    if (!fs.existsSync(file)) {
      fail(`missing packaging file: ${path.relative(ROOT, file)}`);
    }
  }
  copyIntoTree(service, "usr/lib/systemd/user/tinybots.service", 0o644);
  copyIntoTree(desktop, "usr/share/applications/tinybots.desktop", 0o644);

  for (const [source, target] of [
    [path.join(CRATE_DIR, "icons", "32x32.png"), "usr/share/icons/hicolor/32x32/apps/tinybots.png"],
    [
      path.join(CRATE_DIR, "icons", "128x128.png"),
      "usr/share/icons/hicolor/128x128/apps/tinybots.png",
    ],
    [
      path.join(CRATE_DIR, "icons", "128x128@2x.png"),
      "usr/share/icons/hicolor/256x256/apps/tinybots.png",
    ],
  ]) {
    if (!fs.existsSync(source)) {
      fail(`missing icon: ${path.relative(ROOT, source)}`);
    }
    copyIntoTree(source, target, 0o644);
  }

  // /usr/bin/tinybots is a real symlink in the package tree.
  const binLink = path.join(STAGE_DIR, "usr/bin/tinybots");
  fs.mkdirSync(path.dirname(binLink), { recursive: true });
  fs.symlinkSync("/usr/lib/tinybots/tinybots-node", binLink);

  const sizeKb = directorySizeKb(STAGE_DIR);
  writeText(
    "DEBIAN/control",
    [
      "Package: tinybots",
      `Version: ${version}`,
      "Section: utils",
      "Priority: optional",
      `Architecture: ${DEB_ARCH}`,
      // A preview install is replaced by the rebranded package instead of being
      // left behind under the old package name. User data is not touched.
      "Provides: tinybot",
      "Conflicts: tinybot",
      "Replaces: tinybot",
      "Maintainer: tinybots project",
      `Installed-Size: ${sizeKb}`,
      "Depends: libgtk-3-0, libwebkit2gtk-4.1-0, libayatana-appindicator3-1, libxkbcommon0, libx11-6, libxi6, libxtst6",
      "Description: tinybots desktop node (Linux preview)",
      " Your bots. Your machines. This preview offers Files and Commands on any",
      " session and screen control on X11 desktops only; Wayland is reported as",
      " unavailable instead of pretending otherwise. The bundled cua-driver is",
      " pinned and checked by SHA-256.",
      "",
    ].join("\n"),
  );

  // The package ships a systemd user unit. Shipping it disabled is deliberate:
  // the owner turns start-at-login on in the tinybots window.
  log(
    `Staged tinybots ${version} with cua-driver ${pin.version}, systemd user unit and desktop entry`,
  );
}

function directorySizeKb(dir) {
  let total = 0;
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(file);
      } else if (entry.isFile()) {
        total += fs.statSync(file).size;
      }
    }
  };
  walk(dir);
  return Math.ceil(total / 1024);
}

function checkPackage(debPath, pin) {
  const listing = run("dpkg-deb", ["--contents", debPath]).stdout;
  for (const required of [
    "./usr/lib/tinybots/tinybots-node",
    "./usr/lib/tinybots/cua-driver",
    "./usr/lib/tinybots/libcua_driver_sdk.so",
    "./usr/lib/systemd/user/tinybots.service",
    "./usr/share/applications/tinybots.desktop",
    "./usr/bin/tinybots",
    "./usr/share/doc/tinybots/THIRD_PARTY_NOTICES.md",
    "./usr/share/doc/tinybots/cua-driver-LICENSE",
    "./usr/share/doc/tinybots/cua-driver-THIRD_PARTY_NOTICES.md",
    "./usr/share/doc/tinybots/FONT-LICENSE.txt",
  ]) {
    if (!listing.includes(required)) {
      fail(`packaging self-check: ${required} is missing from the package`);
    }
  }
  for (const name of Object.keys(pin.files)) {
    if (!listing.includes(`./usr/lib/tinybots/${name}`)) {
      fail(`packaging self-check: bundled ${name} is missing from the package`);
    }
  }
}

async function main() {
  if (process.platform !== "linux") {
    fail("the Linux package can only be built on Linux");
  }
  if (process.arch !== "x64") {
    fail(`the Linux preview is x86_64 only; this machine is ${process.arch}`);
  }
  const version = packageVersion();
  const pin = readPin("linux", ARCH);
  const nodeBinary = buildNodeBinary();
  await stage(pin, nodeBinary, version);
  checkPackageContents();
  fs.mkdirSync(BUNDLE_DIR, { recursive: true });
  const debPath = path.join(BUNDLE_DIR, `tinybots_${version}_${DEB_ARCH}.deb`);
  fs.rmSync(debPath, { force: true });
  log("Building the .deb with dpkg-deb");
  run("dpkg-deb", ["--build", "--root-owner-group", STAGE_DIR, debPath]);
  checkPackage(debPath, pin);
  const digest = await sha256File(debPath);
  const checksumPath = `${debPath}.sha256`;
  fs.writeFileSync(checksumPath, `${digest}  ${path.basename(debPath)}\n`);
  log(`Package ready: ${path.relative(ROOT, debPath)} (preview, unsigned)`);
  log(`SHA-256: ${digest}`);
  log(`Checksum file: ${path.relative(ROOT, checksumPath)}`);
}

function checkPackageContents() {
  for (const relative of [
    `${INSTALL_DIR}/tinybots-node`,
    `${INSTALL_DIR}/cua-driver`,
    "usr/lib/systemd/user/tinybots.service",
    "usr/share/applications/tinybots.desktop",
  ]) {
    if (!fs.existsSync(path.join(STAGE_DIR, relative))) {
      fail(`packaging self-check: staged ${relative} is missing`);
    }
  }
  const binLink = path.join(STAGE_DIR, "usr/bin/tinybots");
  if (!fs.lstatSync(binLink, { throwIfNoEntry: false })?.isSymbolicLink()) {
    fail("packaging self-check: staged usr/bin/tinybots is missing or is not a symlink");
  }
}

main().catch((error) => {
  console.error(`\nError: ${error.message}`);
  process.exit(1);
});
