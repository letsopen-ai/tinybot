#!/usr/bin/env node
// Keep every copy of the product version in sync with crates/*/tauri.conf.json.
//
// tauri.conf.json is the single source of truth because the Tauri bundler and
// every packaging script already read it: package-macos.mjs reads
// tauri.conf.json directly and package-windows.mjs / package-linux.mjs read it
// through packageVersion() in cua-driver-release.mjs. package.json is private
// to this repository and Cargo inherits the version from the workspace, so
// both are written from the Tauri value instead of the other way around.
//
// Usage:
//   node scripts/sync-version.mjs                  # write every copy
//   node scripts/sync-version.mjs --check          # fail if anything differs
//   node scripts/sync-version.mjs --check-tag v0.1.0
//   node scripts/sync-version.mjs --print          # print the version
//   node scripts/sync-version.mjs --print-product  # print productName
//   node scripts/sync-version.mjs --print-title    # print "<product> <version>"
//
// The file names and package names are discovered from the repository, so a
// crate or product rename does not require editing this script.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function relative(root, file) {
  return path.relative(root, file) || ".";
}

function readText(file, label) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(`could not read ${label ?? file}: ${error.message}`);
  }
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

function writeText(file, text) {
  fs.writeFileSync(file, text);
}

// The Tauri config is the only source of the version. Find it instead of
// hardcoding the crate directory so a crate rename keeps working.
export function findTauriConfig(root = REPO_ROOT) {
  const cratesDir = path.join(root, "crates");
  if (!isDirectory(cratesDir)) {
    throw new Error(`${relative(root, cratesDir)} is missing`);
  }
  const candidates = fs
    .readdirSync(cratesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(cratesDir, entry.name, "tauri.conf.json"))
    .filter(isFile);
  if (candidates.length === 0) {
    throw new Error("no crates/*/tauri.conf.json was found");
  }
  if (candidates.length > 1) {
    throw new Error(
      `expected exactly one crates/*/tauri.conf.json, found ${candidates
        .map((file) => relative(root, file))
        .join(", ")}`,
    );
  }
  return candidates[0];
}

export function readReleaseIdentity(root = REPO_ROOT) {
  const configPath = findTauriConfig(root);
  let config;
  try {
    config = JSON.parse(readText(configPath));
  } catch (error) {
    throw new Error(`could not parse ${relative(root, configPath)}: ${error.message}`);
  }
  if (typeof config.version !== "string" || !SEMVER_RE.test(config.version.trim())) {
    throw new Error(
      `${relative(root, configPath)} has no semver version (found ${JSON.stringify(config.version)})`,
    );
  }
  if (typeof config.productName !== "string" || config.productName.trim() === "") {
    throw new Error(`${relative(root, configPath)} has no productName`);
  }
  return {
    version: config.version.trim(),
    productName: config.productName.trim(),
    identifier: typeof config.identifier === "string" ? config.identifier : null,
    configPath,
  };
}

// Return the character range of a TOML table body, ending at the next header.
function sectionRange(text, header, label) {
  const headerRe = new RegExp(`^\\[${header.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\s*$`, "m");
  const match = headerRe.exec(text);
  if (!match) {
    throw new Error(`${label} has no [${header}] section`);
  }
  const start = match.index + match[0].length;
  const nextHeader = /^\s*\[/m.exec(text.slice(start));
  const end = nextHeader ? start + nextHeader.index : text.length;
  return { start, end, body: text.slice(start, end) };
}

function parseWorkspaceMembers(root, cargoToml, label) {
  const workspace = sectionRange(cargoToml, "workspace", label);
  const membersMatch = /^\s*members\s*=\s*\[([\s\S]*?)\]/m.exec(workspace.body);
  if (!membersMatch) {
    throw new Error(`${label} has no workspace members array`);
  }
  const members = [...membersMatch[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  if (members.length === 0) {
    throw new Error(`${label} has an empty workspace members array`);
  }
  return members;
}

function readMember(root, memberPath) {
  const manifestPath = path.join(root, memberPath, "Cargo.toml");
  const label = relative(root, manifestPath);
  const text = readText(manifestPath, label);
  const pkg = sectionRange(text, "package", label);
  const nameMatch = /^\s*name\s*=\s*"([^"]+)"/m.exec(pkg.body);
  if (!nameMatch) {
    throw new Error(`${label} has no package name`);
  }
  const explicitVersion = /^\s*version\s*=\s*"([^"]*)"/m.exec(pkg.body);
  const inherited = /^\s*version\.workspace\s*=\s*true\s*$/m.test(pkg.body);
  if (!explicitVersion && !inherited) {
    throw new Error(`${label} has neither a version nor version.workspace = true`);
  }
  return {
    name: nameMatch[1],
    manifestPath,
    text,
    label,
    explicitVersion: explicitVersion ? explicitVersion[1] : null,
  };
}

// Discover the workspaces members and the files that carry the version.
export function readVersionModel(root = REPO_ROOT) {
  const identity = readReleaseIdentity(root);
  const cargoTomlPath = path.join(root, "Cargo.toml");
  const cargoLabel = relative(root, cargoTomlPath);
  const cargoToml = readText(cargoTomlPath, cargoLabel);
  const members = parseWorkspaceMembers(root, cargoToml, cargoLabel);
  const memberInfo = members.map((member) => readMember(root, member));
  return { ...identity, cargoTomlPath, cargoLabel, cargoToml, memberInfo };
}

function setSectionVersion(text, header, version, label) {
  const section = sectionRange(text, header, label);
  const versionRe = /^(\s*version\s*=\s*")([^"]*)(")/m;
  const match = versionRe.exec(section.body);
  if (!match) {
    throw new Error(`${label} has no version in [${header}]`);
  }
  const updatedBody = section.body.replace(versionRe, `$1${version}$3`);
  return text.slice(0, section.start) + updatedBody + text.slice(section.end);
}

function setPackageJsonVersion(text, version, label) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch (error) {
    throw new Error(`could not parse ${label}: ${error.message}`);
  }
  if (pkg.version === version) {
    return text;
  }
  pkg.version = version;
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

function parseCargoLock(text) {
  const chunks = text.split(/(?=^\[\[package\]\]\s*$)/m);
  const packages = [];
  for (const chunk of chunks) {
    if (!chunk.startsWith("[[package]]")) continue;
    const nameMatch = /^name = "([^"]+)"$/m.exec(chunk);
    if (!nameMatch) continue;
    const versionMatch = /^version = "([^"]*)"$/m.exec(chunk);
    const sourceMatch = /^source = "([^"]+)"$/m.exec(chunk);
    packages.push({
      chunk,
      name: nameMatch[1],
      version: versionMatch ? versionMatch[1] : null,
      source: sourceMatch ? sourceMatch[1] : null,
    });
  }
  return { chunks, packages };
}

function setCargoLockVersion(text, memberNames, version, label) {
  const { chunks, packages } = parseCargoLock(text);
  const local = packages.filter(
    (pkg) => !pkg.source && memberNames.has(pkg.name),
  );
  const missing = [...memberNames].filter(
    (name) => !local.some((pkg) => pkg.name === name),
  );
  if (missing.length > 0) {
    throw new Error(
      `${label} has no local package entry for ${missing.join(", ")}; run cargo check to refresh it`,
    );
  }
  let changed = false;
  const updated = chunks.map((chunk) => {
    if (!chunk.startsWith("[[package]]")) return chunk;
    const nameMatch = /^name = "([^"]+)"$/m.exec(chunk);
    if (!nameMatch || !memberNames.has(nameMatch[1])) return chunk;
    if (/^source = /m.test(chunk)) return chunk;
    const versionRe = /^version = "([^"]*)"$/m;
    const match = versionRe.exec(chunk);
    if (!match) {
      throw new Error(`${label} package ${nameMatch[1]} has no version`);
    }
    if (match[1] === version) return chunk;
    changed = true;
    return chunk.replace(versionRe, `version = "${version}"`);
  });
  return { text: updated.join(""), changed };
}

// Build a list of every site and its current value without touching anything.
export function inspectVersions(root = REPO_ROOT) {
  const model = readVersionModel(root);
  const { version } = model;
  const sites = [];

  const packageJsonPath = path.join(root, "package.json");
  const packageJsonLabel = relative(root, packageJsonPath);
  const packageJsonText = readText(packageJsonPath, packageJsonLabel);
  let pkg;
  try {
    pkg = JSON.parse(packageJsonText);
  } catch (error) {
    throw new Error(`could not parse ${packageJsonLabel}: ${error.message}`);
  }
  sites.push({ file: packageJsonLabel, expected: version, actual: pkg.version });

  const workspace = sectionRange(model.cargoToml, "workspace.package", model.cargoLabel);
  const workspaceVersion = /^\s*version\s*=\s*"([^"]*)"/m.exec(workspace.body);
  if (!workspaceVersion) {
    throw new Error(`${model.cargoLabel} has no version in [workspace.package]`);
  }
  sites.push({
    file: model.cargoLabel,
    expected: version,
    actual: workspaceVersion[1],
    detail: "[workspace.package]",
  });

  for (const member of model.memberInfo) {
    if (member.explicitVersion === null) continue;
    sites.push({
      file: member.label,
      expected: version,
      actual: member.explicitVersion,
      detail: "[package]",
    });
  }

  const lockPath = path.join(root, "Cargo.lock");
  const lockLabel = relative(root, lockPath);
  const lockText = readText(lockPath, lockLabel);
  const memberNames = new Set(model.memberInfo.map((member) => member.name));
  const { packages } = parseCargoLock(lockText);
  for (const name of memberNames) {
    const entry = packages.find((pkg) => pkg.name === name && !pkg.source);
    if (!entry) {
      throw new Error(`${lockLabel} has no local package entry for ${name}`);
    }
    if (entry.version === null) {
      throw new Error(`${lockLabel} package ${name} has no version`);
    }
    sites.push({
      file: lockLabel,
      expected: version,
      actual: entry.version,
      detail: `package ${name}`,
    });
  }

  return { ...model, sites };
}

export function formatMismatches(report) {
  const lines = [`Version source: ${relative(report.root ?? REPO_ROOT, report.configPath)} = ${report.version}`];
  for (const site of report.sites) {
    if (site.actual === site.expected) continue;
    const detail = site.detail ? ` (${site.detail})` : "";
    lines.push(
      `  ${site.file}${detail}: ${String(site.actual)} (expected ${site.expected})`,
    );
  }
  lines.push("Run `pnpm run version:sync` to update every copy.");
  return lines.join("\n");
}

export function checkVersions(root = REPO_ROOT) {
  const report = inspectVersions(root);
  const mismatches = report.sites.filter((site) => site.actual !== site.expected);
  return { ...report, root, mismatches };
}

export function syncVersions(root = REPO_ROOT) {
  const report = inspectVersions(root);
  const { version } = report;
  const changed = [];

  const packageJsonPath = path.join(root, "package.json");
  const packageJsonText = readText(packageJsonPath);
  const nextPackageJson = setPackageJsonVersion(
    packageJsonText,
    version,
    relative(root, packageJsonPath),
  );
  if (nextPackageJson !== packageJsonText) {
    writeText(packageJsonPath, nextPackageJson);
    changed.push(relative(root, packageJsonPath));
  }

  const nextCargoToml = setSectionVersion(
    report.cargoToml,
    "workspace.package",
    version,
    report.cargoLabel,
  );
  if (nextCargoToml !== report.cargoToml) {
    writeText(report.cargoTomlPath, nextCargoToml);
    changed.push(report.cargoLabel);
  }

  for (const member of report.memberInfo) {
    if (member.explicitVersion === null || member.explicitVersion === version) continue;
    const next = setSectionVersion(
      member.text,
      "package",
      version,
      member.label,
    );
    writeText(member.manifestPath, next);
    changed.push(member.label);
  }

  const lockPath = path.join(root, "Cargo.lock");
  const lockLabel = relative(root, lockPath);
  const lockText = readText(lockPath, lockLabel);
  const memberNames = new Set(report.memberInfo.map((member) => member.name));
  const nextLock = setCargoLockVersion(lockText, memberNames, version, lockLabel);
  if (nextLock.changed) {
    writeText(lockPath, nextLock.text);
    changed.push(lockLabel);
  }

  return { ...report, root, changed };
}

export function expectedTag(version) {
  return `v${version}`;
}

export function assertTagMatches(tag, version) {
  const clean = String(tag ?? "").trim().replace(/^refs\/tags\//, "");
  if (clean === "") {
    throw new Error("the tag is empty");
  }
  const expected = expectedTag(version);
  if (clean !== expected) {
    throw new Error(
      `tag ${clean} does not match the version in the repository (${version}); ` +
        `expected ${expected}. Bump tauri.conf.json and run pnpm run version:sync before tagging.`,
    );
  }
  return clean;
}

function usage() {
  return [
    "Usage: node scripts/sync-version.mjs [--check | --print | --print-product | --print-title]",
    "       node scripts/sync-version.mjs --check-tag <tag>",
    "",
    "With no mode it writes package.json, Cargo.toml and Cargo.lock from",
    "crates/*/tauri.conf.json. --check only reports mismatches and exits 1.",
  ].join("\n");
}

export function parseArgs(argv) {
  const options = {
    check: false,
    print: "none",
    checkTag: null,
    root: REPO_ROOT,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") options.check = true;
    else if (arg === "--print") options.print = "version";
    else if (arg === "--print-product") options.print = "product";
    else if (arg === "--print-title") options.print = "title";
    else if (arg === "--check-tag") {
      const value = argv[index + 1];
      if (!value) throw new Error("--check-tag needs a tag value");
      options.checkTag = value;
      index += 1;
    } else if (arg === "--root") {
      const value = argv[index + 1];
      if (!value) throw new Error("--root needs a directory");
      options.root = path.resolve(value);
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      options.print = "help";
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

export function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`Error: ${error.message}\n\n${usage()}`);
    return 2;
  }

  const { root } = options;
  if (options.print === "help") {
    console.log(usage());
    return 0;
  }

  try {
    if (options.print === "version") {
      console.log(readReleaseIdentity(root).version);
      return 0;
    }
    if (options.print === "product") {
      console.log(readReleaseIdentity(root).productName);
      return 0;
    }
    if (options.print === "title") {
      const identity = readReleaseIdentity(root);
      console.log(`${identity.productName} ${identity.version}`);
      return 0;
    }

    let failed = false;

    if (options.checkTag !== null) {
      const identity = readReleaseIdentity(root);
      try {
        const tag = assertTagMatches(options.checkTag, identity.version);
        console.log(`Tag ${tag} matches ${relative(root, identity.configPath)}.`);
      } catch (error) {
        console.error(`Error: ${error.message}`);
        failed = true;
      }
    }

    if (options.check) {
      const report = checkVersions(root);
      if (report.mismatches.length === 0) {
        console.log(
          `All ${report.sites.length} version copies match ${relative(root, report.configPath)} (${report.version}).`,
        );
      } else {
        console.error(formatMismatches(report));
        failed = true;
      }
    } else if (options.checkTag === null) {
      const report = syncVersions(root);
      if (report.changed.length === 0) {
        console.log(
          `All ${report.sites.length} version copies already match ${relative(root, report.configPath)} (${report.version}).`,
        );
      } else {
        console.log(
          `Wrote ${report.version} from ${relative(root, report.configPath)} to:`,
        );
        for (const file of report.changed) console.log(`  ${file}`);
      }
    }

    return failed ? 1 : 0;
  } catch (error) {
    console.error(`Error: ${error.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
