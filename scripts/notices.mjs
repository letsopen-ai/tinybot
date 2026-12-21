#!/usr/bin/env node
// Generate (or check) third-party notices from Cargo.lock and pnpm-lock.yaml.
// The package lists come from the lockfiles. License identifiers and texts are
// read from installed packages (cargo metadata --offline and node_modules) when
// writing. A committed store under third-party-licenses/ supplies the texts of
// packages whose installed copy has no license file. --check reads only the
// lockfiles, the store and the committed notices, so it needs neither Rust nor
// node_modules and never uses the network.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = process.argv.includes("--check");

const GENERATED_BY = "Generated from the lockfiles, installed package metadata and the committed license text store by `node scripts/notices.mjs`. Do not edit by hand.";
const LICENSE_FILE_RE = /^(LICEN[CS]E|COPYING|UNLICEN[CS]E|NOTICE)([-._].*)?$/i;
const STORE_DIR = "third-party-licenses";

const PLATFORMS = [
  {
    id: "macos",
    label: "macOS",
    triple: "aarch64-apple-darwin",
    pinFile: "crates/tinybots-node/cua-driver.pin.json",
    notices: "crates/tinybots-node/THIRD_PARTY_NOTICES.md",
    bundle:
      "The macOS package bundles the official pinned release archive for Apple silicon, checked against the SHA-256 in `cua-driver.pin.json`.",
  },
  {
    id: "windows",
    label: "Windows",
    triple: "x86_64-pc-windows-msvc",
    pinFile: "crates/tinybots-node/cua-driver.pin.windows.json",
    notices: "crates/tinybots-node/packaging/windows/THIRD_PARTY_NOTICES.md",
    bundle:
      "The Windows installer bundles the official pinned x86_64 release archive, checked against the SHA-256 in `cua-driver.pin.windows.json`.",
  },
  {
    id: "linux",
    label: "Linux",
    triple: "x86_64-unknown-linux-gnu",
    pinFile: "crates/tinybots-node/cua-driver.pin.linux.json",
    notices: "crates/tinybots-node/packaging/linux/THIRD_PARTY_NOTICES.md",
    bundle:
      "The Linux preview package bundles the official pinned x86_64 release archive, checked against the SHA-256 in `cua-driver.pin.linux.json`.",
  },
];

// Licenses already accepted for shipped packages. A license outside this list
// stops `notices:check` until someone reviews it, so a copyleft or unknown
// license cannot arrive silently.
const ALLOWED_LICENSES = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BSL-1.0",
  "CC0-1.0",
  "CC-BY-4.0",
  "CDLA-Permissive-2.0",
  "ISC",
  "MIT",
  "MIT-0",
  "MPL-2.0",
  "OFL-1.1",
  "Unicode-3.0",
  "Unlicense",
  "Zlib",
]);

// Allowed licenses that still put conditions on distributing an app.
const LICENSE_OBLIGATIONS = new Map([
  [
    "MPL-2.0",
    "MPL-2.0 is file-level copyleft. We use these packages unmodified and tell recipients where to obtain the source of each exact version in the source list below. Keep this notice and the license text with the apps, and keep any future changes to MPL-covered files under MPL-2.0. tinybots' own code and the other components do not have to be MPL-licensed.",
  ],
  [
    "CC-BY-4.0",
    "CC-BY-4.0 requires attribution. Keep the license text and the attribution supplied by the package with the app and in this notice.",
  ],
  [
    "CDLA-Permissive-2.0",
    "CDLA-Permissive-2.0 permits use and redistribution of the data, but its notice and license must travel with redistributed copies. Keep this notice and the license text with the apps.",
  ],
  [
    "OFL-1.1",
    "OFL-1.1 allows bundling and embedding the font in the apps. Keep the license with the font, do not sell the font on its own, and do not use a Reserved Font Name for a modified version.",
  ],
]);

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), "utf8");
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

function sortedUnique(values) {
  return [...new Set(values)].sort((a, b) =>
    a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }),
  );
}

function packageKey(name, version) {
  return `${name} ${version}`;
}

// ---------------------------------------------------------------------------
// Cargo.lock

function parseCargoLock(text) {
  const packages = [];
  const blocks = text.split("[[package]]").slice(1);
  for (const block of blocks) {
    const name = block.match(/^name = "([^"]+)"/m)?.[1];
    const version = block.match(/^version = "([^"]+)"/m)?.[1];
    if (!name || !version) continue;
    packages.push({ name, version });
  }
  return packages;
}

function cargoMetadataForTarget(triple) {
  try {
    return JSON.parse(
      execFileSync(
        "cargo",
        [
          "metadata",
          "--locked",
          "--offline",
          "--format-version",
          "1",
          "--filter-platform",
          triple,
        ],
        { cwd: ROOT, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 },
      ),
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `could not read installed Cargo metadata for ${triple} ` +
        `(run \`cargo fetch --locked\` first): ${detail}`,
    );
  }
}

// Dev-only direct dependencies are not part of the shipped desktop node.
const EXCLUDED_ROOT_DEPENDENCIES = new Set(["rcgen", "tempfile", "tauri-build"]);

function cargoPackagesForTarget(triple, metadata) {
  const byId = new Map(metadata.packages.map((pkg) => [pkg.id, pkg]));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const root = metadata.packages.find((pkg) => pkg.name === "tinybots-node");
  if (!root) throw new Error("Cargo metadata has no tinybots-node package");
  const rootNode = nodes.get(root.id);
  if (!rootNode) throw new Error("Cargo metadata has no resolve node for tinybots-node");

  const visited = new Set();
  const queue = [];
  for (const id of rootNode.dependencies) {
    const pkg = byId.get(id);
    if (pkg && !EXCLUDED_ROOT_DEPENDENCIES.has(pkg.name)) queue.push(id);
  }

  while (queue.length > 0) {
    const id = queue.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const pkg = byId.get(id);
    if (!pkg) continue;
    if (pkg.name === "tinybots-node" || pkg.name === "tinybots-protocol") continue;
    for (const dependency of nodes.get(id)?.dependencies ?? []) {
      const child = byId.get(dependency);
      if (child && !EXCLUDED_ROOT_DEPENDENCIES.has(child.name)) queue.push(dependency);
    }
  }

  return sortedUnique(
    [...visited]
      .map((id) => byId.get(id))
      .filter(Boolean)
      .filter((pkg) => !pkg.name.startsWith("tinybots-"))
      .map((pkg) => packageKey(pkg.name, pkg.version)),
  ).map((key) => {
    const [name, ...rest] = key.split(" ");
    const version = rest.join(" ");
    const pkg = [...visited]
      .map((id) => byId.get(id))
      .find((candidate) => candidate?.name === name && candidate?.version === version);
    return { name, version, cargo: pkg };
  });
}

// ---------------------------------------------------------------------------
// pnpm-lock.yaml (v9): small line-based reader for importers and snapshots.

function unquoteYamlScalar(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parsePnpmLock(text) {
  const lines = text.split(/\r?\n/);
  const importers = new Map();
  const snapshots = new Map();
  let section = "";
  let importer = null;
  let importerBlock = null;
  let snapshotKey = null;
  let snapshotBlock = null;

  for (const line of lines) {
    if (/^\S/.test(line)) {
      section = line.replace(/:\s*$/, "").trim();
      importer = null;
      importerBlock = null;
      snapshotKey = null;
      snapshotBlock = null;
      continue;
    }

    if (section === "importers") {
      if (/^  \S/.test(line) && line.trimEnd().endsWith(":")) {
        importer = unquoteYamlScalar(line.trim().slice(0, -1));
        importers.set(importer, {});
        importerBlock = null;
        continue;
      }
      if (importer && /^    \S/.test(line) && line.trimEnd().endsWith(":")) {
        importerBlock = line.trim().slice(0, -1);
        importers.get(importer)[importerBlock] = {};
        continue;
      }
      if (importer && importerBlock && /^      \S/.test(line) && line.trimEnd().endsWith(":")) {
        const name = unquoteYamlScalar(line.trim().slice(0, -1));
        importers.get(importer)[importerBlock][name] = {};
        continue;
      }
      if (importer && importerBlock && /^        \S/.test(line)) {
        const match = line.trim().match(/^([A-Za-z]+):\s*(.*)$/);
        if (!match) continue;
        const entries = importers.get(importer)[importerBlock];
        const names = Object.keys(entries);
        if (names.length === 0) continue;
        entries[names.at(-1)][match[1]] = unquoteYamlScalar(match[2]);
      }
      continue;
    }

    if (section === "snapshots") {
      if (/^  \S/.test(line)) {
        let trimmed = line.trimEnd();
        if (trimmed.endsWith(": {}")) trimmed = trimmed.slice(0, -4);
        else if (trimmed.endsWith(":")) trimmed = trimmed.slice(0, -1);
        else continue;
        snapshotKey = unquoteYamlScalar(trimmed.trim());
        snapshots.set(snapshotKey, { dependencies: {}, optionalDependencies: {} });
        snapshotBlock = null;
        continue;
      }
      if (snapshotKey && /^    \S/.test(line) && line.trimEnd().endsWith(":")) {
        snapshotBlock = line.trim().slice(0, -1);
        continue;
      }
      if (snapshotKey && snapshotBlock && /^      \S/.test(line)) {
        const separator = line.indexOf(":", 6);
        if (separator < 0) continue;
        const name = unquoteYamlScalar(line.slice(6, separator));
        const value = unquoteYamlScalar(line.slice(separator + 1));
        const entry = snapshots.get(snapshotKey);
        entry[snapshotBlock] ??= {};
        entry[snapshotBlock][name] = value;
      }
    }
  }
  return { importers, snapshots };
}

function snapshotPackageNameVersion(key) {
  const match = key.match(/^(@[^/]+\/[^@]+|[^@]+)@([^(]+)(?:\(.*)?$/);
  if (!match) throw new Error(`Could not read pnpm snapshot key: ${key}`);
  return { name: match[1], version: match[2] };
}

function pnpmPackagesFor(importerPath, label) {
  const { importers, snapshots } = parsePnpmLock(read("pnpm-lock.yaml"));
  if (!importers.has(importerPath)) throw new Error(`pnpm-lock.yaml has no importer ${importerPath}`);
  const queue = [];
  const queuedImporters = new Set();
  const enqueueImporter = (name) => {
    if (queuedImporters.has(name)) return;
    queuedImporters.add(name);
    const entry = importers.get(name);
    if (!entry) return;
    for (const block of ["dependencies", "optionalDependencies"]) {
      for (const [depName, dep] of Object.entries(entry[block] ?? {})) {
        if (dep.version.startsWith("link:")) {
          const relative = dep.version.slice("link:".length);
          const target = path.posix.normalize(path.posix.join(name, relative));
          enqueueImporter(target);
        } else {
          queue.push(`${depName}@${dep.version}`);
        }
      }
    }
  };
  enqueueImporter(importerPath);

  const found = new Map();
  const seen = new Set();
  while (queue.length > 0) {
    const key = queue.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    const snapshot = snapshots.get(key);
    if (!snapshot) throw new Error(`pnpm-lock.yaml has no snapshot for ${key} (from ${label})`);
    const { name, version } = snapshotPackageNameVersion(key);
    found.set(packageKey(name, version), { name, version });
    // Only required runtime dependencies are part of the shipped graph.
    // Optional platform binaries and peer integrations are not bundled here.
    for (const [depName, depVersion] of Object.entries(snapshot.dependencies ?? {})) {
      queue.push(`${depName}@${depVersion}`);
    }
  }
  return sortedUnique([...found.values()].map((entry) => packageKey(entry.name, entry.version))).map(
    (key) => {
      const [name, ...rest] = key.split(" ");
      return { name, version: rest.join(" ") };
    },
  );
}

// ---------------------------------------------------------------------------
// Committed license text store

function storeDirectory(ecosystem, name, version) {
  if (ecosystem === "npm" && name.startsWith("@")) {
    const [scope, base] = name.split("/");
    return path.join(ROOT, STORE_DIR, "npm", scope, `${base}@${version}`);
  }
  return path.join(ROOT, STORE_DIR, ecosystem, `${name}@${version}`);
}

function readStoreEntry(ecosystem, name, version) {
  const dir = storeDirectory(ecosystem, name, version);
  const sourceFile = path.join(dir, "SOURCE.json");
  if (!fs.existsSync(sourceFile)) return null;
  let source;
  try {
    source = JSON.parse(fs.readFileSync(sourceFile, "utf8"));
  } catch (error) {
    throw new Error(`could not read ${path.relative(ROOT, sourceFile)}: ${error.message}`);
  }
  if (typeof source.license !== "string" || source.license.trim() === "") {
    throw new Error(`${path.relative(ROOT, sourceFile)} has no license identifier`);
  }
  if (!Array.isArray(source.texts) || source.texts.length === 0) {
    throw new Error(`${path.relative(ROOT, sourceFile)} has no text files`);
  }
  const texts = source.texts.map((entry) => {
    if (typeof entry.file !== "string" || typeof entry.url !== "string" || typeof entry.ref !== "string") {
      throw new Error(`${path.relative(ROOT, sourceFile)} has an incomplete text entry`);
    }
    const textFile = path.join(dir, entry.file);
    if (!fs.existsSync(textFile)) {
      throw new Error(`missing stored text ${path.relative(ROOT, textFile)}`);
    }
    const text = normalizeLicenseText(fs.readFileSync(textFile, "utf8"));
    if (text.length === 0) throw new Error(`empty stored text ${path.relative(ROOT, textFile)}`);
    return { file: entry.file, url: entry.url, ref: entry.ref, text };
  });
  return {
    dir,
    license: source.license.trim(),
    note: typeof source.note === "string" ? source.note : "",
    texts,
  };
}

function storeKey(ecosystem, name, version) {
  return `${ecosystem}:${packageKey(name, version)}`;
}

function loadStoreIndex() {
  const index = new Map();
  for (const entry of listStoreEntries()) {
    index.set(storeKey(entry.ecosystem, entry.name, entry.version), entry);
  }
  return index;
}

function listStoreEntries() {
  const dir = path.join(ROOT, STORE_DIR);
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  const walk = (current) => {
    for (const child of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, child.name);
      if (!child.isDirectory()) continue;
      if (fs.existsSync(path.join(full, "SOURCE.json"))) {
        entries.push(readStoreEntryAt(full));
      } else {
        walk(full);
      }
    }
  };
  walk(dir);
  return entries.sort((a, b) =>
    storeKey(a.ecosystem, a.name, a.version).localeCompare(
      storeKey(b.ecosystem, b.name, b.version),
      "en",
      { numeric: true, sensitivity: "base" },
    ),
  );
}

function readStoreEntryAt(dir) {
  const relative = path.relative(path.join(ROOT, STORE_DIR), dir).split(path.sep);
  const ecosystem = relative[0];
  if (ecosystem !== "cargo" && ecosystem !== "npm") {
    throw new Error(`unknown license store ecosystem in ${path.relative(ROOT, dir)}`);
  }
  const last = relative.at(-1);
  const separator = last.lastIndexOf("@");
  if (separator <= 0 || separator === last.length - 1) {
    throw new Error(`license store entry ${path.relative(ROOT, dir)} is not name@version`);
  }
  const baseName = last.slice(0, separator);
  const version = last.slice(separator + 1);
  const name = ecosystem === "npm" && relative.length === 3 ? `${relative[1]}/${baseName}` : baseName;
  const entry = readStoreEntry(ecosystem, name, version);
  if (!entry) throw new Error(`could not read license store entry ${path.relative(ROOT, dir)}`);
  return { ecosystem, name, version, ...entry };
}

// ---------------------------------------------------------------------------
// Installed package license information

function normalizeLicenseText(text) {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim();
}

function licenseFilesInDir(dir, extraFiles = []) {
  const files = [];
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if ((entry.isFile() || entry.isSymbolicLink()) && LICENSE_FILE_RE.test(entry.name)) {
        files.push(full);
      }
    }
  }
  for (const extra of extraFiles) {
    if (!extra) continue;
    const full = path.resolve(dir, extra);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) files.push(full);
  }
  return [...new Set(files)];
}

function readLicenseTexts(dir, extraFiles = []) {
  const texts = [];
  for (const file of licenseFilesInDir(dir, extraFiles)) {
    try {
      const text = normalizeLicenseText(fs.readFileSync(file, "utf8"));
      if (text.length > 0) texts.push({ file, text });
    } catch {
      // Unreadable license files are treated like missing ones below.
    }
  }
  return texts;
}

function normalizeNodeLicense(pkg) {
  const value = pkg.license;
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") {
    if (typeof value.type === "string" && value.type.trim()) return value.type.trim();
    if (typeof value.text === "string" && value.text.trim()) return "LicenseRef-custom";
  }
  if (Array.isArray(pkg.licenses)) {
    const names = pkg.licenses
      .map((entry) => (typeof entry === "string" ? entry : entry?.type ?? entry?.name))
      .filter((entry) => typeof entry === "string" && entry.trim());
    if (names.length > 0) return names.join(" OR ");
  }
  return "NOASSERTION";
}

function indexNodeModules() {
  const pnpmDir = path.join(ROOT, "node_modules", ".pnpm");
  if (!fs.existsSync(pnpmDir)) {
    throw new Error("node_modules is missing; run `pnpm install --frozen-lockfile` first");
  }
  const index = new Map();
  const addDir = (dir) => {
    const manifestPath = path.join(dir, "package.json");
    if (!fs.existsSync(manifestPath)) return;
    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch {
      return;
    }
    if (typeof pkg.name !== "string" || typeof pkg.version !== "string") return;
    const key = packageKey(pkg.name, pkg.version);
    const list = index.get(key) ?? [];
    list.push(dir);
    index.set(key, list);
  };
  for (const entry of fs.readdirSync(pnpmDir)) {
    const nodeModules = path.join(pnpmDir, entry, "node_modules");
    if (!fs.existsSync(nodeModules)) continue;
    for (const child of fs.readdirSync(nodeModules)) {
      if (child.startsWith("@")) {
        const scopeDir = path.join(nodeModules, child);
        let scoped = [];
        try {
          scoped = fs.readdirSync(scopeDir);
        } catch {
          // Ignore a broken scope entry.
        }
        for (const name of scoped) addDir(path.join(scopeDir, name));
      } else {
        addDir(path.join(nodeModules, child));
      }
    }
  }
  return index;
}

function chooseLicenseTexts({ ecosystem, name, version, license, installed, storeIndex }) {
  const store = storeIndex.get(storeKey(ecosystem, name, version));
  if (store) {
    if (store.license !== license) {
      throw new Error(
        `${ecosystem} ${packageKey(name, version)} declares ${license} but ` +
          `${path.relative(ROOT, path.join(store.dir, "SOURCE.json"))} records ${store.license}`,
      );
    }
    return { texts: store.texts.map((entry) => entry.text), store };
  }
  return { texts: installed, store: null };
}

function nodeLicenseInfo(packages, index, storeIndex) {
  const out = [];
  for (const pkg of packages) {
    const key = packageKey(pkg.name, pkg.version);
    const dirs = index.get(key) ?? [];
    if (dirs.length === 0) {
      throw new Error(`installed package not found for ${key}; run \`pnpm install --frozen-lockfile\``);
    }
    let manifest = null;
    for (const dir of dirs) {
      try {
        const candidate = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
        if (!manifest || candidate.license) manifest = candidate;
      } catch {
        // Try the next copy of the same version.
      }
    }
    const license = normalizeNodeLicense(manifest ?? {});
    const installedTexts = [];
    const seenTexts = new Set();
    for (const dir of dirs) {
      for (const item of readLicenseTexts(dir)) {
        if (seenTexts.has(item.text)) continue;
        seenTexts.add(item.text);
        installedTexts.push(item.text);
      }
    }
    const { texts, store } = chooseLicenseTexts({
      ecosystem: "npm",
      name: pkg.name,
      version: pkg.version,
      license,
      installed: installedTexts,
      storeIndex,
    });
    out.push({ ...pkg, ecosystem: "npm", key, license, texts, store });
  }
  return out;
}

function cargoLicenseInfo(packages, storeIndex) {
  return packages.map(({ name, version, cargo }) => {
    if (!cargo) throw new Error(`installed Cargo package not found for ${packageKey(name, version)}`);
    const dir = path.dirname(cargo.manifest_path);
    const license =
      typeof cargo.license === "string" && cargo.license.trim()
        ? cargo.license.trim()
        : "NOASSERTION";
    if (
      licenseIds(license).includes("MPL-2.0") &&
      cargo.source !== "registry+https://github.com/rust-lang/crates.io-index"
    ) {
      throw new Error(
        `${packageKey(name, version)} is MPL-2.0 but does not come from the crates.io registry ` +
          `(source: ${cargo.source ?? "local path"}). Remove the patch, git or path override first.`,
      );
    }
    const installedTexts = readLicenseTexts(
      dir,
      cargo.license_file ? [cargo.license_file] : [],
    ).map((entry) => entry.text);
    const { texts, store } = chooseLicenseTexts({
      ecosystem: "cargo",
      name,
      version,
      license,
      installed: installedTexts,
      storeIndex,
    });
    return {
      name,
      version,
      ecosystem: "cargo",
      source: cargo.source ?? null,
      key: packageKey(name, version),
      license,
      texts,
      store,
    };
  });
}

// ---------------------------------------------------------------------------
// License identifiers and obligations

function licenseIds(expression) {
  const value = String(expression ?? "").replace(/\//g, " OR ").replace(/[()]/g, " ");
  const ids = [];
  let skipException = false;
  for (const token of value.split(/\s+/).filter(Boolean)) {
    if (token === "AND" || token === "OR") {
      skipException = false;
      continue;
    }
    if (token === "WITH") {
      skipException = true;
      continue;
    }
    if (skipException) {
      skipException = false;
      continue;
    }
    ids.push(token);
  }
  return sortedUnique(ids);
}

// Distinctive phrases from the full texts of the licenses we accept. A file
// that only points at a license (for example, "licensed under the MIT
// license, see opensource.org") does not contain these phrases and is
// rejected below.
const LICENSE_TEXT_MARKERS = new Map([
  [
    "0BSD",
    [
      "permission to use, copy, modify, and/or distribute this software for any purpose",
      "the software is provided",
    ],
  ],
  [
    "Apache-2.0",
    [
      "apache license",
      "terms and conditions for use, reproduction, and distribution",
    ],
  ],
  [
    "BSD-2-Clause",
    [
      "redistribution and use in source and binary forms",
      "this software is provided by the copyright holders",
    ],
  ],
  [
    "BSD-3-Clause",
    ["redistribution and use in source and binary forms", "neither the name of"],
  ],
  [
    "BSL-1.0",
    [
      "boost software license - version 1.0",
      "permission is hereby granted, free of charge, to any person or organization",
    ],
  ],
  ["CC0-1.0", ["cc0 1.0 universal", "statement of purpose"]],
  ["CC-BY-4.0", ["attribution 4.0 international", "creative commons corporation"]],
  [
    "CDLA-Permissive-2.0",
    [
      "community data license agreement - permissive - version 2.0",
      "data provider",
    ],
  ],
  [
    "ISC",
    [
      "permission to use, copy, modify, and/or distribute this software",
      "the software is provided",
    ],
  ],
  ["MIT", ["permission is hereby granted", "the software is provided"]],
  ["MIT-0", ["permission is hereby granted", "the software is provided"]],
  ["MPL-2.0", ["mozilla public license version 2.0", "1. definitions"]],
  ["OFL-1.1", ["sil open font license version 1.1", "preamble"]],
  ["Unicode-3.0", ["unicode license v3", "copyright and permission notice"]],
  ["Unlicense", ["free and unencumbered software released into the public domain"]],
  [
    "Zlib",
    [
      "permission is granted to anyone to use this software",
      "altered source versions must be plainly marked",
    ],
  ],
]);

function tokenizeLicenseExpression(expression) {
  return String(expression ?? "")
    .replace(/\//g, " OR ")
    .replace(/([()])/g, " $1 ")
    .split(/\s+/)
    .filter(Boolean);
}

function parseLicenseExpression(expression) {
  const tokens = tokenizeLicenseExpression(expression);
  let position = 0;

  const parsePrimary = () => {
    if (tokens[position] === "(") {
      position += 1;
      const node = parseOr();
      if (tokens[position] === ")") position += 1;
      return node;
    }
    const id = tokens[position];
    position += 1;
    if (!id) throw new Error(`could not read license expression: ${expression}`);
    if (tokens[position] === "WITH") {
      position += 2; // Skip WITH and the exception identifier.
    }
    return { id };
  };

  const parseAnd = () => {
    let node = parsePrimary();
    while (tokens[position] === "AND") {
      position += 1;
      node = { op: "and", left: node, right: parsePrimary() };
    }
    return node;
  };

  const parseOr = () => {
    let node = parseAnd();
    while (tokens[position] === "OR") {
      position += 1;
      node = { op: "or", left: node, right: parseAnd() };
    }
    return node;
  };

  return parseOr();
}

function textHasLicense(text, id) {
  const markers = LICENSE_TEXT_MARKERS.get(id);
  if (!markers) return false;
  const flat = text.toLowerCase().replace(/\s+/g, " ");
  return markers.every((phrase) => flat.includes(phrase.toLowerCase().replace(/\s+/g, " ")));
}

function licenseExpressionHasFullText(expression, text) {
  let node;
  try {
    node = parseLicenseExpression(expression);
  } catch {
    return false;
  }
  const evaluate = (current) => {
    if (current.id) return textHasLicense(text, current.id);
    if (current.op === "and") return evaluate(current.left) && evaluate(current.right);
    return evaluate(current.left) || evaluate(current.right);
  };
  return evaluate(node);
}

function checkLicenseAllowed(expression, label) {
  if (!expression || expression === "NOASSERTION") {
    throw new Error(`${label} has no license identifier`);
  }
  for (const id of licenseIds(expression)) {
    if (!ALLOWED_LICENSES.has(id)) {
      throw new Error(
        `${label} uses ${id}, which is not in the allowed license list. ` +
          "Review the license before adding it.",
      );
    }
  }
}

function obligationRows(items) {
  const users = new Map();
  for (const item of items) {
    for (const id of licenseIds(item.license)) {
      if (!LICENSE_OBLIGATIONS.has(id)) continue;
      const list = users.get(id) ?? [];
      list.push(item.label ?? `\`${item.key}\``);
      users.set(id, list);
    }
  }
  return [...users.entries()]
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([id, packages]) => ({
      id,
      packages: sortedUnique(packages),
      text: LICENSE_OBLIGATIONS.get(id),
    }));
}

function mplSourceRow(ecosystem, key) {
  const [name, ...rest] = key.split(" ");
  const version = rest.join(" ");
  if (ecosystem === "cargo") {
    return {
      key,
      page: `https://crates.io/crates/${name}/${version}`,
      archive: `https://static.crates.io/crates/${name}/${name}-${version}.crate`,
    };
  }
  if (ecosystem === "npm") {
    const encoded = name.startsWith("@") ? name.replace("/", "%2F") : name;
    return {
      key,
      page: `https://www.npmjs.com/package/${name}/v/${version}`,
      archive: `https://registry.npmjs.org/${encoded}/${version}`,
    };
  }
  return null;
}

function mplSourceRows(items) {
  const rows = [];
  for (const item of items) {
    if (!licenseIds(item.license).includes("MPL-2.0")) continue;
    const row = mplSourceRow(item.ecosystem, item.key);
    if (row) rows.push({ ...row, label: item.label ?? `\`${item.key}\`` });
  }
  return rows.sort((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));
}

// ---------------------------------------------------------------------------
// Notice documents

function escapeFence(text) {
  const runs = text.match(/`+/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  return "`".repeat(Math.max(3, longest + 1));
}

function renderPackageNotices({
  title,
  intro,
  sourceNote,
  packages,
  extraItems = [],
  extraLicenseTexts = [],
}) {
  const items = [...packages, ...extraItems];
  const textGroups = new Map();
  const missingText = [];
  const missingIdentifier = [];
  const storeItems = [];

  for (const item of items) {
    if (!item.license || item.license === "NOASSERTION") missingIdentifier.push(item);
    if (item.texts.length === 0) missingText.push(item);
    if (item.store) storeItems.push(item);
    for (const text of item.texts) {
      const group = textGroups.get(text) ?? { text, users: [] };
      group.users.push(item.label ?? `\`${item.key}\``);
      textGroups.set(text, group);
    }
  }
  for (const extra of extraLicenseTexts) {
    const text = normalizeLicenseText(extra.text);
    const group = textGroups.get(text) ?? { text, users: [] };
    group.users.push(extra.label);
    textGroups.set(text, group);
  }

  const groups = [...textGroups.values()]
    .map((group) => ({ ...group, users: sortedUnique(group.users) }))
    .sort((a, b) => a.users[0].localeCompare(b.users[0], "en", { sensitivity: "base" }));

  const lines = [];
  lines.push(`# ${title}`, "");
  lines.push(...intro.trimEnd().split("\n"), "");
  for (const extra of extraItems) {
    lines.push(...(extra.description ?? []), "");
  }
  lines.push("## Packages", "", sourceNote, "");
  for (const pkg of packages) {
    lines.push(`- \`${pkg.key}\` — \`${pkg.license}\``);
  }
  lines.push("");

  if (storeItems.length > 0) {
    lines.push("## License text sources", "");
    lines.push(
      "The installed copies of the packages below contain no license file. Their texts were copied from the source shown, at the tag or commit shown, or from the standard SPDX text where upstream ships none. No text or copyright holder was invented.",
      "",
    );
    for (const item of storeItems) {
      const parts = item.store.texts.map(
        (entry) => `${entry.url} (${entry.ref})`,
      );
      lines.push(`- \`${item.key}\` — ${parts.join("; ")}`);
      if (item.store.note) lines.push(`  ${item.store.note}`);
    }
    lines.push("");
  }

  const obligations = obligationRows(items);
  if (obligations.length > 0) {
    lines.push("## License obligations", "");
    lines.push(
      "These licenses put conditions on distributing the apps. They are allowed only because the project can meet the conditions below.",
      "",
    );
    for (const row of obligations) {
      lines.push(`- **${row.id}** (${row.packages.join(", ")}): ${row.text}`);
    }
    lines.push("");
  }

  const mplSources = mplSourceRows(items);
  if (mplSources.length > 0) {
    lines.push("## Source for MPL-2.0 packages", "");
    lines.push(
      "The MPL-2.0 packages below are used unmodified. The source for each exact version is available from:",
      "",
    );
    for (const row of mplSources) {
      lines.push(`- ${row.label} — ${row.page} (crate archive: ${row.archive})`);
    }
    lines.push("");
  }

  if (missingIdentifier.length > 0) {
    lines.push("## Packages without a license identifier", "");
    for (const pkg of missingIdentifier) lines.push(`- \`${pkg.key}\``);
    lines.push("");
  }
  if (missingText.length > 0) {
    lines.push("## Packages without a bundled license text", "");
    lines.push(
      "The package metadata gives the identifiers below, but no license file was found and no stored text matches this version. No license text was invented.",
      "",
    );
    for (const pkg of missingText) {
      lines.push(`- \`${pkg.key}\` — \`${pkg.license}\``);
    }
    lines.push("");
  }

  lines.push("## License texts", "");
  lines.push("Identical texts are printed once. Each block lists the packages and assets that use it.", "");
  groups.forEach((group, index) => {
    lines.push(`### License text ${index + 1}`, "");
    lines.push("Used by:");
    for (const user of group.users) lines.push(`- ${user}`);
    lines.push("");
    const fence = escapeFence(group.text);
    lines.push(`${fence}text`, group.text, fence, "");
  });

  return {
    content: `${lines.join("\n").trimEnd()}\n`,
    missingIdentifier: missingIdentifier.map((pkg) => pkg.key),
    missingText: missingText.map((pkg) => pkg.key),
    storeKeys: storeItems.map((item) => `${item.key}`),
  };
}

function readPin(platform) {
  const pin = JSON.parse(read(platform.pinFile));
  for (const key of ["tag", "version", "commit"]) {
    if (typeof pin[key] !== "string" || pin[key].trim() === "") {
      throw new Error(`${platform.pinFile} is missing "${key}"`);
    }
  }
  return pin;
}

function desktopNotices(platform, storeIndex) {
  const metadata = cargoMetadataForTarget(platform.triple);
  const packages = cargoLicenseInfo(cargoPackagesForTarget(platform.triple, metadata), storeIndex);
  const pin = readPin(platform);
  const fontText = read("crates/tinybots-node/ui/FONT-LICENSE.txt");
  const cuaText = read("crates/tinybots-node/cua-driver-LICENSE");
  const lockHash = sha256(read("Cargo.lock"));
  return renderPackageNotices({
    title: `tinybots desktop node (${platform.label}) third-party notices`,
    intro: `tinybots is licensed under the MIT License. The ${platform.label} desktop package embeds the components and assets listed below, including the bundled screen driver and font.`,
    sourceNote: `${GENERATED_BY}
Target: \`${platform.triple}\`.
Cargo.lock SHA-256: \`${lockHash}\`.
It lists the Rust crates reachable from \`tinybots-node\` for this target in \`Cargo.lock\`, excluding dev-only and packaging build tools. License identifiers come from \`cargo metadata --offline --filter-platform\`; license texts come from the installed crate sources or, where the crate ships none, from \`third-party-licenses/cargo/\`.`,
    packages,
    extraItems: [
      {
        key: `cua-driver ${pin.version}`,
        label: "cua-driver",
        license: "MIT",
        texts: [cuaText],
        description: [
          "## Bundled screen driver",
          "",
          `- **cua-driver ${pin.version}** (upstream tag \`${pin.tag}\`, commit \`${pin.commit}\`), MIT License. ${platform.bundle} Its \`LICENSE\` and \`THIRD_PARTY_NOTICES.md\` are copied into the installed package alongside this notice. Source: https://github.com/trycua/cua/releases/tag/${pin.tag}.`,
        ],
      },
      {
        key: "Plus Jakarta Sans",
        label: "Plus Jakarta Sans font",
        license: "OFL-1.1",
        texts: [fontText],
        description: [
          "## Font",
          "",
          "- **Plus Jakarta Sans**, Copyright 2020 The Plus Jakarta Sans Project Authors, SIL Open Font License 1.1. The full font license is bundled as `FONT-LICENSE.txt` next to this notice.",
        ],
      },
    ],
  });
}

function webNotices(storeIndex) {
  const packages = nodeLicenseInfo(
    pnpmPackagesFor("packages/web", "web"),
    indexNodeModules(),
    storeIndex,
  );
  const fontText = read("packages/web/public/fonts/FONT-LICENSE.txt");
  return renderPackageNotices({
    title: "@tinybots/web third-party notices",
    intro: `tinybots is licensed under the MIT License. The web app bundles the JavaScript packages and font asset listed below into the shipped browser build.`,
    sourceNote: `${GENERATED_BY}
It lists the required production dependency graph for \`packages/web\` in \`pnpm-lock.yaml\` (including its workspace dependency \`@tinybots/protocol\`). License identifiers and texts come from the installed \`node_modules\` packages or, where a package ships none, from \`third-party-licenses/npm/\`.`,
    packages,
    extraItems: [
      {
        key: "Plus Jakarta Sans",
        label: "Plus Jakarta Sans font",
        license: "OFL-1.1",
        texts: [fontText],
        description: [
          "## Font",
          "",
          "- **Plus Jakarta Sans**, Copyright 2020 The Plus Jakarta Sans Project Authors, SIL Open Font License 1.1. The full license text is in `packages/web/public/fonts/FONT-LICENSE.txt` and is copied into the built site.",
        ],
      },
    ],
  });
}

function cloudNotices(storeIndex) {
  const packages = nodeLicenseInfo(
    pnpmPackagesFor("packages/cloud", "cloud"),
    indexNodeModules(),
    storeIndex,
  );
  return renderPackageNotices({
    title: "@tinybots/cloud third-party notices",
    intro: `tinybots is licensed under the MIT License. The Cloudflare Worker bundles the JavaScript packages listed below into the deployed Worker.`,
    sourceNote: `${GENERATED_BY}
It lists the required production dependency graph for \`packages/cloud\` in \`pnpm-lock.yaml\` (including its workspace dependency \`@tinybots/protocol\`). License identifiers and texts come from the installed \`node_modules\` packages or, where a package ships none, from \`third-party-licenses/npm/\`.`,
    packages,
  });
}

// ---------------------------------------------------------------------------
// Check mode only reads the lockfiles, the store and the committed notices.

function extractNoticePackages(text) {
  let inPackages = false;
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("## ")) {
      inPackages = line === "## Packages";
      continue;
    }
    if (!inPackages) continue;
    const match = line.match(/^- `([^`]+)` — `([^`]+)`$/);
    if (match) entries.push({ key: match[1], license: match[2] });
  }
  return entries;
}

function extractNoticeTextBlocks(text) {
  const heading = "\n## License texts\n";
  const start = text.indexOf(heading);
  if (start < 0) return [];
  const blocks = text.slice(start + heading.length).split(/\n### License text \d+\n/).slice(1);
  return blocks.map((block) => {
    // The "Used by" list is the first paragraph of each text block. Splitting on
    // the first blank line avoids treating headings that occur inside a license
    // text as document structure.
    const separator = block.indexOf("\n\n");
    const usedBy = separator >= 0 ? block.slice(0, separator) : block;
    const body = separator >= 0 ? block.slice(separator + 2) : "";
    const users = [];
    for (const line of usedBy.split(/\r?\n/)) {
      if (line.startsWith("- ")) users.push(line.slice(2).trim());
    }
    const fenced = body.match(/^(`{3,})text\n([\s\S]*)\n\1\s*$/);
    return { users, text: fenced ? fenced[2] : body };
  });
}

function extractNoticeTextUsers(text) {
  return extractNoticeTextBlocks(text).flatMap((block) => block.users);
}

function noticeTextsByUser(text) {
  const byUser = new Map();
  for (const block of extractNoticeTextBlocks(text)) {
    for (const user of block.users) {
      byUser.set(user, `${byUser.get(user) ?? ""}\n${block.text}`);
    }
  }
  return byUser;
}

function assertEveryPackageHasFullText(content, entries, label) {
  const byUser = noticeTextsByUser(content);
  let ok = true;
  for (const entry of entries) {
    const text = byUser.get(`\`${entry.key}\``) ?? "";
    if (!licenseExpressionHasFullText(entry.license, text)) {
      console.error(`no full license text: ${label}: ${entry.key} (${entry.license})`);
      ok = false;
    }
  }
  return ok;
}

function assertMplSourceLinks(content, entries, label, ecosystem) {
  const mpl = entries.filter((entry) => licenseIds(entry.license).includes("MPL-2.0"));
  if (mpl.length === 0) return true;
  let ok = true;
  if (!content.includes("## Source for MPL-2.0 packages")) {
    console.error(`missing MPL-2.0 source section: ${label}`);
    ok = false;
  }
  if (!/used unmodified/i.test(content)) {
    console.error(`MPL-2.0 packages are not stated to be used unmodified: ${label}`);
    ok = false;
  }
  for (const entry of mpl) {
    const row = mplSourceRow(ecosystem, entry.key);
    if (!row || !content.includes(row.page) || !content.includes(row.archive)) {
      console.error(`missing MPL-2.0 source link for the exact version: ${label}: ${entry.key}`);
      ok = false;
    }
  }
  return ok;
}

function noticeHasMissingText(text) {
  return /^## Packages without a bundled license text$/m.test(text);
}

function assertEveryPackageHasText(content, entries, label) {
  const users = new Set(extractNoticeTextUsers(content));
  let ok = true;
  for (const entry of entries) {
    if (!users.has(`\`${entry.key}\``)) {
      console.error(`no license text: ${label}: ${entry.key}`);
      ok = false;
    }
  }
  return ok;
}

function checkLicenses(entries, label) {
  let ok = true;
  for (const entry of entries) {
    try {
      checkLicenseAllowed(entry.license, `${label}: ${entry.key}`);
    } catch (error) {
      console.error(error.message);
      ok = false;
    }
  }
  return ok;
}

function checkDesktop(platform, cargoKeys, storeEntries) {
  const target = path.join(ROOT, platform.notices);
  if (!fs.existsSync(target)) {
    console.error(`missing: ${platform.notices}`);
    return false;
  }
  const content = fs.readFileSync(target, "utf8");
  const pin = readPin(platform);
  const entries = extractNoticePackages(content);
  const actual = new Set(entries.map((entry) => entry.key));
  let ok = true;

  const expectedHash = sha256(read("Cargo.lock"));
  if (!content.includes(`Target: \`${platform.triple}\``)) {
    console.error(`wrong target: ${platform.notices}: expected ${platform.triple}`);
    ok = false;
  }
  if (!content.includes(`Cargo.lock SHA-256: \`${expectedHash}\``)) {
    console.error(`Cargo.lock changed: ${platform.notices}; run \`pnpm run notices\``);
    ok = false;
  }
  if (entries.length === 0) {
    console.error(`no packages: ${platform.notices}`);
    ok = false;
  }
  if (actual.size !== entries.length) {
    console.error(`duplicate package entry: ${platform.notices}`);
    ok = false;
  }
  for (const entry of entries) {
    const [name, ...rest] = entry.key.split(" ");
    const key = packageKey(name, rest.join(" "));
    if (!cargoKeys.has(key)) {
      console.error(`not in Cargo.lock: ${platform.notices}: ${entry.key}`);
      ok = false;
    }
  }
  if (!assertEveryPackageHasText(content, entries, platform.notices)) ok = false;
  if (!assertEveryPackageHasFullText(content, entries, platform.notices)) ok = false;
  if (!assertMplSourceLinks(content, entries, platform.notices, "cargo")) ok = false;
  if (!checkLicenses(entries, platform.notices)) ok = false;
  if (noticeHasMissingText(content)) {
    console.error(`package without a bundled license text: ${platform.notices}`);
    ok = false;
  }
  const users = extractNoticeTextUsers(content);
  if (!users.includes("cua-driver")) {
    console.error(`no license text: ${platform.notices}: cua-driver ${pin.version}`);
    ok = false;
  }
  if (!users.includes("Plus Jakarta Sans font")) {
    console.error(`no license text: ${platform.notices}: Plus Jakarta Sans font`);
    ok = false;
  }
  if (!content.includes(`cua-driver ${pin.version}`) || !content.includes(pin.tag) || !content.includes(pin.commit)) {
    console.error(`bundled cua-driver pin is missing or stale: ${platform.notices}`);
    ok = false;
  }
  for (const entry of storeEntries) {
    if (entry.ecosystem !== "cargo") continue;
    const found = entries.find((item) => item.key === packageKey(entry.name, entry.version));
    if (found && found.license !== entry.license) {
      console.error(
        `stored license mismatch: ${platform.notices}: ${packageKey(entry.name, entry.version)} ` +
          `is ${found.license}, store says ${entry.license}`,
      );
      ok = false;
    }
    if (found && !entry.texts.every((text) => content.includes(text.text))) {
      console.error(
        `stored license text is out of date: ${platform.notices}: ${packageKey(entry.name, entry.version)}`,
      );
      ok = false;
    }
  }
  return ok;
}

function checkOne(relative, expectedPackages, extraLabels, storeEntries) {
  const target = path.join(ROOT, relative);
  if (!fs.existsSync(target)) {
    console.error(`missing: ${relative}`);
    return false;
  }
  const content = fs.readFileSync(target, "utf8");
  const entries = extractNoticePackages(content);
  const actual = new Set(entries.map((entry) => entry.key));
  const expected = new Set(expectedPackages.map((pkg) => packageKey(pkg.name, pkg.version)));
  let ok = true;
  for (const key of expected) {
    if (!actual.has(key)) {
      console.error(`missing from notices: ${relative}: ${key}`);
      ok = false;
    }
  }
  for (const key of actual) {
    if (!expected.has(key)) {
      console.error(`not in lockfile graph: ${relative}: ${key}`);
      ok = false;
    }
  }
  if (!assertEveryPackageHasText(content, entries, relative)) ok = false;
  if (!assertEveryPackageHasFullText(content, entries, relative)) ok = false;
  if (!assertMplSourceLinks(content, entries, relative, "npm")) ok = false;
  if (!checkLicenses(entries, relative)) ok = false;
  if (noticeHasMissingText(content)) {
    console.error(`package without a bundled license text: ${relative}`);
    ok = false;
  }
  const users = extractNoticeTextUsers(content);
  for (const label of extraLabels) {
    if (!users.includes(label)) {
      console.error(`no license text: ${relative}: ${label}`);
      ok = false;
    }
  }
  for (const entry of storeEntries) {
    if (entry.ecosystem !== "npm") continue;
    const found = entries.find((item) => item.key === packageKey(entry.name, entry.version));
    if (found && found.license !== entry.license) {
      console.error(
        `stored license mismatch: ${relative}: ${packageKey(entry.name, entry.version)} ` +
          `is ${found.license}, store says ${entry.license}`,
      );
      ok = false;
    }
    if (found && !entry.texts.every((text) => content.includes(text.text))) {
      console.error(
        `stored license text is out of date: ${relative}: ${packageKey(entry.name, entry.version)}`,
      );
      ok = false;
    }
  }
  return ok;
}

function checkStore(storeEntries, noticePackageSets) {
  let ok = true;
  for (const entry of storeEntries) {
    const key = packageKey(entry.name, entry.version);
    try {
      checkLicenseAllowed(entry.license, `${STORE_DIR}: ${entry.ecosystem}:${key}`);
    } catch (error) {
      console.error(error.message);
      ok = false;
    }
    if (entry.texts.length === 0) {
      console.error(`no stored text: ${STORE_DIR}: ${entry.ecosystem}:${key}`);
      ok = false;
    }
    if (!noticePackageSets[entry.ecosystem]?.has(key)) {
      console.error(
        `stale license store entry: ${entry.ecosystem}:${key}; no current notice uses this version`,
      );
      ok = false;
    }
  }
  return ok;
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly && CHECK) {
  const cargoKeys = new Set(
    parseCargoLock(read("Cargo.lock")).map((pkg) => packageKey(pkg.name, pkg.version)),
  );
  const storeEntries = listStoreEntries();
  const webPackages = pnpmPackagesFor("packages/web", "web");
  const cloudPackages = pnpmPackagesFor("packages/cloud", "cloud");
  const noticePackageSets = {
    cargo: new Set(),
    npm: new Set([
      ...webPackages.map((pkg) => packageKey(pkg.name, pkg.version)),
      ...cloudPackages.map((pkg) => packageKey(pkg.name, pkg.version)),
    ]),
  };
  let ok = true;
  for (const platform of PLATFORMS) {
    const target = path.join(ROOT, platform.notices);
    if (fs.existsSync(target)) {
      for (const entry of extractNoticePackages(fs.readFileSync(target, "utf8"))) {
        noticePackageSets.cargo.add(entry.key);
      }
    }
    if (!checkDesktop(platform, cargoKeys, storeEntries)) ok = false;
  }
  if (!checkOne("packages/web/THIRD_PARTY_NOTICES.md", webPackages, ["Plus Jakarta Sans font"], storeEntries)) {
    ok = false;
  }
  if (!checkOne("packages/cloud/THIRD_PARTY_NOTICES.md", cloudPackages, [], storeEntries)) {
    ok = false;
  }
  if (!checkStore(storeEntries, noticePackageSets)) ok = false;

  const webNotices = path.join(ROOT, "packages/web/THIRD_PARTY_NOTICES.md");
  const publicNotices = path.join(ROOT, "packages/web/public/THIRD_PARTY_NOTICES.md");
  if (!fs.existsSync(publicNotices)) {
    console.error("missing: packages/web/public/THIRD_PARTY_NOTICES.md");
    ok = false;
  } else if (
    fs.existsSync(webNotices) &&
    fs.readFileSync(webNotices, "utf8") !== fs.readFileSync(publicNotices, "utf8")
  ) {
    console.error("out of date: packages/web/public/THIRD_PARTY_NOTICES.md");
    ok = false;
  }
  if (!ok) {
    console.error("Run `pnpm run notices` to regenerate the notices.");
    process.exit(1);
  }
  console.log("Third-party notices are up to date.");
} else if (invokedDirectly) {
  const storeIndex = loadStoreIndex();
  const outputs = new Map();
  const reports = [];
  for (const platform of PLATFORMS) {
    const report = desktopNotices(platform, storeIndex);
    outputs.set(platform.notices, report.content);
    reports.push([platform.notices, report]);
  }
  const web = webNotices(storeIndex);
  outputs.set("packages/web/THIRD_PARTY_NOTICES.md", web.content);
  outputs.set("packages/web/public/THIRD_PARTY_NOTICES.md", web.content);
  reports.push(["packages/web/THIRD_PARTY_NOTICES.md", web]);
  const cloud = cloudNotices(storeIndex);
  outputs.set("packages/cloud/THIRD_PARTY_NOTICES.md", cloud.content);
  reports.push(["packages/cloud/THIRD_PARTY_NOTICES.md", cloud]);

  for (const [relative, content] of outputs) {
    const target = path.join(ROOT, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    console.log(`wrote ${relative}`);
  }
  let incomplete = false;
  for (const [relative, report] of reports) {
    if (report.missingIdentifier.length > 0) {
      console.log(`missing license identifier (${relative}): ${report.missingIdentifier.join(", ")}`);
      incomplete = true;
    }
    if (report.missingText.length > 0) {
      console.log(`missing license text (${relative}): ${report.missingText.join(", ")}`);
      incomplete = true;
    }
  }
  if (incomplete) {
    console.error(
      "Add the missing text under third-party-licenses/ with its source URL and tag or commit, then run `pnpm run notices` again.",
    );
    process.exit(1);
  }
}

export {
  ALLOWED_LICENSES,
  PLATFORMS,
  assertEveryPackageHasFullText,
  assertEveryPackageHasText,
  assertMplSourceLinks,
  checkLicenseAllowed,
  checkStore,
  extractNoticePackages,
  extractNoticeTextUsers,
  licenseExpressionHasFullText,
  licenseIds,
  listStoreEntries,
  mplSourceRow,
  noticeHasMissingText,
  packageKey,
};
