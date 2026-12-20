import assert from "node:assert/strict";
import test from "node:test";

import {
  ALLOWED_LICENSES,
  assertEveryPackageHasText,
  checkLicenseAllowed,
  checkStore,
  extractNoticePackages,
  extractNoticeTextUsers,
  licenseIds,
  listStoreEntries,
  noticeHasMissingText,
} from "../notices.mjs";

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
