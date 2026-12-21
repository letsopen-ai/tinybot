#!/usr/bin/env node
// Read, download and verify the per-platform cua-driver release pins used by the
// Windows installer and the Linux preview package. The macOS package keeps its
// own long-standing script and pin file unchanged.
//
// Every download is checked against the SHA-256 committed in the pin file, and
// every file that is staged into a package is checked again, so a replaced
// archive or a changed file stops the build.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(SCRIPT_DIR, "..");
export const CRATE_DIR = path.join(ROOT, "crates", "tinybots-node");

const SHA256_RE = /^[0-9a-f]{64}$/;

export function pinPath(platform) {
  return path.join(CRATE_DIR, `cua-driver.pin.${platform}.json`);
}

export function validatePin(pin, platform, arch) {
  if (!pin || typeof pin !== "object") {
    throw new Error("cua-driver pin is not a JSON object");
  }
  for (const key of ["tag", "version", "commit", "platform", "arch", "archive", "sha256"]) {
    if (typeof pin[key] !== "string" || pin[key].trim() === "") {
      throw new Error(`cua-driver pin is missing "${key}"`);
    }
  }
  if (pin.platform !== platform || pin.arch !== arch) {
    throw new Error(
      `cua-driver pin targets ${pin.platform} ${pin.arch}, expected ${platform} ${arch}`,
    );
  }
  if (pin.tag !== `cua-driver-rs-v${pin.version}`) {
    throw new Error(`cua-driver pin tag ${pin.tag} does not match version ${pin.version}`);
  }
  const suffix = platform === "windows" ? "zip" : "tar.gz";
  const expectedArchive = `cua-driver-rs-${pin.version}-${platform}-${arch}.${suffix}`;
  if (pin.archive !== expectedArchive) {
    throw new Error(`cua-driver pin archive ${pin.archive} does not match ${expectedArchive}`);
  }
  if (!SHA256_RE.test(pin.sha256)) {
    throw new Error("cua-driver pin sha256 must be 64 lowercase hex characters");
  }
  if (!pin.files || typeof pin.files !== "object" || Object.keys(pin.files).length === 0) {
    throw new Error("cua-driver pin has no per-file SHA-256 values");
  }
  for (const [name, digest] of Object.entries(pin.files)) {
    if (name.includes("/") || name.includes("\\") || name === "." || name === "..") {
      throw new Error(`cua-driver pin file name ${name} is not a plain file name`);
    }
    if (!SHA256_RE.test(digest)) {
      throw new Error(`cua-driver pin file ${name} has an invalid SHA-256`);
    }
  }
  return pin;
}

export function readPin(platform, arch) {
  const file = pinPath(platform);
  if (!fs.existsSync(file)) {
    throw new Error(`cua-driver pin is missing: ${path.relative(ROOT, file)}`);
  }
  let pin;
  try {
    pin = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`could not read ${path.relative(ROOT, file)}: ${error.message}`);
  }
  return validatePin(pin, platform, arch);
}

export async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

export async function ensureArchive(pin, cacheDir) {
  const url = `https://github.com/trycua/cua/releases/download/${pin.tag}/${pin.archive}`;
  const dest = path.join(cacheDir, pin.archive);
  fs.mkdirSync(cacheDir, { recursive: true });
  if (fs.existsSync(dest)) {
    const actual = await sha256File(dest);
    if (actual !== pin.sha256) {
      throw new Error(
        `SHA-256 mismatch for cached ${pin.archive}: expected ${pin.sha256}, got ${actual}. ` +
          "Delete the cached file and run again, or check the pin.",
      );
    }
    return dest;
  }
  const partial = `${dest}.download`;
  fs.rmSync(partial, { force: true });
  let response;
  try {
    response = await fetch(url, { redirect: "follow" });
  } catch (error) {
    throw new Error(`could not download ${url}: ${error.message}`);
  }
  if (!response.ok || !response.body) {
    throw new Error(`could not download ${url}: HTTP ${response.status} ${response.statusText}`);
  }
  try {
    await pipeline(
      Readable.fromWeb(response.body),
      fs.createWriteStream(partial, { mode: 0o644 }),
    );
  } catch (error) {
    fs.rmSync(partial, { force: true });
    throw new Error(`download interrupted for ${url}: ${error.message}`);
  }
  const actual = await sha256File(partial);
  if (actual !== pin.sha256) {
    fs.rmSync(partial, { force: true });
    throw new Error(
      `SHA-256 mismatch for ${pin.archive}: expected ${pin.sha256}, got ${actual}. Refusing to continue.`,
    );
  }
  fs.renameSync(partial, dest);
  return dest;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  if (result.error) {
    throw new Error(`could not run ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}: ` +
        `${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  return result;
}

/// Extracts the pinned release directory and verifies every file the package
/// stages. Returns the extracted release folder.
export async function stageDriverRelease(pin, cacheDir, wanted = Object.keys(pin.files)) {
  const archive = await ensureArchive(pin, cacheDir);
  const extractDir = path.join(cacheDir, "extracted");
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  const rootName = pin.archive.replace(/\.(tar\.gz|zip)$/, "");
  if (pin.archive.endsWith(".zip")) {
    // GitHub's Windows runners and macOS both ship bsdtar, which reads zip.
    run("tar", ["-xf", archive, "-C", extractDir]);
  } else {
    run("tar", ["-xzf", archive, "-C", extractDir]);
  }
  const releaseDir = path.join(extractDir, rootName);
  if (!fs.existsSync(releaseDir) || !fs.statSync(releaseDir).isDirectory()) {
    throw new Error(`pinned cua-driver archive has no ${rootName} folder`);
  }
  for (const name of wanted) {
    const file = path.join(releaseDir, name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new Error(`pinned cua-driver archive is missing ${rootName}/${name}`);
    }
    const actual = await sha256File(file);
    if (actual !== pin.files[name]) {
      throw new Error(
        `SHA-256 mismatch for ${rootName}/${name}: expected ${pin.files[name]}, got ${actual}`,
      );
    }
  }
  for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    const file = path.join(releaseDir, name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      throw new Error(`pinned cua-driver archive is missing ${rootName}/${name}`);
    }
  }
  return { releaseDir, archive };
}

/// Copies the bundled driver files and licences into `destDir` and checks the
/// staged copies again, so a packaging step cannot silently drop or replace one.
export async function copyDriverFiles(pin, releaseDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const copied = [];
  for (const [name, digest] of Object.entries(pin.files)) {
    const source = path.join(releaseDir, name);
    const target = path.join(destDir, name);
    fs.copyFileSync(source, target);
    if (!name.endsWith(".dll") && !name.endsWith(".so")) {
      fs.chmodSync(target, 0o755);
    }
    const actual = await sha256File(target);
    if (actual !== digest) {
      throw new Error(`staged ${name} has SHA-256 ${actual}, expected ${digest}`);
    }
    copied.push(name);
  }
  return copied;
}

export function noticesFileFor(platform, crateDir = CRATE_DIR) {
  if (platform === "windows" || platform === "linux") {
    return path.join(crateDir, "packaging", platform, "THIRD_PARTY_NOTICES.md");
  }
  if (platform === "macos") return path.join(crateDir, "THIRD_PARTY_NOTICES.md");
  throw new Error(`unknown platform for notices: ${platform}`);
}

export function copyLicences(releaseDir, destDir, platform, crateDir = CRATE_DIR) {
  fs.mkdirSync(destDir, { recursive: true });
  for (const [source, target] of [
    [path.join(releaseDir, "LICENSE"), "cua-driver-LICENSE"],
    [path.join(releaseDir, "THIRD_PARTY_NOTICES.md"), "cua-driver-THIRD_PARTY_NOTICES.md"],
    [noticesFileFor(platform, crateDir), "THIRD_PARTY_NOTICES.md"],
    [path.join(crateDir, "ui", "FONT-LICENSE.txt"), "FONT-LICENSE.txt"],
  ]) {
    if (fs.existsSync(source)) {
      fs.copyFileSync(source, path.join(destDir, target));
    }
  }
}

export function packageVersion(crateDir = CRATE_DIR) {
  const config = JSON.parse(fs.readFileSync(path.join(crateDir, "tauri.conf.json"), "utf8"));
  if (typeof config.version !== "string" || config.version.trim() === "") {
    throw new Error("tauri.conf.json has no version");
  }
  return config.version;
}
