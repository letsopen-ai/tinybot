import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CRATE_DIR,
  ROOT,
  copyLicences,
  noticesFileFor,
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

test("each platform has its own committed notices file", () => {
  const expected = {
    macos: path.join(CRATE_DIR, "THIRD_PARTY_NOTICES.md"),
    windows: path.join(CRATE_DIR, "packaging", "windows", "THIRD_PARTY_NOTICES.md"),
    linux: path.join(CRATE_DIR, "packaging", "linux", "THIRD_PARTY_NOTICES.md"),
  };
  for (const [platform, file] of Object.entries(expected)) {
    assert.equal(noticesFileFor(platform), file);
    assert.ok(fs.existsSync(file), `${platform} notices should exist`);
    const content = fs.readFileSync(file, "utf8");
    assert.match(content, /^# tinybots desktop node \(.+\) third-party notices$/m);
    assert.match(content, /^## License texts$/m);
    assert.doesNotMatch(content, /^## Packages without a bundled license text$/m);
  }
  assert.throws(() => noticesFileFor("freebsd"), /unknown platform/);
});

test("packaging copies the notices for its own platform", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-notices-test-"));
  const release = path.join(temp, "release");
  fs.mkdirSync(release, { recursive: true });
  fs.writeFileSync(path.join(release, "LICENSE"), "driver license\n");
  fs.writeFileSync(path.join(release, "THIRD_PARTY_NOTICES.md"), "driver notices\n");
  try {
    for (const platform of ["macos", "windows", "linux"]) {
      const dest = path.join(temp, platform);
      copyLicences(release, dest, platform);
      assert.equal(
        fs.readFileSync(path.join(dest, "THIRD_PARTY_NOTICES.md"), "utf8"),
        fs.readFileSync(noticesFileFor(platform), "utf8"),
        `${platform} package should carry its own notices`,
      );
      assert.ok(fs.existsSync(path.join(dest, "cua-driver-LICENSE")));
      assert.ok(fs.existsSync(path.join(dest, "cua-driver-THIRD_PARTY_NOTICES.md")));
      assert.ok(fs.existsSync(path.join(dest, "FONT-LICENSE.txt")));
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("the Windows NSIS installer handles Tauri passive/update relaunch arguments", () => {
  const nsi = fs.readFileSync(
    path.join(CRATE_DIR, "packaging", "windows", "tinybots.nsi"),
    "utf8",
  );
  // Tauri passes /P /UPDATE /R /ARGS (or /S for quiet), and expects the
  // installer to skip wizard pages, auto-close and relaunch with the args.
  for (const needle of [
    '"/P"',
    '"/UPDATE"',
    '"/R"',
    '"/ARGS"',
    "SkipIfPassive",
    "SetAutoClose true",
    "Function .onInstSuccess",
    "${OrIf} $UpdateMode = 1",
    "${StrStr} $ArgsTail $InstallerArgs \"/ARGS\"",
    'StrCpy $LaunchArgs $InstallerArgs "" $ArgsOffset',
    'Exec \'"$INSTDIR\\tinybots.exe" $LaunchArgs\'',
  ]) {
    assert.ok(nsi.includes(needle), `tinybots.nsi is missing ${needle}`);
  }
  // /ARGS must be taken as the raw remainder, not through GetOptions which
  // strips matching outer quotes and breaks arguments containing spaces.
  const getOptionsArgs = nsi
    .split("\n")
    .filter((line) => line.includes("GetOptions") && line.includes('"/ARGS"'));
  assert.deepEqual(getOptionsArgs, []);
});
