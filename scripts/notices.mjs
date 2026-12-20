#!/usr/bin/env node
// Generate (or check) third-party notices from Cargo.lock and pnpm-lock.yaml.
// The package lists come from the lockfiles. License identifiers and texts are
// read from installed packages (cargo metadata --offline and node_modules) when
// writing; --check only reads the lockfiles and committed notices so CI stays
// fast and does not need a Rust build.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHECK = process.argv.includes("--check");

const GENERATED_BY = "Generated from the lockfile and installed package metadata by `node scripts/notices.mjs`. Do not edit by hand.";
const LICENSE_FILE_RE = /^(LICEN[CS]E|COPYING|UNLICEN[CS]E|NOTICE)([-._].*)?$/i;

function read(relative) {
  return fs.readFileSync(path.join(ROOT, relative), "utf8");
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
    const depBlock = block.match(/dependencies = \[([\s\S]*?)\]/)?.[1] ?? "";
    const dependencies = [...depBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    packages.push({ name, version, dependencies });
  }
  return packages;
}

function cargoPackagesForNode() {
  const packages = parseCargoLock(read("Cargo.lock"));
  const byKey = new Map(packages.map((pkg) => [packageKey(pkg.name, pkg.version), pkg]));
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
    const key = packageKey(pkg.name, pkg.version);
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
      .filter((key) => !key.startsWith("tinybot-"))
      .map((key) => byKey.get(key))
      .filter(Boolean)
      .map((pkg) => packageKey(pkg.name, pkg.version)),
  ).map((key) => {
    const [name, ...rest] = key.split(" ");
    return { name, version: rest.join(" ") };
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

function nodeLicenseInfo(packages, index) {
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
    const texts = [];
    const seenTexts = new Set();
    for (const dir of dirs) {
      for (const item of readLicenseTexts(dir)) {
        if (seenTexts.has(item.text)) continue;
        seenTexts.add(item.text);
        texts.push(item.text);
      }
    }
    out.push({ ...pkg, key, license, texts });
  }
  return out;
}

function cargoLicenseInfo(packages) {
  let metadata;
  try {
    metadata = JSON.parse(
      execFileSync("cargo", ["metadata", "--locked", "--offline", "--format-version", "1"], {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
      }),
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `could not read installed Cargo metadata (run \`cargo fetch --locked\` first): ${detail}`,
    );
  }
  const byKey = new Map(
    metadata.packages.map((pkg) => [packageKey(pkg.name, pkg.version), pkg]),
  );
  const out = [];
  for (const pkg of packages) {
    const key = packageKey(pkg.name, pkg.version);
    const meta = byKey.get(key);
    if (!meta) throw new Error(`installed Cargo package not found for ${key}`);
    const dir = path.dirname(meta.manifest_path);
    const license =
      typeof meta.license === "string" && meta.license.trim()
        ? meta.license.trim()
        : "NOASSERTION";
    const texts = readLicenseTexts(dir, meta.license_file ? [meta.license_file] : []).map(
      (item) => item.text,
    );
    out.push({ ...pkg, key, license, texts });
  }
  return out;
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
  missingTextHeading = "Packages without a bundled license text",
}) {
  const items = [...packages, ...extraItems];
  const textGroups = new Map();
  const missingText = [];
  const missingIdentifier = [];

  for (const item of items) {
    if (!item.license || item.license === "NOASSERTION") missingIdentifier.push(item);
    if (item.texts.length === 0) missingText.push(item);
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

  if (missingIdentifier.length > 0) {
    lines.push("## Packages without a license identifier", "");
    for (const pkg of missingIdentifier) lines.push(`- \`${pkg.key}\``);
    lines.push("");
  }
  if (missingText.length > 0) {
    lines.push(`## ${missingTextHeading}`, "");
    lines.push(
      "The package metadata gives the identifiers below, but the installed package did not contain a license file to copy. No license text was invented.",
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
  };
}

function nodeNotices() {
  const pin = JSON.parse(read("crates/tinybot-node/cua-driver.pin.json"));
  const packages = cargoLicenseInfo(cargoPackagesForNode());
  const fontText = read("crates/tinybot-node/ui/FONT-LICENSE.txt");
  return renderPackageNotices({
    title: "tinybots third-party notices",
    intro: `tinybots is licensed under the MIT License. This desktop node embeds the components and assets listed below, including the bundled screen driver and font.`,
    sourceNote: `${GENERATED_BY}
It lists the Rust crates reachable from \`tinybot-node\` in \`Cargo.lock\`, excluding dev-only and packaging build tools. License identifiers come from \`cargo metadata --offline\`; license texts come from the installed crate sources.`,
    packages,
    extraItems: [
      {
        key: `cua-driver ${pin.version}`,
        label: "cua-driver",
        license: "MIT",
        texts: [read("crates/tinybot-node/cua-driver-LICENSE")],
        description: [
          "## Bundled screen driver",
          "",
          `- **cua-driver ${pin.version}** (upstream tag \`${pin.tag}\`, commit \`${pin.commit}\`), MIT License. The macOS package bundles the official pinned release archive for Apple silicon, checked against the SHA-256 in \`cua-driver.pin.json\`. Its \`LICENSE\` and \`THIRD_PARTY_NOTICES.md\` are copied into the app's \`Contents/Resources/\`.`,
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
          "- **Plus Jakarta Sans**, Copyright 2020 The Plus Jakarta Sans Project Authors, SIL Open Font License 1.1. The full font license is bundled as `FONT-LICENSE.txt` in `Contents/Resources` (and `ui/FONT-LICENSE.txt` in the repository).",
        ],
      },
    ],
  });
}

function webNotices() {
  const packages = nodeLicenseInfo(
    pnpmPackagesFor("packages/web", "web"),
    indexNodeModules(),
  );
  const fontText = read("packages/web/public/fonts/FONT-LICENSE.txt");
  return renderPackageNotices({
    title: "@tinybot/web third-party notices",
    intro: `tinybots is licensed under the MIT License. The web app bundles the JavaScript packages and font asset listed below into the shipped browser build.`,
    sourceNote: `${GENERATED_BY}
It lists the required production dependency graph for \`packages/web\` in \`pnpm-lock.yaml\` (including its workspace dependency \`@tinybot/protocol\`). License identifiers and texts come from the installed \`node_modules\` packages.`,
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

function cloudNotices() {
  const packages = nodeLicenseInfo(
    pnpmPackagesFor("packages/cloud", "cloud"),
    indexNodeModules(),
  );
  return renderPackageNotices({
    title: "@tinybot/cloud third-party notices",
    intro: `tinybots is licensed under the MIT License. The Cloudflare Worker bundles the JavaScript packages listed below into the deployed Worker.`,
    sourceNote: `${GENERATED_BY}
It lists the required production dependency graph for \`packages/cloud\` in \`pnpm-lock.yaml\` (including its workspace dependency \`@tinybot/protocol\`). License identifiers and texts come from the installed \`node_modules\` packages.`,
    packages,
  });
}

// ---------------------------------------------------------------------------
// Check mode only reads the lockfiles and committed notices.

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

function checkOne(relative, expectedPackages) {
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
  for (const entry of entries) {
    if (!entry.license || entry.license === "NOASSERTION") {
      console.error(`missing license identifier: ${relative}: ${entry.key}`);
      ok = false;
    }
  }
  if (!content.includes("## License texts")) {
    console.error(`missing license texts section: ${relative}`);
    ok = false;
  }
  return ok;
}

if (CHECK) {
  const checks = [
    ["crates/tinybot-node/THIRD_PARTY_NOTICES.md", cargoPackagesForNode()],
    ["packages/web/THIRD_PARTY_NOTICES.md", pnpmPackagesFor("packages/web", "web")],
    ["packages/cloud/THIRD_PARTY_NOTICES.md", pnpmPackagesFor("packages/cloud", "cloud")],
  ];
  let ok = true;
  for (const [relative, packages] of checks) {
    if (!checkOne(relative, packages)) ok = false;
  }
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
} else {
  const outputs = new Map();
  const reports = [];
  const node = nodeNotices();
  outputs.set("crates/tinybot-node/THIRD_PARTY_NOTICES.md", node.content);
  reports.push(["crates/tinybot-node/THIRD_PARTY_NOTICES.md", node]);
  const web = webNotices();
  outputs.set("packages/web/THIRD_PARTY_NOTICES.md", web.content);
  outputs.set("packages/web/public/THIRD_PARTY_NOTICES.md", web.content);
  reports.push(["packages/web/THIRD_PARTY_NOTICES.md", web]);
  const cloud = cloudNotices();
  outputs.set("packages/cloud/THIRD_PARTY_NOTICES.md", cloud.content);
  reports.push(["packages/cloud/THIRD_PARTY_NOTICES.md", cloud]);

  for (const [relative, content] of outputs) {
    const target = path.join(ROOT, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    console.log(`wrote ${relative}`);
  }
  for (const [relative, report] of reports) {
    if (report.missingIdentifier.length > 0) {
      console.log(`missing license identifier (${relative}): ${report.missingIdentifier.join(", ")}`);
    }
    if (report.missingText.length > 0) {
      console.log(`missing license text (${relative}): ${report.missingText.join(", ")}`);
    }
  }
}
