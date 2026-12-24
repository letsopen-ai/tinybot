import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildLatestJson,
  releaseNotes,
  verifyAssets,
  verifyLatestJson,
  writeLatestJson,
  writeSums,
} from "../release-assets.mjs";

const VERSION = "0.2.0";
const TAG = "v0.2.0";
const REPOSITORY = "https://github.com/example/tinybots";
const SIGNATURES = {
  mac: "bWFjLXNpZ25hdHVyZQ==",
  windows: "d2luZG93cy1zaWduYXR1cmU=",
  linux: "bGludXgtc2lnbmF0dXJl",
};

function withDistInto(dir) {
  const files = {
    [`tinybots_${VERSION}_aarch64.dmg`]: "dmg",
    [`tinybots_${VERSION}_aarch64.app.tar.gz`]: "app archive",
    [`tinybots_${VERSION}_x86_64-setup.exe`]: "setup",
    [`tinybots_${VERSION}_amd64.deb`]: "deb",
    [`tinybots_${VERSION}_x86_64.AppImage`]: "appimage",
  };
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  fs.writeFileSync(path.join(dir, `tinybots_${VERSION}_aarch64.app.tar.gz.sig`), SIGNATURES.mac);
  fs.writeFileSync(path.join(dir, `tinybots_${VERSION}_x86_64-setup.exe.sig`), SIGNATURES.windows);
  fs.writeFileSync(path.join(dir, `tinybots_${VERSION}_x86_64.AppImage.sig`), SIGNATURES.linux);
}

function withDist(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-release-assets-test-"));
  try {
    withDistInto(dir);
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("verifyAssets requires updater archives and signatures for the shipping targets", () => {
  withDist((dir) => {
    const { all, buckets, signatures } = verifyAssets(dir, VERSION);
    assert.deepEqual(buckets.macos, [`tinybots_${VERSION}_aarch64.dmg`]);
    assert.deepEqual(buckets.macosUpdater, [`tinybots_${VERSION}_aarch64.app.tar.gz`]);
    assert.deepEqual(buckets.windows, [`tinybots_${VERSION}_x86_64-setup.exe`]);
    assert.deepEqual(buckets.linuxAppImage, [`tinybots_${VERSION}_x86_64.AppImage`]);
    assert.equal(signatures.windows.signature, SIGNATURES.windows);
    assert.ok(all.includes(`tinybots_${VERSION}_x86_64-setup.exe.sig`));
    assert.equal(all.includes(`tinybots_${VERSION}_amd64.deb.sig`), false);
  });
});

test("verifyAssets rejects a missing signature, empty signature or unexpected file", () => {
  withDist((dir) => {
    fs.rmSync(path.join(dir, `tinybots_${VERSION}_x86_64.AppImage.sig`));
    assert.throws(() => verifyAssets(dir, VERSION), /missing updater signature/);
  });
  withDist((dir) => {
    fs.writeFileSync(path.join(dir, `tinybots_${VERSION}_amd64.deb.sig`), SIGNATURES.linux);
    assert.throws(() => verifyAssets(dir, VERSION), /unexpected file/);
  });
  withDist((dir) => {
    fs.writeFileSync(path.join(dir, `tinybots_${VERSION}_x86_64-setup.exe.sig`), "");
    assert.throws(() => verifyAssets(dir, VERSION), /signature .* is empty/);
  });
  withDist((dir) => {
    fs.rmSync(path.join(dir, `tinybots_${VERSION}_aarch64.app.tar.gz`));
    assert.throws(() => verifyAssets(dir, VERSION), /macOS \(Apple silicon, arm64\)/);
  });
});

test("latest.json lists all three platforms with matching assets and signatures", () => {
  withDist((dir) => {
    const { buckets, signatures } = verifyAssets(dir, VERSION);
    const { data } = writeLatestJson(dir, {
      version: VERSION,
      tag: TAG,
      repository: REPOSITORY,
      buckets,
      signatures,
      pubDate: "2026-12-23T00:00:00.000Z",
    });
    assert.deepEqual(Object.keys(data.platforms).sort(), [
      "darwin-aarch64",
      "linux-x86_64",
      "windows-x86_64",
    ]);
    assert.equal(data.platforms["darwin-aarch64"].signature, SIGNATURES.mac);
    assert.equal(
      data.platforms["darwin-aarch64"].url,
      `${REPOSITORY}/releases/download/${TAG}/tinybots_${VERSION}_aarch64.app.tar.gz`,
    );
    assert.equal(data.platforms["windows-x86_64"].signature, SIGNATURES.windows);
    assert.equal(data.platforms["linux-x86_64"].signature, SIGNATURES.linux);

    const verified = verifyLatestJson(dir, {
      version: VERSION,
      tag: TAG,
      repository: REPOSITORY,
      buckets,
    });
    assert.equal(verified.version, VERSION);

  });
});

test("SHA256SUMS covers latest.json and the updater signatures", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-sums-test-"));
  try {
    withDistInto(dir);
    const { buckets, signatures } = verifyAssets(dir, VERSION);
    writeLatestJson(dir, {
      version: VERSION,
      tag: TAG,
      repository: REPOSITORY,
      buckets,
      signatures,
      pubDate: "2026-12-23T00:00:00.000Z",
    });
    const files = fs.readdirSync(dir).filter((name) => name !== "SHA256SUMS");
    const sums = await writeSums(dir, files);
    assert.match(sums, /latest\.json/);
    assert.match(sums, /tinybots_0\.2\.0_aarch64\.app\.tar\.gz\.sig/);
    assert.match(sums, /tinybots_0\.2\.0_x86_64-setup\.exe\.sig/);
    assert.match(sums, /tinybots_0\.2\.0_x86_64\.AppImage\.sig/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("verifyLatestJson rejects a tampered signature, URL or missing platform", () => {
  withDist((dir) => {
    const { buckets, signatures } = verifyAssets(dir, VERSION);
    writeLatestJson(dir, {
      version: VERSION,
      tag: TAG,
      repository: REPOSITORY,
      buckets,
      signatures,
      pubDate: "2026-12-23T00:00:00.000Z",
    });
    const latestPath = path.join(dir, "latest.json");
    const original = JSON.parse(fs.readFileSync(latestPath, "utf8"));

    const badSig = structuredClone(original);
    badSig.platforms["windows-x86_64"].signature = "dGFtcGVyZWQ=";
    fs.writeFileSync(latestPath, JSON.stringify(badSig));
    assert.throws(
      () => verifyLatestJson(dir, { version: VERSION, tag: TAG, repository: REPOSITORY, buckets }),
      /signature does not match/,
    );

    const badUrl = structuredClone(original);
    badUrl.platforms["linux-x86_64"].url = "https://example.com/other.AppImage";
    fs.writeFileSync(latestPath, JSON.stringify(badUrl));
    assert.throws(
      () => verifyLatestJson(dir, { version: VERSION, tag: TAG, repository: REPOSITORY, buckets }),
      /URL does not point at/,
    );

    const missing = structuredClone(original);
    delete missing.platforms["darwin-aarch64"];
    fs.writeFileSync(latestPath, JSON.stringify(missing));
    assert.throws(
      () => verifyLatestJson(dir, { version: VERSION, tag: TAG, repository: REPOSITORY, buckets }),
      /lists platforms/,
    );
  });
});

test("buildLatestJson refuses to invent a signature or asset URL", () => {
  assert.throws(
    () =>
      buildLatestJson({
        version: VERSION,
        tag: TAG,
        repository: REPOSITORY,
        buckets: { windows: ["installer.exe"] },
        signatures: {},
      }),
    /missing the asset for darwin-aarch64/,
  );
});

test("release notes explain automatic updates and the one-time 0.1.0 upgrade", () => {
  const sums = `${"0".repeat(64)}  tinybots_${VERSION}_x86_64-setup.exe\n`;
  const notes = releaseNotes({
    product: "tinybots",
    version: VERSION,
    tag: TAG,
    repository: REPOSITORY,
    groups: {
      macos: [`tinybots_${VERSION}_aarch64.dmg`],
      macosUpdater: [`tinybots_${VERSION}_aarch64.app.tar.gz`],
      windows: [`tinybots_${VERSION}_x86_64-setup.exe`],
      linuxAppImage: [`tinybots_${VERSION}_x86_64.AppImage`],
      linuxDeb: [`tinybots_${VERSION}_amd64.deb`],
    },
    sums,
  });
  assert.match(notes, /Automatic updates/);
  assert.match(notes, /0\.2\.0 and later check the stable channel/);
  assert.match(notes, /If you have 0\.1\.0, install 0\.2\.0 by hand once/);
  assert.match(notes, /\.deb install is updated with your package manager/);
  assert.match(notes, /latest\.json/);
  assert.equal(/no automatic updater/i.test(notes), false);
});
