import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compareToolInventories,
  expectedAssetName,
  findUpdate,
  isStableDriverRelease,
  parseAssetDigest,
  parseDescribeOutput,
  renderIssueBody,
  renderToolDiff,
  verifyDigest,
} from "../cua-driver-followup.mjs";

const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fixtures",
  "cua-driver-followup",
);

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8"));
}

test("no update when the pin is current", () => {
  const { pin, releases } = fixture("releases-no-update.json");
  assert.equal(findUpdate(releases, pin), null);
});

test("update when a newer stable release exists", () => {
  const { pin, releases, expected } = fixture("releases-update.json");
  const update = findUpdate(releases, pin);
  assert.ok(update, "expected a newer stable release");
  assert.equal(update.release.tag_name, expected.tag);
  assert.equal(
    `${update.version.major}.${update.version.minor}.${update.version.patch}`,
    expected.version,
  );
  assert.equal(expectedAssetName(expected.version), expected.asset);
  const asset = update.release.assets.find((entry) => entry.name === expected.asset);
  assert.ok(asset);
  assert.equal(parseAssetDigest(asset), expected.sha256);
});

test("pre-releases and drafts are ignored", () => {
  const { pin, releases } = fixture("releases-prerelease.json");
  assert.equal(findUpdate(releases, pin), null);
  for (const release of releases.filter((entry) => entry.draft || entry.prerelease)) {
    if (release.tag_name === "cua-driver-rs-v0.76.7") continue;
    assert.equal(isStableDriverRelease(release), false);
  }
});

test("wrong digest is rejected", () => {
  const { release, archiveSha256 } = fixture("releases-wrong-digest.json");
  const asset = release.assets[0];
  const expected = parseAssetDigest(asset);
  assert.throws(
    () => verifyDigest(expected, archiveSha256, asset.name),
    /SHA-256 mismatch: expected .* got /,
  );
  assert.doesNotThrow(() => verifyDigest(expected, expected, asset.name));
});

test("changed tools report added, removed, descriptions and schema changes", () => {
  const oldTools = fixture("tools-old.json");
  const newTools = fixture("tools-new.json");
  const diff = compareToolInventories(oldTools, newTools);
  assert.equal(diff.oldCount, 3);
  assert.equal(diff.newCount, 3);
  assert.deepEqual(diff.added, ["added_tool"]);
  assert.deepEqual(diff.removed, ["removed_tool"]);
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.changed[0].name, "click");
  assert.equal(diff.changed[0].descriptionChanged, true);
  assert.equal(diff.changed[0].schemaChanged, true);
  assert.ok(diff.changed[0].schemaChanges.includes("property element_token added"));
  assert.ok(diff.changed[0].schemaChanges.includes("property x removed"));

  const rendered = renderToolDiff(diff);
  assert.match(rendered, /Added \(1\)/);
  assert.match(rendered, /- `added_tool`/);
  assert.match(rendered, /Removed \(1\)/);
  assert.match(rendered, /- `removed_tool`/);
  assert.match(rendered, /Changed \(1\)/);
  assert.match(rendered, /`click`: description changed; schema changed/);
});

test("describe output parses description and schema without macOS permissions", () => {
  const parsed = parseDescribeOutput(
    "click",
    [
      "name: click",
      "",
      "description:",
      "Click a target pid.",
      "",
      "input_schema:",
      '{"properties":{"pid":{"type":"integer"}},"type":"object"}',
      "",
    ].join("\n"),
  );
  assert.equal(parsed.name, "click");
  assert.equal(parsed.description, "Click a target pid.");
  assert.deepEqual(parsed.inputSchema, {
    properties: { pid: { type: "integer" } },
    type: "object",
  });
});

test("issue body contains the release, build result, and tool diff", () => {
  const { pin, releases } = fixture("releases-update.json");
  const update = findUpdate(releases, pin);
  const diff = compareToolInventories(fixture("tools-old.json"), fixture("tools-new.json"));
  const body = renderIssueBody({
    pin,
    update: {
      tag: update.release.tag_name,
      version: "0.76.8",
      commit: update.release.target_commitish,
    },
    assetName: "cua-driver-rs-0.76.8-darwin-arm64.tar.gz",
    digest: "b".repeat(64),
    versionOutput: "cua-driver 0.76.8",
    diff,
    build: "passed",
    dryRun: false,
  });
  assert.match(body, /^## cua-driver update available/m);
  assert.match(body, /New release: `cua-driver-rs-v0\.76\.8`/);
  assert.match(body, /Package build with the new pin in the workspace: passed/);
  assert.match(body, /- `added_tool`/);
  assert.match(body, /- `removed_tool`/);
  assert.match(body, /`click`: description changed; schema changed/);
});
