#!/usr/bin/env node
// Headless Chrome DOM/color snapshot checks and optional screenshots for the
// golden reply cards and whole-reply scenarios, at desktop and phone widths, in
// both light and dark themes.
//
// Usage:
//   node scripts/check-reply-cards.mjs [--screenshots <dir>] [--update-snapshots]
// In CI it runs without --screenshots and compares against the committed
// snapshot baseline at packages/web/test/reply-card-snapshots.json.

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchChrome, sleep } from "./rehearsal/cdp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WEB_DIR = path.join(ROOT, "packages", "web");
const ARGS = process.argv.slice(2);
const UPDATE = ARGS.includes("--update-snapshots");
const SCREENSHOTS_DIR = (() => {
  const index = ARGS.indexOf("--screenshots");
  if (index === -1) return null;
  const value = ARGS[index + 1];
  if (!value) throw new Error("--screenshots needs a directory");
  return path.resolve(process.cwd(), value);
})();
const BASELINE_PATH = path.join(WEB_DIR, "test", "reply-card-snapshots.json");

const FIXTURES = [
  "card_basic",
  "stack_layout",
  "list_card",
  "metrics_rows",
  "actions_card",
  "connector_secret",
  "plan_report",
  "chinese_report",
  "long_content",
  "prose_and_card",
  "two_cards",
  "broken_card",
  "differing_button",
  "streaming_card",
  "metrics_callouts",
  "table_root",
  "charts",
  "steps_timeline",
  "code_diff_quote",
  "tabs_accordion",
  "checklist_links",
  "grid_nested",
  "multi_primary",
  "choices_card",
  "form_card",
  "form_answered",
];
/** Local interactions applied before the snapshot, so their states are checked too. */
const INTERACTIONS = {
  // Sort by price, then search.
  table_root: `(() => {
    const header = Array.from(document.querySelectorAll('thead button')).find((b) => b.textContent.startsWith('Price'));
    header.click();
    header.click();
  })()`,
  // Show one chart's table view and another's readout.
  charts: `(() => {
    document.querySelectorAll('.replyChartHead button')[2].click();
    document.querySelector('.replyChart svg[tabindex]').focus();
  })()`,
};
const VIEWPORTS = [
  { suffix: "", width: 900, height: 1000, mobile: false },
  { suffix: "-mobile", width: 390, height: 844, mobile: true },
];
const SCHEMES = ["light", "dark"];

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function pngInfo(buffer) {
  const signature = "89504e470d0a1a0a";
  if (buffer.subarray(0, 8).toString("hex") !== signature) {
    throw new Error("screenshot is not a PNG");
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bytes: buffer.length,
    sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
  };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function loadVite() {
  const requireFromWeb = createRequire(path.join(WEB_DIR, "package.json"));
  const viteEntry = requireFromWeb.resolve("vite");
  return import(pathToFileURL(viteEntry).href);
}

async function main() {
  const { createServer } = await loadVite();
  const port = await freePort();
  const server = await createServer({
    root: WEB_DIR,
    configFile: path.join(WEB_DIR, "vite.config.ts"),
    logLevel: "error",
    server: { host: "127.0.0.1", port, strictPort: true },
  });
  await server.listen();
  const baseUrl = `http://127.0.0.1:${port}`;
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tinybots-cards-chrome-"));
  let chrome;
  try {
    chrome = await launchChrome({
      port: await freePort(),
      userDataDir,
      width: 900,
      height: 1000,
      disableProxy: true,
    });
    const page = await chrome.newPage({ width: 900, height: 1000 });
    const snapshots = {};

    for (const fixture of FIXTURES) {
      for (const { scheme, viewport } of SCHEMES.flatMap((scheme) =>
        VIEWPORTS.map((viewport) => ({ scheme, viewport })),
      )) {
        await page.setViewport(viewport.width, viewport.height, viewport.mobile);
        await page.send(
          "Emulation.setEmulatedMedia",
          { features: [{ name: "prefers-color-scheme", value: scheme }] },
          page.sessionId,
        );
        await page.goto(`${baseUrl}/cards-harness.html?card=${fixture}&scheme=${scheme}&demo=1`);
        await page.waitFor("window.__cardsReady === true", {
          label: `harness ${fixture} ${scheme}`,
        });
        await page.waitFor("document.fonts.status === 'loaded'", {
          label: `fonts ${fixture} ${scheme}`,
        });
        await sleep(150);
        const action = INTERACTIONS[fixture];
        if (action) {
          await page.evaluate(action);
          await sleep(100);
        }
        const snapshot = await page.evaluate(`(() => {
          const root = document.getElementById('root');
          const content = document.querySelector('.replyContent');
          const list = document.querySelector('.replyList, .mdList');
          const fallback = document.querySelector('.replyFallback');
          const card = document.querySelector('.replyCard, .replyStack');
          const bubble = document.querySelector('.bubble');
          const structure = Array.from(root.querySelectorAll('*')).map((element) => {
            const classes = Array.from(element.classList).sort().join('.');
            return element.tagName.toLowerCase() + (classes ? '.' + classes : '');
          });
          const text = root.innerText.replace(/\\s+/g, ' ').trim();
          const style = card ? getComputedStyle(card) : null;
          const bubbleStyle = bubble ? getComputedStyle(bubble) : null;
          const bodyStyle = getComputedStyle(document.body);
          const rect = card ? card.getBoundingClientRect() : { width: 0 };
          const bubbleRect = bubble ? bubble.getBoundingClientRect() : { right: 0, left: 0 };
          const buttons = Array.from(document.querySelectorAll('.replyAction'));
          const subtle = document.querySelector('.replyActionSubtle');
          return {
            pending: document.querySelectorAll('.replyPending').length,
            disabledButtons: buttons.filter((button) => button.disabled).length,
            buttons: buttons.length,
            primaryButtons: document.querySelectorAll('.replyActionPrimary').length,
            fields: document.querySelectorAll('.replyForm input, .replyForm select, .replyForm textarea').length,
            nestedCards: document.querySelectorAll('.replyCard .replyCard').length,
            charts: document.querySelectorAll('.replyChartPlot svg, .replyDonut svg').length,
            tables: document.querySelectorAll('.replyContent table').length,
            subtleBackground: subtle ? getComputedStyle(subtle).backgroundColor : null,
            subtleColor: subtle ? getComputedStyle(subtle).color : null,
            bubbleColor: bubbleStyle?.color ?? null,
            id: window.__cardInfo?.id ?? null,
            scheme: window.__cardInfo?.scheme ?? null,
            hasContent: Boolean(content),
            hasFallback: Boolean(fallback),
            cards: document.querySelectorAll('.replyContent').length,
            listStyle: list ? getComputedStyle(list).listStyleType : null,
            text,
            structure,
            bodyBackground: bodyStyle.backgroundColor,
            bubbleBackground: bubbleStyle?.backgroundColor ?? null,
            cardColor: style?.color ?? null,
            cardWidth: Math.round(rect.width),
            viewportWidth: window.innerWidth,
            horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            bubbleWithinViewport: bubbleRect.left >= 0 && bubbleRect.right <= window.innerWidth + 1,
          };
        })()`);
        const key = `${fixture}-${scheme}${viewport.suffix}`;
        const broken = fixture === "broken_card";
        assert(snapshot.hasContent !== broken, `${key}: card content did not render`);
        assert(snapshot.hasFallback === broken, `${key}: unexpected fallback state`);
        assert(snapshot.listStyle === null || snapshot.listStyle === "disc", `${key}: list has no bullets`);
        assert(fixture !== "two_cards" || snapshot.cards === 2, `${key}: expected two cards`);
        assert(snapshot.text.length > 0, `${fixture} ${scheme}: empty text`);
        const live = fixture === "streaming_card";
        assert((snapshot.pending > 0) === live, `${key}: unexpected placeholder state`);
        assert(
          snapshot.disabledButtons === (live ? snapshot.buttons : 0),
          `${key}: buttons must be disabled only while streaming`,
        );
        // The quiet button uses the bot bubble's own text colour in both schemes.
        assert(
          snapshot.subtleColor === null || snapshot.subtleColor === snapshot.bubbleColor,
          `${key}: subtle button text does not match its bubble`,
        );
        assert(!snapshot.horizontalOverflow, `${fixture} ${scheme}: horizontal overflow`);
        assert(snapshot.bubbleWithinViewport, `${fixture} ${scheme}: bubble exceeds viewport`);
        assert(fixture !== "form_card" || snapshot.fields >= 11, `${key}: expected every field kind`);
        assert(
          fixture !== "form_answered" || (snapshot.fields === 0 && snapshot.text.includes("Answered")),
          `${key}: expected the answered state`,
        );
        assert(snapshot.primaryButtons <= 1, `${key}: more than one primary button`);
        assert(snapshot.nestedCards === 0, `${key}: a card is nested inside a card`);
        assert(fixture !== "charts" || snapshot.charts === 3, `${key}: expected three charts and one table`);
        assert(fixture !== "table_root" || snapshot.tables === 1, `${key}: expected a table`);
        snapshots[key] = snapshot;

        if (SCREENSHOTS_DIR) {
          const file = path.join(SCREENSHOTS_DIR, `${key}.png`);
          // Grow the viewport so a tall reply is captured whole.
          // The app shell scrolls inside itself, so measure the bubble too.
          const full = await page.evaluate(
            "Math.ceil(Math.max(document.documentElement.scrollHeight, document.querySelector('.bubble').getBoundingClientRect().bottom + 24))",
          );
          const height = Math.max(viewport.height, full);
          await page.setViewport(viewport.width, height, viewport.mobile);
          await page.screenshot(file);
          const info = pngInfo(fs.readFileSync(file));
          assert(info.width === viewport.width && info.height === height, `${key}: unexpected PNG size`);
          assert(info.bytes > 4000, `${key}: screenshot looks blank`);
        }
      }
    }

    // Verify light and dark actually produce different theme colors.
    for (const [fixture, suffix] of FIXTURES.flatMap((id) => VIEWPORTS.map((v) => [id, v.suffix]))) {
      const light = snapshots[`${fixture}-light${suffix}`];
      const dark = snapshots[`${fixture}-dark${suffix}`];
      assert(
        light.bodyBackground !== dark.bodyBackground,
        `${fixture}: light and dark body backgrounds are identical`,
      );
      assert(
        light.bubbleBackground !== dark.bubbleBackground,
        `${fixture}: light and dark bubble backgrounds are identical`,
      );
    }

    if (UPDATE) {
      fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(snapshots, null, 2)}\n`);
      console.log(`[cards] updated ${path.relative(ROOT, BASELINE_PATH)}`);
    } else {
      assert(fs.existsSync(BASELINE_PATH), "missing snapshot baseline; run with --update-snapshots");
      const expected = JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8"));
      const actualKeys = Object.keys(snapshots).sort();
      const expectedKeys = Object.keys(expected).sort();
      assert(
        JSON.stringify(actualKeys) === JSON.stringify(expectedKeys),
        `snapshot keys changed: expected ${expectedKeys.join(", ")}, got ${actualKeys.join(", ")}`,
      );
      for (const key of actualKeys) {
        assert(
          JSON.stringify(snapshots[key]) === JSON.stringify(expected[key]),
          `${key} snapshot differs from baseline; run with --update-snapshots if intentional`,
        );
      }
      console.log(`[cards] ${actualKeys.length} headless Chrome snapshots match the baseline`);
    }
    if (SCREENSHOTS_DIR) {
      console.log(`[cards] screenshots written to ${SCREENSHOTS_DIR}`);
    }
  } finally {
    await chrome?.close();
    await server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(`[cards] FAILED: ${error.message}`);
  process.exitCode = 1;
});
