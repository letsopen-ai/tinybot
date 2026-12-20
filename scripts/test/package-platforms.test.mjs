import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  CRATE_DIR,
  ROOT,
  readPin,
  validatePin,
} from "../cua-driver-release.mjs";

const HOST_RS = path.join(CRATE_DIR, "src", "screen", "host.rs");

function rustConstant(name) {
  const source = fs.readFileSync(HOST_RS, "utf8");
  const match = new RegExp(`pub const ${name}: &str =\\s*"([0-9a-f]{64})"`).exec(source);
  assert.ok(match, `host.rs should define ${name}`);
  return match[1];
}

test("both platform pins target the same pinned cua-driver revision", () => {
  const windows = readPin("windows", "x86_64");
  const linux = readPin("linux", "x86_64");
  assert.equal(windows.tag, "cua-driver-rs-v0.77.1");
  assert.equal(linux.tag, windows.tag);
  assert.equal(linux.version, windows.version);
  assert.equal(linux.commit, windows.commit);
  assert.match(windows.sha256, /^[0-9a-f]{64}$/);
  assert.match(linux.sha256, /^[0-9a-f]{64}$/);
});

test("the Rust self-check constants match the pin files", () => {
  const windows = readPin("windows", "x86_64");
  const linux = readPin("linux", "x86_64");
  assert.equal(
    rustConstant("PINNED_DRIVER_SHA256_WINDOWS_X86_64"),
    windows.files["cua-driver.exe"],
  );
  assert.equal(
    rustConstant("PINNED_DRIVER_SHA256_LINUX_X86_64"),
    linux.files["cua-driver"],
  );
});

test("a pin with a bad digest or a path in a file name is rejected", () => {
  const pin = readPin("linux", "x86_64");
  assert.throws(
    () => validatePin({ ...pin, sha256: "not-a-digest" }, "linux", "x86_64"),
    /sha256/,
  );
  assert.throws(
    () => validatePin({ ...pin, platform: "windows" }, "linux", "x86_64"),
    /targets/,
  );
  assert.throws(
    () =>
      validatePin(
        { ...pin, files: { "../cua-driver": pin.files["cua-driver"] } },
        "linux",
        "x86_64",
      ),
    /plain file name/,
  );
});
