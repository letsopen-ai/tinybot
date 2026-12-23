import { describe, expect, it } from "vitest";
import { createDemoSnapshot, withExtraDemoBots } from "../src/lib/api";

describe("dev-only four-bot demo", () => {
  it("adds Blossom and Nox with a chat each and leaves the default demo at two bots", () => {
    const base = createDemoSnapshot();
    expect(base.bots.map((bot) => bot.name)).toEqual(["Sunny", "Pip"]);
    const four = withExtraDemoBots(base);
    expect(four.bots.map((bot) => [bot.name, bot.theme])).toEqual([
      ["Sunny", "apricot"],
      ["Pip", "mint-deep"],
      ["Blossom", "blossom"],
      ["Nox", "obsidian"],
    ]);
    for (const id of ["blossom", "nox"]) {
      expect(four.sessions.filter((session) => session.botId === id)).toHaveLength(1);
    }
    expect(base.bots).toHaveLength(2);
    expect(withExtraDemoBots(four).bots).toHaveLength(4);
  });
});
