#!/usr/bin/env node
// Generate (or check) third-party notices from Cargo.lock and pnpm-lock.yaml.
// The package lists are derived from the lockfiles so they cannot drift from
// the dependencies that are actually resolved. Use --check in CI.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = process.argv.includes("--check");

const GENERATED_BY = "Generated from the lockfile by `node scripts/notices.mjs`. Do not edit by hand.";

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), "utf8");
}

function sortedUnique(values) {
  return [...new Set(values)].sort((a, b) =>
    a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }),
  );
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
    const depBlock = block.match(/dependencies = \[([\s\S]*?)\]/)?.[1] ?? "";
    const dependencies = [...depBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    packages.push({ name, version, dependencies });
  }
  return packages;
}

function cargoPackagesForNode() {
  const packages = parseCargoLock(read("Cargo.lock"));
  const byKey = new Map(packages.map((pkg) => [`${pkg.name} ${pkg.version}`, pkg]));
  const byName = new Map();
  for (const pkg of packages) {
    const list = byName.get(pkg.name) ?? [];
    list.push(pkg);
    byName.set(pkg.name, list);
  }
  const root = byName.get("tinybot-node")?.[0];
  if (!root) throw new Error("Cargo.lock has no tinybot-node package");

  // Dev-only direct dependencies are not part of the shipped desktop node.
  const excludedRoots = new Set(["rcgen", "tempfile", "tauri-build"]);

  const visited = new Set();
  const queue = [];
  const enqueueRef = (ref) => {
    const [name, version] = ref.split(/\s+/);
    const found = version
      ? byKey.get(`${name} ${version}`)
      : byName.get(name)?.length === 1
        ? byName.get(name)[0]
        : undefined;
    if (found) queue.push(found);
  };
  for (const ref of root.dependencies) {
    const [name] = ref.split(/\s+/);
    if (!excludedRoots.has(name)) enqueueRef(ref);
  }

  while (queue.length > 0) {
    const pkg = queue.pop();
    const key = `${pkg.name} ${pkg.version}`;
    if (visited.has(key)) continue;
    visited.add(key);
    if (pkg.name === "tinybot-node" || pkg.name === "tinybot-protocol") continue;
    for (const ref of pkg.dependencies) {
      const [name] = ref.split(/\s+/);
      if (excludedRoots.has(name)) continue;
      enqueueRef(ref);
    }
  }
  return sortedUnique(
    [...visited]
      .map((key) => byKey.get(key))
      .filter(Boolean)
      .map((pkg) => `${pkg.name} ${pkg.version}`),
  );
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
    found.set(`${name} ${version}`, { name, version });
    for (const block of ["dependencies", "optionalDependencies"]) {
      for (const [depName, depVersion] of Object.entries(snapshot[block] ?? {})) {
        queue.push(`${depName}@${depVersion}`);
      }
    }
  }
  return sortedUnique([...found.values()].map((entry) => `${entry.name} ${entry.version}`));
}

// ---------------------------------------------------------------------------
// Documents

function bulletList(items) {
  return items.map((item) => `- \`${item}\``).join("\n");
}

function nodeNotices() {
  const pin = JSON.parse(read("crates/tinybot-node/cua-driver.pin.json"));
  const crates = cargoPackagesForNode();
  return `# tinyBot third-party notices

tinyBot is licensed under the MIT License. This desktop node embeds the
following third-party components and assets:

## Bundled screen driver

- **cua-driver** ${pin.version} (upstream tag \`${pin.tag}\`, commit
  \`${pin.commit}\`), MIT License. The macOS package bundles the official pinned
  release archive for Apple silicon, checked against the SHA-256 in
  \`cua-driver.pin.json\`. Its \`LICENSE\` and \`THIRD_PARTY_NOTICES.md\` are
  copied into the app's \`Contents/Resources\`.

## Font

- **Plus Jakarta Sans**, Copyright 2020 The Plus Jakarta Sans Project Authors,
  SIL Open Font License 1.1. The full font license is bundled as
  \`FONT-LICENSE.txt\` in \`Contents/Resources\` (and \`ui/FONT-LICENSE.txt\` in
  the repository).

## Rust crates

${GENERATED_BY}
It lists the crates reachable from \`tinybot-node\` in \`Cargo.lock\`,
excluding dev-only and packaging build tools. Each crate stays under its own
upstream license; full license texts are available from the crate sources and
crates.io.

${bulletList(crates)}
`;
}

function webNotices() {
  const packages = pnpmPackagesFor("packages/web", "web");
  return `# @tinybot/web third-party notices

tinyBot is licensed under the MIT License. The web app bundles the following
JavaScript packages and font asset into the shipped browser build:

- **Plus Jakarta Sans**, Copyright 2020 The Plus Jakarta Sans Project Authors,
  SIL Open Font License 1.1. The full license text is in
  \`packages/web/public/fonts/FONT-LICENSE.txt\` and is copied into the built
  site.

## JavaScript packages

${GENERATED_BY}
It lists the production dependency graph for \`packages/web\` in
\`pnpm-lock.yaml\` (including optional dependencies and its workspace
dependency \`@tinybot/protocol\`). Each package stays under its own upstream
license; full license texts are available from the package distributions.

${bulletList(packages)}
`;
}

function cloudNotices() {
  const packages = pnpmPackagesFor("packages/cloud", "cloud");
  return `# @tinybot/cloud third-party notices

tinyBot is licensed under the MIT License. The Cloudflare Worker bundles the
following JavaScript packages into the deployed Worker:

${GENERATED_BY}
It lists the production dependency graph for \`packages/cloud\` in
\`pnpm-lock.yaml\` (including optional dependencies and its workspace
dependency \`@tinybot/protocol\`). Each package stays under its own upstream
license; full license texts are available from the package distributions.

${bulletList(packages)}
`;
}

const OUTPUTS = new Map([
  ["crates/tinybot-node/THIRD_PARTY_NOTICES.md", nodeNotices()],
  ["packages/web/THIRD_PARTY_NOTICES.md", webNotices()],
  ["packages/cloud/THIRD_PARTY_NOTICES.md", cloudNotices()],
]);

let stale = false;
for (const [relative, content] of OUTPUTS) {
  const target = path.join(ROOT, relative);
  const current = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
  if (current === content) continue;
  if (CHECK) {
    stale = true;
    console.error(`out of date: ${relative}`);
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    console.log(`wrote ${relative}`);
  }
}

if (CHECK) {
  if (stale) {
    console.error("Run `pnpm run notices` to regenerate the notices.");
    process.exit(1);
  }
  console.log("Third-party notices are up to date.");
}
