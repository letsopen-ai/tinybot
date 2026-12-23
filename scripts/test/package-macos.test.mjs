import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  dmgSigningArguments,
  formatCodesignFailure,
  notarize,
  notarizeAndStaple,
  signTargetArguments,
  signingIdentity,
  updaterArchiveName,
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

function recordingCapture(failure) {
  const calls = [];
  const capture = (command, args, options) => {
    calls.push({ command, args, options });
    if (failure && failure(command, args)) {
      return { ok: false, status: 1, output: "simulated failure" };
    }
    return { ok: true, status: 0, output: "" };
  };
  return { calls, capture };
}

test("app notarization submits the zip and staples and validates the app", () => {
  const zip = path.join(os.tmpdir(), "tinybots-notarize.zip");
  const app = path.join(os.tmpdir(), "tinybots.app");
  const creds = { provided: true, args: ["--keychain-profile", "tinybots"] };
  const { calls, capture } = recordingCapture();
  notarizeAndStaple(zip, app, "tinybots.app", creds, capture);

  assert.deepEqual(
    calls.map((call) => [call.command, ...call.args]),
    [
      ["xcrun", "notarytool", "submit", zip, "--keychain-profile", "tinybots", "--wait"],
      ["xcrun", "stapler", "staple", app],
      ["xcrun", "stapler", "validate", app],
    ],
  );
  for (const call of calls) {
    if (call.args[0] === "stapler") {
      assert.equal(call.args.some((arg) => /\.zip$/i.test(arg)), false);
    }
  }
});

test("dmg notarization still submits, staples and validates the dmg", () => {
  const dmg = path.join(os.tmpdir(), "tinybots_0.1.0_aarch64.dmg");
  const creds = { provided: true, args: ["--keychain-profile", "tinybots"] };
  const { calls, capture } = recordingCapture();
  notarize(dmg, "the tinybots dmg", creds, capture);

  assert.deepEqual(
    calls.map((call) => [call.command, ...call.args]),
    [
      ["xcrun", "notarytool", "submit", dmg, "--keychain-profile", "tinybots", "--wait"],
      ["xcrun", "stapler", "staple", dmg],
      ["xcrun", "stapler", "validate", dmg],
    ],
  );
});

test("a zip is never handed to stapler", () => {
  const zip = path.join(os.tmpdir(), "tinybots-notarize.zip");
  const creds = { provided: true, args: ["--keychain-profile", "tinybots"] };
  const { calls, capture } = recordingCapture();
  assert.throws(
    () => notarize(zip, "tinybots.app", creds, capture),
    /Cannot staple tinybots\.app: stapler cannot staple a zip archive/,
  );
  assert.equal(calls.length, 0);
});

test("app notarization stops on submit failure without stapling", () => {
  const zip = path.join(os.tmpdir(), "tinybots-notarize.zip");
  const app = path.join(os.tmpdir(), "tinybots.app");
  const creds = { provided: true, args: ["--keychain-profile", "tinybots"] };
  const { calls, capture } = recordingCapture(
    (command, args) => command === "xcrun" && args[0] === "notarytool",
  );
  assert.throws(
    () => notarizeAndStaple(zip, app, "tinybots.app", creds, capture),
    /Notarization failed for tinybots\.app \(exit code 1\):\nsimulated failure/,
  );
  assert.equal(calls.some((call) => call.args[0] === "stapler"), false);
});

test("staple and validate failures stay hard failures", () => {
  const zip = path.join(os.tmpdir(), "tinybots-notarize.zip");
  const app = path.join(os.tmpdir(), "tinybots.app");
  const creds = { provided: true, args: ["--keychain-profile", "tinybots"] };
  const stapleFailure = recordingCapture(
    (command, args) => command === "xcrun" && args[0] === "stapler" && args[1] === "staple",
  );
  assert.throws(
    () => notarizeAndStaple(zip, app, "tinybots.app", creds, stapleFailure.capture),
    /Could not staple tinybots\.app: simulated failure/,
  );
  const validateFailure = recordingCapture(
    (command, args) => command === "xcrun" && args[0] === "stapler" && args[1] === "validate",
  );
  assert.throws(
    () => notarizeAndStaple(zip, app, "tinybots.app", creds, validateFailure.capture),
    /Stapled ticket did not validate for tinybots\.app: simulated failure/,
  );
});

test("the macOS updater archive carries the version and sits beside its signature", () => {
  assert.equal(updaterArchiveName("0.2.0"), "tinybots_0.2.0_aarch64.app.tar.gz");
});
