import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// Resolves `playwright` from the environment (npm i -D playwright, or run with
// NODE_PATH pointing at an install). See README.md.
const { chromium } = await import("playwright");

const here = path.dirname(fileURLToPath(import.meta.url));
const fileUrl = pathToFileURL(path.join(here, "tinybots-mobile-prototype.html")).href;
const outRoot = path.resolve(here, "../screens");
// Optional: PLAYWRIGHT_CHROMIUM_PATH=/path/to/chromium to use a specific browser.
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH || undefined,
});

const STATES_BC = [
  ["chat", "01-chat"],
  ["chats", "02-chats"],
  ["bots", "03-bots"],
  ["more", "04-more"],
  ["deck", "05-deck"],
  ["botsettings", "06-bots-settings"],
  ["settings", "07-settings"],
  ["keyboard", "08-keyboard"],
];
const errors = [];

// overview at 1440 x 1150
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1150 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`overview pageerror: ${e}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`overview console: ${m.text()}`); });
  await page.goto(fileUrl, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  const broken = await page.evaluate(() => Array.from(document.images).filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src.slice(0, 60)));
  if (broken.length) errors.push(`overview broken images: ${broken.join(", ")}`);
  await page.screenshot({ path: path.join(outRoot, "overview.png"), fullPage: true });
  await ctx.close();
}

// per-state phone screenshots at DPR 2
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1400 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`states pageerror: ${e}`));
  page.on("console", (m) => { if (m.type() === "error") errors.push(`states console: ${m.text()}`); });
  await page.goto(fileUrl, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);

  async function shot(dir, name) {
    const dirOut = path.join(outRoot, `dir-${dir}`);
    fs.mkdirSync(dirOut, { recursive: true });
    await page.waitForTimeout(300);
    await page.locator(`.dir-panel[data-dir="${dir}"] .ios-screen`).screenshot({ path: path.join(dirOut, `${name}.png`) });
  }
  async function chip(dir, key) {
    await page.locator(`[data-chips="${dir}"] button[data-key="${key}"]`).click();
    await page.waitForTimeout(260);
  }
  async function theme(value) {
    await page.locator(`.dir-panel[data-dir="a"] [data-a-theme="${value}"]`).click();
    await page.waitForTimeout(220);
  }

  // A — refined direction (light sequence, then dark pair)
  const aOut = path.join(outRoot, "dir-a");
  fs.rmSync(aOut, { recursive: true, force: true });
  await theme("light");
  await chip("a", "collapsed"); await shot("a", "01-collapsed-chat");
  await chip("a", "expanded"); await shot("a", "02-expanded");
  await chip("a", "mid"); await shot("a", "03-mid-transition");
  await chip("a", "switchchat"); await shot("a", "04-switch-chat-collapsed");
  await chip("a", "switchbot"); await shot("a", "05-switch-bot-expanded");
  await page.locator('.dir-panel[data-dir="a"] .a-bot-wrap[data-bot="blossom"]').click();
  await shot("a", "05b-switch-bot-blossom-collapsed");
  await chip("a", "jump"); await shot("a", "06-jump-to");
  await chip("a", "deck"); await shot("a", "07-deck");
  await chip("a", "botsettings"); await shot("a", "08-bots-settings");
  await chip("a", "settings"); await shot("a", "09-settings");
  await chip("a", "keyboard"); await shot("a", "10-keyboard");
  await theme("dark");
  await chip("a", "collapsed"); await shot("a", "11-dark-collapsed");
  await chip("a", "expanded"); await shot("a", "12-dark-expanded");
  await theme("light");

  // B / C unchanged
  for (const dir of ["b", "c"]) {
    for (const [key, name] of STATES_BC) {
      await chip(dir, key);
      await shot(dir, name);
    }
  }
  await ctx.close();
}

// functional click checks
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1400 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`click pageerror: ${e}`));
  await page.goto(fileUrl, { waitUntil: "load" });
  await page.waitForTimeout(300);
  async function expect(cond, msg) { if (!cond) errors.push("ASSERT: " + msg); }
  async function chip(dir, key) {
    await page.locator(`[data-chips="${dir}"] button[data-key="${key}"]`).click();
    await page.waitForTimeout(220);
  }
  const panelA = page.locator('.dir-panel[data-dir="a"]');

  // A default: collapsed, slim header shows bot + chat + visible Jump to; no drawer/strip
  await expect(await panelA.locator(".a-slim").isVisible(), "A slim header visible by default");
  await expect(await panelA.locator(".a-strip").count() === 0, "A bot strip collapsed by default");
  await expect((await panelA.locator(".a-slim-bot").innerText()) === "Pip", "A collapsed header shows bot name");
  await expect((await panelA.locator(".a-slim-chat").innerText()).includes("Project notes"), "A collapsed header shows chat title");
  await expect(await panelA.locator(".a-slim-jump").isVisible(), "A Jump to button visible while collapsed");
  await expect(await panelA.locator(".a-drawer").count() === 0, "A left drawer removed");

  // Tap slim header expands and collapses
  await panelA.locator(".a-slim-main").click();
  await page.waitForTimeout(260);
  await expect(await panelA.locator(".a-strip").isVisible(), "A tap slim header expands bot strip");
  await expect(await panelA.locator(".a-sessions").isVisible(), "A expanded shows chat chips");
  await panelA.locator(".a-slim-main").click();
  await page.waitForTimeout(260);
  await expect(await panelA.locator(".a-strip").count() === 0, "A second tap collapses header");

  // Tap avatar opens bot strip
  await panelA.locator(".a-slim-avatar").click();
  await page.waitForTimeout(280);
  await expect(await panelA.locator(".a-strip").isVisible(), "A avatar opens bot strip");
  await expect(await panelA.locator(".a-bot-wrap").count() === 4, "A bot strip shows all 4 bots");

  // Selecting a bot collapses and updates the slim header + theme accent
  await panelA.locator('.a-bot-wrap[data-bot="blossom"]').click();
  await page.waitForTimeout(220);
  await expect((await panelA.locator(".a-slim-bot").innerText()) === "Blossom", "A bot switch updates slim header");
  await expect(await panelA.locator(".a-strip").count() === 0, "A bot switch auto-collapses");
  await expect(await panelA.locator(".a-compose input").getAttribute("placeholder") === "Message Blossom…", "A bot switch updates composer");

  // Horizontal swipe on slim header switches chat while staying collapsed
  const main = await panelA.locator(".a-slim-main").boundingBox();
  await page.mouse.move(main.x + main.width * 0.65, main.y + main.height / 2);
  await page.mouse.down();
  await page.mouse.move(main.x + main.width * 0.2, main.y + main.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(280);
  await expect((await panelA.locator(".a-slim-chat").innerText()).includes("Color pass"), "A header swipe switches chat while collapsed");
  await expect(await panelA.locator(".a-strip").count() === 0, "A swipe stays collapsed");
  await expect((await panelA.locator(".a-slim-dot.active").count()) === 1, "A chat dots reflect active chat");

  // Reset to A collapsed Pip; Jump to sheet -> Deck, back, -> Settings
  await chip("a", "collapsed");
  await panelA.locator(".a-slim-jump").click();
  await page.waitForTimeout(240);
  await expect(await panelA.locator(".a-sheet").isVisible(), "A Jump to opens visible sheet from button");
  await expect((await panelA.locator(".a-sheet-row").count()) === 5, "A Jump to lists 5 destinations");
  await panelA.locator('.a-sheet-row[data-action="go-deck"]').click();
  await page.waitForTimeout(240);
  await expect((await panelA.locator(".a-subbar-title").innerText()).includes("Deck"), "A Jump to -> Deck opens");
  await expect((await panelA.locator(".a-radio-row.selected").innerText()).includes("Let Pip choose"), "A Deck keeps Let Pip choose");
  await panelA.locator(".a-subbar .back").click();
  await page.waitForTimeout(220);
  await panelA.locator(".a-slim-jump").click();
  await page.waitForTimeout(220);
  await panelA.locator('.a-sheet-row[data-action="go-settings"]').click();
  await page.waitForTimeout(240);
  await expect((await panelA.locator(".a-subbar-title").innerText()).includes("Settings"), "A Jump to -> Settings opens");
  await expect((await panelA.locator(".a-scope button.on").innerText()).includes("Tinybots"), "A Settings scope active");
  await panelA.locator(".a-subbar .back").click();
  await page.waitForTimeout(220);

  // Jump to -> Bots (Shared memory at top)
  await panelA.locator(".a-slim-jump").click();
  await page.waitForTimeout(220);
  await panelA.locator('.a-sheet-row[data-action="go-bots"]').click();
  await page.waitForTimeout(240);
  await expect((await panelA.locator(".a-shared").innerText()).includes("Shared memory"), "A Bots settings has Shared memory at top");
  await panelA.locator(".a-subbar .back").click();
  await page.waitForTimeout(220);

  // Focus composer -> compact slim header + keyboard; Done closes
  await panelA.locator(".a-compose input").click();
  await page.waitForTimeout(300);
  await expect(await panelA.locator(".kb").isVisible(), "A input focus opens keyboard");
  await expect(await panelA.locator(".a-slim.is-kb").isVisible(), "A keyboard state uses compact slim header");
  await expect(await panelA.locator(".a-strip").count() === 0, "A keyboard state stays collapsed");
  await panelA.locator(".kb-key.go").click();
  await page.waitForTimeout(200);
  await expect(await panelA.locator(".kb").count() === 0, "A Done closes keyboard");

  // Sending collapses and appends message
  await panelA.locator(".a-compose input").click();
  await page.waitForTimeout(240);
  await panelA.locator(".a-compose input").fill("Hello Pip");
  await panelA.locator(".a-send").click();
  await page.waitForTimeout(260);
  await expect(await panelA.locator(".a-thread").innerText().then((t) => t.includes("Hello Pip")), "A send appends message");
  await expect(await panelA.locator(".kb").count() === 0, "A send collapses keyboard");
  await expect(await panelA.locator(".a-slim:not(.is-kb)").count() === 1, "A send returns to compact chat header");

  // Scroll down in expanded state collapses
  await chip("a", "expanded");
  await page.waitForTimeout(220);
  await page.evaluate(() => {
    const t = document.querySelector('.dir-panel[data-dir="a"] .a-thread');
    t.insertAdjacentHTML("beforeend", '<div style="height:700px"></div>');
    t.scrollTop = 90;
    t.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await page.waitForTimeout(260);
  await expect(await panelA.locator(".a-strip").count() === 0, "A scrolling thread collapses header");

  // Pull down at top of thread expands
  const thread = await panelA.locator(".a-thread").boundingBox();
  await page.mouse.move(thread.x + thread.width / 2, thread.y + 14);
  await page.mouse.down();
  await page.mouse.move(thread.x + thread.width / 2, thread.y + 90, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await expect(await panelA.locator(".a-strip").isVisible(), "A pull-down at thread top expands header");

  // Dark theme toggles and persists across state chips
  await panelA.locator('[data-a-theme="dark"]').click();
  await page.waitForTimeout(240);
  await expect(await panelA.locator(".app-a.is-dark").isVisible(), "A dark theme applied");
  await chip("a", "collapsed");
  await expect(await panelA.locator(".app-a.is-dark").isVisible(), "A dark theme persists across state preset");
  await expect(await panelA.locator(".ios-wrapper.is-dark").isVisible(), "A dark theme switches status bar");
  await panelA.locator('[data-a-theme="light"]').click();
  await page.waitForTimeout(200);

  // B / C existing click checks
  await page.locator('.dir-panel[data-dir="b"] .b-title-btn').click();
  await page.waitForTimeout(180);
  await expect(await page.locator('.dir-panel[data-dir="b"] .b-sheet').isVisible(), "B switcher opens");
  await page.locator('.dir-panel[data-dir="b"] .b-tabs button[data-tab="bots"]').click();
  await page.waitForTimeout(180);
  await expect(await page.locator('.dir-panel[data-dir="b"] .b-bot-grid .b-bot-tile').count() === 4, "B bots tab shows 4 bots");
  await page.locator('.dir-panel[data-dir="b"] .b-bot-tile[data-bot="nox"]').click();
  await page.waitForTimeout(180);
  await expect(await page.locator('.dir-panel[data-dir="b"] .b-name').innerText() === "Nox", "B bot switch to Nox");
  await page.locator('.dir-panel[data-dir="b"] .b-more').click();
  await page.waitForTimeout(180);
  await page.locator('.dir-panel[data-dir="b"] .b-more-row[data-action="go-settings"]').click();
  await page.waitForTimeout(180);
  await expect(await page.locator('.dir-panel[data-dir="b"] .b-subbar-title').innerText().then((t) => t.includes("Settings")), "B settings opens");
  await page.locator('.dir-panel[data-dir="c"] .c-gear').click();
  await page.waitForTimeout(180);
  await expect(await page.locator('.dir-panel[data-dir="c"] .c-subbar-title').innerText().then((t) => t.includes("Settings")), "C settings opens from header");
  await page.locator('.dir-panel[data-dir="c"] .c-subbar .back').click();
  await page.waitForTimeout(180);
  await page.locator('.dir-panel[data-dir="c"] .c-deckbtn').click();
  await page.waitForTimeout(180);
  await expect(await page.locator('.dir-panel[data-dir="c"] .c-subbar-title').innerText().then((t) => t.includes("Deck")), "C deck opens from header");
  await page.locator('.dir-panel[data-dir="c"] .c-subbar .back').click();
  await page.waitForTimeout(180);
  await page.locator('.dir-panel[data-dir="c"] .c-chat-chip').click();
  await page.waitForTimeout(180);
  await expect(await page.locator('.dir-panel[data-dir="c"] .c-sheet').isVisible(), "C chats sheet opens");
  await page.locator('.dir-panel[data-dir="c"] .c-pick-row[data-chat="reading"]').click();
  await page.waitForTimeout(180);
  await expect(await page.locator('.dir-panel[data-dir="c"] .c-chat-chip').innerText().then((t) => t.includes("Reading list")), "C chat switch updates chip");
  await page.locator('.dir-panel[data-dir="c"] .c-bot-chip').click();
  await page.waitForTimeout(180);
  await page.locator('.dir-panel[data-dir="c"] .c-bot-tile[data-bot="sunny"]').click();
  await page.waitForTimeout(180);
  await expect(await page.locator('.dir-panel[data-dir="c"] .c-mast-name b').innerText() === "Sunny", "C bot switch updates masthead");

  // overflow checks
  const overflows = await page.evaluate(() => {
    const bad = [];
    for (const dir of ["a", "b", "c"]) {
      const root = document.querySelector(`#content-${dir} .app`);
      if (!root) continue;
      if (root.scrollWidth > root.clientWidth + 1) bad.push(`${dir}: ${root.scrollWidth} > ${root.clientWidth}`);
      for (const el of root.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        const pr = root.getBoundingClientRect();
        if (r.width > 0 && (r.right > pr.right + 8 || r.left < pr.left - 8)) {
          if (!el.closest(".a-strip, .a-sessions, .scrim, .a-sheet")) bad.push(`${dir}: ${el.className} overflows (${Math.round(r.left)}..${Math.round(r.right)})`);
        }
      }
    }
    return bad.slice(0, 12);
  });
  overflows.forEach((o) => errors.push("OVERFLOW " + o));
  await ctx.close();
}

await browser.close();
if (errors.length) {
  console.log("FAIL");
  for (const e of errors) console.log(" - " + e);
  process.exitCode = 1;
} else {
  console.log("PASS: A refined screenshots exported, click checks clean");
}
