import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  readPackageLayout,
  renderAppRun,
  rewriteDesktopEntry,
} from "../package-linux-appimage.mjs";

function withStage(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tinybot-appimage-test-"));
  try {
    const stage = path.join(root, "pkg");
    fs.mkdirSync(path.join(stage, "usr/lib/example"), { recursive: true });
    fs.mkdirSync(path.join(stage, "usr/bin"), { recursive: true });
    fs.mkdirSync(path.join(stage, "usr/share/applications"), { recursive: true });
    fs.mkdirSync(path.join(stage, "usr/share/icons/hicolor/32x32/apps"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(stage, "usr/share/icons/hicolor/128x128/apps"), {
      recursive: true,
    });
    fs.writeFileSync(path.join(stage, "usr/lib/example/example-node"), "binary");
    fs.writeFileSync(path.join(stage, "usr/lib/example/cua-driver"), "driver");
    fs.symlinkSync("/usr/lib/example/example-node", path.join(stage, "usr/bin/example"));
    fs.writeFileSync(
      path.join(stage, "usr/share/applications/example.desktop"),
      [
        "[Desktop Entry]",
        "Type=Application",
        "Name=example",
        "Exec=/usr/lib/example/example-node",
        "Icon=example",
        "Categories=Utility;",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(stage, "usr/share/icons/hicolor/32x32/apps/example.png"),
      "small",
    );
    fs.writeFileSync(
      path.join(stage, "usr/share/icons/hicolor/128x128/apps/example.png"),
      "larger-icon-data",
    );
    return fn(stage, root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("the package layout is read from the .deb tree without hardcoded names", () => {
  withStage((stage) => {
    const layout = readPackageLayout(stage);
    assert.equal(layout.binaryName, "example-node");
    assert.equal(layout.installRel, "usr/lib/example");
    assert.equal(layout.desktopName, "example.desktop");
    assert.equal(layout.iconName, "example");
    assert.equal(layout.iconExt, ".png");
    assert.equal(path.basename(layout.iconPath), "example.png");
    // The largest icon is selected for the AppImage.
    assert.equal(fs.readFileSync(layout.iconPath, "utf8"), "larger-icon-data");
    assert.ok(fs.existsSync(layout.driverPath));
  });
});

test("AppRun launches the node beside the pinned driver", () => {
  withStage((stage) => {
    const layout = readPackageLayout(stage);
    const appRun = renderAppRun(layout);
    assert.match(appRun, /^#!\/bin\/sh/);
    assert.match(appRun, /usr\/lib\/example\/example-node/);
    assert.match(appRun, /exec .*"\$@"/);
  });
});

test("the AppImage desktop entry is relative and carries the version", () => {
  withStage((stage) => {
    const layout = readPackageLayout(stage);
    const entry = rewriteDesktopEntry(layout.desktopText, layout, "1.2.3");
    assert.match(entry, /^Exec=example-node$/m);
    assert.match(entry, /^Icon=example$/m);
    assert.match(entry, /^X-AppImage-Version=1\.2\.3$/m);
    assert.equal(entry.includes("/usr/lib/example"), false);
  });
});

test("a package tree without the pinned driver is rejected", () => {
  withStage((stage) => {
    fs.rmSync(path.join(stage, "usr/lib/example/cua-driver"));
    assert.throws(() => readPackageLayout(stage), /pinned driver|cua-driver/);
  });
});
