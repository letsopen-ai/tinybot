import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  BOT_ANIM_MANIFEST,
  BOT_IDS,
  buildBotActor,
} from "../../../crates/tinybots-node/ui/bot-actor.js";
import { HOLD_MS, IDLE_SCENE, actorScene } from "../../../crates/tinybots-node/ui/state.js";

const root = path.resolve(process.cwd(), "../..");
const ui = path.join(root, "crates/tinybots-node/ui");
const webBots = path.join(root, "packages/web/public/assets/bots");

const bot = (id, extra = {}) => ({ id, name: id, avatar: "mint-deep", busy: true, idle_ms: 0, ...extra });

describe("character manifest", () => {
  it("has a still picture for every bot and both copies of every pack file", () => {
    expect(Object.keys(BOT_ANIM_MANIFEST).sort()).toEqual([...BOT_IDS].sort());
    for (const id of BOT_IDS) {
      expect(fs.existsSync(path.join(ui, "assets/bots", id, "still.webp")), id).toBe(true);
      const pack = BOT_ANIM_MANIFEST[id];
      if (!pack) continue;
      const files = [...Object.values(pack.idle), ...Object.values(pack.working)].filter((value) =>
        value.endsWith(".webp"),
      );
      expect(files).toHaveLength(7);
      for (const file of files) {
        const desktop = fs.readFileSync(path.join(ui, "assets/bots", id, file));
        expect(desktop.equals(fs.readFileSync(path.join(webBots, id, file))), `${id}/${file}`).toBe(true);
      }
    }
  });

  it("draws the idle layers, the working loop with a reduced-motion frame, or a still picture", () => {
    const idle = buildBotActor(document, { botId: "mint-deep" });
    expect(idle.dataset.mode).toBe("idle");
    expect(idle.querySelectorAll("img")).toHaveLength(5);
    expect(idle.style.getPropertyValue("--ba-ankle")).toBe("73.05%");

    const working = buildBotActor(document, { botId: "mint-deep", mode: "working" });
    expect(working.querySelector("source").getAttribute("srcset")).toBe(
      "assets/bots/mint-deep/work-static.webp",
    );
    expect(working.querySelector("img").getAttribute("src")).toBe("assets/bots/mint-deep/work.webp");

    for (const botId of ["honey", "something-new"]) {
      const still = buildBotActor(document, { botId, mode: "working" });
      expect(still.dataset.mode).toBe("still");
      expect(still.querySelectorAll("img")).toHaveLength(1);
    }
  });

  it("keeps the character styles solid and never lifts it off the floor", () => {
    const css = fs.readFileSync(path.join(ui, "bot-actor.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/gradient|color-mix|backdrop-filter|translate/);
    expect(css).toContain("prefers-reduced-motion: reduce");
  });
});

describe("who stands in the window", () => {
  it("holds a finished bot, then goes back to idle", () => {
    const working = actorScene(IDLE_SCENE, [bot("a")], 1000);
    expect(working).toMatchObject({ mode: "working", botId: "a", extra: 0 });
    expect(actorScene(working, [bot("a", { busy: false, idle_ms: HOLD_MS - 1 })], 5000).botId).toBe("a");
    expect(actorScene(working, [bot("a", { busy: false, idle_ms: HOLD_MS })], 5001)).toEqual(IDLE_SCENE);
  });

  it("gives the centre to the newest bot only after the cooldown, and counts the others", () => {
    const first = actorScene(IDLE_SCENE, [bot("a")], 1000);
    const early = actorScene(first, [bot("b"), bot("a")], 2000);
    expect(early).toMatchObject({ botId: "a", extra: 1 });
    expect(actorScene(early, [bot("b"), bot("a")], 3000)).toMatchObject({ botId: "b", extra: 1 });
    // A bot that is gone is replaced at once.
    expect(actorScene(first, [bot("b")], 1100).botId).toBe("b");
  });
});
