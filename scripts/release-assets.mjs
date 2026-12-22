#!/usr/bin/env node
// Verify the release assets built by the per-platform jobs, write SHA256SUMS,
// and generate the GitHub Release body.
//
// Usage:
//   node scripts/release-assets.mjs --dist dist --tag v0.1.0 --notes-out release-notes.md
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
    .filter((name) => name !== "SHA256SUMS");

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
    claimed.add(match);
    if (!buckets[expected.key]) buckets[expected.key] = [];
    buckets[expected.key].push(match);
  }

  const unexpected = all.filter((name) => !claimed.has(name));
  if (unexpected.length > 0) {
    fail(
      `unexpected file(s) in the release directory: ${unexpected.join(", ")}. ` +
        "Only the files listed in scripts/release-assets.mjs are released.",
    );
  }
  for (const name of all) {
    if (fs.statSync(path.join(distDir, name)).size === 0) {
      fail(`${name} is empty`);
    }
  }
  return { all, buckets };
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
    const names = groups[expected.key] ?? [];
    for (const name of names) {
      downloadRows.push(`| ${expected.platform} | \`${name}\` | ${expected.description} |`);
    }
  }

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

## Upgrade and roll back

There is no automatic updater on any platform: install each release yourself.
There is no rollback command, database downgrade or data restore. Read
[docs/upgrade.md](${docLink("upgrade.md")}) before you upgrade, and keep the
previous installer or dmg if you may need to go back.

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
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/release-assets.mjs [--dist dist] [--tag v0.1.0] " +
          "[--notes-out release-notes.md]",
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
    const { all, buckets } = verifyAssets(options.dist, identity.version);
    const sums = await writeSums(options.dist, all);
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
    for (const name of all.sort()) console.log(`  ${name}`);
    console.log(`  SHA256SUMS`);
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
