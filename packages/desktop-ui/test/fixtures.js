export function snapshot(overrides = {}) {
  const base = {
    version: "0.1.0",
    platform: "macos",
    is_macos: true,
    paired: true,
    key_status: "ready",
    key_error: null,
    connected: true,
    paused: false,
    working_bots: [],
    tray_state: "online",
    tray_text: "Online",
    tray_detail: null,
    hub_address: "https://hub.example.com",
    machine_id: "m_test",
    hostname: "Test Mac",
    settings: {
      limits: { concurrency: 2 },
      screen: { enabled: false },
      files: { enabled: true, deny: ["~/.ssh", "~/.aws"] },
      commands: { enabled: true, deny: [], timeout_min: 10 },
      agents: {
        codex: false,
        claude: false,
        antigravity: false,
        opencode: false,
        pi: false,
        timeout_min: 30,
      },
    },
    settings_broken: false,
    settings_error: null,
    conversion_notice: null,
    screen: { state: "off", reason: null, driver_problem: null },
    permissions: { accessibility: true, screen_recording: true, full_disk_access: true },
    show_full_disk_access_step: false,
    codex_found: true,
    claude_found: true,
    antigravity_found: true,
    opencode_found: true,
    pi_found: true,
    autostart_enabled: false,
    test_build: false,
    notice: null,
  };
  const next = { ...base, ...overrides };
  if (overrides.settings) next.settings = overrides.settings;
  if (overrides.permissions) next.permissions = overrides.permissions;
  if (overrides.screen) next.screen = overrides.screen;
  return next;
}

export function settings(overrides = {}) {
  return {
    limits: { concurrency: 2 },
    screen: { enabled: false },
    files: { enabled: true, deny: ["~/.ssh", "~/.aws"] },
    commands: { enabled: true, deny: [], timeout_min: 10 },
    agents: {
      codex: false,
      claude: false,
      antigravity: false,
      opencode: false,
      pi: false,
      timeout_min: 30,
    },
    ...overrides,
  };
}
