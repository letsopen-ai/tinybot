import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  dmgSigningArguments,
  formatCodesignFailure,
  signTargetArguments,
  signingIdentity,
} from "../package-macos.mjs";

const IDENTITY = "Developer ID Application: Example Corp (EXAMPLE123)";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-signing-test-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("ad-hoc signing stays the default and has no keychain argument", () => {
  const signing = signingIdentity({});
  assert.deepEqual(signing, { adHoc: true, identity: "-", keychain: null });
  assert.deepEqual(signTargetArguments("tinybots.app", signing), [
    "--force",
    "--sign",
    "-",
    "--timestamp=none",
    "tinybots.app",
  ]);
});

test("identity without APPLE_SIGNING_KEYCHAIN keeps the existing arguments", () => {
  const signing = signingIdentity({ APPLE_SIGNING_IDENTITY: IDENTITY });
  assert.deepEqual(signing, { adHoc: false, identity: IDENTITY, keychain: null });
  const args = signTargetArguments("tinybots.app", signing);
  assert.equal(args.includes("--keychain"), false);
  assert.deepEqual(dmgSigningArguments("tinybots.dmg", signing), [
    "--force",
    "--sign",
    IDENTITY,
    "--timestamp",
    "tinybots.dmg",
  ]);
});

test("APPLE_SIGNING_KEYCHAIN is passed to driver, app and dmg signing", () => {
  withTempDir((dir) => {
    const keychain = path.join(dir, "signing.keychain-db");
    fs.writeFileSync(keychain, "fake keychain placeholder");
    const signing = signingIdentity({
      APPLE_SIGNING_IDENTITY: IDENTITY,
      APPLE_SIGNING_KEYCHAIN: keychain,
    });
    assert.equal(signing.adHoc, false);
    assert.equal(signing.identity, IDENTITY);
    assert.equal(signing.keychain, keychain);

    const appArgs = signTargetArguments("tinybots.app", signing);
    const driverArgs = signTargetArguments("Contents/Helpers/cua-driver", signing);
    const dmgArgs = dmgSigningArguments("tinybots.dmg", signing);
    for (const args of [appArgs, driverArgs, dmgArgs]) {
      const index = args.indexOf("--keychain");
      assert.notEqual(index, -1, `expected --keychain in ${args.join(" ")}`);
      assert.equal(args[index + 1], keychain);
    }
    assert.deepEqual(appArgs, [
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      "--entitlements",
      appArgs[5],
      "--sign",
      IDENTITY,
      "--keychain",
      keychain,
      "tinybots.app",
    ]);
    assert.deepEqual(dmgArgs, [
      "--force",
      "--sign",
      IDENTITY,
      "--timestamp",
      "--keychain",
      keychain,
      "tinybots.dmg",
    ]);
  });
});

test("APPLE_SIGNING_KEYCHAIN without an identity fails early without printing the path", () => {
  withTempDir((dir) => {
    const keychain = path.join(dir, "signing.keychain-db");
    fs.writeFileSync(keychain, "fake keychain placeholder");
    assert.throws(
      () => signingIdentity({ APPLE_SIGNING_KEYCHAIN: keychain }),
      (error) => {
        assert.match(error.message, /APPLE_SIGNING_KEYCHAIN requires APPLE_SIGNING_IDENTITY/);
        assert.equal(error.message.includes(keychain), false);
        assert.equal(error.message.includes(dir), false);
        return true;
      },
    );
    assert.throws(
      () =>
        signingIdentity({
          APPLE_SIGNING_IDENTITY: "-",
          APPLE_SIGNING_KEYCHAIN: keychain,
        }),
      /APPLE_SIGNING_KEYCHAIN requires APPLE_SIGNING_IDENTITY/,
    );
  });
});

test("APPLE_SIGNING_KEYCHAIN pointing at a missing file fails early without printing the path", () => {
  withTempDir((dir) => {
    const missing = path.join(dir, "missing.keychain-db");
    assert.throws(
      () =>
        signingIdentity({
          APPLE_SIGNING_IDENTITY: IDENTITY,
          APPLE_SIGNING_KEYCHAIN: missing,
        }),
      (error) => {
        assert.match(error.message, /APPLE_SIGNING_KEYCHAIN does not point to an existing keychain file/);
        assert.equal(error.message.includes(missing), false);
        assert.equal(error.message.includes(dir), false);
        return true;
      },
    );
  });
});

test("errSecInternalComponent failures add a locked-keychain hint", () => {
  const keychain = path.join(os.tmpdir(), "tinybots-example", "signing.keychain-db");
  const output =
    `tinybots.app: errSecInternalComponent\n${keychain}: user interaction is not allowed`;
  const message = formatCodesignFailure(1, output, {
    APPLE_SIGNING_KEYCHAIN: keychain,
  });
  assert.match(message, /codesign failed with exit code 1/);
  assert.match(message, /errSecInternalComponent/);
  assert.match(message, /keychain is locked/);
  assert.match(message, /Unlock it in Keychain Access/);
  assert.equal(message.includes(keychain), false);
});

test("other codesign failures do not add the locked-keychain hint", () => {
  const message = formatCodesignFailure(1, "tinybots.app: code object is not signed at all");
  assert.match(message, /code object is not signed at all/);
  assert.equal(/keychain is locked/.test(message), false);
});
