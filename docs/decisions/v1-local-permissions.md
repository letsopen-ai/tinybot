# v1 local permissions

**18 December 2026 (Asia/Shanghai).**

The owner chose simple local permissions for v1. This entry replaces the
per-app rules in design v7 §5.2 and §7.3 and the shell-character item in Gate
`G-node` for v1.

## v1 model

- **Screen:** one on/off switch. On means the bot can operate this computer the
  way its user can. There are no per-app rules. The three cua update/install
  tools stay hidden.
- **Folders:** the folders the user picked, each read-only or read-write.
- **Commands:** on/off, plus the existing list of allowed command names. An
  allowed command is executed directly without a shell; arguments are passed
  through unchanged except for a NUL-byte rejection.
- **Codex and Claude:** one on/off switch each.
- **Defaults:** everything is off by default, and a missing or broken
  `settings.toml` turns everything off.

## Consequences

Turning Screen on gives broad control, including apps and files the user can
reach on screen. The tray must say this plainly.

Deferred for later versions: per-app rules, file-path checks on screen tools,
and checks inside multi-step tools.
