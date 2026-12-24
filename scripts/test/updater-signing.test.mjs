import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  signaturePathFor,
  signingEnvironment,
  signUpdaterArtifact,
  updaterSigningConfigured,
} from "../updater-signing.mjs";

test("updater signing is configured only when a key or key path is set", () => {
  assert.equal(updaterSigningConfigured({}), false);
  assert.equal(updaterSigningConfigured({ TAURI_SIGNING_PRIVATE_KEY: "  " }), false);
  assert.equal(updaterSigningConfigured({ TAURI_SIGNING_PRIVATE_KEY: "key" }), true);
  assert.equal(updaterSigningConfigured({ TAURI_SIGNING_PRIVATE_KEY_PATH: "/tmp/key" }), true);
});

test("the signing environment never passes both conflicting key variables", () => {
  const fromKey = signingEnvironment({
    TAURI_SIGNING_PRIVATE_KEY: "key-content",
    TAURI_SIGNING_PRIVATE_KEY_PATH: "/tmp/key",
    OTHER: "kept",
  });
  assert.equal(fromKey.TAURI_SIGNING_PRIVATE_KEY, "key-content");
  assert.equal(fromKey.TAURI_SIGNING_PRIVATE_KEY_PATH, undefined);
  assert.equal(fromKey.OTHER, "kept");

  const fromPath = signingEnvironment({
    TAURI_SIGNING_PRIVATE_KEY_PATH: "/tmp/key",
    TAURI_SIGNING_PRIVATE_KEY: "",
  });
  assert.equal(fromPath.TAURI_SIGNING_PRIVATE_KEY_PATH, "/tmp/key");
  assert.equal(fromPath.TAURI_SIGNING_PRIVATE_KEY, undefined);
});

test("signature paths sit beside the artifact", () => {
  assert.equal(
    signaturePathFor("/tmp/tinybots_0.2.0_x86_64-setup.exe"),
    "/tmp/tinybots_0.2.0_x86_64-setup.exe.sig",
  );
  assert.equal(
    signaturePathFor("/tmp/tinybots_0.2.0_aarch64.app.tar.gz"),
    "/tmp/tinybots_0.2.0_aarch64.app.tar.gz.sig",
  );
});

test("the updater config pins the stable channel and requires signed versions", () => {
  const config = JSON.parse(
    fs.readFileSync(
      path.join(import.meta.dirname, "..", "..", "crates", "tinybots-node", "tauri.conf.json"),
      "utf8",
    ),
  );
  assert.equal(config.plugins.updater.requireSignedVersion, true);
  assert.deepEqual(config.plugins.updater.endpoints, [
    "https://github.com/letsopen-ai/tinybots/releases/latest/download/latest.json",
  ]);
  assert.match(config.plugins.updater.pubkey, /^[A-Za-z0-9+/]+={0,2}$/);
});

test("a missing key skips signing for local builds but fails when required", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-updater-sign-test-"));
  try {
    const artifact = path.join(dir, "tinybots_0.2.0_amd64.AppImage");
    fs.writeFileSync(artifact, "placeholder");
    assert.equal(
      signUpdaterArtifact(artifact, "0.2.0", { env: {}, log: () => {} }),
      null,
    );
    assert.throws(
      () =>
        signUpdaterArtifact(artifact, "0.2.0", {
          env: {},
          allowMissingKey: false,
          log: () => {},
        }),
      /Updater signing material is missing/,
    );
    assert.throws(
      () =>
        signUpdaterArtifact(path.join(dir, "missing"), "0.2.0", {
          env: { TAURI_SIGNING_PRIVATE_KEY: "key" },
          log: () => {},
        }),
      /cannot sign missing updater artifact/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
