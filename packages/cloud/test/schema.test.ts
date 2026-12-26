import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  SCHEMA_TABLES,
  getSchemaVersion,
  hasMemoriesFts,
  initializeSchema,
} from "../src/hub/schema";
import { HubStore } from "../src/hub/store";

function hubStub(name: string) {
  return env.HUB.get(env.HUB.idFromName(name));
}

describe("Hub DO SQLite schema & versioned migrations", () => {
  it("initializes on startup and exposes schema health through HubDO fetch", async () => {
    const stub = hubStub("schema-health");
    const response = await stub.fetch("https://hub.example.test/healthz");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      object: string;
      schemaVersion: number;
      fts5: boolean;
      cachedToolSets: number;
    };
    expect(body.ok).toBe(true);
    expect(body.object).toBe("HubDO");
    expect(body.schemaVersion).toBe(30);
    expect(typeof body.fts5).toBe("boolean");
    expect(body.cachedToolSets).toBe(0);
  });

  it("creates every v7 + Dec 16 addendum table and tracks schema version", async () => {
    const stub = hubStub("schema-tables");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const tableNames = sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .map((row) => row.name);

      for (const table of SCHEMA_TABLES) {
        expect(tableNames, `missing table ${table}`).toContain(table);
      }
      expect(getSchemaVersion(sql)).toBe(30);

      const migrations = sql
        .exec<{
          version: number;
          name: string;
        }>("SELECT version, name FROM schema_migrations ORDER BY version")
        .toArray();
      expect(migrations.map((row) => row.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
      expect(["memories_fts5", "memories_fts5_skipped"]).toContain(migrations[1]!.name);
      expect(migrations[2]!.name).toBe("machine_connection_state");
      expect(["memories_fts5_trigram", "memories_fts5_trigram_skipped"]).toContain(
        migrations[3]!.name,
      );
      expect(migrations[4]!.name).toBe("routines_v1");
      expect(migrations[5]!.name).toBe("connectors_v1");
      expect(migrations[6]!.name).toBe("usage_origin_and_notices");
      expect(migrations[7]!.name).toBe("passkeys_v1");
      expect(migrations[8]!.name).toBe("connector_sign_in_v1");
      expect(migrations[9]!.name).toBe("connector_sign_in_generation");
      expect(migrations[10]!.name).toBe("web_push_v1");
      expect(migrations[19]!.name).toBe("bot_computer_mode");
    });
  });

  it("machines table has no permission/capability summary column (v7 §6.2)", async () => {
    const stub = hubStub("schema-machines-columns");
    await runInDurableObject(stub, (_instance, state) => {
      const columns = state.storage.sql
        .exec<{ name: string }>("PRAGMA table_info(machines)")
        .toArray()
        .map((row) => row.name);
      expect(columns).toEqual([
        "id",
        "name",
        "state",
        "pubkey",
        "platform",
        "bots",
        "tools_hash",
        "last_seen",
        "created_at",
        "updated_at",
        "paused",
        "node_version",
        "pairing_id",
      ]);
      expect(columns.some((name) => /permission|capability/i.test(name))).toBe(false);
    });
  });

  it("is idempotent across repeated Hub DO startups and preserves data", async () => {
    const stub = hubStub("schema-idempotent");
    const bot = await stub.createBot({ id: "bot_idem", name: "Sunny" });

    await runInDurableObject(stub, (_instance, state) => {
      const result = initializeSchema(state.storage.sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([]);
      expect(result.version).toBe(30);
    });

    expect((await stub.getBot(bot.id))?.name).toBe("Sunny");
  });

  it("enforces key schema constraints at the SQLite layer", async () => {
    const stub = hubStub("schema-constraints");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      expect(() =>
        sql.exec(
          `INSERT INTO bots (id, name, theme_color, created_at, updated_at)
           VALUES ('bad_theme', 'Bad', 'pink', 1, 1)`,
        ),
      ).toThrow();

      expect(() =>
        sql.exec(
          `INSERT INTO memories
             (id, scope, bot_id, kind, text, canonical_text, created_at, updated_at)
           VALUES ('bad_mem', 'bot', NULL, 'fact', 'x', 'x', 1, 1)`,
        ),
      ).toThrow();

      expect(() =>
        sql.exec(
          `INSERT INTO machines
             (id, name, state, platform, created_at, updated_at)
           VALUES ('m_bad', 'Bad_Name', 'pending', 'macos', 1, 1)`,
        ),
      ).toThrow();

      expect(() =>
        sql.exec(
          `INSERT INTO machines
             (id, name, state, platform, created_at, updated_at)
           VALUES ('m_bad2', 'this-name-is-too-long', 'pending', 'macos', 1, 1)`,
        ),
      ).toThrow();

      // machines.bots defaults to NULL (all current and future bots).
      sql.exec(
        `INSERT INTO machines
           (id, name, state, platform, created_at, updated_at)
         VALUES ('m_ok', 'mac-mini', 'pending', 'macos', 1, 1)`,
      );
      const bots = sql
        .exec<{ bots: string | null }>("SELECT bots FROM machines WHERE id = 'm_ok'")
        .toArray();
      expect(bots[0]?.bots).toBeNull();

      // Names are unique only among non-revoked machines.
      expect(() =>
        sql.exec(
          `INSERT INTO machines
             (id, name, state, platform, created_at, updated_at)
           VALUES ('m_dup_live', 'mac-mini', 'active', 'macos', 1, 1)`,
        ),
      ).toThrow();
      sql.exec(
        `INSERT INTO machines
           (id, name, state, platform, created_at, updated_at)
         VALUES ('m_revoked_old', 'old-mac', 'revoked', 'macos', 1, 1)`,
      );
      sql.exec(
        `INSERT INTO machines
           (id, name, state, platform, created_at, updated_at)
         VALUES ('m_resurrected', 'old-mac', 'pending', 'macos', 1, 1)`,
      );
    });
  });

  it("creates FTS5 memories_fts when supported, or records a clean skipped fallback", async () => {
    const stub = hubStub("schema-fts");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const migration = sql
        .exec<{ name: string }>("SELECT name FROM schema_migrations WHERE version = 2")
        .toArray()[0];

      if (migration?.name === "memories_fts5") {
        expect(hasMemoriesFts(sql)).toBe(true);
        const triggers = sql
          .exec<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'memories_%'",
          )
          .toArray()
          .map((row) => row.name)
          .sort();
        expect(triggers).toEqual(["memories_ad", "memories_ai", "memories_au"]);
      } else {
        expect(migration?.name).toBe("memories_fts5_skipped");
        expect(hasMemoriesFts(sql)).toBe(false);
      }
    });
  });

  it("supports the non-FTS5 migration fallback and LIKE memory search", async () => {
    const stub = hubStub("schema-forced-fallback");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const triggers = sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'trigger'")
        .toArray();
      for (const trigger of triggers) {
        sql.exec(`DROP TRIGGER IF EXISTS "${trigger.name}"`);
      }
      sql.exec("DROP TABLE IF EXISTS memories_fts");
      for (const table of [...SCHEMA_TABLES].reverse()) {
        sql.exec(`DROP TABLE IF EXISTS "${table}"`);
      }

      const result = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
        forceFtsFallback: true,
      });
      expect(result.fts5).toBe(false);
      expect(result.appliedVersions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
      expect(hasMemoriesFts(sql)).toBe(false);

      const skipped = sql
        .exec<{ name: string }>("SELECT name FROM schema_migrations WHERE version = 2")
        .toArray()[0];
      expect(skipped?.name).toBe("memories_fts5_skipped");

      const store = new HubStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      store.createBot({ id: "fallback_bot", name: "Fallback" });
      store.createMemory({
        id: "fallback_mem",
        scope: "bot",
        botId: "fallback_bot",
        kind: "preference",
        text: "Reply in Chinese",
      });
      const results = store.searchMemories("Chinese", {
        botId: "fallback_bot",
      });
      expect(results.map((memory) => memory.id)).toEqual(["fallback_mem"]);
    });
  });

  it("upgrades a Hub at schema version 17 to add pairing identity columns", async () => {
    const stub = hubStub("schema-upgrade-v17-pairing-id");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec("ALTER TABLE machines DROP COLUMN pairing_id");
      sql.exec("ALTER TABLE pairing_codes DROP COLUMN pairing_id");
      sql.exec("DELETE FROM schema_migrations WHERE version = 18");

      const result = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([18]);
      expect(result.version).toBe(30);
      const machineColumns = sql
        .exec<{ name: string }>("PRAGMA table_info(machines)")
        .toArray()
        .map((row) => row.name);
      expect(machineColumns).toContain("pairing_id");
      const codeColumns = sql
        .exec<{ name: string }>("PRAGMA table_info(pairing_codes)")
        .toArray()
        .map((row) => row.name);
      expect(codeColumns).toContain("pairing_id");
    });
  });

  it("upgrades a Hub already at schema version 6 to add usage tracking", async () => {
    const stub = hubStub("schema-upgrade-v6");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      // Roll the fresh v7 database back to the v6 layout (connectors_v1)
      // without the v7 usage columns or notices table.
      sql.exec("DROP TABLE IF EXISTS usage_notices");
      sql.exec("ALTER TABLE usage_records DROP COLUMN origin");
      sql.exec("ALTER TABLE usage_records DROP COLUMN reported_cost_usd");
      sql.exec("DELETE FROM schema_migrations WHERE version = 7");
      sql.exec(
        `INSERT INTO connectors
           (id, name, url, auth_kind, status, created_at, updated_at)
         VALUES ('conn_keep', 'Keep me', 'https://mcp.example.test', 'none', 'ready', 1, 1)`,
      );

      const result = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([7]);
      expect(result.version).toBe(30);
      const columns = sql
        .exec<{ name: string }>("PRAGMA table_info(usage_records)")
        .toArray()
        .map((row) => row.name);
      expect(columns).toContain("origin");
      expect(columns).toContain("reported_cost_usd");
      const notices = sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'usage_notices'",
        )
        .toArray();
      expect(notices).toHaveLength(1);
      const connector = sql
        .exec<{ name: string; oauth: number; oauth_json: string | null }>(
          "SELECT name, oauth, oauth_json FROM connectors WHERE id = 'conn_keep'",
        )
        .toArray()[0];
      expect(connector?.name).toBe("Keep me");
      expect(connector?.oauth).toBe(0);
      expect(connector?.oauth_json).toBeNull();
      const states = sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'connector_oauth_states'",
        )
        .toArray();
      expect(states).toHaveLength(1);
    });
  });

  it("upgrades a Hub already at schema version 10 to add Web Push tables", async () => {
    const stub = hubStub("schema-upgrade-v10");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec("DROP TABLE IF EXISTS push_deliveries");
      sql.exec("DROP TABLE IF EXISTS push_subscriptions");
      sql.exec("DELETE FROM schema_migrations WHERE version = 11");
      sql.exec(
        `INSERT INTO bots (id, name, theme_color, auto_memory, created_at, updated_at)
         VALUES ('bot_push_keep', 'Keep me', 'mint-deep', 1, 1, 1)`,
      );

      const result = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([11]);
      expect(result.version).toBe(30);
      const tables = sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('push_subscriptions', 'push_deliveries') ORDER BY name",
        )
        .toArray()
        .map((row) => row.name);
      expect(tables).toEqual(["push_deliveries", "push_subscriptions"]);
      expect(
        sql
          .exec<{ name: string }>("SELECT name FROM bots WHERE id = 'bot_push_keep'")
          .toArray()[0]?.name,
      ).toBe("Keep me");
    });
  });

  it("closes only the approvals from before passkeys that surely never ran", async () => {
    const stub = hubStub("schema-upgrade-v23-approvals");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const connector = (id: string, usedAt: number | null) =>
        sql.exec(
          `INSERT INTO connectors (id, name, url, status, created_at, updated_at, last_used_at)
           VALUES (?, ?, 'https://mcp.example/mcp', 'ready', 1, 1, ?)`,
          id,
          id,
          usedAt,
        );
      // An empty last use says nothing about the time before v22 recorded it.
      sql.exec("UPDATE schema_migrations SET applied_at = 200 WHERE version = 22");
      connector("idle", null);
      connector("used", 500);
      const approval = (id: string, on: string, status: string, decision: string | null, at: number) =>
        sql.exec(
          `INSERT INTO approvals (id, run_id, bot_id, machine_id, tool_name, args_summary, status,
             decision, created_at, resolved_at, kind, connector_id, arguments_json, expires_at)
           VALUES (?, 'run', 'bot', ?, 'send', '', ?, ?, 1, ?, 'connector', ?, '{}', 9000000000000)`,
          id,
          on,
          status,
          decision,
          at,
          on,
        );
      approval("never-ran", "idle", "approved", "allow_once", 300);
      approval("older-than-v22", "idle", "approved", "allow_once", 100);
      approval("not-yet", "used", "approved", "allow_once", 900);
      approval("may-have-run", "used", "approved", "allow_once", 300);
      approval("tool-allowed", "idle", "approved", "always_allow", 300);
      approval("denied", "idle", "denied", "deny", 100);
      approval("waiting", "idle", "pending", null, 0);
      sql.exec("DROP TABLE passkey_challenges");
      sql.exec("DROP TABLE approval_delegations");
      for (const [table, column] of [
        ["devices", "approval_window_minutes"],
        ["devices", "passkey_step"],
        ["devices", "passkey_recovery_until"],
        ["approvals", "decision_device_id"],
        ["approvals", "proof_type"],
        ["approvals", "proof_credential_id"],
        ["approvals", "closed_reason"],
      ]) {
        sql.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      }
      sql.exec("DELETE FROM schema_migrations WHERE version = 24");

      const transactionSync = <T>(fn: () => T) => state.storage.transactionSync(fn);
      expect(initializeSchema(sql, { transactionSync }).appliedVersions).toEqual([24]);
      const rows = sql
        .exec<{ id: string; status: string; closed_reason: string | null }>(
          "SELECT id, status, closed_reason FROM approvals",
        )
        .toArray();
      expect(Object.fromEntries(rows.map((row) => [row.id, [row.status, row.closed_reason]]))).toEqual({
        "never-ran": ["cancelled", "before-passkeys"],
        "not-yet": ["cancelled", "before-passkeys"],
        "may-have-run": ["approved", null],
        "older-than-v22": ["approved", null],
        "tool-allowed": ["approved", null],
        denied: ["denied", null],
        waiting: ["pending", null],
      });
      // One a bot still comes back for is closed then, with the same reason.
      const store = new HubStore(sql, { transactionSync });
      expect(store.closeUnprovenApproval("may-have-run")).toMatchObject({
        status: "cancelled",
        closedReason: "before-passkeys",
      });
      expect(store.closeUnprovenApproval("denied")!.status).toBe("denied");
      expect(store.closeUnprovenApproval("waiting")!.status).toBe("pending");
    });
  });

  it("upgrades a Hub at schema version 12 and marks older devices as unknown", async () => {
    const stub = hubStub("schema-upgrade-v12");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec("ALTER TABLE devices DROP COLUMN passkey_signin_unknown");
      sql.exec("ALTER TABLE devices DROP COLUMN sign_in_passkey_id");
      sql.exec("DELETE FROM schema_migrations WHERE version = 13");
      sql.exec(
        `INSERT INTO devices (id, label, token_hash, created_at, last_seen_at, revoked_at)
         VALUES ('dev_legacy', 'Older phone', 'legacy-token-hash', 1, 2, NULL)`,
      );

      const result = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([13]);
      expect(result.version).toBe(30);
      const legacy = sql
        .exec<{
          sign_in_passkey_id: string | null;
          passkey_signin_unknown: number;
        }>(
          "SELECT sign_in_passkey_id, passkey_signin_unknown FROM devices WHERE id = 'dev_legacy'",
        )
        .toArray()[0];
      expect(legacy).toEqual({ sign_in_passkey_id: null, passkey_signin_unknown: 1 });

      const store = new HubStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const fresh = store.createDevice({
        id: "dev_after",
        label: "New phone",
        tokenHash: "after-token-hash",
      });
      expect(fresh.signInPasskeyId).toBeNull();
      expect(fresh.passkeySignInUnknown).toBe(false);
    });
  });

  it("migrates existing bots with a default soul from their name and keeps memories intact", async () => {
    const stub = hubStub("schema-upgrade-v13-soul");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec("ALTER TABLE bots DROP COLUMN soul");
      sql.exec("ALTER TABLE bots DROP COLUMN personality");
      sql.exec("DELETE FROM schema_migrations WHERE version = 14");
      sql.exec(
        `INSERT INTO bots (id, name, theme_color, auto_memory, created_at, updated_at)
         VALUES ('bot_sunny', 'Sunny', 'apricot', 1, 1, 1),
                ('bot_pip', 'Pip', 'mint-deep', 1, 2, 2)`,
      );
      sql.exec(
        `INSERT INTO memories
           (id, scope, bot_id, kind, text, canonical_text, created_at, updated_at)
         VALUES ('mem_sunny', 'bot', 'bot_sunny', 'preference', 'Prefers window seats', 'prefers window seats', 1, 1),
                ('mem_shared', 'global', NULL, 'convention', 'Uses metric units', 'uses metric units', 2, 2)`,
      );

      const result = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([14]);
      expect(result.version).toBe(30);

      const store = new HubStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const sunny = store.getBot("bot_sunny")!;
      const pip = store.getBot("bot_pip")!;
      expect(sunny.soul).toContain("You are Sunny, a helpful personal assistant.");
      expect(pip.soul).toContain("You are Pip, a helpful personal assistant.");
      expect(sunny.personality).toBe("Warm, curious and concise.");
      expect(store.listMemories({ scope: "bot", botId: "bot_sunny" }).map((m) => m.text)).toEqual([
        "Prefers window seats",
      ]);
      expect(store.listMemories({ scope: "global", botId: null }).map((m) => m.text)).toEqual([
        "Uses metric units",
      ]);
    });
  });

  it("upgrades a Hub at schema version 14 with safety defaults on existing bots", async () => {
    const stub = hubStub("schema-upgrade-v14-safety");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec("DROP INDEX IF EXISTS idx_machine_calls_status_deadline");
      sql.exec("ALTER TABLE machine_calls DROP COLUMN deadline_at");
      sql.exec("ALTER TABLE machine_calls DROP COLUMN result_json");
      sql.exec("ALTER TABLE machine_calls DROP COLUMN async");
      sql.exec("ALTER TABLE bots DROP COLUMN max_turns");
      sql.exec("ALTER TABLE bots DROP COLUMN run_token_limit");
      sql.exec("ALTER TABLE bots DROP COLUMN run_money_limit_usd");
      sql.exec("ALTER TABLE bots DROP COLUMN routine_caps");
      sql.exec("DROP TABLE IF EXISTS push_run_notifications");
      sql.exec("DELETE FROM schema_migrations WHERE version = 15");
      sql.exec(
        `INSERT INTO bots (id, name, theme_color, personality, soul, auto_memory, created_at, updated_at)
         VALUES ('bot_old_soul', 'Pip', 'mint-deep', 'Calm.', 'You are Pip.', 1, 1, 1)`,
      );

      const result = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([15]);
      expect(result.version).toBe(30);
      const store = new HubStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const old = store.getBot("bot_old_soul")!;
      expect(old.soul).toBe("You are Pip.");
      expect(old.personality).toBe("Calm.");
      // Existing bots keep the routine safety defaults on after migration.
      expect(old.routineCaps).toBe(true);
      expect(old.maxTurns).toBeNull();
      expect(old.runTokenLimit).toBeNull();
      const columns = sql
        .exec<{ name: string }>("PRAGMA table_info(machine_calls)")
        .toArray()
        .map((row) => row.name);
      expect(columns).toEqual(
        expect.arrayContaining(["async", "result_json", "deadline_at"]),
      );
      const tables = sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .map((row) => row.name);
      expect(tables).toContain("push_run_notifications");
    });
  });

  it("upgrades a Hub at schema version 18 to allow Blossom while preserving linked data", async () => {
    const stub = hubStub("schema-upgrade-v18-blossom");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec(`
        CREATE TABLE bots_v18 (
          id                  TEXT PRIMARY KEY,
          name                TEXT NOT NULL,
          theme_color         TEXT NOT NULL DEFAULT 'mint-deep'
                              CHECK (theme_color IN ('mint-deep', 'apricot', 'citron', 'honey')),
          model_connection_id TEXT,
          model_id            TEXT,
          auto_memory         INTEGER NOT NULL DEFAULT 1 CHECK (auto_memory IN (0, 1)),
          pinned_machine_id   TEXT,
          created_at          INTEGER NOT NULL,
          updated_at          INTEGER NOT NULL,
          avatar              TEXT NOT NULL DEFAULT 'auto' CHECK (avatar IN ('auto', 'obsidian')),
          personality         TEXT NOT NULL DEFAULT 'Warm, curious and concise.',
          soul                TEXT NOT NULL DEFAULT '',
          max_turns           INTEGER,
          run_token_limit     INTEGER,
          run_money_limit_usd REAL,
          routine_caps        INTEGER NOT NULL DEFAULT 1 CHECK (routine_caps IN (0, 1))
        );
        INSERT INTO bots_v18
          (id, name, theme_color, pinned_machine_id, created_at, updated_at, avatar, personality, soul)
        VALUES ('bot_keep', 'Sunny', 'apricot', 'mach_keep', 1, 1, 'obsidian', 'Calm.', 'You are Sunny.');
        DROP TABLE bots;
        ALTER TABLE bots_v18 RENAME TO bots;
        INSERT INTO sessions (id, bot_id, title, last_opened_at, created_at, updated_at)
        VALUES ('sess_keep', 'bot_keep', 'Tokyo', 1, 1, 1);
        INSERT INTO memories
          (id, scope, bot_id, kind, text, canonical_text, created_at, updated_at)
        VALUES ('mem_keep', 'bot', 'bot_keep', 'fact', 'Likes tea', 'likes tea', 1, 1);
        INSERT INTO machines (id, name, state, platform, bots, created_at, updated_at)
        VALUES ('mach_keep', 'laptop', 'active', 'macos', NULL, 1, 1);
        INSERT INTO routines
          (id, bot_id, session_id, name, schedule_cron, prompt, schedule_json, timezone, enabled, next_run_at, created_at)
        VALUES ('rout_keep', 'bot_keep', 'sess_keep', 'Daily', '* * * * *', 'Do it',
                '{"kind":"daily","hour":9,"minute":0}', 'UTC', 1, 9999999999999, 1);
        INSERT INTO routine_occurrences
          (occurrence_key, routine_id, bot_id, scheduled_for, status, attempts, first_attempt_at, updated_at)
        VALUES ('occ_keep', 'rout_keep', 'bot_keep', 1, 'started', 0, 1, 1);
        INSERT INTO machine_notes (id, machine_id, author_bot_id, text, created_at, updated_at)
        VALUES ('note_keep', 'mach_keep', 'bot_keep', 'note', 1, 1);
        INSERT INTO machine_usage_marks (machine_id, bot_id, session_id, run_id, state, updated_at)
        VALUES ('mach_keep', 'bot_keep', 'sess_keep', 'run_keep', 'working', 1);
        INSERT INTO connectors (id, name, url, auth_kind, status, created_at, updated_at)
        VALUES ('conn_keep', 'MCP', 'https://example.com/mcp', 'none', 'ready', 1, 1);
        INSERT INTO bot_connectors (connector_id, bot_id, enabled)
        VALUES ('conn_keep', 'bot_keep', 1);
        DELETE FROM schema_migrations WHERE version IN (19, 20);
      `);

      // Production Durable Object SQLite rejects schema introspection with
      // SQLITE_AUTH when it encounters Cloudflare's internal `_cf_*` tables.
      // Fail any PRAGMA here so the migration must use its explicit child-table
      // list instead of discovering foreign keys by scanning every table.
      const guardedSql = new Proxy(sql, {
        get(target, prop, receiver) {
          if (prop === "exec") {
            return (query: string, ...bindings: unknown[]) => {
              if (/^\s*PRAGMA\b/i.test(query)) {
                throw new Error("not authorized: SQLITE_AUTH");
              }
              return (target.exec as (...args: unknown[]) => unknown)(
                query,
                ...bindings,
              );
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const result = initializeSchema(guardedSql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([19, 20]);
      expect(result.version).toBe(30);
      // The real order adds this in version 23, after the table was rebuilt.
      sql.exec("ALTER TABLE bots ADD COLUMN soul_version INTEGER NOT NULL DEFAULT 1");
      const store = new HubStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      const sunny = store.getBot("bot_keep")!;
      expect(sunny).toMatchObject({
        id: "bot_keep",
        name: "Sunny",
        themeColor: "apricot",
        avatar: "obsidian",
        personality: "Calm.",
        soul: "You are Sunny.",
        routineCaps: true,
        computerMode: "auto",
        pinnedMachineId: "mach_keep",
      });
      expect(store.listSessions("bot_keep").map((session) => session.id)).toEqual(["sess_keep"]);
      expect(store.listRoutines("bot_keep").map((routine) => routine.id)).toEqual(["rout_keep"]);
      expect(sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM routine_occurrences").one().c).toBe(1);
      expect(sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM machine_notes").one().c).toBe(1);
      expect(sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM machine_usage_marks").one().c).toBe(1);
      expect(sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM bot_connectors").one().c).toBe(1);
      expect(
        store.listMemories({ scope: "bot", botId: "bot_keep" }).map((memory) => memory.text),
      ).toEqual(["Likes tea"]);
      const blossom = store.updateBot("bot_keep", { themeColor: "blossom" });
      expect(blossom.themeColor).toBe("blossom");
    });
  });

  it("upgrades an existing database at schema version 3 to version 4", async () => {
    const stub = hubStub("schema-upgrade-v3");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      // Roll the fresh v4 database back to the v3 layout: main's machine
      // migration stays intact, while the trigram migration and its tool-call
      // table are removed and the old unicode FTS table is restored.
      for (const trigger of sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'trigger'")
        .toArray()) {
        sql.exec(`DROP TRIGGER IF EXISTS "${trigger.name}"`);
      }
      sql.exec("DROP TABLE IF EXISTS memories_fts");
      sql.exec("DROP TABLE IF EXISTS memory_tool_calls");
      sql.exec("DELETE FROM schema_migrations WHERE version = 4");
      sql.exec(`
        CREATE VIRTUAL TABLE memories_fts USING fts5(memory_id UNINDEXED, text);
        CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
          INSERT INTO memories_fts (memory_id, text) VALUES (NEW.id, NEW.text);
        END;
        CREATE TRIGGER memories_au AFTER UPDATE OF text ON memories BEGIN
          DELETE FROM memories_fts WHERE memory_id = OLD.id;
          INSERT INTO memories_fts (memory_id, text) VALUES (NEW.id, NEW.text);
        END;
        CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
          DELETE FROM memories_fts WHERE memory_id = OLD.id;
        END;
      `);
      sql.exec(
        `INSERT INTO bots (id, name, theme_color, auto_memory, created_at, updated_at)
         VALUES ('bot_upgrade', 'Upgrade', 'mint-deep', 1, 1, 1)`,
      );
      sql.exec(
        `INSERT INTO memories
           (id, scope, bot_id, kind, text, canonical_text, created_at, updated_at)
         VALUES ('mem_upgrade', 'bot', 'bot_upgrade', 'preference', '用户喜欢喝咖啡', '用户喜欢喝咖啡', 1, 1)`,
      );
      sql.exec(
        `INSERT INTO machine_calls
           (call_id, machine_id, connection_id, bot_id, origin, tool_name, status, created_at, updated_at)
         VALUES ('call_keep', 'm_keep', 'c_keep', 'bot_upgrade', 'chat', 'click', 'done', 1, 1)`,
      );

      const result = initializeSchema(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(result.appliedVersions).toEqual([4]);
      expect(result.version).toBe(30);
      expect(result.fts5).toBe(true);
      const migrations = sql
        .exec<{ version: number; name: string }>(
          "SELECT version, name FROM schema_migrations ORDER BY version",
        )
        .toArray();
      expect(migrations.map((row) => [row.version, row.name])).toEqual([
        [1, "v7_core_tables"],
        [2, "memories_fts5"],
        [3, "machine_connection_state"],
        [4, "memories_fts5_trigram"],
        [5, "routines_v1"],
        [6, "connectors_v1"],
        [7, "usage_origin_and_notices"],
        [8, "passkeys_v1"],
        [9, "connector_sign_in_v1"],
        [10, "connector_sign_in_generation"],
        [11, "web_push_v1"],
        [12, "bot_avatar_v1"],
        [13, "device_passkey_signin"],
        [14, "bot_soul"],
        [15, "unattended_safety"],
        [16, "chatgpt_device_login"],
        [17, "model_connection_providers"],
        [18, "machine_pairing_identity"],
        [19, "bot_blossom_theme"],
        [20, "bot_computer_mode"],
        [21, "machine_remote_updates"],
        [22, "secret_requests"],
        [23, "deck_data"],
        [24, "passkey_approvals"],
        [25, "passkey_notices"],
        [26, "screen_leases"],
        [27, "step_approvals"],
        [28, "step_ended_runs"],
        [29, "trusted_device_window"],
        [30, "passkey_require_setting_notice"],
      ]);
      const ftsSql = sql
        .exec<{ sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memories_fts'",
        )
        .toArray()[0]?.sql;
      expect(ftsSql?.toLowerCase()).toContain("trigram");
      expect(
        sql
          .exec<{ count: number }>("SELECT COUNT(*) AS count FROM machine_calls")
          .toArray()[0]?.count,
      ).toBe(1);
      expect(
        sql
          .exec<{ count: number }>(
            "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'memory_tool_calls'",
          )
          .toArray()[0]?.count,
      ).toBe(1);

      const store = new HubStore(sql, {
        transactionSync: (fn) => state.storage.transactionSync(fn),
      });
      expect(store.searchMemories("咖啡", { botId: "bot_upgrade" }).map((m) => m.id)).toEqual([
        "mem_upgrade",
      ]);
    });
  });
});
