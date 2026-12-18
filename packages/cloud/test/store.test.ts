import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ToolDescriptor } from "@tinybot/protocol";
import { countToolSets, utf8ByteLength } from "../src/hub/capabilities";
import { HubStore } from "../src/hub/store";
import { addActiveMachine, expectHubError, hubStub } from "./helpers";

function screenTool(name: string, description = "screen tool"): ToolDescriptor {
  return {
    def: {
      name,
      description,
      inputSchema: { type: "object", properties: {} },
    },
    kind: "screen",
    readonly: false,
  };
}

function nativeTool(name: string, kind: ToolDescriptor["kind"], readonly = true): ToolDescriptor {
  return {
    def: {
      name,
      description: `${name} tool`,
      inputSchema: { type: "object", properties: {} },
    },
    kind,
    readonly,
  };
}

describe("HubStore: bots, sessions and pins", () => {
  it("creates/updates bots with valid theme colours and lists sessions by last opened", async () => {
    const stub = hubStub("store-bots-sessions");
    const sunny = await stub.createBot({
      id: "bot_sunny",
      name: "Sunny",
      themeColor: "apricot",
      modelConnectionId: "ai_gateway",
      modelId: "deepseek/flash",
    });
    expect(sunny.themeColor).toBe("apricot");
    expect(sunny.autoMemory).toBe(true);
    expect(sunny.pinnedMachineId).toBeNull();

    await expectHubError(
      stub,
      (hub) => hub.createBot({ name: "Bad", themeColor: "pink" }),
      /themeColor/,
    );
    await expectHubError(stub, (hub) => hub.createBot({ name: "   " }), /bot name/);
    await expectHubError(
      stub,
      (hub) => hub.createBot({ name: "No conn", modelConnectionId: "missing" }),
      /model connection/,
    );

    const pip = await stub.createBot({ id: "bot_pip", name: "Pip" });
    expect(pip.themeColor).toBe("mint-deep");

    const updated = await stub.updateBot("bot_sunny", {
      name: "Sunny Day",
      themeColor: "honey",
      autoMemory: false,
    });
    expect(updated.name).toBe("Sunny Day");
    expect(updated.themeColor).toBe("honey");
    expect(updated.autoMemory).toBe(false);
    expect((await stub.listBots()).map((b) => b.id)).toEqual(["bot_sunny", "bot_pip"]);

    await stub.createSession({
      id: "s_low",
      botId: "bot_sunny",
      title: "First",
      lastOpenedAt: 100,
    });
    await stub.createSession({
      id: "s_high",
      botId: "bot_sunny",
      title: "Second",
      lastOpenedAt: 300,
    });
    await stub.createSession({
      id: "s_mid",
      botId: "bot_sunny",
      title: "Third",
      lastOpenedAt: 200,
    });
    expect((await stub.listSessions("bot_sunny")).map((s) => s.id)).toEqual([
      "s_high",
      "s_mid",
      "s_low",
    ]);

    await stub.touchSession("s_low", 400);
    expect((await stub.listSessions("bot_sunny")).map((s) => s.id)).toEqual([
      "s_low",
      "s_high",
      "s_mid",
    ]);
    const renamed = await stub.updateSessionTitle("s_low", "Renamed");
    expect(renamed.title).toBe("Renamed");
  });
});

describe("HubStore: machines, pairing and access", () => {
  it("pairs, approves, renames and revokes machines with strict short names", async () => {
    const stub = hubStub("store-machine-lifecycle");
    await stub.createBot({ id: "bot_a", name: "A" });
    await stub.createBot({ id: "bot_b", name: "B" });

    await stub.createPairingCode({
      codeHash: "code_1",
      expiresAt: 10_000,
      createdAt: 1_000,
    });
    await expectHubError(
      stub,
      (hub) =>
        hub.pairMachine({
          pairingCodeHash: "code_1",
          id: "m_bad",
          name: "Bad_Name",
          pubkey: "pk",
          platform: "macos",
          now: 2_000,
        }),
      /machine name/,
    );
    await expectHubError(
      stub,
      (hub) =>
        hub.pairMachine({
          pairingCodeHash: "code_1",
          id: "m_long",
          name: "a".repeat(17),
          pubkey: "pk",
          platform: "macos",
          now: 2_000,
        }),
      /machine name/,
    );
    await expectHubError(
      stub,
      (hub) =>
        hub.pairMachine({
          pairingCodeHash: "code_1",
          id: "m_upper",
          name: "MBP",
          pubkey: "pk",
          platform: "macos",
          now: 2_000,
        }),
      /machine name/,
    );

    const pending = await stub.pairMachine({
      pairingCodeHash: "code_1",
      id: "m_mbp",
      name: "mbp",
      pubkey: "pk_mbp",
      platform: "macos",
      now: 2_000,
    });
    expect(pending.state).toBe("pending");
    expect(pending.bots).toBeNull();
    expect(pending.pubkey).toBe("pk_mbp");

    // Duplicate names and reused pairing codes are rejected.
    await stub.createPairingCode({ codeHash: "code_2", expiresAt: 10_000 });
    await expectHubError(
      stub,
      (hub) =>
        hub.pairMachine({
          pairingCodeHash: "code_2",
          id: "m_dup",
          name: "mbp",
          pubkey: "pk2",
          platform: "windows",
          now: 2_000,
        }),
      /taken/,
    );
    // The failed duplicate-name pair rolled back, so the pairing code is still usable.
    const retried = await stub.pairMachine({
      pairingCodeHash: "code_2",
      id: "m_dup_ok",
      name: "dup-ok",
      pubkey: "pk2",
      platform: "windows",
      now: 2_000,
    });
    expect(retried.name).toBe("dup-ok");
    await expectHubError(
      stub,
      (hub) =>
        hub.pairMachine({
          pairingCodeHash: "code_1",
          id: "m_reuse",
          name: "reuse",
          pubkey: "pk3",
          platform: "linux",
          now: 2_000,
        }),
      /already used/,
    );

    await stub.createPairingCode({ codeHash: "code_expired", expiresAt: 4_000 });
    await expectHubError(
      stub,
      (hub) =>
        hub.pairMachine({
          pairingCodeHash: "code_expired",
          id: "m_exp",
          name: "expired",
          pubkey: "pk",
          platform: "linux",
          now: 4_000,
        }),
      /expired/,
    );

    const active = await stub.approveMachine("m_mbp", { name: "macbook-pro" });
    expect(active.state).toBe("active");
    expect(active.name).toBe("macbook-pro");
    await expectHubError(stub, (hub) => hub.approveMachine("m_mbp"), /not pending/);

    await stub.createPairingCode({ codeHash: "code_3", expiresAt: 10_000 });
    await stub.pairMachine({
      pairingCodeHash: "code_3",
      id: "m_win",
      name: "win",
      pubkey: "pk_win",
      platform: "windows",
      now: 2_000,
    });
    await stub.approveMachine("m_win");

    await expectHubError(stub, (hub) => hub.renameMachine("m_mbp", "WIN"), /machine name/);
    await expectHubError(stub, (hub) => hub.renameMachine("m_mbp", "win"), /taken/);
    const renamed = await stub.renameMachine("m_mbp", "travel-mac");
    expect(renamed.name).toBe("travel-mac");

    await stub.pinMachine("bot_a", "m_mbp");
    await stub.pinMachine("bot_b", "m_mbp");
    const revoked = await stub.revokeMachine("m_mbp");
    expect(revoked.state).toBe("revoked");
    expect(revoked.pubkey).toBeNull();
    expect(await stub.hasMachineAccess("m_mbp", "bot_a")).toBe(false);
    expect((await stub.getBot("bot_a"))?.pinnedMachineId).toBeNull();
    expect((await stub.getBot("bot_b"))?.pinnedMachineId).toBeNull();
  });

  it("treats machines.bots = NULL as all current and future bots, and preserves explicit lists", async () => {
    const stub = hubStub("store-default-access");
    await stub.createBot({ id: "bot_a", name: "A" });
    await stub.createBot({ id: "bot_b", name: "B" });

    const open = await addActiveMachine(stub, {
      id: "m_open",
      name: "open-mac",
      bots: null,
    });
    expect(open.bots).toBeNull();

    const botC = await stub.createBot({ id: "bot_c", name: "C" });
    expect(botC.id).toBe("bot_c");
    expect(await stub.hasMachineAccess("m_open", "bot_c")).toBe(true);
    expect((await stub.listMachinesForBot("bot_c")).map((m) => m.id)).toContain("m_open");

    const restricted = await addActiveMachine(stub, {
      id: "m_restricted",
      name: "studio-pc",
      bots: ["bot_a"],
    });
    expect(restricted.bots).toEqual(["bot_a"]);

    // Creating a new bot preserves explicit restrictions.
    await stub.createBot({ id: "bot_d", name: "D" });
    expect(await stub.hasMachineAccess("m_restricted", "bot_a")).toBe(true);
    expect(await stub.hasMachineAccess("m_restricted", "bot_d")).toBe(false);
    expect((await stub.listMachinesForBot("bot_d")).map((m) => m.id)).not.toContain("m_restricted");

    // Adding the new bot later works.
    await stub.setMachineAllowedBots("m_restricted", ["bot_a", "bot_d"]);
    expect(await stub.hasMachineAccess("m_restricted", "bot_d")).toBe(true);

    // Empty list keeps the machine paired but allows no bots.
    const empty = await stub.setMachineAllowedBots("m_restricted", []);
    expect(empty.machine.state).toBe("active");
    expect(empty.machine.bots).toEqual([]);
    expect(await stub.hasMachineAccess("m_restricted", "bot_a")).toBe(false);
    expect((await stub.listMachinesForBot("bot_a")).map((m) => m.id)).toEqual(["m_open"]);

    // Explicit list still preserved after another bot is created.
    await stub.setMachineAllowedBots("m_restricted", ["bot_a"]);
    await stub.createBot({ id: "bot_e", name: "E" });
    expect((await stub.getMachine("m_restricted"))?.bots).toEqual(["bot_a"]);
    expect(await stub.hasMachineAccess("m_restricted", "bot_e")).toBe(false);

    // Restoring NULL grants everyone including future bots.
    const restored = await stub.setMachineAllowedBots("m_restricted", null);
    expect(restored.machine.bots).toBeNull();
    expect(await stub.hasMachineAccess("m_restricted", "bot_e")).toBe(true);
    await stub.createBot({ id: "bot_f", name: "F" });
    expect(await stub.hasMachineAccess("m_restricted", "bot_f")).toBe(true);

    await expectHubError(
      stub,
      (hub) => hub.setMachineAllowedBots("m_restricted", ["missing_bot"]),
      /does not exist/,
    );
  });

  it("removing a bot's access clears only that bot's pin and reports cleared pins", async () => {
    const stub = hubStub("store-pin-clearing");
    await stub.createBot({ id: "bot_a", name: "A" });
    await stub.createBot({ id: "bot_b", name: "B" });
    await stub.createBot({ id: "bot_c", name: "C" });

    await addActiveMachine(stub, { id: "m_1", name: "mac-one" });
    await addActiveMachine(stub, { id: "m_2", name: "mac-two" });

    await stub.pinMachine("bot_a", "m_1");
    await stub.pinMachine("bot_b", "m_1");
    await stub.pinMachine("bot_c", "m_2");

    const result = await stub.setMachineAllowedBots("m_1", ["bot_b"]);
    expect(result.machine.bots).toEqual(["bot_b"]);
    expect(result.clearedPins).toEqual([{ botId: "bot_a", machineId: "m_1" }]);

    expect((await stub.getBot("bot_a"))?.pinnedMachineId).toBeNull();
    expect((await stub.getBot("bot_b"))?.pinnedMachineId).toBe("m_1");
    expect((await stub.getBot("bot_c"))?.pinnedMachineId).toBe("m_2");

    // Unauthorized bots cannot pin or be pinned; restoring access does not restore the old pin.
    await expectHubError(stub, (hub) => hub.pinMachine("bot_a", "m_1"), /not allowed/);
    await stub.setMachineAllowedBots("m_1", ["bot_a", "bot_b"]);
    expect((await stub.getBot("bot_a"))?.pinnedMachineId).toBeNull();
    expect((await stub.getBot("bot_b"))?.pinnedMachineId).toBe("m_1");

    // Unpinning one bot leaves other bots' pins untouched.
    const unpinned = await stub.unpinMachine("bot_b");
    expect(unpinned.pinnedMachineId).toBeNull();
    expect((await stub.getBot("bot_c"))?.pinnedMachineId).toBe("m_2");

    // Empty allowlist clears all pins on that machine.
    await stub.pinMachine("bot_a", "m_1");
    await stub.pinMachine("bot_b", "m_1");
    const clearedAll = await stub.setMachineAllowedBots("m_1", []);
    expect(clearedAll.clearedPins.map((p) => p.botId).sort()).toEqual(["bot_a", "bot_b"]);
    expect((await stub.getBot("bot_a"))?.pinnedMachineId).toBeNull();
    expect((await stub.getBot("bot_b"))?.pinnedMachineId).toBeNull();
    expect((await stub.getBot("bot_c"))?.pinnedMachineId).toBe("m_2");
  });
});

describe("HubStore: machine notes and shared usage marks", () => {
  it("rejects unauthorized bots on machine notes read and write", async () => {
    const stub = hubStub("store-machine-notes");
    await stub.createBot({ id: "bot_a", name: "A" });
    await stub.createBot({ id: "bot_b", name: "B" });
    await stub.createBot({ id: "bot_c", name: "C" });
    await addActiveMachine(stub, {
      id: "m_mac",
      name: "mac",
      bots: ["bot_a", "bot_b"],
    });

    const noteA = await stub.addMachineNote("m_mac", "bot_a", "Safari is signed in");
    const noteB = await stub.addMachineNote("m_mac", "bot_b", "Project folder: proj");
    expect(noteA.authorBotId).toBe("bot_a");
    expect(noteB.authorBotId).toBe("bot_b");

    const notes = await stub.listMachineNotes("m_mac", "bot_a");
    expect(notes.map((n) => n.authorBotId)).toEqual(["bot_a", "bot_b"]);
    expect(notes[0]?.text).toBe("Safari is signed in");

    await expectHubError(stub, (hub) => hub.listMachineNotes("m_mac", "bot_c"), /access/);
    await expectHubError(
      stub,
      (hub) => hub.addMachineNote("m_mac", "bot_c", "Should not write"),
      /access/,
    );
    await expectHubError(stub, (hub) => hub.addMachineNote("m_mac", "bot_a", "   "), /non-empty/);
    await expectHubError(
      stub,
      (hub) => hub.addMachineNote("m_mac", "bot_a", "x".repeat(2001)),
      /at most/,
    );
  });

  it("allows multiple bots to share usage marks and clears them independently", async () => {
    const stub = hubStub("store-usage-marks");
    await stub.createBot({ id: "bot_a", name: "A" });
    await stub.createBot({ id: "bot_b", name: "B" });
    await stub.createBot({ id: "bot_c", name: "C" });
    await addActiveMachine(stub, { id: "m_shared", name: "shared", bots: ["bot_a", "bot_b"] });

    const a = await stub.setUsageMark({
      machineId: "m_shared",
      botId: "bot_a",
      sessionId: "s_a",
      runId: "run_a",
      state: "working",
      summary: "Checking in",
    });
    const b = await stub.setUsageMark({
      machineId: "m_shared",
      botId: "bot_b",
      sessionId: "s_b",
      runId: "run_b",
      state: "paused",
      summary: "Waiting",
    });
    expect(a.state).toBe("working");
    expect(b.state).toBe("paused");

    const marks = await stub.listUsageMarks("m_shared");
    expect(marks.map((m) => m.botId).sort()).toEqual(["bot_a", "bot_b"]);

    // Pause updates only A; B's mark stays intact.
    const pausedA = await stub.setUsageMark({
      machineId: "m_shared",
      botId: "bot_a",
      sessionId: "s_a",
      runId: "run_a",
      state: "paused",
      summary: "Held",
    });
    expect(pausedA.state).toBe("paused");
    expect((await stub.getUsageMark("m_shared", "bot_b"))?.state).toBe("paused");

    // Clearing with the wrong run is a no-op; clearing A leaves B.
    expect(await stub.clearUsageMark("m_shared", "bot_a", "run_other")).toBe(false);
    expect(await stub.clearUsageMark("m_shared", "bot_a", "run_a")).toBe(true);
    expect(await stub.getUsageMark("m_shared", "bot_a")).toBeNull();
    expect(await stub.getUsageMark("m_shared", "bot_b")).not.toBeNull();

    // Clearing B removes only B.
    expect(await stub.clearUsageMark("m_shared", "bot_b")).toBe(true);
    expect(await stub.listUsageMarks("m_shared")).toEqual([]);

    // Unauthorized bot cannot set a usage mark.
    await expectHubError(
      stub,
      (hub) =>
        hub.setUsageMark({
          machineId: "m_shared",
          botId: "bot_c",
          sessionId: "s_c",
          runId: "run_c",
          state: "working",
        }),
      /access/,
    );
  });
});

describe("HubStore: tool-set cache, capabilities and per-bot ordering", () => {
  it("sanitizes untrusted tool sets and deduplicates content-addressed hashes", async () => {
    const stub = hubStub("store-toolsets");
    await addActiveMachine(stub, { id: "m_a", name: "mac-a" });
    await addActiveMachine(stub, { id: "m_b", name: "mac-b" });

    const longDescription = "é".repeat(900) + " tail";
    const rawTools: ToolDescriptor[] = [
      {
        def: {
          name: "click",
          description: longDescription,
          inputSchema: { type: "object", properties: { x: { type: "number" } } },
          outputSchema: { type: "object" },
          annotations: { readOnlyHint: false },
        } as ToolDescriptor["def"],
        kind: "screen",
        readonly: false,
      },
      ...Array.from({ length: 104 }, (_, index) =>
        screenTool(`tool_${index}`, `Description ${index}`),
      ),
    ];

    const reportedA = await stub.reportMachineTools("m_a", "hash_shared", rawTools);
    expect(reportedA.toolSet.created).toBe(true);
    expect(reportedA.toolSet.inputCount).toBe(105);
    expect(reportedA.toolSet.droppedCount).toBe(5);
    expect(reportedA.toolSet.truncatedDescriptionCount).toBe(1);
    expect(reportedA.toolSet.tools).toHaveLength(100);

    const storedFirst = reportedA.toolSet.tools[0]!;
    expect(utf8ByteLength(storedFirst.def.description ?? "")).toBeLessThanOrEqual(1024);
    expect("outputSchema" in storedFirst.def).toBe(false);
    expect("annotations" in storedFirst.def).toBe(false);
    expect(Object.keys(storedFirst).sort()).toEqual(["def", "kind", "readonly"]);

    // The same content hash shares one tool_sets row across machines.
    const reportedB = await stub.reportMachineTools("m_b", "hash_shared", rawTools);
    expect(reportedB.toolSet.created).toBe(false);
    expect((await stub.getMachine("m_a"))?.toolsHash).toBe("hash_shared");
    expect((await stub.getMachine("m_b"))?.toolsHash).toBe("hash_shared");
    await runInDurableObject(stub, (_instance, state) => {
      expect(countToolSets(state.storage.sql)).toBe(1);
      const stored = state.storage.sql
        .exec<{ tools_json: string }>("SELECT tools_json FROM tool_sets WHERE hash = 'hash_shared'")
        .toArray()[0]!;
      expect(stored.tools_json).not.toContain("outputSchema");
      expect(stored.tools_json).not.toContain("annotations");
    });
  });

  it("derives capabilities strictly from tool_sets and keeps them shared", async () => {
    const stub = hubStub("store-capabilities");
    await addActiveMachine(stub, { id: "m_full", name: "full-mac" });
    await addActiveMachine(stub, { id: "m_fs", name: "fs-mac" });

    const fullTools = [
      screenTool("click"),
      nativeTool("fs_list", "fs", true),
      nativeTool("fs_read", "fs", true),
      nativeTool("fs_write", "fs", false),
      nativeTool("run_exec", "run", false),
      nativeTool("agent_codex", "agent", false),
      nativeTool("agent_claude", "agent", false),
    ];
    await stub.reportMachineTools("m_full", "hash_full", fullTools);
    expect(await stub.getMachineCapabilities("m_full")).toEqual({
      screen: true,
      fsRead: true,
      fsWrite: true,
      run: true,
      agentCodex: true,
      agentClaude: true,
    });

    await stub.reportMachineTools("m_fs", "hash_fs", [nativeTool("fs_read", "fs", true)]);
    expect(await stub.getMachineCapabilities("m_fs")).toEqual({
      screen: false,
      fsRead: true,
      fsWrite: false,
      run: false,
      agentCodex: false,
      agentClaude: false,
    });

    // Machine listing exposes the same shared derivation for the Computers UI.
    await expectHubError(stub, (hub) => hub.listMachinesForBot("missing"), /does not exist/);
    const bot = await stub.createBot({ id: "bot_cap", name: "Cap" });
    expect(bot.id).toBe("bot_cap");
    const machines = await stub.listMachinesForBot("bot_cap");
    expect(machines.find((m) => m.id === "m_full")?.capabilities).toEqual(
      await stub.getMachineCapabilities("m_full"),
    );
  });

  it("sorts machines per bot by recency of that bot's actions, never-used last in pairing order", async () => {
    const stub = hubStub("store-recency");
    await stub.createBot({ id: "bot_a", name: "A" });
    await stub.createBot({ id: "bot_b", name: "B" });
    await stub.createBot({ id: "bot_c", name: "C" });

    await addActiveMachine(stub, { id: "m_1", name: "one", createdAt: 100 });
    await addActiveMachine(stub, { id: "m_2", name: "two", createdAt: 200 });
    await addActiveMachine(stub, { id: "m_3", name: "three", createdAt: 300 });

    // Bot A used m2 then m1 (m3 never used).
    await stub.createAction({
      callId: "call_a1",
      runId: "run_a",
      botId: "bot_a",
      machineId: "m_2",
      origin: "chat",
      toolName: "click",
      status: "ok",
      createdAt: 500,
    });
    await stub.createAction({
      callId: "call_a2",
      runId: "run_a",
      botId: "bot_a",
      machineId: "m_1",
      origin: "chat",
      toolName: "click",
      status: "ok",
      createdAt: 700,
    });
    expect((await stub.listMachinesForBot("bot_a")).map((m) => m.id)).toEqual([
      "m_1",
      "m_2",
      "m_3",
    ]);
    expect((await stub.listMachinesForBot("bot_a")).map((m) => m.lastUsedAt)).toEqual([
      700,
      500,
      null,
    ]);

    // Bot B has its own independent ordering.
    await stub.createAction({
      callId: "call_b1",
      runId: "run_b",
      botId: "bot_b",
      machineId: "m_3",
      origin: "routine",
      toolName: "fs_read",
      status: "ok",
      createdAt: 900,
    });
    await stub.createAction({
      callId: "call_b2",
      runId: "run_b",
      botId: "bot_b",
      machineId: "m_2",
      origin: "routine",
      toolName: "fs_read",
      status: "ok",
      createdAt: 800,
    });
    expect((await stub.listMachinesForBot("bot_b")).map((m) => m.id)).toEqual([
      "m_3",
      "m_2",
      "m_1",
    ]);

    // Bot C never used any machine -> pairing order.
    expect((await stub.listMachinesForBot("bot_c")).map((m) => m.id)).toEqual([
      "m_1",
      "m_2",
      "m_3",
    ]);
    // Bot A's ordering unchanged by B.
    expect((await stub.listMachinesForBot("bot_a")).map((m) => m.id)).toEqual([
      "m_1",
      "m_2",
      "m_3",
    ]);
  });
});

describe("HubStore: memories", () => {
  it("enforces scope/kind/text invariants, canonical dedup, soft delete/restore and FTS/LIKE search", async () => {
    const stub = hubStub("store-memories");
    await stub.createBot({ id: "bot_m", name: "Memory Bot" });

    const botMemory = await stub.createMemory({
      id: "mem_bot",
      scope: "bot",
      botId: "bot_m",
      kind: "preference",
      text: "Reply in Chinese.",
      sourceMsgId: "msg_1",
    });
    expect(botMemory.canonicalText).toBe("reply in chinese");
    const globalMemory = await stub.createMemory({
      id: "mem_global",
      scope: "global",
      kind: "fact",
      text: "The main machine is mbp",
    });
    expect(globalMemory.botId).toBeNull();

    await expectHubError(
      stub,
      (hub) =>
        hub.createMemory({
          scope: "bot",
          botId: "bot_m",
          kind: "fact",
          text: "  reply in chinese  ",
        }),
      /already exists/,
    );
    await expectHubError(
      stub,
      (hub) =>
        hub.createMemory({
          scope: "bot",
          kind: "fact",
          text: "Missing bot",
        }),
      /botId/,
    );
    await expectHubError(
      stub,
      (hub) =>
        hub.createMemory({
          scope: "global",
          botId: "bot_m",
          kind: "fact",
          text: "Bad global",
        }),
      /botId/,
    );
    await expectHubError(
      stub,
      (hub) =>
        hub.createMemory({
          scope: "bot",
          botId: "bot_m",
          kind: "fact",
          text: "x".repeat(301),
        }),
      /memory text/,
    );

    expect((await stub.searchMemories("Chinese", { botId: "bot_m" })).map((m) => m.id)).toEqual([
      "mem_bot",
    ]);
    expect(
      (await stub.searchMemories("mbp", { scope: "global", botId: null })).map((m) => m.id),
    ).toEqual(["mem_global"]);

    // Soft delete hides from default lists and search; restore brings it back.
    const deleted = await stub.deleteMemory("mem_bot", 5_000);
    expect(deleted.deletedAt).toBe(5_000);
    expect((await stub.searchMemories("Chinese")).map((m) => m.id)).toEqual([]);
    expect((await stub.listMemories({ botId: "bot_m" })).length).toBe(0);
    expect((await stub.listMemories({ botId: "bot_m", includeDeleted: true })).length).toBe(1);
    await stub.restoreMemory("mem_bot");
    expect((await stub.searchMemories("Chinese")).map((m) => m.id)).toEqual(["mem_bot"]);

    // Updates keep canonical text and FTS index in sync.
    await stub.updateMemory("mem_bot", { text: "Use pnpm for this repo" });
    expect((await stub.searchMemories("pnpm")).map((m) => m.id)).toEqual(["mem_bot"]);
    expect((await stub.searchMemories("Chinese")).map((m) => m.id)).toEqual([]);

    // Soft-deleted entries purge after the retention window.
    await stub.deleteMemory("mem_bot", 6_000);
    expect(await stub.purgeDeletedMemories(7_000)).toBe(1);
    expect(await stub.getMemory("mem_bot")).toBeNull();

    // Forced fallback exercises the LIKE path even when FTS5 is present.
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const fallback = new HubStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        forceFtsFallback: true,
      });
      const found = fallback.searchMemories("mbp", { scope: "global" });
      expect(found.map((m) => m.id)).toEqual(["mem_global"]);
    });
  });
});
