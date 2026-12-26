import type { Platform } from "@tinybots/protocol";

/**
 * Versioned SQLite schema for the singleton Hub Durable Object.
 *
 * Design references:
 * - v7 §3 (Hub DO owns primary SQLite data), §4 (memory + optional FTS5),
 *   §6.2–§6.3 (machines + content-addressed tool_sets, no permission summary),
 *   §9.3 (devices, invites, pairing)
 * - addendum 2026-12-16 (multi-session bots, per-bot pin/theme/model/memory,
 *   default access `machines.bots = NULL`, shared usage marks, machine notes)
 */

export type SqlDatabase = SqlStorage;

export const SCHEMA_TABLES = [
  "devices",
  "device_invites",
  "passkeys",
  "webauthn_challenges",
  "passkey_challenges",
  "approval_delegations",
  "bots",
  "sessions",
  "memories",
  "memory_tool_calls",
  "machines",
  "machine_calls",
  "pairing_codes",
  "tool_sets",
  "machine_notes",
  "machine_usage_marks",
  "model_connections",
  "chatgpt_device_login",
  "connectors",
  "connector_tools",
  "bot_connectors",
  "bot_connector_tools",
  "connector_oauth_states",
  "routines",
  "routine_occurrences",
  "routine_tool_calls",
  "approvals",
  "actions",
  "usage_records",
  "usage_notices",
  "hub_settings",
  "push_subscriptions",
  "push_deliveries",
  "push_run_notifications",
  "machine_updates",
  "credential_requests",
  "credential_events",
  "unknown_results",
  "soul_changes",
  "screen_lease_fences",
  "screen_leases",
  "screen_lease_queue",
  "screen_lease_inflight",
  "screen_lease_wakeups",
  "step_screen_looks",
  "step_refusal_counts",
  "step_run_dirs",
  "step_ended_runs",
  "schema_migrations",
] as const;

export type SchemaTable = (typeof SCHEMA_TABLES)[number];

export const DEFAULT_MODEL_CONNECTIONS = [
  {
    id: "ai_gateway",
    kind: "ai_gateway",
    label: "Cloudflare AI Gateway",
  },
  {
    id: "chatgpt_legacy",
    kind: "chatgpt_legacy",
    label: "ChatGPT (Codex)",
  },
  {
    id: "custom_openai",
    kind: "custom_openai",
    label: "Custom OpenAI-compatible API",
  },
  {
    id: "opencode_go",
    kind: "opencode_go",
    label: "OpenCode Go",
  },
  {
    id: "openrouter",
    kind: "openrouter",
    label: "OpenRouter",
  },
] as const;

const CORE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS devices (
  id           TEXT PRIMARY KEY,
  label        TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at   INTEGER
);

CREATE TABLE IF NOT EXISTS device_invites (
  code_hash             TEXT PRIMARY KEY,
  created_by_device_id  TEXT NOT NULL,
  expires_at            INTEGER NOT NULL,
  used_at               INTEGER,
  created_at            INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_connections (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK (kind IN ('ai_gateway', 'chatgpt_legacy', 'custom_openai', 'opencode_go', 'openrouter')),
  label            TEXT NOT NULL,
  config_json      TEXT NOT NULL DEFAULT '{}',
  encrypted_secret TEXT,
  status           TEXT NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bots (
  id                  TEXT PRIMARY KEY,
  name                TEXT NOT NULL,
  theme_color         TEXT NOT NULL DEFAULT 'mint-deep'
                      CHECK (theme_color IN ('mint-deep', 'apricot', 'citron', 'honey', 'blossom')),
  model_connection_id TEXT,
  model_id            TEXT,
  auto_memory         INTEGER NOT NULL DEFAULT 1 CHECK (auto_memory IN (0, 1)),
  pinned_machine_id   TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id             TEXT PRIMARY KEY,
  bot_id         TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  last_opened_at INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_bot_last_opened
  ON sessions (bot_id, last_opened_at DESC);

CREATE TABLE IF NOT EXISTS memories (
  id             TEXT PRIMARY KEY,
  scope          TEXT NOT NULL CHECK (scope IN ('bot', 'global')),
  bot_id         TEXT,
  kind           TEXT NOT NULL CHECK (kind IN ('preference', 'fact', 'convention')),
  text           TEXT NOT NULL,
  canonical_text TEXT NOT NULL,
  source_msg_id  TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  deleted_at     INTEGER,
  CHECK ((scope = 'global' AND bot_id IS NULL) OR (scope = 'bot' AND bot_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_memories_scope_bot
  ON memories (scope, bot_id, deleted_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_memories_canonical
  ON memories (scope, bot_id, canonical_text);

-- v7 §6.2: machines never stores a permission summary. Capabilities are always
-- derived from the reported tool list in tool_sets.
CREATE TABLE IF NOT EXISTS machines (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL
             CHECK (
               length(name) BETWEEN 1 AND 16
               AND name GLOB '[a-z]*'
               AND name NOT GLOB '*[^a-z0-9-]*'
             ),
  state      TEXT NOT NULL CHECK (state IN ('pending', 'active', 'revoked')),
  pubkey     TEXT,
  platform   TEXT NOT NULL CHECK (platform IN ('macos', 'windows', 'linux')),
  bots       TEXT,
  tools_hash TEXT,
  last_seen  INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Short names are unique among non-revoked machines so an unpaired computer
-- can be paired again under its old name once it is removed.
CREATE UNIQUE INDEX IF NOT EXISTS idx_machines_name_live
  ON machines (name) WHERE state <> 'revoked';

CREATE TABLE IF NOT EXISTS pairing_codes (
  code_hash  TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL,
  used_at    INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tool_sets (
  hash       TEXT PRIMARY KEY,
  tools_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS machine_notes (
  id            TEXT PRIMARY KEY,
  machine_id    TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  author_bot_id TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  text          TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_machine_notes_machine
  ON machine_notes (machine_id, created_at ASC);

CREATE TABLE IF NOT EXISTS machine_usage_marks (
  machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  bot_id     TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  run_id     TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('working', 'paused')),
  summary    TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (machine_id, bot_id)
);

CREATE TABLE IF NOT EXISTS routines (
  id           TEXT PRIMARY KEY,
  bot_id       TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
  session_id   TEXT,
  name         TEXT NOT NULL,
  schedule_cron TEXT NOT NULL,
  prompt       TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  next_run_at  INTEGER,
  last_run_at  INTEGER,
  last_status  TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_routines_next_run
  ON routines (enabled, next_run_at);

CREATE TABLE IF NOT EXISTS approvals (
  id            TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL,
  bot_id        TEXT NOT NULL,
  machine_id    TEXT NOT NULL,
  tool_name     TEXT NOT NULL,
  args_summary  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'cancelled')),
  decision_by   TEXT,
  created_at    INTEGER NOT NULL,
  resolved_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_approvals_run
  ON approvals (run_id, status);

CREATE TABLE IF NOT EXISTS actions (
  call_id     TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL,
  bot_id      TEXT NOT NULL,
  machine_id  TEXT NOT NULL,
  origin      TEXT NOT NULL CHECK (origin IN ('chat', 'routine')),
  tool_name   TEXT NOT NULL,
  status      TEXT NOT NULL,
  duration_ms INTEGER,
  result_json TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_actions_bot_machine_created
  ON actions (bot_id, machine_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_actions_machine_created
  ON actions (machine_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_actions_run
  ON actions (run_id, created_at DESC);

CREATE TABLE IF NOT EXISTS usage_records (
  id                 TEXT PRIMARY KEY,
  day_utc            TEXT NOT NULL,
  bot_id             TEXT NOT NULL,
  run_id             TEXT,
  connection_kind    TEXT NOT NULL
                     CHECK (connection_kind IN ('ai_gateway', 'chatgpt_legacy', 'custom_openai', 'opencode_go', 'openrouter')),
  model_id           TEXT NOT NULL,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  cached_tokens      INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd REAL NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_day_bot
  ON usage_records (day_utc, bot_id);

CREATE TABLE IF NOT EXISTS hub_settings (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

const MEMORY_FTS_SQL = `
CREATE VIRTUAL TABLE memories_fts USING fts5(
  memory_id UNINDEXED,
  text
);

CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts (memory_id, text) VALUES (NEW.id, NEW.text);
END;

CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF text ON memories BEGIN
  DELETE FROM memories_fts WHERE memory_id = OLD.id;
  INSERT INTO memories_fts (memory_id, text) VALUES (NEW.id, NEW.text);
END;

CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  DELETE FROM memories_fts WHERE memory_id = OLD.id;
END;

INSERT INTO memories_fts (memory_id, text) SELECT id, text FROM memories;
`;

const MEMORY_TOOL_CALLS_SQL = `
CREATE TABLE IF NOT EXISTS memory_tool_calls (
  call_id      TEXT NOT NULL,
  run_id       TEXT NOT NULL,
  bot_id       TEXT NOT NULL,
  session_id   TEXT NOT NULL,
  request_key  TEXT NOT NULL,
  action       TEXT NOT NULL CHECK (action IN ('saved', 'replaced', 'forgotten')),
  memory_id    TEXT NOT NULL,
  replaced_id  TEXT,
  outcome_text TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (run_id, bot_id, call_id, request_key)
);
`;

const MEMORY_TRIGRAM_FTS_SQL = `
DROP TRIGGER IF EXISTS memories_ai;
DROP TRIGGER IF EXISTS memories_au;
DROP TRIGGER IF EXISTS memories_ad;
DROP TABLE IF EXISTS memories_fts;
CREATE VIRTUAL TABLE memories_fts USING fts5(
  memory_id UNINDEXED,
  text,
  tokenize = 'trigram'
);
CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memories_fts (memory_id, text) VALUES (NEW.id, NEW.text);
END;
CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE OF text ON memories BEGIN
  DELETE FROM memories_fts WHERE memory_id = OLD.id;
  INSERT INTO memories_fts (memory_id, text) VALUES (NEW.id, NEW.text);
END;
CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  DELETE FROM memories_fts WHERE memory_id = OLD.id;
END;
INSERT INTO memories_fts (memory_id, text) SELECT id, text FROM memories;
`;

export interface InitializeSchemaOptions {
  now?: () => number;
  transactionSync?: <T>(fn: () => T) => T;
  /**
   * Test-only escape hatch to verify the non-FTS5 fallback path in an
   * environment that otherwise supports FTS5.
   */
  forceFtsFallback?: boolean;
}

export interface InitializeSchemaResult {
  version: number;
  fts5: boolean;
  appliedVersions: number[];
}

function probeFts5(sql: SqlDatabase): boolean {
  const probeTable = "__tinybot_fts5_probe";
  try {
    sql.exec(`DROP TABLE IF EXISTS ${probeTable}`);
    sql.exec(`CREATE VIRTUAL TABLE ${probeTable} USING fts5(x)`);
    sql.exec(`DROP TABLE ${probeTable}`);
    return true;
  } catch {
    try {
      sql.exec(`DROP TABLE IF EXISTS ${probeTable}`);
    } catch {
      // ignore cleanup failure if FTS5 is unsupported
    }
    return false;
  }
}

function probeTrigramFts5(sql: SqlDatabase): boolean {
  const probeTable = "__tinybot_trigram_probe";
  try {
    sql.exec(`DROP TABLE IF EXISTS ${probeTable}`);
    sql.exec(`CREATE VIRTUAL TABLE ${probeTable} USING fts5(x, tokenize = 'trigram')`);
    sql.exec(`DROP TABLE ${probeTable}`);
    return true;
  } catch {
    try {
      sql.exec(`DROP TABLE IF EXISTS ${probeTable}`);
    } catch {
      // ignore cleanup failure
    }
    return false;
  }
}

export function hasMemoriesFts(sql: SqlDatabase): boolean {
  const rows = sql
    .exec<{
      name: string;
    }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memories_fts' LIMIT 1")
    .toArray();
  return rows.length > 0;
}

export function getSchemaVersion(sql: SqlDatabase): number {
  const rows = sql
    .exec<{ version: number | null }>("SELECT MAX(version) AS version FROM schema_migrations")
    .toArray();
  return rows[0]?.version ?? 0;
}

/**
 * Applies pending versioned migrations exactly once. Safe to call on every
 * Hub DO startup/construction; all DDL is additionally IF NOT EXISTS.
 */
export function initializeSchema(
  sql: SqlDatabase,
  options: InitializeSchemaOptions = {},
): InitializeSchemaResult {
  const now = options.now ?? (() => Date.now());
  const transaction = options.transactionSync ?? (<T>(fn: () => T): T => fn());

  sql.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const applied = new Set(
    sql
      .exec<{ version: number }>("SELECT version FROM schema_migrations")
      .toArray()
      .map((row) => row.version),
  );
  const appliedVersions: number[] = [];

  const recordMigration = (version: number, name: string): void => {
    sql.exec(
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
      version,
      name,
      now(),
    );
    applied.add(version);
    appliedVersions.push(version);
  };

  if (!applied.has(1)) {
    transaction(() => {
      sql.exec(CORE_SCHEMA_SQL);
      const timestamp = now();
      for (const connection of DEFAULT_MODEL_CONNECTIONS) {
        sql.exec(
          `INSERT OR IGNORE INTO model_connections
             (id, kind, label, config_json, encrypted_secret, status, updated_at)
           VALUES (?, ?, ?, '{}', NULL, 'not_configured', ?)`,
          connection.id,
          connection.kind,
          connection.label,
          timestamp,
        );
      }
      recordMigration(1, "v7_core_tables");
    });
  }

  // Probe per call so tests can force the fallback path without affecting
  // other Hub instances. On a fresh database this only runs before v2 applies.
  if (!applied.has(2)) {
    const ftsSupported = !options.forceFtsFallback && probeFts5(sql);
    transaction(() => {
      if (ftsSupported) {
        sql.exec(MEMORY_FTS_SQL);
        recordMigration(2, "memories_fts5");
      } else {
        // Clean fallback: record that optional FTS5 was skipped so migrations
        // stay monotonic; memory search uses LIKE against memories.text.
        recordMigration(2, "memories_fts5_skipped");
      }
    });
  }

  if (!applied.has(3)) {
    transaction(() => {
      sql.exec("ALTER TABLE machines ADD COLUMN paused INTEGER NOT NULL DEFAULT 0");
      sql.exec("ALTER TABLE machines ADD COLUMN node_version TEXT");
      sql.exec(`
        CREATE TABLE IF NOT EXISTS machine_calls (
          call_id       TEXT PRIMARY KEY,
          machine_id    TEXT NOT NULL,
          connection_id TEXT NOT NULL,
          bot_id        TEXT NOT NULL,
          origin        TEXT NOT NULL CHECK (origin IN ('chat', 'routine')),
          tool_name     TEXT NOT NULL,
          status        TEXT NOT NULL,
          created_at    INTEGER NOT NULL,
          updated_at    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_machine_calls_machine
          ON machine_calls (machine_id, status);
      `);
      recordMigration(3, "machine_connection_state");
    });
  }

  // v4: trigram tokenizer so Chinese text is searchable with FTS5. If the
  // environment cannot create a trigram table, drop the old tokenizer and
  // rely on the LIKE fallback in searchMemories.
  if (!applied.has(4)) {
    const trigramSupported =
      !options.forceFtsFallback && hasMemoriesFts(sql) && probeTrigramFts5(sql);
    transaction(() => {
      sql.exec(MEMORY_TOOL_CALLS_SQL);
      if (trigramSupported) {
        sql.exec(MEMORY_TRIGRAM_FTS_SQL);
        recordMigration(4, "memories_fts5_trigram");
      } else {
        if (hasMemoriesFts(sql)) {
          sql.exec(`
            DROP TRIGGER IF EXISTS memories_ai;
            DROP TRIGGER IF EXISTS memories_au;
            DROP TRIGGER IF EXISTS memories_ad;
            DROP TABLE IF EXISTS memories_fts;
          `);
        }
        recordMigration(4, "memories_fts5_trigram_skipped");
      }
    });
  }

  // v5: structured routine schedules, owner time zones, last outcome/reason,
  // occurrence deduplication/retry state, and idempotent routine tool calls.
  if (!applied.has(5)) {
    transaction(() => {
      sql.exec("ALTER TABLE routines ADD COLUMN schedule_json TEXT");
      sql.exec("ALTER TABLE routines ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'");
      sql.exec("ALTER TABLE routines ADD COLUMN last_outcome TEXT");
      sql.exec("ALTER TABLE routines ADD COLUMN last_reason TEXT");
      sql.exec(`
        CREATE TABLE IF NOT EXISTS routine_occurrences (
          occurrence_key TEXT PRIMARY KEY,
          routine_id     TEXT NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
          bot_id         TEXT NOT NULL,
          scheduled_for  INTEGER NOT NULL,
          status         TEXT NOT NULL,
          reason         TEXT,
          run_id         TEXT,
          attempts       INTEGER NOT NULL DEFAULT 0,
          first_attempt_at INTEGER NOT NULL,
          retry_at       INTEGER,
          updated_at     INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_routine_occurrences_routine
          ON routine_occurrences (routine_id, scheduled_for DESC);
        CREATE INDEX IF NOT EXISTS idx_routine_occurrences_retry
          ON routine_occurrences (status, retry_at);
        CREATE TABLE IF NOT EXISTS routine_tool_calls (
          call_id      TEXT NOT NULL,
          run_id       TEXT NOT NULL,
          bot_id       TEXT NOT NULL,
          session_id   TEXT NOT NULL,
          request_key  TEXT NOT NULL,
          action       TEXT NOT NULL CHECK (action IN ('created', 'updated', 'deleted')),
          routine_id   TEXT NOT NULL,
          outcome_text TEXT NOT NULL,
          created_at   INTEGER NOT NULL,
          PRIMARY KEY (run_id, bot_id, call_id, request_key)
        );
      `);
      recordMigration(5, "routines_v1");
    });
  }

  // v6 (Part of #13): remote HTTP connectors, per-bot switches/tool policies
  // and connector approval metadata on the existing approvals table.
  if (!applied.has(6)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS connectors (
          id               TEXT PRIMARY KEY,
          name             TEXT NOT NULL,
          url              TEXT NOT NULL,
          auth_kind        TEXT NOT NULL DEFAULT 'none'
                           CHECK (auth_kind IN ('none', 'token', 'header')),
          header_name      TEXT,
          encrypted_secret TEXT,
          status           TEXT NOT NULL DEFAULT 'untested'
                           CHECK (status IN ('untested', 'ready', 'error')),
          last_error       TEXT,
          tools_synced_at  INTEGER,
          created_at       INTEGER NOT NULL,
          updated_at       INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS connector_tools (
          connector_id      TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
          name              TEXT NOT NULL,
          description       TEXT NOT NULL DEFAULT '',
          input_schema_json TEXT NOT NULL DEFAULT '{}',
          readonly          INTEGER NOT NULL DEFAULT 0 CHECK (readonly IN (0, 1)),
          ordinal           INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (connector_id, name)
        );
        CREATE TABLE IF NOT EXISTS bot_connectors (
          connector_id TEXT NOT NULL REFERENCES connectors(id) ON DELETE CASCADE,
          bot_id       TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
          enabled      INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
          PRIMARY KEY (connector_id, bot_id)
        );
        CREATE TABLE IF NOT EXISTS bot_connector_tools (
          connector_id TEXT NOT NULL,
          bot_id       TEXT NOT NULL,
          tool_name    TEXT NOT NULL,
          policy       TEXT NOT NULL CHECK (policy IN ('off', 'ask', 'allow')),
          PRIMARY KEY (connector_id, bot_id, tool_name)
        );
      `);
      sql.exec("ALTER TABLE approvals ADD COLUMN kind TEXT NOT NULL DEFAULT 'computer'");
      sql.exec("ALTER TABLE approvals ADD COLUMN connector_id TEXT");
      sql.exec("ALTER TABLE approvals ADD COLUMN connector_name TEXT");
      sql.exec("ALTER TABLE approvals ADD COLUMN session_id TEXT");
      sql.exec("ALTER TABLE approvals ADD COLUMN call_id TEXT");
      sql.exec("ALTER TABLE approvals ADD COLUMN arguments_json TEXT");
      sql.exec("ALTER TABLE approvals ADD COLUMN decision TEXT");
      sql.exec("ALTER TABLE approvals ADD COLUMN expires_at INTEGER");
      sql.exec(`
        CREATE INDEX IF NOT EXISTS idx_approvals_session
          ON approvals (session_id, created_at ASC);
      `);
      recordMigration(6, "connectors_v1");
    });
  }

  // v7: usage origin/reported cost and once-per-level/day soft-limit notices.
  if (!applied.has(7)) {
    transaction(() => {
      sql.exec("ALTER TABLE usage_records ADD COLUMN origin TEXT NOT NULL DEFAULT 'chat'");
      sql.exec("ALTER TABLE usage_records ADD COLUMN reported_cost_usd REAL");
      sql.exec(`
        CREATE TABLE IF NOT EXISTS usage_notices (
          id              TEXT PRIMARY KEY,
          day_local       TEXT NOT NULL,
          timezone        TEXT NOT NULL,
          level           TEXT NOT NULL CHECK (level IN ('80', '100')),
          threshold       REAL NOT NULL,
          kind            TEXT NOT NULL CHECK (kind IN ('tokens', 'money')),
          used_amount     REAL NOT NULL,
          limit_amount    REAL NOT NULL,
          created_at      INTEGER NOT NULL,
          acknowledged_at INTEGER,
          UNIQUE (day_local, level)
        );
        CREATE INDEX IF NOT EXISTS idx_usage_notices_day
          ON usage_notices (day_local, acknowledged_at);
      `);
      recordMigration(7, "usage_origin_and_notices");
    });
  }

  // v8: WebAuthn passkeys for signing in with Face ID / Touch ID. Only public
  // keys and credential IDs are stored. Challenges are single-use, purpose
  // bound, and registration challenges are also bound to the signed-in device.
  if (!applied.has(8)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS passkeys (
          id            TEXT PRIMARY KEY,
          credential_id TEXT NOT NULL UNIQUE,
          public_key    TEXT NOT NULL,
          device_id     TEXT NOT NULL,
          name          TEXT NOT NULL,
          counter       INTEGER NOT NULL DEFAULT 0,
          transports    TEXT NOT NULL DEFAULT '[]',
          created_at    INTEGER NOT NULL,
          last_used_at  INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_passkeys_device
          ON passkeys (device_id, created_at ASC);
        CREATE TABLE IF NOT EXISTS webauthn_challenges (
          id         TEXT PRIMARY KEY,
          challenge  TEXT NOT NULL UNIQUE,
          purpose    TEXT NOT NULL CHECK (purpose IN ('register', 'signin')),
          device_id  TEXT,
          expires_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires
          ON webauthn_challenges (expires_at);
      `);
      recordMigration(8, "passkeys_v1");
    });
  }

  // v9: browser sign-in for remote MCP connectors. OAuth endpoints and the
  // client registration live in `oauth_json` (never secret). Access, refresh
  // and client secrets stay in the existing encrypted_secret column. Pending
  // sign-ins are single-use, hashed, short-lived, and bound to the owner's
  // device and the exact connector.
  if (!applied.has(9)) {
    transaction(() => {
      sql.exec("ALTER TABLE connectors ADD COLUMN oauth INTEGER NOT NULL DEFAULT 0");
      sql.exec("ALTER TABLE connectors ADD COLUMN oauth_json TEXT");
      sql.exec(`
        CREATE TABLE IF NOT EXISTS connector_oauth_states (
          state_hash        TEXT PRIMARY KEY,
          binding_hash      TEXT NOT NULL,
          device_id         TEXT NOT NULL,
          connector_id      TEXT NOT NULL,
          issuer            TEXT NOT NULL,
          encrypted_verifier TEXT NOT NULL,
          redirect_uri      TEXT NOT NULL,
          scope             TEXT,
          created_at        INTEGER NOT NULL,
          expires_at        INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_connector_oauth_states_expires
          ON connector_oauth_states (expires_at);
      `);
      recordMigration(9, "connector_sign_in_v1");
    });
  }

  // v10: sign-in writes are generation-bound so a refresh or code exchange
  // that was in flight while the owner signed out or changed the connector is
  // discarded instead of storing tokens for a different configuration. The
  // pending state also records the exact resource it was started for.
  if (!applied.has(10)) {
    transaction(() => {
      sql.exec(
        "ALTER TABLE connectors ADD COLUMN oauth_generation INTEGER NOT NULL DEFAULT 0",
      );
      sql.exec(
        "ALTER TABLE connector_oauth_states ADD COLUMN generation INTEGER NOT NULL DEFAULT 0",
      );
      sql.exec("ALTER TABLE connector_oauth_states ADD COLUMN resource TEXT");
      recordMigration(10, "connector_sign_in_generation");
    });
  }

  // v11: Web Push subscriptions per signed-in device and one bounded delivery
  // record per approval and subscription. The VAPID private key lives encrypted
  // in hub_settings and is never returned. A delivery row is claimed before the
  // network call, so a Durable Object restart cannot send the same approval
  // twice.
  if (!applied.has(11)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id           TEXT PRIMARY KEY,
          device_id    TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
          endpoint     TEXT NOT NULL UNIQUE,
          origin       TEXT NOT NULL,
          p256dh       TEXT NOT NULL,
          auth         TEXT NOT NULL,
          created_at   INTEGER NOT NULL,
          updated_at   INTEGER NOT NULL,
          last_sent_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_push_subscriptions_device
          ON push_subscriptions (device_id);
        CREATE TABLE IF NOT EXISTS push_deliveries (
          approval_id     TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
          subscription_id TEXT NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
          status          TEXT NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'dropped')),
          attempts        INTEGER NOT NULL DEFAULT 0,
          last_error      TEXT,
          created_at      INTEGER NOT NULL,
          updated_at      INTEGER NOT NULL,
          PRIMARY KEY (approval_id, subscription_id)
        );
        CREATE INDEX IF NOT EXISTS idx_push_deliveries_status
          ON push_deliveries (status, updated_at);
      `);
      recordMigration(11, "web_push_v1");
    });
  }

  // v12: optional avatar override for the bot colour picker. "auto" follows
  // theme_color; "obsidian" selects the Obsidian Black plush without changing
  // the theme_colour CHECK, so existing rows and clients stay valid.
  if (!applied.has(12)) {
    transaction(() => {
      sql.exec(
        "ALTER TABLE bots ADD COLUMN avatar TEXT NOT NULL DEFAULT 'auto' CHECK (avatar IN ('auto', 'obsidian'))",
      );
      recordMigration(12, "bot_avatar_v1");
    });
  }

  // v13: remember which passkey signed a device in, so the Devices screen can
  // say which other devices are known to use a passkey before it is removed.
  // Devices that existed before this migration are marked unknown instead of
  // guessing; setup and invite sign-ins keep a null passkey and are not
  // unknown.
  if (!applied.has(13)) {
    transaction(() => {
      sql.exec("ALTER TABLE devices ADD COLUMN sign_in_passkey_id TEXT");
      sql.exec(
        "ALTER TABLE devices ADD COLUMN passkey_signin_unknown INTEGER NOT NULL DEFAULT 0 CHECK (passkey_signin_unknown IN (0, 1))",
      );
      sql.exec("UPDATE devices SET passkey_signin_unknown = 1");
      recordMigration(13, "device_passkey_signin");
    });
  }

  // v14: give every bot its own identity (a short personality and a free-form
  // SOUL.md-style set of instructions). Existing bots migrate with a default
  // soul written from their current name; existing memories are left intact
  // in their bot/global scopes.
  if (!applied.has(14)) {
    transaction(() => {
      sql.exec(
        "ALTER TABLE bots ADD COLUMN personality TEXT NOT NULL DEFAULT 'Warm, curious and concise.'",
      );
      sql.exec("ALTER TABLE bots ADD COLUMN soul TEXT NOT NULL DEFAULT ''");
      sql.exec(`
        UPDATE bots
           SET soul = 'You are ' || name || ', a helpful personal assistant.' || char(10) ||
                      'Be direct and kind. Answer concisely unless the task needs detail.' || char(10) ||
                      'Use the tools you are given when they genuinely help, and say what you actually did.' || char(10) ||
                      'Never claim to have run a tool or completed an action that you did not.' || char(10) ||
                      'If a task needs a computer, use a machine from the list; do not silently switch machines.' || char(10) ||
                      'Interactive reply blocks are presentational only: never create approval, pause, stop, receipt, or undo controls.'
         WHERE soul = ''
      `);
      recordMigration(14, "bot_soul");
    });
  }

  // v15: unattended safety settings per bot (turn ceiling, per-run token and
  // money caps, routine caps) and durable long-job results on machine_calls.
  if (!applied.has(15)) {
    transaction(() => {
      sql.exec("ALTER TABLE bots ADD COLUMN max_turns INTEGER");
      sql.exec("ALTER TABLE bots ADD COLUMN run_token_limit INTEGER");
      sql.exec("ALTER TABLE bots ADD COLUMN run_money_limit_usd REAL");
      sql.exec(
        "ALTER TABLE bots ADD COLUMN routine_caps INTEGER NOT NULL DEFAULT 1 CHECK (routine_caps IN (0, 1))",
      );
      sql.exec("ALTER TABLE machine_calls ADD COLUMN async INTEGER NOT NULL DEFAULT 0");
      sql.exec("ALTER TABLE machine_calls ADD COLUMN result_json TEXT");
      sql.exec("ALTER TABLE machine_calls ADD COLUMN deadline_at INTEGER");
      sql.exec(
        "CREATE INDEX IF NOT EXISTS idx_machine_calls_status_deadline ON machine_calls (status, deadline_at)",
      );
      sql.exec(`
        CREATE TABLE IF NOT EXISTS push_run_notifications (
          run_id     TEXT NOT NULL,
          outcome    TEXT NOT NULL CHECK (outcome IN ('finished', 'failed', 'ceiling')),
          created_at INTEGER NOT NULL,
          PRIMARY KEY (run_id, outcome)
        );
      `);
      recordMigration(15, "unattended_safety");
    });
  }

  // v16: single pending ChatGPT device-code sign-in. Only the provider's
  // device_auth_id/user_code and poll schedule are stored (never OAuth
  // tokens); tokens stay encrypted in model_connections.encrypted_secret.
  if (!applied.has(16)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS chatgpt_device_login (
          id               INTEGER PRIMARY KEY CHECK (id = 1),
          generation       INTEGER NOT NULL,
          status           TEXT NOT NULL
                           CHECK (status IN ('pending', 'connected', 'expired', 'failed', 'cancelled')),
          device_auth_id   TEXT NOT NULL DEFAULT '',
          user_code        TEXT NOT NULL DEFAULT '',
          verification_uri TEXT NOT NULL DEFAULT '',
          interval_ms      INTEGER NOT NULL DEFAULT 5000,
          expires_at       INTEGER NOT NULL,
          message          TEXT,
          updated_at       INTEGER NOT NULL
        );
      `);
      recordMigration(16, "chatgpt_device_login");
    });
  }

  // v17: first-class OpenCode Go and OpenRouter model connections. SQLite
  // cannot alter a CHECK constraint in place, so rebuild both tables with the
  // expanded kind list while copying every existing row (including encrypted
  // secrets and usage history) exactly. Then seed the two new default rows.
  if (!applied.has(17)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE model_connections_v17 (
          id               TEXT PRIMARY KEY,
          kind             TEXT NOT NULL CHECK (kind IN ('ai_gateway', 'chatgpt_legacy', 'custom_openai', 'opencode_go', 'openrouter')),
          label            TEXT NOT NULL,
          config_json      TEXT NOT NULL DEFAULT '{}',
          encrypted_secret TEXT,
          status           TEXT NOT NULL,
          updated_at       INTEGER NOT NULL
        );
        INSERT INTO model_connections_v17
          (id, kind, label, config_json, encrypted_secret, status, updated_at)
        SELECT id, kind, label, config_json, encrypted_secret, status, updated_at
          FROM model_connections;
        DROP TABLE model_connections;
        ALTER TABLE model_connections_v17 RENAME TO model_connections;

        CREATE TABLE usage_records_v17 (
          id                 TEXT PRIMARY KEY,
          day_utc            TEXT NOT NULL,
          bot_id             TEXT NOT NULL,
          run_id             TEXT,
          connection_kind    TEXT NOT NULL
                             CHECK (connection_kind IN ('ai_gateway', 'chatgpt_legacy', 'custom_openai', 'opencode_go', 'openrouter')),
          model_id           TEXT NOT NULL,
          input_tokens       INTEGER NOT NULL DEFAULT 0,
          output_tokens      INTEGER NOT NULL DEFAULT 0,
          cached_tokens      INTEGER NOT NULL DEFAULT 0,
          estimated_cost_usd REAL NOT NULL DEFAULT 0,
          created_at         INTEGER NOT NULL,
          origin             TEXT NOT NULL DEFAULT 'chat',
          reported_cost_usd  REAL
        );
        INSERT INTO usage_records_v17
          (id, day_utc, bot_id, run_id, connection_kind, model_id,
           input_tokens, output_tokens, cached_tokens, estimated_cost_usd,
           created_at, origin, reported_cost_usd)
        SELECT id, day_utc, bot_id, run_id, connection_kind, model_id,
               input_tokens, output_tokens, cached_tokens, estimated_cost_usd,
               created_at, origin, reported_cost_usd
          FROM usage_records;
        DROP TABLE usage_records;
        ALTER TABLE usage_records_v17 RENAME TO usage_records;
        CREATE INDEX IF NOT EXISTS idx_usage_day_bot
          ON usage_records (day_utc, bot_id);
      `);
      const timestamp = now();
      for (const connection of DEFAULT_MODEL_CONNECTIONS) {
        if (connection.kind !== "opencode_go" && connection.kind !== "openrouter") continue;
        sql.exec(
          `INSERT OR IGNORE INTO model_connections
             (id, kind, label, config_json, encrypted_secret, status, updated_at)
           VALUES (?, ?, ?, '{}', NULL, 'not_configured', ?)`,
          connection.id,
          connection.kind,
          connection.label,
          timestamp,
        );
      }
      recordMigration(17, "model_connection_providers");
    });
  }

  if (!applied.has(18)) {
    transaction(() => {
      sql.exec("ALTER TABLE pairing_codes ADD COLUMN pairing_id TEXT");
      sql.exec("ALTER TABLE machines ADD COLUMN pairing_id TEXT");
      recordMigration(18, "machine_pairing_identity");
    });
  }

  // v19: add the Blossom pink plush theme colour. SQLite cannot alter a CHECK
  // constraint in place, so rebuild bots with the expanded theme list while
  // copying every existing row (including avatar override, soul, limits and
  // linked sessions, routines and machine notes) exactly.
  if (!applied.has(19)) {
    transaction(() => {
      // DROP TABLE cascades to child rows when SQLite foreign keys are on.
      // Back up every table that directly or transitively references bots,
      // rebuild the bots CHECK constraint, then restore those rows in
      // parent-to-child order before dropping the backup tables.
      //
      // This list is explicit rather than discovered through
      // PRAGMA foreign_key_list: production Durable Object SQLite contains
      // Cloudflare-internal tables (such as `_cf_METADATA`) and inspecting
      // them is rejected with SQLITE_AUTH "not authorized".
      const affected = [
        "sessions",
        "machine_notes",
        "machine_usage_marks",
        "routines",
        "bot_connectors",
        "routine_occurrences",
      ];
      const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;
      const backupName = (table: string): string => `__bots_v19_backup_${table}`;
      for (const table of affected) {
        const backup = backupName(table);
        sql.exec(`DROP TABLE IF EXISTS ${quote(backup)}`);
        const hasRows = sql
          .exec<{ present: number }>(`SELECT 1 AS present FROM ${quote(table)} LIMIT 1`)
          .toArray();
        if (hasRows.length > 0) {
          sql.exec(`CREATE TABLE ${quote(backup)} AS SELECT * FROM ${quote(table)}`);
        }
      }

      sql.exec(`
        CREATE TABLE bots_v19 (
          id                  TEXT PRIMARY KEY,
          name                TEXT NOT NULL,
          theme_color         TEXT NOT NULL DEFAULT 'mint-deep'
                              CHECK (theme_color IN ('mint-deep', 'apricot', 'citron', 'honey', 'blossom')),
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
        INSERT INTO bots_v19
          (id, name, theme_color, model_connection_id, model_id, auto_memory,
           pinned_machine_id, created_at, updated_at, avatar, personality, soul,
           max_turns, run_token_limit, run_money_limit_usd, routine_caps)
        SELECT id, name, theme_color, model_connection_id, model_id, auto_memory,
               pinned_machine_id, created_at, updated_at, avatar, personality, soul,
               max_turns, run_token_limit, run_money_limit_usd, routine_caps
          FROM bots;
        DROP TABLE bots;
        ALTER TABLE bots_v19 RENAME TO bots;
      `);

      for (const table of affected) {
        const backup = backupName(table);
        const exists = sql
          .exec<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
            backup,
          )
          .toArray();
        if (exists.length === 0) continue;
        sql.exec(`INSERT INTO ${quote(table)} SELECT * FROM ${quote(backup)}`);
        sql.exec(`DROP TABLE ${quote(backup)}`);
      }
      recordMigration(19, "bot_blossom_theme");
    });
  }

  // v20: an explicit "No computer" setting per bot. "auto" preserves the
  // existing behaviour (the bot chooses, or follows pinned_machine_id), so
  // existing bots migrate with "auto" and are never switched to no computer.
  if (!applied.has(20)) {
    transaction(() => {
      sql.exec(
        "ALTER TABLE bots ADD COLUMN computer_mode TEXT NOT NULL DEFAULT 'auto' CHECK (computer_mode IN ('auto', 'none'))",
      );
      recordMigration(20, "bot_computer_mode");
    });
  }

  // v21: owner-started remote updates. What each app says it can do, and the
  // last update started from the web.
  if (!applied.has(21)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS machine_updates (
          machine_id    TEXT PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
          remote        INTEGER,
          reason        TEXT,
          target        TEXT,
          request_id    TEXT,
          connection_id TEXT,
          version       TEXT,
          from_version  TEXT,
          phase         TEXT,
          progress      INTEGER,
          error         TEXT,
          updated_at    INTEGER NOT NULL
        );
      `);
      recordMigration(21, "machine_remote_updates");
    });
  }

  // v22: secret requests made by bots and their audit trail. Neither table has a
  // column for a value: secrets live encrypted on connectors and
  // model_connections, the only things that use them.
  if (!applied.has(22)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS credential_requests (
          id                TEXT PRIMARY KEY,
          bot_id            TEXT NOT NULL,
          session_id        TEXT NOT NULL,
          run_id            TEXT NOT NULL,
          call_id           TEXT NOT NULL,
          routine           INTEGER NOT NULL DEFAULT 0,
          purpose           TEXT NOT NULL,
          target_json       TEXT NOT NULL,
          fields_json       TEXT NOT NULL,
          status            TEXT NOT NULL
                            CHECK (status IN ('pending', 'saved', 'cancelled', 'expired')),
          tested_ok         INTEGER,
          expires_at        INTEGER NOT NULL,
          created_at        INTEGER NOT NULL,
          resolved_at       INTEGER,
          auto_continued_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_credential_requests_session
          ON credential_requests (session_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_credential_requests_status
          ON credential_requests (status, expires_at);
        CREATE TABLE IF NOT EXISTS credential_events (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          request_id    TEXT,
          kind          TEXT NOT NULL,
          consumer_kind TEXT,
          consumer_id   TEXT,
          origin        TEXT,
          bot_id        TEXT,
          device_id     TEXT,
          created_at    INTEGER NOT NULL
        );
        ALTER TABLE connectors ADD COLUMN last_used_at INTEGER;
      `);
      recordMigration(22, "secret_requests");
    });
  }

  // v23: Deck data. Real memory provenance (source_msg_id used to hold a session
  // id), the bot's own soul changes, actions with an unknown result, and
  // cancel/missed marks for one-time tasks. Additive only.
  if (!applied.has(23)) {
    transaction(() => {
      sql.exec(`
        ALTER TABLE memories ADD COLUMN source_session_id TEXT;
        ALTER TABLE memories ADD COLUMN source_run_id TEXT;
        ALTER TABLE memories ADD COLUMN author TEXT CHECK (author IN ('bot', 'owner'));
        ALTER TABLE memories ADD COLUMN author_bot_id TEXT;
        CREATE INDEX IF NOT EXISTS idx_memories_author_bot
          ON memories (author_bot_id, created_at);
        ALTER TABLE routines ADD COLUMN cancelled_at INTEGER;
        ALTER TABLE routines ADD COLUMN missed_at INTEGER;
        ALTER TABLE routines ADD COLUMN cancelled_enabled INTEGER;
        ALTER TABLE routines ADD COLUMN prompt_author TEXT CHECK (prompt_author IN ('bot', 'owner'));
        ALTER TABLE bots ADD COLUMN soul_version INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE machine_calls ADD COLUMN outcome TEXT CHECK (outcome IN ('ran', 'not_run', 'error'));
        CREATE TABLE IF NOT EXISTS unknown_results (
          id           TEXT PRIMARY KEY,
          bot_id       TEXT NOT NULL,
          session_id   TEXT NOT NULL,
          run_id       TEXT NOT NULL,
          call_id      TEXT NOT NULL,
          tool_name    TEXT NOT NULL,
          target_kind  TEXT NOT NULL CHECK (target_kind IN ('computer', 'connector')),
          target_id    TEXT NOT NULL,
          target_name  TEXT NOT NULL,
          summary      TEXT NOT NULL,
          reason       TEXT NOT NULL,
          status       TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'happened', 'retry', 'ran', 'not_run', 'already_ran')),
          created_at   INTEGER NOT NULL,
          resolved_at  INTEGER,
          reported_error INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_unknown_results_bot
          ON unknown_results (bot_id, status, created_at);
        CREATE TABLE IF NOT EXISTS soul_changes (
          id            TEXT PRIMARY KEY,
          bot_id        TEXT NOT NULL,
          session_id    TEXT NOT NULL,
          run_id        TEXT NOT NULL,
          call_id       TEXT NOT NULL,
          previous_soul TEXT NOT NULL,
          soul          TEXT NOT NULL,
          soul_version  INTEGER NOT NULL,
          created_at    INTEGER NOT NULL,
          undone_at     INTEGER,
          undone_version INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_soul_changes_call
          ON soul_changes (run_id, call_id);
        CREATE INDEX IF NOT EXISTS idx_soul_changes_bot
          ON soul_changes (bot_id, created_at);
      `);
      // Backfill only what is known. A recorded tool call names the bot, run and
      // chat; otherwise a source that matches a chat was written by that chat's bot (only
      // the memory tool ever stored one). The rest stays empty, never guessed.
      sql.exec(`
        UPDATE memories SET
          author = 'bot',
          author_bot_id = (SELECT c.bot_id FROM memory_tool_calls c
            WHERE c.memory_id = memories.id AND c.action IN ('saved', 'replaced')
            ORDER BY c.created_at ASC LIMIT 1),
          source_run_id = (SELECT c.run_id FROM memory_tool_calls c
            WHERE c.memory_id = memories.id AND c.action IN ('saved', 'replaced')
            ORDER BY c.created_at ASC LIMIT 1),
          source_session_id = (SELECT c.session_id FROM memory_tool_calls c
            WHERE c.memory_id = memories.id AND c.action IN ('saved', 'replaced')
            ORDER BY c.created_at ASC LIMIT 1)
        WHERE EXISTS (SELECT 1 FROM memory_tool_calls c
          WHERE c.memory_id = memories.id AND c.action IN ('saved', 'replaced'));
        UPDATE memories SET
          author = 'bot',
          author_bot_id = (SELECT s.bot_id FROM sessions s WHERE s.id = memories.source_msg_id),
          source_session_id = source_msg_id
        WHERE author IS NULL
          AND source_msg_id IN (SELECT id FROM sessions);
      `);
      // A routine a bot's tool created or changed may hold the bot's own words.
      // Older tool calls are pruned, so the rest stays unknown and vouches for nothing.
      sql.exec(`
        UPDATE routines SET prompt_author = 'bot'
        WHERE id IN (SELECT routine_id FROM routine_tool_calls
          WHERE action IN ('created', 'updated'));
      `);
      // A bot's own soul change no longer waits for approval, so nothing may keep
      // asking for one. The old proposals are closed, never applied.
      sql.exec(
        `UPDATE approvals SET status = 'cancelled', resolved_at = ?
         WHERE kind = 'soul' AND status = 'pending'`,
        Date.now(),
      );
      recordMigration(23, "deck_data");
    });
  }

  // v24: passkey-verified approvals. `passkey_challenges` holds single-use
  // challenges bound to one exact action (the subject); it is separate from
  // `webauthn_challenges` so a sign-in answer can never stand in for one.
  // A delegation row is the public half of a key that lives only in one open
  // page. Existing devices get the default window and no pending passkey step.
  if (!applied.has(24)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS passkey_challenges (
          id           TEXT PRIMARY KEY,
          challenge    TEXT NOT NULL UNIQUE,
          purpose      TEXT NOT NULL,
          device_id    TEXT NOT NULL,
          subject_json TEXT NOT NULL,
          expires_at   INTEGER NOT NULL,
          created_at   INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_passkey_challenges_device
          ON passkey_challenges (device_id, created_at);
        CREATE TABLE IF NOT EXISTS approval_delegations (
          id            TEXT PRIMARY KEY,
          device_id     TEXT NOT NULL,
          passkey_id    TEXT NOT NULL,
          credential_id TEXT NOT NULL,
          public_key    TEXT NOT NULL,
          issued_at     INTEGER NOT NULL,
          expires_at    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_approval_delegations_device
          ON approval_delegations (device_id, issued_at);
        ALTER TABLE devices ADD COLUMN approval_window_minutes INTEGER NOT NULL DEFAULT 5
          CHECK (approval_window_minutes IN (0, 5, 15));
        ALTER TABLE devices ADD COLUMN passkey_step TEXT;
        ALTER TABLE devices ADD COLUMN passkey_recovery_until INTEGER;
        ALTER TABLE approvals ADD COLUMN decision_device_id TEXT;
        ALTER TABLE approvals ADD COLUMN proof_type TEXT;
        ALTER TABLE approvals ADD COLUMN proof_credential_id TEXT;
        ALTER TABLE approvals ADD COLUMN closed_reason TEXT;
      `);
      // An allow from before passkeys has no proof, so it can never run. Close
      // the ones that surely did not run yet: allowed after v22 began to record
      // when a connector is used, and that connector not used since. Older ones
      // may have run, so they keep their record; closeUnprovenApproval catches
      // any that a bot still comes back for. Allow once only: always allow
      // changed the tool's own setting, which stays.
      sql.exec(`
        UPDATE approvals SET status = 'cancelled', closed_reason = 'before-passkeys'
         WHERE status = 'approved' AND kind = 'connector' AND decision = 'allow_once'
           AND resolved_at > (SELECT applied_at FROM schema_migrations WHERE version = 22)
           AND EXISTS (
             SELECT 1 FROM connectors
              WHERE connectors.id = approvals.connector_id
                AND (connectors.last_used_at IS NULL
                     OR connectors.last_used_at < approvals.resolved_at)
           )
      `);
      recordMigration(24, "passkey_approvals");
    });
  }

  // v25: notices about passkey changes, with undo. A removed passkey moves to
  // its own table, so nothing that looks up passkeys can use it by mistake.
  // `announced_at` is an outbox mark: a restart still tells the devices.
  // `recovery_hold_from` is when the setup-link recovery behind a passkey
  // happened; for a day it cannot remove passkeys from before that.
  // `invited_by_device_id` and `vouched_by_passkey_id` let an undo reach
  // everything a stolen device or passkey let in. `approvals.used_at` is when
  // an allow was used, so a reset can close the ones that did not run yet.
  if (!applied.has(25)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS passkey_events (
          seq           INTEGER PRIMARY KEY AUTOINCREMENT,
          id            TEXT NOT NULL UNIQUE,
          kind          TEXT NOT NULL
                        CHECK (kind IN ('added', 'removed', 'restored', 'setup-signin',
                                        'invite-signin', 'upgrade')),
          passkey_id    TEXT,
          passkey_name  TEXT,
          device_id     TEXT NOT NULL,
          device_label  TEXT NOT NULL,
          recovery      INTEGER NOT NULL DEFAULT 0,
          quiet         INTEGER NOT NULL DEFAULT 0,
          created_at    INTEGER NOT NULL,
          announced_at  INTEGER,
          undone_at     INTEGER,
          undone_by_device_id TEXT,
          vouched_by_passkey_id TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_passkey_events_vouched
          ON passkey_events (vouched_by_passkey_id);
        CREATE TABLE IF NOT EXISTS passkey_event_dismissals (
          event_id   TEXT NOT NULL,
          device_id  TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (event_id, device_id)
        );
        CREATE TABLE IF NOT EXISTS removed_passkeys (
          id                 TEXT PRIMARY KEY,
          credential_id      TEXT NOT NULL,
          public_key         TEXT NOT NULL,
          device_id          TEXT NOT NULL,
          name               TEXT NOT NULL,
          counter            INTEGER NOT NULL,
          transports         TEXT NOT NULL,
          created_at         INTEGER NOT NULL,
          last_used_at       INTEGER,
          recovery_hold_from INTEGER,
          removed_at         INTEGER NOT NULL
        );
        ALTER TABLE passkeys ADD COLUMN recovery_hold_from INTEGER;
        ALTER TABLE devices ADD COLUMN invited_by_device_id TEXT;
        ALTER TABLE approvals ADD COLUMN used_at INTEGER;
      `);
      // An older allow may have run without a mark. Only one whose connector was
      // not used since surely did not.
      sql.exec(
        `UPDATE approvals SET used_at = resolved_at
          WHERE status = 'approved'
            AND NOT EXISTS (
              SELECT 1 FROM connectors
               WHERE connectors.id = approvals.connector_id
                 AND (connectors.last_used_at IS NULL
                      OR connectors.last_used_at < approvals.resolved_at))`,
      );
      // Until now a signed-in device was enough to add a passkey, and none of
      // them could approve. Ask the owner once to look at the list. It is
      // marked as announced, because an upgrade is no reason for a push.
      sql.exec(
        `INSERT INTO passkey_events (id, kind, device_id, device_label, created_at, announced_at)
         SELECT 'pke_upgrade', 'upgrade', '', '', ?, ?
          WHERE EXISTS (SELECT 1 FROM passkeys)`,
        now(),
        now(),
      );
      recordMigration(25, "passkey_notices");
    });
  }

  // v26: per-computer screen lease, per-run FIFO wait queue, fencing counter,
  // in-flight call guards, short-disconnect grace timer, and bounded wake outbox.
  if (!applied.has(26)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS screen_lease_fences (
          machine_id       TEXT PRIMARY KEY,
          fence            INTEGER NOT NULL DEFAULT 0,
          last_run_id      TEXT,
          offline_clear_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS screen_leases (
          machine_id        TEXT PRIMARY KEY,
          bot_id            TEXT NOT NULL,
          session_id        TEXT NOT NULL,
          run_id            TEXT NOT NULL,
          fence             INTEGER NOT NULL,
          needs_look        INTEGER NOT NULL DEFAULT 0 CHECK (needs_look IN (0, 1)),
          release_requested INTEGER NOT NULL DEFAULT 0 CHECK (release_requested IN (0, 1)),
          acquired_at       INTEGER NOT NULL,
          last_activity_at  INTEGER NOT NULL,
          idle_expires_at   INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_screen_leases_run
          ON screen_leases (bot_id, session_id, run_id);
        CREATE INDEX IF NOT EXISTS idx_screen_leases_idle
          ON screen_leases (idle_expires_at);
        CREATE TABLE IF NOT EXISTS screen_lease_queue (
          seq         INTEGER PRIMARY KEY AUTOINCREMENT,
          machine_id  TEXT NOT NULL,
          bot_id      TEXT NOT NULL,
          session_id  TEXT NOT NULL,
          run_id      TEXT NOT NULL,
          tool_name   TEXT NOT NULL,
          enqueued_at INTEGER NOT NULL,
          expires_at  INTEGER NOT NULL,
          UNIQUE (machine_id, bot_id, session_id, run_id)
        );
        CREATE INDEX IF NOT EXISTS idx_screen_lease_queue_machine
          ON screen_lease_queue (machine_id, seq);
        CREATE INDEX IF NOT EXISTS idx_screen_lease_queue_run
          ON screen_lease_queue (bot_id, session_id, run_id);
        CREATE INDEX IF NOT EXISTS idx_screen_lease_queue_expires
          ON screen_lease_queue (expires_at);
        CREATE TABLE IF NOT EXISTS screen_lease_inflight (
          call_id     TEXT PRIMARY KEY,
          machine_id  TEXT NOT NULL,
          fence       INTEGER NOT NULL,
          deadline_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_screen_lease_inflight_machine
          ON screen_lease_inflight (machine_id, fence);
        CREATE INDEX IF NOT EXISTS idx_screen_lease_inflight_deadline
          ON screen_lease_inflight (deadline_at);
        CREATE TABLE IF NOT EXISTS screen_lease_wakeups (
          id              TEXT PRIMARY KEY,
          machine_id      TEXT NOT NULL,
          bot_id          TEXT NOT NULL,
          session_id      TEXT NOT NULL,
          run_id          TEXT NOT NULL,
          kind            TEXT NOT NULL CHECK (kind IN ('granted', 'timeout', 'offline', 'holder_changed')),
          fence           INTEGER,
          needs_look      INTEGER NOT NULL DEFAULT 0 CHECK (needs_look IN (0, 1)),
          reason          TEXT,
          holder_json     TEXT,
          created_at      INTEGER NOT NULL,
          attempts        INTEGER NOT NULL DEFAULT 0,
          next_attempt_at INTEGER NOT NULL DEFAULT 0,
          UNIQUE (machine_id, bot_id, session_id, run_id, kind)
        );
        CREATE INDEX IF NOT EXISTS idx_screen_lease_wakeups_bot
          ON screen_lease_wakeups (bot_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_screen_lease_wakeups_due
          ON screen_lease_wakeups (next_attempt_at);
      `);
      // Seed in-flight guards for any screen (or unknown-kind) calls already
      // dispatching when upgrading from v25 -> v26. Fence 0 blocks new grants
      // until the call finishes or hits its deadline.
      const fallbackDeadline = now() + 75_000;
      const dispatching = sql
        .exec<{
          call_id: string;
          machine_id: string;
          tool_name: string;
          deadline_at: number | null;
          tools_json: string | null;
        }>(
          `SELECT c.call_id, c.machine_id, c.tool_name, c.deadline_at, ts.tools_json
             FROM machine_calls c
             LEFT JOIN machines m ON m.id = c.machine_id
             LEFT JOIN tool_sets ts ON ts.hash = m.tools_hash
            WHERE c.status = 'dispatching'`,
        )
        .toArray();
      for (const row of dispatching) {
        let isKnownNonScreen = false;
        if (row.tools_json) {
          try {
            const parsed: unknown = JSON.parse(row.tools_json);
            if (Array.isArray(parsed)) {
              const found = parsed.find(
                (entry) =>
                  entry &&
                  typeof entry === "object" &&
                  (entry as { def?: { name?: unknown } }).def?.name === row.tool_name,
              ) as { kind?: unknown } | undefined;
              if (found && found.kind !== "screen" && typeof found.kind === "string") {
                isKnownNonScreen = true;
              }
            }
          } catch {
            isKnownNonScreen = false;
          }
        }
        if (isKnownNonScreen) continue;
        sql.exec(
          `INSERT OR IGNORE INTO screen_lease_inflight (call_id, machine_id, fence, deadline_at)
           VALUES (?, ?, 0, ?)`,
          row.call_id,
          row.machine_id,
          typeof row.deadline_at === "number" ? row.deadline_at : fallbackDeadline,
        );
      }
      recordMigration(26, "screen_leases");
    });
  }

  if (!applied.has(27)) {
    transaction(() => {
      sql.exec(`
        ALTER TABLE approvals ADD COLUMN step_kind TEXT;
        ALTER TABLE approvals ADD COLUMN step_grant_expires_at INTEGER;
        ALTER TABLE approvals ADD COLUMN step_grant_used_at INTEGER;
        ALTER TABLE approvals ADD COLUMN step_grant_call_id TEXT;
        ALTER TABLE approvals ADD COLUMN step_grant_result TEXT;
        ALTER TABLE approvals ADD COLUMN step_grant_saw_unknown INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX IF NOT EXISTS idx_approvals_step_grant
          ON approvals (bot_id, session_id, run_id, machine_id, kind, status, step_grant_used_at);
        CREATE TABLE IF NOT EXISTS step_screen_looks (
          machine_id   TEXT NOT NULL,
          run_id       TEXT NOT NULL,
          snapshot_id  TEXT,
          window_id    INTEGER,
          pid          INTEGER,
          app_name     TEXT,
          window_title TEXT,
          source_tool  TEXT NOT NULL,
          matched_json TEXT NOT NULL,
          truncated    INTEGER NOT NULL DEFAULT 0,
          updated_at   INTEGER NOT NULL,
          PRIMARY KEY (machine_id, run_id)
        );
        CREATE TABLE IF NOT EXISTS step_refusal_counts (
          run_id     TEXT NOT NULL,
          machine_id TEXT NOT NULL,
          target_key TEXT NOT NULL,
          count      INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (run_id, machine_id, target_key)
        );
        CREATE TABLE IF NOT EXISTS step_run_dirs (
          run_id     TEXT NOT NULL,
          machine_id TEXT NOT NULL,
          path       TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (run_id, machine_id, path)
        );
      `);
      recordMigration(27, "step_approvals");
    });
  }

  if (!applied.has(28)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS step_ended_runs (
          run_id   TEXT PRIMARY KEY,
          ended_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_step_ended_runs_ended_at
          ON step_ended_runs (ended_at);
        CREATE TABLE IF NOT EXISTS step_screen_looks_v28 (
          machine_id   TEXT NOT NULL,
          run_id       TEXT NOT NULL,
          window_key   INTEGER NOT NULL,
          snapshot_id  TEXT,
          window_id    INTEGER,
          pid          INTEGER,
          app_name     TEXT,
          window_title TEXT,
          source_tool  TEXT NOT NULL,
          matched_json TEXT NOT NULL,
          truncated    INTEGER NOT NULL DEFAULT 0,
          updated_at   INTEGER NOT NULL,
          PRIMARY KEY (machine_id, run_id, window_key)
        );
        INSERT OR REPLACE INTO step_screen_looks_v28
          (machine_id, run_id, window_key, snapshot_id, window_id, pid, app_name, window_title,
           source_tool, matched_json, truncated, updated_at)
        SELECT machine_id, run_id, COALESCE(window_id, -1), snapshot_id, window_id, pid, app_name, window_title,
               source_tool, matched_json, truncated, updated_at
          FROM step_screen_looks;
        DROP TABLE step_screen_looks;
        ALTER TABLE step_screen_looks_v28 RENAME TO step_screen_looks;
      `);
      recordMigration(28, "step_ended_runs");
    });
  }

  // v29: trusted device ("session") approval window. Adds
  // `devices.approval_window_mode` without touching existing numeric choices,
  // and rebuilds `approval_delegations` so `expires_at` can be NULL for
  // no-expiry session delegations (keeping every existing row intact).
  if (!applied.has(29)) {
    transaction(() => {
      sql.exec(`
        ALTER TABLE devices ADD COLUMN approval_window_mode TEXT NOT NULL DEFAULT 'timed'
          CHECK (approval_window_mode IN ('timed', 'session'));
        CREATE TABLE IF NOT EXISTS approval_delegations_v29 (
          id            TEXT PRIMARY KEY,
          device_id     TEXT NOT NULL,
          passkey_id    TEXT NOT NULL,
          credential_id TEXT NOT NULL,
          public_key    TEXT NOT NULL,
          issued_at     INTEGER NOT NULL,
          expires_at    INTEGER
        );
        INSERT INTO approval_delegations_v29
          (id, device_id, passkey_id, credential_id, public_key, issued_at, expires_at)
        SELECT id, device_id, passkey_id, credential_id, public_key, issued_at, expires_at
          FROM approval_delegations;
        DROP TABLE approval_delegations;
        ALTER TABLE approval_delegations_v29 RENAME TO approval_delegations;
        CREATE INDEX IF NOT EXISTS idx_approval_delegations_device
          ON approval_delegations (device_id, issued_at);
      `);
      recordMigration(29, "trusted_device_window");
    });
  }

  // v30: allow account-wide "Require passkey" toggle notices in passkey_events.
  if (!applied.has(30)) {
    transaction(() => {
      sql.exec(`
        CREATE TABLE IF NOT EXISTS passkey_events_v30 (
          seq           INTEGER PRIMARY KEY AUTOINCREMENT,
          id            TEXT NOT NULL UNIQUE,
          kind          TEXT NOT NULL
                        CHECK (kind IN ('added', 'removed', 'restored', 'setup-signin',
                                        'invite-signin', 'upgrade',
                                        'require-passkey-off', 'require-passkey-on')),
          passkey_id    TEXT,
          passkey_name  TEXT,
          device_id     TEXT NOT NULL,
          device_label  TEXT NOT NULL,
          recovery      INTEGER NOT NULL DEFAULT 0,
          quiet         INTEGER NOT NULL DEFAULT 0,
          created_at    INTEGER NOT NULL,
          announced_at  INTEGER,
          undone_at     INTEGER,
          undone_by_device_id TEXT,
          vouched_by_passkey_id TEXT
        );
        INSERT INTO passkey_events_v30
          (seq, id, kind, passkey_id, passkey_name, device_id, device_label,
           recovery, quiet, created_at, announced_at, undone_at,
           undone_by_device_id, vouched_by_passkey_id)
        SELECT seq, id, kind, passkey_id, passkey_name, device_id, device_label,
               recovery, quiet, created_at, announced_at, undone_at,
               undone_by_device_id, vouched_by_passkey_id
          FROM passkey_events;
        DROP TABLE passkey_events;
        ALTER TABLE passkey_events_v30 RENAME TO passkey_events;
        CREATE INDEX IF NOT EXISTS idx_passkey_events_vouched
          ON passkey_events (vouched_by_passkey_id);
      `);
      recordMigration(30, "passkey_require_setting_notice");
    });
  }

  const version = getSchemaVersion(sql);
  return {
    version,
    fts5: hasMemoriesFts(sql),
    appliedVersions,
  };
}

/**
 * Machine-table type used by callers that need to inspect the schema shape.
 * Deliberately contains no permission/capability summary field (v7 §6.2).
 */
export interface MachineColumnSummary {
  id: string;
  name: string;
  state: string;
  pubkey: string | null;
  platform: Platform;
  bots: string | null;
  tools_hash: string | null;
  last_seen: number | null;
  created_at: number;
  updated_at: number;
  paused: number;
  node_version: string | null;
  pairing_id: string | null;
}
