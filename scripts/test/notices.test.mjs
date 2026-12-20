import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  ALLOWED_LICENSES,
  assertEveryPackageHasFullText,
  assertEveryPackageHasText,
  assertMplSourceLinks,
  checkLicenseAllowed,
  checkStore,
  extractNoticePackages,
  extractNoticeTextUsers,
  licenseExpressionHasFullText,
  licenseIds,
  listStoreEntries,
  mplSourceRow,
  noticeHasMissingText,
} from "../notices.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");

test("SPDX expressions are reduced to license identifiers", () => {
  assert.deepEqual(licenseIds("(MIT OR Apache-2.0) AND Unicode-3.0"), [
    "Apache-2.0",
    "MIT",
    "Unicode-3.0",
  ]);
  assert.deepEqual(licenseIds("MIT/Apache-2.0"), ["Apache-2.0", "MIT"]);
  assert.deepEqual(licenseIds("Apache-2.0 WITH LLVM-exception OR MIT"), [
    "Apache-2.0",
    "MIT",
  ]);
});

test("the allow list accepts current licenses and rejects copyleft", () => {
  for (const license of ["MIT", "Apache-2.0", "BSD-3-Clause", "MPL-2.0", "OFL-1.1"]) {
    assert.doesNotThrow(() => checkLicenseAllowed(license, "test package"));
    assert.ok(ALLOWED_LICENSES.has(license));
  }
  assert.throws(() => checkLicenseAllowed("GPL-3.0-only", "test package"), /not in the allowed/);
  assert.throws(() => checkLicenseAllowed("AGPL-3.0-only", "test package"), /not in the allowed/);
  assert.throws(() => checkLicenseAllowed("NOASSERTION", "test package"), /no license identifier/);
});

test("text users are read without treating headings inside a license as structure", () => {
  const content = `# Notices

## Packages

- \`one 1.0.0\` — \`MIT\`

## License texts

### License text 1

Used by:
- \`one 1.0.0\`

\`\`\`text
## This heading is part of the license
- this line is part of the license
\`\`\`

### License text 2

Used by:
- cua-driver

\`\`\`text
MIT
\`\`\`
`;
  assert.deepEqual(extractNoticeTextUsers(content), ["`one 1.0.0`", "cua-driver"]);
});

test("a missing-text section and package entries are detected", () => {
  const content = `## Packages

- \`one 1.0.0\` — \`MIT\`

## Packages without a bundled license text

- \`two 2.0.0\` — \`MIT\`
`;
  assert.deepEqual(extractNoticePackages(content), [{ key: "one 1.0.0", license: "MIT" }]);
  assert.equal(noticeHasMissingText(content), true);
  assert.equal(noticeHasMissingText("## Packages\n\n- `one 1.0.0` — `MIT`\n"), false);
});

test("a package without a text group is rejected", () => {
  const content = `## Packages

- \`one 1.0.0\` — \`MIT\`
- \`two 2.0.0\` — \`MIT\`

## License texts

### License text 1

Used by:
- \`one 1.0.0\`

\`\`\`text
MIT
\`\`\`
`;
  const originalError = console.error;
  const messages = [];
  console.error = (message) => messages.push(String(message));
  try {
    assert.equal(
      assertEveryPackageHasText(
        content,
        [
          { key: "one 1.0.0", license: "MIT" },
          { key: "two 2.0.0", license: "MIT" },
        ],
        "test notices",
      ),
      false,
    );
  } finally {
    console.error = originalError;
  }
  assert.ok(messages.some((message) => message.includes("two 2.0.0")));
});

test("the committed store covers usable, allowed texts for current packages", () => {
  const entries = listStoreEntries();
  assert.ok(entries.length > 0);
  for (const entry of entries) {
    assert.ok(entry.texts.length > 0, `${entry.ecosystem}:${entry.name}@${entry.version}`);
    assert.doesNotThrow(() =>
      checkLicenseAllowed(entry.license, `${entry.ecosystem}:${entry.name}@${entry.version}`),
    );
    for (const text of entry.texts) {
      assert.ok(text.url.startsWith("https://"), text.url);
      assert.ok(text.ref.length > 0, text.file);
      assert.ok(text.text.length > 0, text.file);
    }
  }
});

test("a stale or unused store version is rejected", () => {
  const entry = {
    ecosystem: "npm",
    name: "example",
    version: "1.0.0",
    license: "MIT",
    texts: [{ file: "LICENSE.txt", text: "MIT", url: "https://example.test", ref: "tag 1.0.0" }],
  };
  assert.equal(checkStore([entry], { npm: new Set(["example 1.0.0"]) }), true);
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal(checkStore([entry], { npm: new Set(["example 2.0.0"]) }), false);
  } finally {
    console.error = originalError;
  }
});

test("a pointer-only objc2 license is rejected but the stored MIT text passes", () => {
  const pointer = fs.readFileSync(
    path.join(ROOT, "third-party-licenses/cargo/objc2@0.6.5/LICENSE.txt"),
    "utf8",
  );
  const mit = fs.readFileSync(
    path.join(ROOT, "third-party-licenses/cargo/objc2@0.6.5/LICENSE-MIT.txt"),
    "utf8",
  );
  assert.equal(licenseExpressionHasFullText("MIT", pointer), false);
  assert.equal(licenseExpressionHasFullText("MIT", mit), true);
  assert.equal(licenseExpressionHasFullText("Zlib OR Apache-2.0 OR MIT", mit), true);

  const content = `## Packages

- \`objc2 0.6.5\` — \`MIT\`

## License texts

### License text 1

Used by:
- \`objc2 0.6.5\`

\`\`\`text
${pointer.trim()}
\`\`\`
`;
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal(
      assertEveryPackageHasFullText(
        content,
        [{ key: "objc2 0.6.5", license: "MIT" }],
        "test notices",
      ),
      false,
    );
  } finally {
    console.error = originalError;
  }
});

test("MPL-2.0 packages need a source link for their exact version", () => {
  const entry = { key: "cssparser 0.38.0", license: "MPL-2.0" };
  const row = mplSourceRow("cargo", entry.key);
  assert.equal(row.page, "https://crates.io/crates/cssparser/0.38.0");
  assert.equal(
    row.archive,
    "https://static.crates.io/crates/cssparser/cssparser-0.38.0.crate",
  );
  const content = `## Source for MPL-2.0 packages

The MPL-2.0 packages below are used unmodified. The source for each exact version is available from:

- \`cssparser 0.38.0\` — ${row.page} (crate archive: ${row.archive})
`;
  assert.equal(assertMplSourceLinks(content, [entry], "test notices", "cargo"), true);
  const wrongVersion = content.replaceAll("0.38.0", "0.41.0");
  const originalError = console.error;
  console.error = () => {};
  try {
    assert.equal(
      assertMplSourceLinks(wrongVersion, [entry], "test notices", "cargo"),
      false,
    );
  } finally {
    console.error = originalError;
  }
});

test("all committed notices have full texts and exact MPL source links", () => {
  const notices = [
    ["crates/tinybots-node/THIRD_PARTY_NOTICES.md", "cargo"],
    ["crates/tinybots-node/packaging/windows/THIRD_PARTY_NOTICES.md", "cargo"],
    ["crates/tinybots-node/packaging/linux/THIRD_PARTY_NOTICES.md", "cargo"],
    ["packages/web/THIRD_PARTY_NOTICES.md", "npm"],
    ["packages/cloud/THIRD_PARTY_NOTICES.md", "npm"],
  ];
  for (const [relative, ecosystem] of notices) {
    const content = fs.readFileSync(path.join(ROOT, relative), "utf8");
    const entries = extractNoticePackages(content);
    assert.equal(assertEveryPackageHasFullText(content, entries, relative), true, relative);
    assert.equal(assertMplSourceLinks(content, entries, relative, ecosystem), true, relative);
  }
});
