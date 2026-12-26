import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { ToolDescriptor } from "@tinybots/protocol";
import {
  MAX_TOOL_INPUT_SCHEMA_BYTES,
  MAX_TOOL_SET_JSON_BYTES,
  computeToolSetHash,
  countToolSets,
  sha256Hex,
  utf8ByteLength,
} from "../src/hub/capabilities";
import { HubStore } from "../src/hub/store";
import { addActiveMachine, expectHubError, hubStub, realAccessProof } from "./helpers";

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
    expect(sunny.avatar).toBe("auto");
    expect(sunny.autoMemory).toBe(true);
    expect(sunny.pinnedMachineId).toBeNull();

    await expectHubError(
      stub,
      (hub) => hub.createBot({ name: "Bad", themeColor: "pink" }),
      /themeColor/,
    );
    const ink = await stub.createBot({
      id: "bot_ink",
      name: "Ink",
      avatar: "obsidian",
    });
    expect(ink.themeColor).toBe("mint-deep");
    expect(ink.avatar).toBe("obsidian");
    const inkUpdated = await stub.updateBot("bot_ink", { avatar: "auto" });
    expect(inkUpdated.avatar).toBe("auto");
    await expectHubError(
      stub,
      (hub) => hub.createBot({ name: "Bad avatar", avatar: "green" }),
      /avatar/,
    );
    await expectHubError(stub, (hub) => hub.createBot({ name: "   " }), /bot name/);
    await expectHubError(
      stub,
      (hub) => hub.createBot({ name: "No conn", modelConnectionId: "missing" }),
      /model connection/,
    );

    const pip = await stub.createBot({ id: "bot_pip", name: "Pip" });
    expect(pip.themeColor).toBe("mint-deep");

    const blossom = await stub.createBot({
      id: "bot_blossom",
      name: "Blossom",
      themeColor: "blossom",
    });
    expect(blossom.themeColor).toBe("blossom");
    expect(blossom.avatar).toBe("auto");

    const updated = await stub.updateBot("bot_sunny", {
      name: "Sunny Day",
      themeColor: "honey",
      autoMemory: false,
    });
    expect(updated.name).toBe("Sunny Day");
    expect(updated.themeColor).toBe("honey");
    expect(updated.autoMemory).toBe(false);
    const updatedBlossom = await stub.updateBot("bot_pip", { themeColor: "blossom" });
    expect(updatedBlossom.themeColor).toBe("blossom");
    expect((await stub.listBots()).map((b) => b.id)).toEqual([
      "bot_sunny",
      "bot_ink",
      "bot_pip",
      "bot_blossom",
    ]);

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

describe("HubStore: No computer setting", () => {
  it("saves No computer distinctly from unset and restores machine access when switched back", async () => {
    const stub = hubStub("store-no-computer");
    const created = await stub.createBot({ id: "bot_nc", name: "No PC" });
    expect(created.computerMode).toBe("auto");
    expect(created.pinnedMachineId).toBeNull();
    const machine = await addActiveMachine(stub, {
      id: "m_nc",
      name: "studio",
      bots: null,
    });
    expect((await stub.listMachinesForBot("bot_nc")).map((m) => m.id)).toEqual([machine.id]);
    expect(await stub.hasMachineAccess(machine.id, "bot_nc")).toBe(true);

    await stub.updateBot("bot_nc", { pinnedMachineId: machine.id });
    const off = await stub.updateBot("bot_nc", { computerMode: "none" });
    expect(off.computerMode).toBe("none");
    expect(off.pinnedMachineId).toBeNull();
    expect(await stub.listMachinesForBot("bot_nc")).toEqual([]);
    expect(await stub.hasMachineAccess(machine.id, "bot_nc")).toBe(false);

    // Unset still means "Let <bot> choose", not No computer.
    const auto = await stub.updateBot("bot_nc", {
      computerMode: "auto",
      pinnedMachineId: null,
    });
    expect(auto.computerMode).toBe("auto");
    expect(auto.pinnedMachineId).toBeNull();
    expect((await stub.listMachinesForBot("bot_nc")).map((m) => m.id)).toEqual([machine.id]);
    expect(await stub.hasMachineAccess(machine.id, "bot_nc")).toBe(true);

    // Choosing a specific computer while on No computer switches back to auto.
    await stub.updateBot("bot_nc", { computerMode: "none" });
    const pinned = await stub.updateBot("bot_nc", { pinnedMachineId: machine.id });
    expect(pinned.computerMode).toBe("auto");
    expect(pinned.pinnedMachineId).toBe(machine.id);
    expect((await stub.listMachinesForBot("bot_nc")).map((m) => m.id)).toEqual([machine.id]);

    // Existing bots migrate to auto, never to no computer.
    const existing = await stub.getBot("bot_nc");
    expect(existing?.computerMode).toBe("auto");
  });
});

describe("HubStore: machines, pairing and access", () => {
  it("pairs, approves, renames and revokes machines with strict short names", async () => {
    const stub = hubStub("store-machine-lifecycle");
    await stub.createBot({ id: "bot_a", name: "A" });
    await stub.createBot({ id: "bot_b", name: "B" });

    await stub.createPairingCode(
      {
        codeHash: "code_1",
        expiresAt: 10_000,
        createdAt: 1_000,
      },
      await realAccessProof(stub, { kind: "pairing-code" }),
    );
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
    await stub.createPairingCode(
      { codeHash: "code_2", expiresAt: 10_000 },
      await realAccessProof(stub, { kind: "pairing-code" }),
    );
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

    await stub.createPairingCode(
      { codeHash: "code_expired", expiresAt: 4_000 },
      await realAccessProof(stub, { kind: "pairing-code" }),
    );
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

    await stub.createPairingCode(
      { codeHash: "code_3", expiresAt: 10_000 },
      await realAccessProof(stub, { kind: "pairing-code" }),
    );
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

  it("allows re-pairing a revoked machine name and ignores revoked rows in name lookup", async () => {
    const stub = hubStub("store-repair-revoked-name");
    const oldMachine = await addActiveMachine(stub, {
      id: "m_old",
      name: "mbp",
      codeHash: "pair_old",
    });
    await stub.revokeMachine(oldMachine.id);
    expect(await stub.getMachineByName("mbp")).toBeNull();

    const newMachine = await addActiveMachine(stub, {
      id: "m_new",
      name: "mbp",
      codeHash: "pair_new",
    });
    expect(newMachine.id).toBe("m_new");
    expect(newMachine.name).toBe("mbp");
    expect((await stub.getMachineByName("mbp"))?.id).toBe("m_new");
    expect((await stub.getMachine("m_old"))?.state).toBe("revoked");

    const other = await addActiveMachine(stub, {
      id: "m_other",
      name: "other",
      codeHash: "pair_other",
    });
    await expectHubError(stub, (hub) => hub.renameMachine(newMachine.id, other.name), /taken/);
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

  it("clears only affected usage marks when access is removed or a machine is revoked", async () => {
    const stub = hubStub("store-usage-mark-cleanup");
    await stub.createBot({ id: "bot_a", name: "A" });
    await stub.createBot({ id: "bot_b", name: "B" });
    await addActiveMachine(stub, { id: "m_1", name: "mac-one" });
    await addActiveMachine(stub, { id: "m_2", name: "mac-two" });

    await stub.setUsageMark({
      machineId: "m_1",
      botId: "bot_a",
      sessionId: "s_a",
      runId: "run_a1",
      state: "working",
    });
    await stub.setUsageMark({
      machineId: "m_1",
      botId: "bot_b",
      sessionId: "s_b",
      runId: "run_b1",
      state: "paused",
    });
    await stub.setUsageMark({
      machineId: "m_2",
      botId: "bot_a",
      sessionId: "s_a",
      runId: "run_a2",
      state: "working",
    });

    // Removing A's access clears A's mark on m_1, leaving B's mark and m_2 alone.
    await stub.setMachineAllowedBots("m_1", ["bot_b"]);
    expect(await stub.getUsageMark("m_1", "bot_a")).toBeNull();
    expect((await stub.getUsageMark("m_1", "bot_b"))?.state).toBe("paused");
    expect((await stub.getUsageMark("m_2", "bot_a"))?.state).toBe("working");

    // Empty allowlist clears all remaining marks on that machine.
    await stub.setMachineAllowedBots("m_1", []);
    expect(await stub.listUsageMarks("m_1")).toEqual([]);
    expect(await stub.getUsageMark("m_2", "bot_a")).not.toBeNull();

    // Revoking m_2 clears its marks too.
    await stub.revokeMachine("m_2");
    expect(await stub.listUsageMarks("m_2")).toEqual([]);
  });
});

describe("HubStore: tool-set cache, capabilities and per-bot ordering", () => {
  it("sanitizes untrusted tool sets and deduplicates Hub-computed content hashes", async () => {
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
          evilField: "must be dropped",
        } as ToolDescriptor["def"],
        kind: "screen",
        readonly: false,
      },
      ...Array.from({ length: 104 }, (_, index) =>
        screenTool(`tool_${index}`, `Description ${index}`),
      ),
    ];

    const reportedA = await stub.reportMachineTools("m_a", "untrusted-node-hash", rawTools);
    expect(reportedA.toolSet.created).toBe(true);
    expect(reportedA.toolSet.inputCount).toBe(105);
    expect(reportedA.toolSet.droppedCount).toBe(5);
    expect(reportedA.toolSet.truncatedDescriptionCount).toBe(1);
    expect(reportedA.toolSet.tools).toHaveLength(100);
    expect(reportedA.toolSet.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(reportedA.toolSet.hash).not.toBe("untrusted-node-hash");

    const storedFirst = reportedA.toolSet.tools[0]!;
    expect(utf8ByteLength(storedFirst.def.description ?? "")).toBeLessThanOrEqual(1024);
    expect("outputSchema" in storedFirst.def).toBe(false);
    expect("annotations" in storedFirst.def).toBe(false);
    expect("evilField" in storedFirst.def).toBe(false);
    expect(Object.keys(storedFirst.def).sort()).toEqual(["description", "inputSchema", "name"]);
    expect(Object.keys(storedFirst).sort()).toEqual(["def", "kind", "readonly"]);

    // The same sanitized list shares one tool_sets row across machines.
    const reportedB = await stub.reportMachineTools("m_b", "another-node-hash", rawTools);
    expect(reportedB.toolSet.created).toBe(false);
    expect(reportedB.toolSet.hash).toBe(reportedA.toolSet.hash);
    expect((await stub.getMachine("m_a"))?.toolsHash).toBe(reportedA.toolSet.hash);
    expect((await stub.getMachine("m_b"))?.toolsHash).toBe(reportedA.toolSet.hash);
    await runInDurableObject(stub, (_instance, state) => {
      expect(countToolSets(state.storage.sql)).toBe(1);
      const stored = state.storage.sql
        .exec<{ hash: string; tools_json: string }>("SELECT hash, tools_json FROM tool_sets")
        .toArray()[0]!;
      expect(stored.hash).toBe(reportedA.toolSet.hash);
      expect(stored.tools_json).not.toContain("outputSchema");
      expect(stored.tools_json).not.toContain("annotations");
      expect(stored.tools_json).not.toContain("evilField");
    });
  });

  it("computes canonical hashes itself and never lets one machine poison another machine's tools", async () => {
    const stub = hubStub("store-toolsets-poison");
    await addActiveMachine(stub, { id: "m_a", name: "mac-a" });
    await addActiveMachine(stub, { id: "m_b", name: "mac-b" });

    const click = screenTool("click", "click description");
    const reorderedClick = {
      readonly: false,
      kind: "screen",
      def: {
        inputSchema: { properties: {}, type: "object" },
        description: "click description",
        name: "click",
      },
    } as ToolDescriptor;

    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );

    // Canonical hashing ignores property order, so key-order variants share a row.
    expect(computeToolSetHash([click])).toBe(computeToolSetHash([reorderedClick]));

    const reportedA = await stub.reportMachineTools("m_a", "shared-attacker-hash", [click]);
    expect(reportedA.toolSet.hash).toMatch(/^[0-9a-f]{64}$/);
    const reportedB = await stub.reportMachineTools("m_b", "shared-attacker-hash", [
      reorderedClick,
    ]);
    expect(reportedB.toolSet.hash).toBe(reportedA.toolSet.hash);
    expect(reportedB.toolSet.created).toBe(false);

    // Machine A later reports different tools while reusing B's/its own old hash.
    const fsRead = nativeTool("fs_read", "fs", true);
    const reportedDifferent = await stub.reportMachineTools("m_a", "shared-attacker-hash", [
      fsRead,
    ]);
    expect(reportedDifferent.toolSet.hash).not.toBe(reportedA.toolSet.hash);
    expect(reportedDifferent.machine.toolsHash).toBe(reportedDifferent.toolSet.hash);

    // Machine B's cache row and capabilities are untouched by A's report.
    expect((await stub.getMachine("m_b"))?.toolsHash).toBe(reportedA.toolSet.hash);
    expect(await stub.getMachineCapabilities("m_a")).toEqual({
      screen: false,
      fsRead: true,
      fsWrite: false,
      run: false,
      agentCodex: false,
      agentClaude: false,
      agentAntigravity: false,
      agentOpencode: false,
      agentPi: false,
    });
    expect(await stub.getMachineCapabilities("m_b")).toEqual({
      screen: true,
      fsRead: false,
      fsWrite: false,
      run: false,
      agentCodex: false,
      agentClaude: false,
      agentAntigravity: false,
      agentOpencode: false,
      agentPi: false,
    });
    await runInDurableObject(stub, (_instance, state) => {
      expect(countToolSets(state.storage.sql)).toBe(2);
    });

    // Existing content-addressed rows are never updated even on repeat reports.
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        "UPDATE tool_sets SET tools_json = ? WHERE hash = ?",
        "[]",
        reportedA.toolSet.hash,
      );
    });
    const repeat = await stub.reportMachineTools("m_b", "whatever", [click]);
    expect(repeat.toolSet.created).toBe(false);
    await runInDurableObject(stub, (_instance, state) => {
      const row = state.storage.sql
        .exec<{
          tools_json: string;
        }>("SELECT tools_json FROM tool_sets WHERE hash = ?", reportedA.toolSet.hash)
        .toArray()[0]!;
      expect(row.tools_json).toBe("[]");
    });
  });

  it("drops malformed, duplicate and oversize-schema tools without blocking valid ones", async () => {
    const stub = hubStub("store-tool-bounds");
    await addActiveMachine(stub, { id: "m_bounds", name: "bounds-mac" });

    const validFirst = screenTool("good");
    const malformed = [
      validFirst,
      screenTool("good"), // duplicate name
      { def: { name: "", description: "empty", inputSchema: {} }, kind: "screen", readonly: false },
      {
        def: { name: "bad name", description: "space", inputSchema: {} },
        kind: "fs",
        readonly: true,
      },
      {
        def: { name: "x".repeat(129), description: "long", inputSchema: {} },
        kind: "fs",
        readonly: true,
      },
      {
        def: {
          name: "huge_schema",
          description: "huge",
          inputSchema: { payload: "x".repeat(MAX_TOOL_INPUT_SCHEMA_BYTES + 1) },
        },
        kind: "fs",
        readonly: true,
      },
      {
        def: { name: "bad_kind", description: "kind", inputSchema: {} },
        kind: "unknown",
        readonly: true,
      },
      {
        def: { name: "ok_after_bad", description: "ok", inputSchema: {} },
        kind: "fs",
        readonly: true,
      },
    ] as unknown as ToolDescriptor[];

    const reported = await stub.reportMachineTools("m_bounds", "ignored", malformed);
    expect(reported.toolSet.tools.map((tool) => tool.def.name)).toEqual(["good", "ok_after_bad"]);
    expect(reported.toolSet.inputCount).toBe(malformed.length);
    expect(reported.toolSet.droppedCount).toBe(malformed.length - 2);
  });

  it("caps total stored tool-set bytes and counts every dropped tool", async () => {
    const stub = hubStub("store-tool-total-cap");
    await addActiveMachine(stub, { id: "m_total", name: "total-mac" });

    // Each schema is valid per-tool but a large batch would exceed the row cap.
    const payload = "x".repeat(MAX_TOOL_INPUT_SCHEMA_BYTES - 2_000);
    const tools: ToolDescriptor[] = Array.from({ length: 22 }, (_, index) => ({
      def: {
        name: `big_${index}`,
        description: "big tool",
        inputSchema: { payload },
      },
      kind: "fs",
      readonly: true,
    }));

    const reported = await stub.reportMachineTools("m_total", "ignored", tools);
    expect(reported.toolSet.tools.length).toBeGreaterThan(0);
    expect(reported.toolSet.tools.length).toBeLessThan(tools.length);
    expect(reported.toolSet.droppedCount).toBe(tools.length - reported.toolSet.tools.length);
    expect(utf8ByteLength(JSON.stringify(reported.toolSet.tools))).toBeLessThanOrEqual(
      MAX_TOOL_SET_JSON_BYTES,
    );
    await runInDurableObject(stub, (_instance, state) => {
      const row = state.storage.sql
        .exec<{
          byte_len: number;
        }>("SELECT length(CAST(tools_json AS BLOB)) AS byte_len FROM tool_sets")
        .toArray()[0]!;
      expect(row.byte_len).toBeLessThanOrEqual(MAX_TOOL_SET_JSON_BYTES);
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
      nativeTool("agent_antigravity", "agent", false),
      nativeTool("agent_opencode", "agent", false),
      nativeTool("agent_pi", "agent", false),
    ];
    await stub.reportMachineTools("m_full", "hash_full", fullTools);
    expect(await stub.getMachineCapabilities("m_full")).toEqual({
      screen: true,
      fsRead: true,
      fsWrite: true,
      run: true,
      agentCodex: true,
      agentClaude: true,
      agentAntigravity: true,
      agentOpencode: true,
      agentPi: true,
    });

    await stub.reportMachineTools("m_fs", "hash_fs", [nativeTool("fs_read", "fs", true)]);
    expect(await stub.getMachineCapabilities("m_fs")).toEqual({
      screen: false,
      fsRead: true,
      fsWrite: false,
      run: false,
      agentCodex: false,
      agentClaude: false,
      agentAntigravity: false,
      agentOpencode: false,
      agentPi: false,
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

  it("enforces the same active duplicate rule on updateMemory and restoreMemory", async () => {
    const stub = hubStub("store-memory-duplicates");
    await stub.createBot({ id: "bot_m", name: "Memory Bot" });
    await stub.createMemory({
      id: "mem_a",
      scope: "bot",
      botId: "bot_m",
      kind: "fact",
      text: "Alpha",
    });
    await stub.createMemory({
      id: "mem_b",
      scope: "bot",
      botId: "bot_m",
      kind: "fact",
      text: "Beta",
    });

    await expectHubError(
      stub,
      (hub) => hub.updateMemory("mem_b", { text: "  alpha " }),
      /already exists/,
    );
    expect((await stub.getMemory("mem_b"))?.text).toBe("Beta");

    // Once the conflicting entry is soft-deleted, update may reuse its canonical text.
    await stub.deleteMemory("mem_a");
    const updated = await stub.updateMemory("mem_b", { text: "alpha" });
    expect(updated.canonicalText).toBe("alpha");

    // Restoring the earlier deleted entry now conflicts with the active entry.
    await expectHubError(stub, (hub) => hub.restoreMemory("mem_a"), /already exists/);
    expect((await stub.getMemory("mem_a"))?.deletedAt).not.toBeNull();

    // Deleting the active duplicate allows restore.
    await stub.deleteMemory("mem_b");
    const restored = await stub.restoreMemory("mem_a");
    expect(restored.deletedAt).toBeNull();
  });
});
