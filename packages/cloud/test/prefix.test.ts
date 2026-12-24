import { describe, expect, it } from "vitest";
import type { ApiMemory } from "@tinybots/protocol";
import {
  computeBoundaryFingerprint,
  formatMemoryUpdateContext,
  frozenPrefixMissesMachines,
  memorySnapshotKey,
  staleInjectedMemoryKeys,
  type PrefixBoundaryInput,
} from "../src/bot/prefix";

function memory(overrides: Partial<ApiMemory> = {}): ApiMemory {
  return {
    id: "mem_test",
    botId: "bot_test",
    scope: "bot",
    kind: "fact",
    text: "Original remembered note.",
    sourceSessionId: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function boundary(): PrefixBoundaryInput {
  return {
    bot: {
      name: "Sunny",
      personality: "Calm",
      soul: "You are Sunny.",
      autoMemory: true,
      pinnedMachineId: null,
    },
    machines: [
      {
        id: "m1",
        name: "mbp",
        platform: "macos",
        toolsHash: "hash-1",
        capabilities: {
          screen: true,
          fsRead: true,
          fsWrite: false,
          run: false,
          agentCodex: false,
          agentClaude: false,
          agentAntigravity: false,
          agentOpencode: false,
          agentPi: false,
        },
      },
    ],
    connectors: [
      {
        connectorId: "c1",
        connectorName: "Docs",
        tools: [
          {
            name: "search",
            description: "Search docs",
            inputSchema: { type: "object", properties: {} },
            readonly: true,
            policy: "allow",
          },
        ],
      },
    ],
  };
}

describe("conversation boundary fingerprint", () => {
  const base = computeBoundaryFingerprint(boundary());

  it("is stable across runtime-only state (status/lastSeen/notes not in input)", () => {
    const again = computeBoundaryFingerprint({
      ...boundary(),
      machines: boundary().machines.map((machine) => ({ ...machine })),
    });
    expect(again).toBe(base);
  });

  it("changes on deliberate bot setting edits", () => {
    const cases: Array<Partial<PrefixBoundaryInput["bot"]>> = [
      { name: "Nova" },
      { personality: "Bright" },
      { soul: "You are Nova." },
      { autoMemory: false },
      { pinnedMachineId: "m1" },
    ];
    for (const patch of cases) {
      const input = boundary();
      input.bot = { ...input.bot, ...patch };
      expect(computeBoundaryFingerprint(input), JSON.stringify(patch)).not.toBe(base);
    }
  });

  it("changes on machine add/remove/rename/toolset/platform/capability edits", () => {
    const renamed = boundary();
    renamed.machines = [{ ...renamed.machines[0]!, name: "new-mbp" }];
    expect(computeBoundaryFingerprint(renamed)).not.toBe(base);

    const tools = boundary();
    tools.machines = [{ ...tools.machines[0]!, toolsHash: "hash-2" }];
    expect(computeBoundaryFingerprint(tools)).not.toBe(base);

    const platform = boundary();
    platform.machines = [{ ...platform.machines[0]!, platform: "linux" }];
    expect(computeBoundaryFingerprint(platform)).not.toBe(base);

    const capabilities = boundary();
    capabilities.machines = [
      {
        ...capabilities.machines[0]!,
        capabilities: { ...capabilities.machines[0]!.capabilities, run: true },
      },
    ];
    expect(computeBoundaryFingerprint(capabilities)).not.toBe(base);

    const added = boundary();
    added.machines = [
      ...added.machines,
      {
        id: "m2",
        name: "win",
        platform: "windows",
        toolsHash: null,
        capabilities: {
          screen: false,
          fsRead: false,
          fsWrite: false,
          run: false,
          agentCodex: false,
          agentClaude: false,
          agentAntigravity: false,
          agentOpencode: false,
          agentPi: false,
        },
      },
    ];
    expect(computeBoundaryFingerprint(added)).not.toBe(base);
    const removed = boundary();
    removed.machines = [];
    expect(computeBoundaryFingerprint(removed)).not.toBe(base);
  });

  it("changes on connector add/remove/rename/policy/toolset edits", () => {
    const policy = boundary();
    policy.connectors = [
      {
        ...policy.connectors[0]!,
        tools: [{ ...policy.connectors[0]!.tools[0]!, policy: "ask" }],
      },
    ];
    expect(computeBoundaryFingerprint(policy)).not.toBe(base);

    const description = boundary();
    description.connectors = [
      {
        ...description.connectors[0]!,
        tools: [
          {
            ...description.connectors[0]!.tools[0]!,
            description: "Updated search docs",
          },
        ],
      },
    ];
    expect(computeBoundaryFingerprint(description)).not.toBe(base);

    const schema = boundary();
    schema.connectors = [
      {
        ...schema.connectors[0]!,
        tools: [
          {
            ...schema.connectors[0]!.tools[0]!,
            inputSchema: { type: "object", properties: { q: { type: "string" } } },
          },
        ],
      },
    ];
    expect(computeBoundaryFingerprint(schema)).not.toBe(base);

    const renamed = boundary();
    renamed.connectors = [{ ...renamed.connectors[0]!, connectorName: "Knowledge" }];
    expect(computeBoundaryFingerprint(renamed)).not.toBe(base);

    const added = boundary();
    added.connectors = [
      ...added.connectors,
      { connectorId: "c2", connectorName: "Notes", tools: [] },
    ];
    expect(computeBoundaryFingerprint(added)).not.toBe(base);
    const removed = boundary();
    removed.connectors = [];
    expect(computeBoundaryFingerprint(removed)).not.toBe(base);
  });
});

describe("injected memory tracking", () => {
  it("changes keys on memory text/update and reports forgotten or updated notes", () => {
    const original = memory();
    const updated = memory({ text: "Updated note.", updatedAt: 2 });
    const originalKey = memorySnapshotKey(original);
    expect(memorySnapshotKey(updated)).not.toBe(originalKey);
    expect(staleInjectedMemoryKeys([originalKey], [original])).toEqual([]);
    expect(staleInjectedMemoryKeys([originalKey], [updated])).toEqual([originalKey]);
    expect(staleInjectedMemoryKeys([originalKey], [])).toEqual([originalKey]);

    const updatedNote = formatMemoryUpdateContext([originalKey], [updated]);
    expect(updatedNote).toContain("Updated remembered note id=mem_test");
    expect(updatedNote).not.toContain("Original remembered note.");
    const forgottenNote = formatMemoryUpdateContext([originalKey], []);
    expect(forgottenNote).toContain("Forgotten remembered note id=mem_test");
    expect(forgottenNote).toContain("do not use it");
  });
});

describe("transient boundary fingerprint failures", () => {
  it("refreshes a frozen prefix when a newly allowed machine is missing", () => {
    expect(frozenPrefixMissesMachines(["m1"], ["m1", "m2"])).toBe(true);
    expect(frozenPrefixMissesMachines(["m1", "m2"], ["m1", "m2"])).toBe(false);
    expect(frozenPrefixMissesMachines(["m1"], ["m1"])).toBe(false);
    // No live machine list (the Hub read failed too): nothing to compare.
    expect(frozenPrefixMissesMachines(["m1"], null)).toBe(false);
  });
});
