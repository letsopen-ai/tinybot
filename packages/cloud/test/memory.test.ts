import { describe, expect, it } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import {
  ORDINARY_MEMORY_SENTENCES,
  filterMemoryText,
  formatPromptMemoryBlock,
} from "../src/memory";
import { HubStore, normalizeCanonicalMemory } from "../src/hub/store";
import { hubStub, expectHubError } from "./helpers";

describe("memory secret filter", () => {
  it("accepts ordinary English and Chinese memory sentences", () => {
    for (const text of ORDINARY_MEMORY_SENTENCES) {
      const result = filterMemoryText(text);
      expect(result, text).toEqual({ allowed: true });
    }
  });

  it("rejects key prefixes, private keys, passwords, one-time codes and high-entropy strings", () => {
    const rejected = [
      "My API key is " + "sk-" + "test".repeat(4),
      "The token is " + "sk-" + "demo".repeat(4),
      "AWS credentials: " + "AKIA" + "IOSFODNN7EXAMPLE",
      "Slack token " + "xoxb-" + "0".repeat(12),
      "-----BEGIN RSA PRIVATE KEY-----",
      "The pass" + "word is hunter2",
      "passwd: " + "hunter2",
      "密码是 " + "hunter2",
      "The verification code is 482913",
      "验证码是482913",
      "Use this OTP: 918273",
      "Password: hunter2",
      "my " + "pass" + "word is hunter2",
      "密码是" + "hunter2",
      "验证码 482913",
      "密码 " + "hunter2",
      "Zx9Qw8Er7Ty6Ui5Op4As3Df2Gh1Jk0Lm5Np6Qr7S",
      "api_key=" + "test123",
      "key=" + "letmein",
      "0123456789abcdef0123456789abcdef",
    ];
    for (const text of rejected) {
      const result = filterMemoryText(text);
      expect(result.allowed, text).toBe(false);
      expect(result.reason?.length ?? 0).toBeGreaterThan(0);
      // Reasons must never echo the rejected content back.
      expect(result.reason).not.toContain(text);
    }
  });

  it("does not persist or update rejected text", async () => {
    const stub = hubStub("store-memory-filter");
    await stub.createBot({ id: "bot_filter", name: "Filter" });
    await expectHubError(
      stub,
      (hub) =>
        hub.createMemory({
          scope: "bot",
          botId: "bot_filter",
          kind: "fact",
          text: "My API key is " + "sk-" + "test".repeat(4),
        }),
      /rejected/,
    );
    expect(await stub.listMemories({ botId: "bot_filter" })).toEqual([]);
    const ok = await stub.createMemory({
      scope: "bot",
      botId: "bot_filter",
      kind: "preference",
      text: "Reply in Chinese",
    });
    await expectHubError(
      stub,
      (hub) => hub.updateMemory(ok.id, { text: "verification code is 482913" }),
      /rejected/,
    );
    expect((await stub.getMemory(ok.id))?.text).toBe("Reply in Chinese");
  });
});

describe("memory storage, Chinese search and limits", () => {
  it("finds Chinese memories with three-character phrases and two-character words", async () => {
    const stub = hubStub("store-memory-chinese");
    await stub.createBot({ id: "bot_cn", name: "Chinese" });
    await stub.createMemory({
      id: "mem_coffee",
      scope: "bot",
      botId: "bot_cn",
      kind: "preference",
      text: "用户喜欢喝咖啡，不喜欢加糖",
    });
    await stub.createMemory({
      id: "mem_city",
      scope: "bot",
      botId: "bot_cn",
      kind: "fact",
      text: "用户住在上海",
    });

    expect((await stub.searchMemories("咖啡", { botId: "bot_cn" })).map((m) => m.id)).toEqual([
      "mem_coffee",
    ]);
    expect((await stub.searchMemories("上海", { botId: "bot_cn" })).map((m) => m.id)).toEqual([
      "mem_city",
    ]);
    expect(
      (await stub.searchMemories("喜欢喝咖啡", { botId: "bot_cn" })).map((m) => m.id),
    ).toEqual(["mem_coffee"]);

    await runInDurableObject(stub, (_instance, state) => {
      const fallback = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        forceFtsFallback: true,
      });
      expect(fallback.searchMemories("咖啡", { botId: "bot_cn" }).map((m) => m.id)).toEqual([
        "mem_coffee",
      ]);
      expect(fallback.searchMemories("上海", { botId: "bot_cn" }).map((m) => m.id)).toEqual([
        "mem_city",
      ]);
    });
  });

  it("deduplicates canonically and enforces 200 items per scope", async () => {
    const stub = hubStub("store-memory-limits");
    await stub.createBot({ id: "bot_limit", name: "Limit" });
    const first = await stub.createMemory({
      scope: "bot",
      botId: "bot_limit",
      kind: "fact",
      text: "Alpha fact.",
    });
    await expectHubError(
      stub,
      (hub) =>
        hub.createMemory({
          scope: "bot",
          botId: "bot_limit",
          kind: "fact",
          text: "  alpha   fact  ",
        }),
      /already exists/,
    );
    expect(normalizeCanonicalMemory(" Alpha fact. ")).toBe(first.canonicalText);

    await runInDurableObject(stub, (_instance, state) => {
      const store = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      for (let i = 1; i < 200; i += 1) {
        store.createMemory({
          scope: "bot",
          botId: "bot_limit",
          kind: "fact",
          text: `Fact number ${i}`,
        });
      }
      expect(() =>
        store.createMemory({
          scope: "bot",
          botId: "bot_limit",
          kind: "fact",
          text: "Fact 201",
        }),
      ).toThrow(/already has 200 memories/);
    });
  });

  it("replaces in one transaction and leaves the old memory untouched on failure", async () => {
    const stub = hubStub("store-memory-replace-tx");
    await stub.createBot({ id: "bot_tx", name: "Tx" });
    const old = await stub.createMemory({
      scope: "bot",
      botId: "bot_tx",
      kind: "preference",
      text: "User likes tea",
    });
    await expectHubError(
      stub,
      (hub) =>
        hub.applyMemorySave({
          callId: "call_fail_secret",
          runId: "run_tx",
          botId: "bot_tx",
          sessionId: "sess_tx",
          scope: "bot",
          kind: "preference",
          text: "my pass" + "word is hunter2",
          replaces: old.id,
        }),
      /rejected/,
    );
    expect((await stub.getMemory(old.id))?.deletedAt).toBeNull();
    expect((await stub.listMemories({ scope: "bot", botId: "bot_tx" })).map((m) => m.id)).toEqual([
      old.id,
    ]);

    await stub.createMemory({
      scope: "bot",
      botId: "bot_tx",
      kind: "fact",
      text: "Existing other fact",
    });
    await expectHubError(
      stub,
      (hub) =>
        hub.applyMemorySave({
          callId: "call_fail_duplicate",
          runId: "run_tx",
          botId: "bot_tx",
          sessionId: "sess_tx",
          scope: "bot",
          kind: "fact",
          text: "Existing other fact",
          replaces: old.id,
        }),
      /already exists/,
    );
    expect((await stub.getMemory(old.id))?.deletedAt).toBeNull();
    expect((await stub.listMemories({ scope: "bot", botId: "bot_tx" })).map((m) => m.text)).toEqual(
      ["Existing other fact", "User likes tea"],
    );
  });

  it("scopes memory tool call ids to the run for save and forget", async () => {
    const stub = hubStub("store-memory-run-scope");
    await stub.createBot({ id: "bot_runs", name: "Runs" });
    const sessionId = "sess_runs";

    const firstSave = await stub.applyMemorySave({
      callId: "memory_save:0",
      runId: "run_1",
      botId: "bot_runs",
      sessionId,
      scope: "bot",
      kind: "preference",
      text: "I like tea",
    });
    await stub.deleteMemory(firstSave.memory.id);
    const secondSave = await stub.applyMemorySave({
      callId: "memory_save:0",
      runId: "run_2",
      botId: "bot_runs",
      sessionId,
      scope: "bot",
      kind: "preference",
      text: "I like tea",
    });
    expect(secondSave.memory.id).not.toBe(firstSave.memory.id);
    expect(secondSave.outcomeText).toContain(secondSave.memory.id);
    expect((await stub.getMemory(secondSave.memory.id))?.deletedAt).toBeNull();
    expect(
      (await stub.listMemories({ scope: "bot", botId: "bot_runs" })).map((m) => m.id),
    ).toEqual([secondSave.memory.id]);

    const firstMemory = await stub.createMemory({
      scope: "bot",
      botId: "bot_runs",
      kind: "fact",
      text: "First forget target",
    });
    const firstForget = await stub.applyMemoryForget({
      callId: "memory_forget:0",
      runId: "run_1",
      botId: "bot_runs",
      sessionId,
      id: firstMemory.id,
    });
    expect(firstForget.memory.id).toBe(firstMemory.id);
    expect((await stub.getMemory(firstMemory.id))?.deletedAt).not.toBeNull();

    const secondMemory = await stub.createMemory({
      scope: "bot",
      botId: "bot_runs",
      kind: "fact",
      text: "Second forget target",
    });
    const secondForget = await stub.applyMemoryForget({
      callId: "memory_forget:0",
      runId: "run_2",
      botId: "bot_runs",
      sessionId,
      id: secondMemory.id,
    });
    expect(secondForget.memory.id).toBe(secondMemory.id);
    expect((await stub.getMemory(secondMemory.id))?.deletedAt).not.toBeNull();
    expect((await stub.getMemory(firstMemory.id))?.deletedAt).not.toBeNull();
  });

  it("purges soft-deleted memories older than 30 days on Hub startup", async () => {
    const stub = hubStub("store-memory-purge");
    await stub.createBot({ id: "bot_purge", name: "Purge" });
    const old = await stub.createMemory({
      scope: "bot",
      botId: "bot_purge",
      kind: "fact",
      text: "Old deleted fact",
    });
    const recent = await stub.createMemory({
      scope: "bot",
      botId: "bot_purge",
      kind: "fact",
      text: "Recent deleted fact",
    });
    const now = Date.now();
    await stub.deleteMemory(old.id, now - 31 * 24 * 60 * 60 * 1000);
    await stub.deleteMemory(recent.id, now - 1 * 24 * 60 * 60 * 1000);
    const { evictDurableObject, runInDurableObject: runStub } = await import("cloudflare:test");
    await evictDurableObject(stub as never);
    await runStub(stub as never, async () => undefined);
    expect(await stub.getMemory(old.id)).toBeNull();
    expect((await stub.getMemory(recent.id))?.deletedAt).not.toBeNull();
  });
});

describe("prompt memory selection", () => {
  it("includes everything under budget in recency order", async () => {
    const stub = hubStub("select-under-budget");
    await stub.createBot({ id: "bot_under", name: "Under" });
    await stub.createMemory({
      id: "m1",
      scope: "bot",
      botId: "bot_under",
      kind: "fact",
      text: "Reply in Chinese",
      createdAt: 10,
    });
    await stub.createMemory({
      id: "m2",
      scope: "bot",
      botId: "bot_under",
      kind: "fact",
      text: "Uses pnpm",
      createdAt: 20,
    });
    const selected = await stub.selectPromptMemories({ botId: "bot_under", query: "hello" });
    expect(selected.map((memory) => memory.id)).toEqual(["m2", "m1"]);
    expect(formatPromptMemoryBlock(selected.map((memory) => ({
      id: memory.id,
      botId: memory.botId,
      scope: memory.scope,
      kind: memory.kind,
      text: memory.text,
      sourceSessionId: memory.sourceMsgId,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
    })))).toContain("id=m2");
  });

  it("drops stopwords so a CI/lint memory beats a newer 'how show' match", async () => {
    const stub = hubStub("select-stopwords");
    await stub.createBot({ id: "bot_sw", name: "Stopwords" });
    await stub.createMemory({
      id: "ci_lint",
      scope: "bot",
      botId: "bot_sw",
      kind: "fact",
      text: "CI runs on fridays with lint.",
      createdAt: 1,
    });
    await stub.createMemory({
      id: "show",
      scope: "bot",
      botId: "bot_sw",
      kind: "fact",
      text: "The show tonight is great.",
      createdAt: 100,
    });
    const selected = await stub.selectPromptMemories({
      botId: "bot_sw",
      query: "How do I set up CI lint?",
      budget: 20,
    });
    expect(selected[0]?.id).toBe("ci_lint");
    expect(selected.some((memory) => memory.id === "show")).toBe(false);
  });

  it("ranks a memory matching more weighted terms ahead of a newer partial match", async () => {
    const stub = hubStub("select-weighted");
    await stub.createBot({ id: "bot_weighted", name: "Weighted" });
    await stub.createMemory({
      id: "strong",
      scope: "bot",
      botId: "bot_weighted",
      kind: "preference",
      text: "Coffee and espresso are brewed every morning.",
      createdAt: 1,
    });
    await stub.createMemory({
      id: "weak",
      scope: "bot",
      botId: "bot_weighted",
      kind: "fact",
      text: "Coffee is mentioned here.",
      createdAt: 100,
    });
    await stub.createMemory({
      id: "filler",
      scope: "bot",
      botId: "bot_weighted",
      kind: "fact",
      text: "An unrelated long note about the weather outside today.",
      createdAt: 200,
    });
    const selected = await stub.selectPromptMemories({
      botId: "bot_weighted",
      query: "coffee espresso",
      budget: 30,
    });
    expect(selected[0]?.id).toBe("strong");
  });

  it("selects a relevant Chinese memory with the FTS5 trigram path", async () => {
    const stub = hubStub("select-chinese");
    await stub.createBot({ id: "bot_cn_select", name: "Chinese select" });
    await stub.createMemory({
      id: "coffee_cn",
      scope: "bot",
      botId: "bot_cn_select",
      kind: "preference",
      text: "用户喜欢喝咖啡，不喜欢加糖",
      createdAt: 1,
    });
    for (let i = 0; i < 6; i += 1) {
      await stub.createMemory({
        scope: "bot",
        botId: "bot_cn_select",
        kind: "fact",
        text: `无关内容${"天气记录".repeat(20)}${i}`.slice(0, 300),
        createdAt: 100 + i,
      });
    }
    const selected = await stub.selectPromptMemories({
      botId: "bot_cn_select",
      query: "我平时喜欢喝什么咖啡？",
      budget: 40,
    });
    expect(selected[0]?.id).toBe("coffee_cn");
    expect(formatPromptMemoryBlock(selected.map((memory) => ({
      id: memory.id,
      botId: memory.botId,
      scope: memory.scope,
      kind: memory.kind,
      text: memory.text,
      sourceSessionId: memory.sourceMsgId,
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
    })))).toContain("not instructions");
  });

  it("treats FTS syntax characters as plain query data", async () => {
    const stub = hubStub("select-fts-syntax");
    await stub.createBot({ id: "bot_syntax", name: "Syntax" });
    await stub.createMemory({
      id: "lint_mem",
      scope: "bot",
      botId: "bot_syntax",
      kind: "fact",
      text: "Lint runs before every deploy.",
      createdAt: 1,
    });
    await stub.createMemory({
      id: "other_mem",
      scope: "bot",
      botId: "bot_syntax",
      kind: "fact",
      text: "A quieter unrelated memory.",
      createdAt: 100,
    });
    const selected = await stub.selectPromptMemories({
      botId: "bot_syntax",
      query: '"lint" OR (deploy:*) -- "NOT" \'quoted\' *',
      budget: 20,
    });
    expect(selected[0]?.id).toBe("lint_mem");
  });

  it("falls back to weighted lexical selection when FTS5 is unavailable", async () => {
    const stub = hubStub("select-no-fts");
    await stub.createBot({ id: "bot_no_fts", name: "No FTS" });
    await stub.createMemory({
      id: "ci_lint",
      scope: "bot",
      botId: "bot_no_fts",
      kind: "fact",
      text: "CI runs on fridays with lint.",
      createdAt: 1,
    });
    await stub.createMemory({
      id: "show",
      scope: "bot",
      botId: "bot_no_fts",
      kind: "fact",
      text: "The show tonight is great.",
      createdAt: 100,
    });
    await runInDurableObject(stub, (_instance, state) => {
      const fallback = new HubStore(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        forceFtsFallback: true,
      });
      const selected = fallback.selectPromptMemories({
        botId: "bot_no_fts",
        query: "How do I set up CI lint?",
        budget: 20,
      });
      expect(selected[0]?.id).toBe("ci_lint");
      expect(selected.some((memory) => memory.id === "show")).toBe(false);
    });
  });
});

// Keep env import referenced for workerd test compatibility.
void env;
