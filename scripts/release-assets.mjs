#!/usr/bin/env node
// Verify the release assets built by the per-platform jobs, generate
// latest.json for the stable updater channel, write SHA256SUMS, and generate
// the GitHub Release body.
//
// Usage:
//   node scripts/release-assets.mjs --dist dist --tag v0.2.0 --notes-out release-notes.md
//   node scripts/release-assets.mjs --verify-latest --dist dist --tag v0.2.0
//
// The expected files are discovered by extension so a product or crate rename
// needs no edit here. Every released asset must carry the version, and
// anything unexpected in the dist directory stops the release instead of
// being uploaded silently.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  REPO_ROOT,
  assertTagMatches,
  readReleaseIdentity,
} from "./sync-version.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");

const EXPECTED = [
  {
    key: "macos",
    platform: "macOS (Apple silicon, arm64)",
    pattern: /\.dmg$/,
    description: "Developer ID signed, notarized and stapled disk image",
  },
  {
    key: "windows",
    platform: "Windows (x86_64)",
    pattern: /-setup\.exe$/i,
    description: "unsigned NSIS installer, per-user, no administrator prompt",
  },
  {
    key: "linuxAppImage",
    platform: "Linux (x86_64)",
    pattern: /\.AppImage$/,
    description: "unsigned AppImage",
  },
  {
    key: "linuxDeb",
    platform: "Linux (x86_64)",
    pattern: /\.deb$/,
    description: "unsigned .deb package",
  },
  {
    key: "macosUpdater",
    platform: "macOS (Apple silicon, arm64)",
    pattern: /\.app\.tar\.gz$/,
    description: "signed, notarized and stapled app archive for in-app updates",
  },
];

// The updater signs the macOS app archive, the Windows NSIS installer and the
// Linux AppImage. A .deb is never installed in-app, so it has no updater
// signature and is not listed as an in-app update target.
const SIGNED_UPDATERS = [
  { key: "macosUpdater", platform: "macOS updater archive" },
  { key: "windows", platform: "Windows NSIS installer" },
  { key: "linuxAppImage", platform: "Linux AppImage" },
];

// Targets used by tauri-plugin-updater on the stable channel.
const LATEST_TARGETS = [
  { target: "darwin-aarch64", key: "macosUpdater" },
  { target: "windows-x86_64", key: "windows" },
  { target: "linux-x86_64", key: "linuxAppImage" },
];

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function relative(root, file) {
  return path.relative(root, file) || ".";
}

function fail(message) {
  throw new Error(message);
}

export async function sha256File(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

// Parse the repository URL from Cargo.toml instead of hardcoding the owner.
export function readRepositoryUrl(root = REPO_ROOT) {
  const cargoTomlPath = path.join(root, "Cargo.toml");
  let text;
  try {
    text = fs.readFileSync(cargoTomlPath, "utf8");
  } catch (error) {
    fail(`could not read Cargo.toml: ${error.message}`);
  }
  const section = /^\[workspace\.package\]\s*$([\s\S]*?)(?=^\s*\[)/m.exec(text);
  const body = section ? section[1] : text;
  const match = /^\s*repository\s*=\s*"([^"]+)"/m.exec(body);
  if (!match) fail("Cargo.toml has no workspace.package repository URL");
  return match[1].replace(/\.git$/, "").replace(/\/+$/, "");
}

export function verifyAssets(distDir, version) {
  if (!fs.existsSync(distDir) || !fs.statSync(distDir).isDirectory()) {
    fail(`the dist directory is missing: ${distDir}`);
  }
  const all = fs
    .readdirSync(distDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => name !== "SHA256SUMS" && name !== "latest.json");

  const buckets = {};
  const claimed = new Set();
  for (const expected of EXPECTED) {
    const matches = all.filter((name) => expected.pattern.test(name));
    if (matches.length !== 1) {
      fail(
        `expected exactly one ${expected.platform} ${expected.description} ` +
          `(/${expected.pattern.source}/), found ${matches.length}` +
          (matches.length ? `: ${matches.join(", ")}` : ""),
      );
    }
    const match = matches[0];
    if (!match.includes(version)) {
      fail(`${match} does not carry version ${version}`);
    }
    if (fs.statSync(path.join(distDir, match)).size === 0) {
      fail(`${match} is empty`);
    }
    claimed.add(match);
    if (!buckets[expected.key]) buckets[expected.key] = [];
    buckets[expected.key].push(match);
  }

  const signatures = {};
  for (const signed of SIGNED_UPDATERS) {
    const asset = buckets[signed.key]?.[0];
    if (!asset) fail(`no ${signed.platform} asset was found to verify its signature`);
    const sigName = `${asset}.sig`;
    if (!all.includes(sigName)) {
      fail(`missing updater signature ${sigName} for ${asset}`);
    }
    const signature = fs.readFileSync(path.join(distDir, sigName), "utf8").trim();
    if (signature.length === 0) {
      fail(`updater signature ${sigName} is empty`);
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) {
      fail(`updater signature ${sigName} is not a base64 signature`);
    }
    claimed.add(sigName);
    signatures[signed.key] = { file: sigName, signature };
  }

  const unexpected = all.filter((name) => !claimed.has(name));
  if (unexpected.length > 0) {
    fail(
      `unexpected file(s) in the release directory: ${unexpected.join(", ")}. ` +
        "Only the files listed in scripts/release-assets.mjs are released.",
    );
  }
  return { all: [...all].sort(), buckets, signatures };
}

export function buildLatestJson({
  version,
  tag,
  repository,
  buckets,
  signatures,
  notes,
  pubDate,
}) {
  const platforms = {};
  for (const { target, key } of LATEST_TARGETS) {
    const asset = buckets[key]?.[0];
    if (!asset) fail(`latest.json is missing the asset for ${target}`);
    const signature = signatures?.[key]?.signature;
    if (!signature) fail(`latest.json is missing the signature for ${target}`);
    platforms[target] = {
      signature,
      url: `${repository}/releases/download/${tag}/${asset}`,
    };
  }
  return {
    version,
    notes:
      notes ??
      `tinybots ${version} release notes: ${repository}/releases/tag/${tag}`,
    pub_date: pubDate ?? new Date().toISOString(),
    platforms,
  };
}

export function writeLatestJson(distDir, options) {
  const data = buildLatestJson(options);
  const latestPath = path.join(distDir, "latest.json");
  fs.writeFileSync(latestPath, `${JSON.stringify(data, null, 2)}\n`);
  return { path: latestPath, data };
}

export function verifyLatestJson(distDir, { version, tag, repository, buckets }) {
  const latestPath = path.join(distDir, "latest.json");
  if (!isFile(latestPath)) fail("latest.json is missing from dist");
  let latest;
  try {
    latest = JSON.parse(fs.readFileSync(latestPath, "utf8"));
  } catch (error) {
    fail(`latest.json is not valid JSON: ${error.message}`);
  }
  if (latest.version !== version) {
    fail(`latest.json version is ${latest.version}, expected ${version}`);
  }
  if (typeof latest.pub_date !== "string" || Number.isNaN(Date.parse(latest.pub_date))) {
    fail("latest.json has no valid pub_date");
  }
  if (!latest.platforms || typeof latest.platforms !== "object") {
    fail("latest.json has no platforms object");
  }
  const actualTargets = Object.keys(latest.platforms).sort();
  const expectedTargets = LATEST_TARGETS.map((entry) => entry.target).sort();
  if (JSON.stringify(actualTargets) !== JSON.stringify(expectedTargets)) {
    fail(
      `latest.json lists platforms ${actualTargets.join(", ")}, expected ${expectedTargets.join(", ")}`,
    );
  }
  const prefix = `${repository}/releases/download/${tag}/`;
  for (const { target, key } of LATEST_TARGETS) {
    const entry = latest.platforms[target];
    const asset = buckets[key]?.[0];
    if (!asset) fail(`no release asset was found for ${target}`);
    if (typeof entry.url !== "string" || !entry.url.startsWith(prefix)) {
      fail(`latest.json ${target} URL does not point at ${prefix}`);
    }
    const assetFromUrl = entry.url.slice(prefix.length);
    if (assetFromUrl !== asset) {
      fail(`latest.json ${target} URL points at ${assetFromUrl}, expected ${asset}`);
    }
    if (!isFile(path.join(distDir, assetFromUrl))) {
      fail(`latest.json ${target} URL asset ${assetFromUrl} is missing from dist`);
    }
    const sigPath = path.join(distDir, `${assetFromUrl}.sig`);
    if (!isFile(sigPath)) {
      fail(`latest.json ${target} signature file ${assetFromUrl}.sig is missing from dist`);
    }
    const expectedSignature = fs.readFileSync(sigPath, "utf8").trim();
    if (entry.signature !== expectedSignature) {
      fail(`latest.json ${target} signature does not match ${assetFromUrl}.sig`);
    }
  }
  return latest;
}

export async function writeSums(distDir, files) {
  const lines = [];
  for (const name of [...files].sort()) {
    const digest = await sha256File(path.join(distDir, name));
    lines.push(`${digest}  ${name}`);
  }
  const content = `${lines.join("\n")}\n`;
  fs.writeFileSync(path.join(distDir, "SHA256SUMS"), content);
  return content;
}

function checksumBlock(sums) {
  return ["```text", sums.trimEnd(), "```"].join("\n");
}

export function releaseNotes({ product, version, tag, repository, groups, sums }) {
  const docLink = (file) => `${repository}/blob/${tag}/docs/${file}`;
  const downloadRows = [];
  for (const expected of EXPECTED) {
    if (expected.key === "macosUpdater") continue;
    const names = groups[expected.key] ?? [];
    for (const name of names) {
      downloadRows.push(`| ${expected.platform} | \`${name}\` | ${expected.description} |`);
    }
  }
  const updateAssets = [];
  for (const expected of EXPECTED) {
    if (expected.key === "macosUpdater") {
      updateAssets.push(...(groups[expected.key] ?? []));
    }
  }
  for (const signed of SIGNED_UPDATERS) {
    for (const name of groups[signed.key] ?? []) updateAssets.push(`${name}.sig`);
  }
  updateAssets.push("latest.json");
  const uniqueUpdateAssets = [...new Set(updateAssets)].sort();

  return `# ${product} ${version}

This is the ${product} desktop client for macOS, Windows and Linux, built from
tag \`${tag}\`. It connects to a Hub you run in your own Cloudflare account;
there is no hosted service. The mobile client is the installable PWA built from
\`packages/web\`, not a native iOS or Android app. For the backend and pairing
steps see [docs/self-hosting.md](${docLink("self-hosting.md")}).

## Downloads

| Platform | File | Notes |
| --- | --- | --- |
${downloadRows.join("\n")}

- **macOS**: Apple silicon (arm64) only. Open the dmg and drag ${product} to
  Applications. This build is signed with a Developer ID and notarized; the
  notarization ticket is stapled to both the app and the dmg.
- **Windows**: run the installer. It is per-user and does not ask for
  administrator rights.
- **Linux**: make the AppImage executable and run it, or install the .deb with
  \`sudo apt-get install -y ./<file>.deb\`. The .deb is a preview: screen
  control is offered on X11 only.

The in-app updater also uses these signed update files next to the downloads:
${uniqueUpdateAssets.map((name) => `\`${name}\``).join(", ")}. They are update
metadata and archives, not separate installers.

## Windows: the installer is unsigned

This installer is **not code-signed**. Windows SmartScreen will show
**Windows protected your PC** and may block the first run. The build is
otherwise the normal release build.

If you choose to run it, click **More info**, check that the file name and the
SHA-256 below match this page, then click **Run anyway**. Do not turn
SmartScreen off globally. A code-signing certificate is not available for this
release yet; it is on the list of what the project still needs.

## Check the download before you install

\`SHA256SUMS\` sits next to the files above. Verify the file you downloaded:

\`\`\`sh
# macOS or Linux, from the directory that contains the download
shasum -a 256 -c SHA256SUMS
# or on Linux
sha256sum -c SHA256SUMS
\`\`\`

On Windows PowerShell, compare the printed hash with the matching line:

\`\`\`powershell
Get-FileHash .\\<file> -Algorithm SHA256
\`\`\`

${checksumBlock(sums)}

The macOS app is signed and notarized. The Windows and Linux packages are not
code-signed; the checksums are the integrity check for those files.

## Mobile

There is no native mobile app in this release and no mobile build target. Open
your self-hosted Hub in a phone browser and use **Share → Add to Home Screen**
to install the PWA. It is the same web client that ships in this tag.

## Automatic updates

${product} ${version} and later check the stable channel shortly after launch
and every few hours, and the tray has **Check for updates**. When a new version
exists the app shows its version and only installs when you choose **Install
and restart**; **Later** keeps the current version until you choose to update.
macOS arm64 and Windows (NSIS) update in place, and Linux updates in place only
for the AppImage. A .deb install is updated with your package manager and is
not offered an in-app install. Updates keep your pairing credentials and local
data, and the macOS app keeps the same bundle ID and signing identity so its
permissions stay in place.

**If you have 0.1.0, install ${version} by hand once.** 0.1.0 has no updater;
after this manual upgrade, later releases update inside the app.

## Upgrade and roll back

There is no automatic rollback command, database downgrade or data restore.
Keep the previous installer or dmg if you may need to go back. Read
[docs/upgrade.md](${docLink("upgrade.md")}) before you upgrade.

## Limits of this build

- macOS is Apple silicon (arm64) only. There is no Intel or universal build.
- Windows and Linux are unsigned. Linux code signing is not part of the
  project; the SHA-256 checksums are the verification path.
- No native iOS or Android app is built or published.
`;
}

async function main(argv = process.argv.slice(2)) {
  const options = {
    dist: path.join(ROOT, "dist"),
    notesOut: path.join(ROOT, "release-notes.md"),
    tag: null,
    root: REPO_ROOT,
    verifyLatest: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dist") {
      options.dist = path.resolve(argv[index + 1] ?? "");
      index += 1;
    } else if (arg === "--notes-out") {
      options.notesOut = path.resolve(argv[index + 1] ?? "");
      index += 1;
    } else if (arg === "--tag") {
      options.tag = argv[index + 1];
      index += 1;
    } else if (arg === "--root") {
      options.root = path.resolve(argv[index + 1] ?? "");
      index += 1;
    } else if (arg === "--verify-latest") {
      options.verifyLatest = true;
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/release-assets.mjs [--dist dist] [--tag v0.2.0] " +
          "[--notes-out release-notes.md] [--verify-latest]",
      );
      return 0;
    } else {
      console.error(`Error: unknown argument ${arg}`);
      return 2;
    }
  }

  try {
    const identity = readReleaseIdentity(options.root);
    const tag = assertTagMatches(options.tag ?? `v${identity.version}`, identity.version);
    const repository = readRepositoryUrl(options.root);
    const { all, buckets, signatures } = verifyAssets(options.dist, identity.version);

    if (options.verifyLatest) {
      verifyLatestJson(options.dist, {
        version: identity.version,
        tag,
        repository,
        buckets,
      });
      console.log(`latest.json lists every platform for ${identity.productName} ${identity.version} (${tag})`);
      for (const { target, key } of LATEST_TARGETS) {
        console.log(`  ${target}: ${buckets[key][0]}`);
      }
      return 0;
    }

    const { data: latest } = writeLatestJson(options.dist, {
      version: identity.version,
      tag,
      repository,
      buckets,
      signatures,
      pubDate: process.env.RELEASE_PUB_DATE || undefined,
    });
    verifyLatestJson(options.dist, {
      version: identity.version,
      tag,
      repository,
      buckets,
    });
    const releaseFiles = fs
      .readdirSync(options.dist, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => name !== "SHA256SUMS")
      .sort();
    const sums = await writeSums(options.dist, releaseFiles);
    const notes = releaseNotes({
      product: identity.productName,
      version: identity.version,
      tag,
      repository,
      groups: buckets,
      sums,
    });
    fs.mkdirSync(path.dirname(options.notesOut), { recursive: true });
    fs.writeFileSync(options.notesOut, notes);

    console.log(`${identity.productName} ${identity.version} (${tag})`);
    for (const name of releaseFiles) console.log(`  ${name}`);
    console.log(`  SHA256SUMS`);
    console.log(`latest.json version ${latest.version}, ${Object.keys(latest.platforms).length} platforms`);
    console.log(`Release notes: ${relative(options.root, options.notesOut)}`);
    return 0;
  } catch (error) {
    console.error(`Error: ${error.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then((code) => {
    process.exitCode = code;
  });
}
