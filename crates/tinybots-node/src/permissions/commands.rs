//! Command deny-list checks for `run_exec` (v1 deny-list model).
//!
//! Commands may be any executable found on PATH or an absolute path. A call is
//! refused when the command matches a denied name, when an argument is a path
//! inside a denied folder, or when a shell/`env`-style wrapper's arguments or
//! script mention a denied command word or denied folder path. This is a
//! small guard against ordinary use, not a sandbox.

use std::fs;
use std::path::{Path, PathBuf};

use super::folders::{
    PathGuard, forbidden, looks_like_path, names_equal, paths_equal, resolve_path_from,
    resolve_user_path,
};
use super::settings::{Settings, validate_command_name};

const WRAPPER_NAMES: &[&str] = &[
    "sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "env", "command", "exec", "nohup",
    "time", "xargs", "sudo", "doas",
];

/// Validates the shape of `cmd`: a plain command name or an absolute/`~/`
/// path. Plain names keep rejecting shell metacharacters and whitespace.
pub fn validate_command_argument(raw: &str) -> Result<(), String> {
    if raw.is_empty() {
        return Err("command is empty".to_string());
    }
    if raw.contains('\0') || raw.chars().any(|ch| ch.is_control() && ch != ' ') {
        return Err("command contains a control character".to_string());
    }
    if looks_like_path(raw) {
        Ok(())
    } else {
        validate_command_name(raw)
    }
}

fn canonical_existing(path: &Path) -> Option<PathBuf> {
    fs::canonicalize(path).ok()
}

fn path_command_target(raw: &str, home_dir: Option<&Path>) -> Option<PathBuf> {
    if !looks_like_path(raw) {
        return None;
    }
    resolve_user_path(raw, home_dir).ok()
}

fn file_name_string(path: &Path) -> Option<String> {
    path.file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string)
}

fn is_path_like_entry(entry: &str) -> bool {
    looks_like_path(entry)
}

fn path_matches_entry(candidate: &Path, entry: &str, home_dir: Option<&Path>) -> bool {
    let Some(resolved_entry) = resolve_user_path(entry, home_dir).ok() else {
        return false;
    };
    let resolved_entry = canonical_existing(&resolved_entry).unwrap_or(resolved_entry);
    let candidate = canonical_existing(candidate).unwrap_or_else(|| candidate.to_path_buf());
    paths_equal(&candidate, &resolved_entry)
}

/// Returns the user-facing refusal when `cmd`/its resolved program matches the
/// denied command list. Matching covers the name as given, the file name and
/// the resolved target so absolute paths and symlinks do not bypass it.
pub fn command_denied_reason(
    settings: &Settings,
    home_dir: Option<&Path>,
    raw_cmd: &str,
    resolved_program: Option<&Path>,
) -> Option<String> {
    if settings.commands.deny.is_empty() {
        return None;
    }

    let raw_path = Path::new(raw_cmd);
    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut names: Vec<String> = vec![raw_cmd.to_string()];
    if let Some(name) = file_name_string(raw_path) {
        names.push(name);
    }
    if looks_like_path(raw_cmd)
        && let Some(target) = path_command_target(raw_cmd, home_dir)
    {
        names.extend(file_name_string(&target));
        candidates.push(target);
    }
    if let Some(program) = resolved_program {
        names.extend(file_name_string(program));
        candidates.push(program.to_path_buf());
        if let Some(canonical) = canonical_existing(program) {
            names.extend(file_name_string(&canonical));
            candidates.push(canonical);
        }
    }
    if looks_like_path(raw_cmd)
        && let Some(target) = path_command_target(raw_cmd, home_dir)
        && let Some(canonical) = canonical_existing(&target)
    {
        names.extend(file_name_string(&canonical));
        candidates.push(canonical);
    }
    names.sort();
    names.dedup();

    for entry in &settings.commands.deny {
        if is_path_like_entry(entry) {
            if candidates
                .iter()
                .any(|candidate| path_matches_entry(candidate, entry, home_dir))
            {
                return Some(forbidden("running that denied command"));
            }
        } else if names.iter().any(|name| names_equal(name, entry)) {
            return Some(forbidden(&format!("running the command '{entry}'")));
        }
    }
    None
}

fn wrapper_basename_matches(raw_cmd: &str, resolved_program: Option<&Path>) -> bool {
    let mut names: Vec<String> = Vec::new();
    if let Some(name) = file_name_string(Path::new(raw_cmd)) {
        names.push(name);
    }
    if let Some(program) = resolved_program {
        names.extend(file_name_string(program));
        if let Some(canonical) = canonical_existing(program) {
            names.extend(file_name_string(&canonical));
        }
    }
    names
        .iter()
        .any(|name| WRAPPER_NAMES.contains(&name.as_str()))
}

fn tokenize(text: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    for ch in text.chars() {
        let split = ch.is_whitespace()
            || matches!(
                ch,
                ';' | '|'
                    | '&'
                    | '('
                    | ')'
                    | '<'
                    | '>'
                    | '`'
                    | '$'
                    | '='
                    | '\''
                    | '"'
                    | ','
                    | '{'
                    | '}'
            );
        if split {
            if !current.is_empty() {
                words.push(std::mem::take(&mut current));
            }
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

fn contains_path_pattern_exact(text: &str, pattern: &str) -> bool {
    if pattern.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(index) = text[start..].find(pattern) {
        let at = start + index;
        let before_ok =
            at == 0 || !matches!(text.as_bytes()[at - 1], b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9');
        let end = at + pattern.len();
        let after_ok = end >= text.len()
            || !matches!(text.as_bytes()[end], b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9');
        if before_ok && after_ok {
            return true;
        }
        start = end;
    }
    false
}

fn contains_path_pattern(text: &str, pattern: &str) -> bool {
    if cfg!(any(target_os = "macos", target_os = "windows")) {
        contains_path_pattern_exact(&text.to_lowercase(), &pattern.to_lowercase())
    } else {
        contains_path_pattern_exact(text, pattern)
    }
}

fn expand_home_variables(text: &str, home_dir: Option<&Path>) -> String {
    let Some(home) = home_dir else {
        return text.to_string();
    };
    let home = home.to_string_lossy();
    text.replace("${HOME}", &home).replace("$HOME", &home)
}

/// Scans the script or arguments of a shell/`env`-style wrapper for a denied
/// command as a word or a denied folder path. Relative words resolve against
/// the actual working folder, and `$HOME`/`${HOME}` are expanded first. The
/// caller builds `guard` once so many words do not re-resolve the deny list.
pub fn wrapper_denied_reason(
    settings: &Settings,
    guard: &PathGuard,
    home_dir: Option<&Path>,
    cwd: &Path,
    raw_cmd: &str,
    resolved_program: Option<&Path>,
    args: &[String],
) -> Option<String> {
    if settings.commands.deny.is_empty() && guard.denied_paths().is_empty() && !guard.has_data_dir()
    {
        return None;
    }
    if !wrapper_basename_matches(raw_cmd, resolved_program) {
        return None;
    }

    for argument in args {
        let argument = expand_home_variables(argument, home_dir);
        if argument.contains('/') || argument.contains('\\') || argument.contains('~') {
            for root in guard.denied_paths() {
                if root
                    .patterns
                    .iter()
                    .any(|pattern| contains_path_pattern(&argument, pattern))
                {
                    return Some(forbidden(
                        "using a denied folder path inside a command wrapper",
                    ));
                }
            }
        }
        for token in tokenize(&argument) {
            if token.is_empty() {
                continue;
            }
            let token_path = resolve_path_from(&token, home_dir, cwd).ok();
            if let Some(resolved) = token_path.as_deref()
                && let Some(reason) = guard.reason_for(resolved)
            {
                return Some(reason);
            }
            let program = token_path.as_deref();
            if let Some(reason) = command_denied_reason(settings, home_dir, &token, program) {
                return Some(reason);
            }
        }
    }
    None
}
