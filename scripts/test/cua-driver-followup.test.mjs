import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ISSUE_TITLE,
  compareToolInventories,
  expectedAssetName,
  findOpenIssue,
  findUpdate,
  isStableDriverRelease,
  parseAssetDigest,
  parseDescribeOutput,
  publishIssue,
  renderIssueBody,
  renderToolDiff,
  upsertIssue,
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

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => resolve(data));
  });
}

async function withFakeGitHub(handler, fn) {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((error) => {
      res.destroy(error);
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(base);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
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

test("a dead connection on the first read is retried", async () => {
  let reads = 0;
  await withFakeGitHub(
    (req, res) => {
      if (!req.url.startsWith("/repos/test/repo/issues")) {
        sendJson(res, 404, { message: "not found" });
        return;
      }
      reads += 1;
      if (reads === 1) {
        req.socket.destroy();
        return;
      }
      if (reads === 2) {
        sendJson(res, 503, { message: "try again" });
        return;
      }
      sendJson(res, 200, []);
    },
    async (apiBase) => {
      const found = await findOpenIssue("test/repo", "test-token", ISSUE_TITLE, {
        apiBase,
        retryDelayMs: 5,
      });
      assert.equal(found, null);
      assert.equal(reads, 3);
    },
  );
});

test("a create whose response is lost does not duplicate the issue", async () => {
  const issues = [];
  let posts = 0;
  let patches = 0;
  let gets = 0;
  await withFakeGitHub(
    async (req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && url.pathname === "/repos/test/repo/issues") {
        gets += 1;
        sendJson(res, 200, issues);
        return;
      }
      if (req.method === "POST" && url.pathname === "/repos/test/repo/issues") {
        posts += 1;
        const payload = JSON.parse(await readBody(req));
        issues.push({ number: 1, title: payload.title, body: payload.body });
        // The issue exists, but the response never reaches the client.
        req.socket.destroy();
        return;
      }
      if (req.method === "PATCH" && url.pathname === "/repos/test/repo/issues/1") {
        patches += 1;
        const payload = JSON.parse(await readBody(req));
        issues[0] = { ...issues[0], body: payload.body };
        sendJson(res, 200, issues[0]);
        return;
      }
      sendJson(res, 404, { message: "not found" });
    },
    async (apiBase) => {
      const result = await upsertIssue("test/repo", "test-token", ISSUE_TITLE, "new body", {
        apiBase,
        retryDelayMs: 5,
        maxAttempts: 2,
        maxCreateAttempts: 3,
      });
      assert.equal(result.number, 1);
      assert.equal(result.created, false);
      assert.equal(result.recovered, true);
      assert.equal(posts, 1);
      assert.equal(patches, 1);
      assert.equal(gets, 2);
      assert.equal(issues.length, 1);
      assert.equal(issues[0].body, "new body");
    },
  );
});

test("the full result is in the step summary when the issue call fails", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-followup-summary-"));
  try {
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
    const summaryPath = path.join(tmpDir, "summary.md");
    let reads = 0;
    await withFakeGitHub(
      (req, res) => {
        reads += 1;
        req.socket.destroy();
      },
      async (apiBase) => {
        await assert.rejects(
          publishIssue({
            repo: "test/repo",
            token: "test-token",
            title: ISSUE_TITLE,
            body,
            summaryPath,
            options: { apiBase, retryDelayMs: 1, maxAttempts: 2 },
          }),
          (error) => {
            assert.match(error.message, /Could not fetch/);
            assert.match(error.message, /\(cause: /);
            assert.ok(error.cause);
            return true;
          },
        );
        assert.equal(reads, 2);
      },
    );
    const summary = fs.readFileSync(summaryPath, "utf8");
    assert.equal(summary, `${body}\n`);
    assert.match(summary, /## cua-driver update available/);
    assert.match(summary, /Package build with the new pin in the workspace: passed/);
    assert.match(summary, /- `added_tool`/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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
