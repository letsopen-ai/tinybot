//! Minimal CLI entry point for inspecting local `codex` / `claude` discovery
//! and fixed Gate `G-agent` command templates.

use std::process::Command;

use tinybot_g_agent_cli_spike::{
    AgentKind, ClaudeSandboxProfile, CodexSandboxMode, CommandTemplate, build_command_plan,
    discover_cli_binary,
};

fn main() {
    for kind in [AgentKind::Codex, AgentKind::Claude] {
        match discover_cli_binary(kind) {
            Some(path) => {
                let version = Command::new(&path)
                    .arg("--version")
                    .output()
                    .ok()
                    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                    .unwrap_or_else(|| "<unknown>".to_string());
                println!(
                    "{}: found ({version})",
                    kind.binary_name()
                );
            }
            None => println!("{}: NOT FOUND on PATH", kind.binary_name()),
        }
    }

    let sample_cwd = std::path::PathBuf::from("/authorized/rw/project");
    for template in [
        CommandTemplate::Codex(CodexSandboxMode::WorkspaceWriteStrict),
        CommandTemplate::Claude(ClaudeSandboxProfile::Restricted),
        CommandTemplate::Claude(ClaudeSandboxProfile::SandboxedBash),
    ] {
        let plan = build_command_plan(
            template,
            std::path::PathBuf::from(template.kind().binary_name()),
            sample_cwd.clone(),
            "<task delivered via stdin>".to_string(),
            None,
        );
        println!("\nTemplate {:?}:", template);
        println!("  argv: {} {}", plan.binary.display(), plan.args.join(" "));
        println!("  stdin: {}", plan.stdin_prompt);
    }
}
