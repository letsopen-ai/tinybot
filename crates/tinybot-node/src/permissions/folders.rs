//! Local file paths under the v1 deny-list model (owner decision,
//! 19 December 2026): any absolute path or `~/` path is accepted unless it is
//! inside a denied folder, checked after resolving symlinks, `..`, letter case
//! and not-yet-existing targets. tinyBot's own data folder is a fixed rule
//! that the file tools always refuse.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use super::settings::Settings;

const FORBIDDEN_TAIL: &str = "Do not look for another way around it.";

/// Standard refusal wording for every deny-list decision.
pub fn forbidden(reason: &str) -> String {
    format!("The user has forbidden {reason} on this computer. {FORBIDDEN_TAIL}")
}

#[cfg(unix)]
const EPERM_CODE: i32 = libc::EPERM;
#[cfg(not(unix))]
const EPERM_CODE: i32 = 1;

fn full_disk_access_hint_applies(is_macos: bool, missing: bool, errno: Option<i32>) -> bool {
    is_macos && missing && errno == Some(EPERM_CODE)
}

fn with_full_disk_access_hint_for(
    message: String,
    err: &io::Error,
    is_macos: bool,
    missing: bool,
) -> String {
    if full_disk_access_hint_applies(is_macos, missing, err.raw_os_error()) {
        format!(
            "{message}. Without Full Disk Access, macOS blocks tinyBot from some folders, such as Desktop, Documents and Mail. Grant tinyBot Full Disk Access in System Settings → Privacy & Security → Full Disk Access."
        )
    } else {
        message
    }
}

/// Adds a Full Disk Access hint only on macOS, only for an EPERM from macOS
/// privacy protection, and only when Full Disk Access is actually missing.
pub fn with_full_disk_access_hint(message: String, err: &io::Error) -> String {
    let is_macos = cfg!(target_os = "macos");
    let missing = is_macos && !crate::screen::full_disk_access_granted();
    with_full_disk_access_hint_for(message, err, is_macos, missing)
}

fn case_insensitive_paths() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

fn os_str_eq(left: &OsStr, right: &OsStr) -> bool {
    if case_insensitive_paths() {
        left.to_string_lossy().to_lowercase() == right.to_string_lossy().to_lowercase()
    } else {
        left == right
    }
}

pub fn names_equal(left: &str, right: &str) -> bool {
    if case_insensitive_paths() {
        left.to_lowercase() == right.to_lowercase()
    } else {
        left == right
    }
}

fn path_starts_with_case(path: &Path, root: &Path) -> bool {
    let path_components: Vec<&OsStr> = path.components().map(|c| c.as_os_str()).collect();
    let root_components: Vec<&OsStr> = root.components().map(|c| c.as_os_str()).collect();
    if root_components.len() > path_components.len() {
        return false;
    }
    root_components
        .iter()
        .zip(path_components.iter())
        .all(|(left, right)| os_str_eq(left, right))
}

pub fn paths_equal(left: &Path, right: &Path) -> bool {
    let left_components: Vec<&OsStr> = left.components().map(|c| c.as_os_str()).collect();
    let right_components: Vec<&OsStr> = right.components().map(|c| c.as_os_str()).collect();
    left_components.len() == right_components.len()
        && left_components
            .iter()
            .zip(right_components.iter())
            .all(|(a, b)| os_str_eq(a, b))
}

fn expand_home(raw: &str, home_dir: Option<&Path>) -> Result<PathBuf, String> {
    if raw == "~" {
        return home_dir
            .map(Path::to_path_buf)
            .ok_or_else(|| "cannot expand '~': home directory is unknown".to_string());
    }
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        let home =
            home_dir.ok_or_else(|| "cannot expand '~': home directory is unknown".to_string())?;
        return Ok(home.join(rest));
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err("path must be absolute or start with ~/".to_string());
    }
    Ok(path)
}

/// Finds the real on-disk spelling for an existing canonical path by reading
/// parent directories. `canonicalize` preserves the caller's letter case on
/// case-insensitive filesystems, so e.g. `proj/PRIVATE` can otherwise compare
/// as different from the actual `proj/private` directory.
fn real_on_disk_path(canonical: &Path) -> PathBuf {
    let mut real = PathBuf::new();
    for component in canonical.components() {
        match component {
            Component::Prefix(prefix) => real.push(prefix.as_os_str()),
            Component::RootDir => real.push(std::path::MAIN_SEPARATOR_STR),
            Component::CurDir => {}
            Component::ParentDir => {
                real.pop();
            }
            Component::Normal(name) => {
                let parent = if real.as_os_str().is_empty() {
                    Path::new(".")
                } else {
                    real.as_path()
                };
                let actual_name = match fs::read_dir(parent) {
                    Ok(entries) => {
                        let wanted = name.to_string_lossy().to_lowercase();
                        let mut case_match = None;
                        let mut exact = None;
                        for entry in entries.flatten() {
                            let entry_name = entry.file_name();
                            if entry_name == name {
                                exact = Some(entry_name);
                                break;
                            }
                            if case_match.is_none()
                                && entry_name.to_string_lossy().to_lowercase() == wanted
                            {
                                case_match = Some(entry_name);
                            }
                        }
                        exact.or(case_match).unwrap_or_else(|| name.to_os_string())
                    }
                    Err(_) => name.to_os_string(),
                };
                real.push(actual_name);
            }
        }
    }
    real
}

/// Resolves the deepest existing ancestor and rewrites its components to their
/// real on-disk names, then appends the (not yet existing) tail unchanged.
pub(crate) fn canonicalize_deepest_existing_ancestor(path: &Path) -> Result<PathBuf, String> {
    let mut tail: Vec<OsString> = Vec::new();
    let mut current = path.to_path_buf();
    loop {
        match fs::symlink_metadata(&current) {
            Ok(_) => break,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                let Some(name) = current.file_name() else {
                    return Ok(path.to_path_buf());
                };
                tail.push(name.to_os_string());
                if !current.pop() {
                    return Ok(path.to_path_buf());
                }
            }
            Err(err) => {
                return Err(format!("cannot inspect path: {err}"));
            }
        }
    }

    let canonical =
        fs::canonicalize(&current).map_err(|err| format!("cannot canonicalize path: {err}"))?;
    let mut real = real_on_disk_path(&canonical);
    for component in tail.into_iter().rev() {
        real.push(component);
    }
    Ok(real)
}

#[derive(Debug, Clone)]
enum OwnedComponent {
    Prefix(OsString),
    RootDir,
    CurDir,
    ParentDir,
    Normal(OsString),
}

fn owned_components(path: &Path) -> Vec<OwnedComponent> {
    path.components()
        .map(|component| match component {
            Component::Prefix(prefix) => OwnedComponent::Prefix(prefix.as_os_str().to_os_string()),
            Component::RootDir => OwnedComponent::RootDir,
            Component::CurDir => OwnedComponent::CurDir,
            Component::ParentDir => OwnedComponent::ParentDir,
            Component::Normal(name) => OwnedComponent::Normal(name.to_os_string()),
        })
        .collect()
}

/// Resolves symlinks while allowing the tail of the path to not exist yet.
/// `..` is never appended blindly; every remaining lexical component is
/// checked after symlink resolution so dangling symlinks cannot hide behind an
/// unresolved parent.
fn resolve_components(start: PathBuf, components: Vec<OwnedComponent>) -> Result<PathBuf, String> {
    let mut queue: std::collections::VecDeque<OwnedComponent> = components.into_iter().collect();
    let mut current = start;
    let mut symlink_count = 0usize;

    while let Some(component) = queue.pop_front() {
        match component {
            OwnedComponent::CurDir => {}
            OwnedComponent::RootDir => {
                current = PathBuf::from(std::path::MAIN_SEPARATOR_STR);
            }
            OwnedComponent::Prefix(prefix) => {
                current = PathBuf::from(prefix);
            }
            OwnedComponent::ParentDir => {
                if !current.pop() {
                    return Err("path traversal escapes the filesystem root".to_string());
                }
            }
            OwnedComponent::Normal(name) => {
                let candidate = current.join(&name);
                match fs::symlink_metadata(&candidate) {
                    Ok(metadata) if metadata.file_type().is_symlink() => {
                        symlink_count += 1;
                        if symlink_count > 40 {
                            return Err("too many symlink levels".to_string());
                        }
                        let target = fs::read_link(&candidate)
                            .map_err(|err| format!("cannot resolve symlink: {err}"))?;
                        let target_path = if target.is_absolute() {
                            target
                        } else {
                            current.join(target)
                        };
                        for target_component in owned_components(&target_path).into_iter().rev() {
                            queue.push_front(target_component);
                        }
                    }
                    Ok(metadata) => {
                        if !metadata.is_dir() && !queue.is_empty() {
                            return Err("a path component is not a directory".to_string());
                        }
                        current = candidate;
                    }
                    Err(err) if err.kind() == io::ErrorKind::NotFound => {
                        current = candidate;
                        for remaining in queue.drain(..) {
                            match remaining {
                                OwnedComponent::Normal(name) => current.push(name),
                                OwnedComponent::CurDir => {}
                                OwnedComponent::ParentDir => {
                                    return Err("path traversal ('..') is rejected".to_string());
                                }
                                OwnedComponent::RootDir | OwnedComponent::Prefix(_) => {
                                    return Err("absolute path component is rejected".to_string());
                                }
                            }
                        }
                        break;
                    }
                    Err(err) => return Err(format!("cannot inspect path: {err}")),
                }
            }
        }
    }
    Ok(current)
}

fn matches_alias_ref(input: &str) -> Option<(&str, &str)> {
    let (alias, relative) = input.split_once(":/")?;
    if alias.is_empty()
        || alias.contains('/')
        || alias.contains('\\')
        || alias.contains(':')
        || alias
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return None;
    }
    Some((alias, relative))
}

/// Resolves any absolute path or `~/` path, following symlinks, removing `..`
/// and matching the real on-disk letter case. The old `alias:/path` form gets
/// a short error showing the new form.
pub fn resolve_user_path(raw: &str, home_dir: Option<&Path>) -> Result<PathBuf, String> {
    if raw.trim().is_empty() || raw.contains('\0') {
        return Err("path must be a non-empty string without NUL bytes".to_string());
    }
    if raw == "~" || raw.starts_with("~/") || raw.starts_with("~\\") {
        let expanded = expand_home(raw, home_dir)?;
        let resolved = resolve_components(PathBuf::new(), owned_components(&expanded))?;
        return canonicalize_deepest_existing_ancestor(&resolved);
    }
    if Path::new(raw).is_absolute() {
        let resolved = resolve_components(PathBuf::new(), owned_components(Path::new(raw)))?;
        return canonicalize_deepest_existing_ancestor(&resolved);
    }
    if matches_alias_ref(raw).is_some() {
        return Err(
            "alias:/path is no longer supported. Use an absolute path or a ~/ path instead, for example ~/Documents/notes.txt."
                .to_string(),
        );
    }
    Err(
        "path must be an absolute path or start with ~/, for example ~/Documents/notes.txt."
            .to_string(),
    )
}

/// Resolves an argument or wrapper word as a path against the actual working
/// folder when it is relative, without listing parent folders. Absolute and
/// `~/` paths use the full resolver.
pub fn resolve_path_from(
    raw: &str,
    home_dir: Option<&Path>,
    base_dir: &Path,
) -> Result<PathBuf, String> {
    if raw.is_empty() || raw.contains('\0') {
        return Err("path is empty or contains NUL".to_string());
    }
    if raw == "~" || raw.starts_with("~/") || raw.starts_with("~\\") {
        let expanded = expand_home(raw, home_dir)?;
        return resolve_components(PathBuf::new(), owned_components(&expanded));
    }
    if Path::new(raw).is_absolute() {
        return resolve_components(PathBuf::new(), owned_components(Path::new(raw)));
    }
    // Start from the already-resolved working folder so a plain word checks
    // only itself instead of walking and listing every parent directory.
    resolve_components(base_dir.to_path_buf(), owned_components(Path::new(raw)))
}

#[derive(Debug, Clone)]
pub struct ResolvedDeniedPath {
    pub resolved: PathBuf,
    pub patterns: Vec<String>,
}

/// Resolves the visible denied folder entries once for matching and wrapper
/// text. No parent directory listings are needed.
pub fn resolved_denied_paths(deny: &[String], home_dir: Option<&Path>) -> Vec<ResolvedDeniedPath> {
    let mut roots = Vec::new();
    for entry in deny {
        let Ok(expanded) = expand_home(entry, home_dir) else {
            continue;
        };
        let resolved = resolve_components(PathBuf::new(), owned_components(&expanded))
            .unwrap_or_else(|_| expanded.clone());
        let mut patterns = vec![entry.clone(), expanded.to_string_lossy().into_owned()];
        let resolved_text = resolved.to_string_lossy().into_owned();
        if !patterns.contains(&resolved_text) {
            patterns.push(resolved_text);
        }
        roots.push(ResolvedDeniedPath { resolved, patterns });
    }
    roots
}

fn data_dir_resolved(config_dir: &Path) -> PathBuf {
    if config_dir.is_absolute() {
        resolve_components(PathBuf::new(), owned_components(config_dir))
            .unwrap_or_else(|_| config_dir.to_path_buf())
    } else {
        canonicalize_deepest_existing_ancestor(config_dir)
            .unwrap_or_else(|_| config_dir.to_path_buf())
    }
}

/// Resolved denied folders and tinyBot's data folder for one command call.
/// Built once per call and reused for every argument and wrapper word.
#[derive(Debug, Clone)]
pub struct PathGuard {
    denied: Vec<ResolvedDeniedPath>,
    data_dir: Option<PathBuf>,
}

impl PathGuard {
    pub fn new(settings: &Settings, home_dir: Option<&Path>, config_dir: Option<&Path>) -> Self {
        Self {
            denied: resolved_denied_paths(&settings.files.deny, home_dir),
            data_dir: config_dir.map(data_dir_resolved),
        }
    }

    pub fn denied_paths(&self) -> &[ResolvedDeniedPath] {
        &self.denied
    }

    pub fn has_data_dir(&self) -> bool {
        self.data_dir.is_some()
    }

    /// The shared small check used by file tools, command arguments and
    /// wrapper words: tinyBot's own data folder is always refused, and the
    /// visible deny list is checked after path resolution.
    pub fn reason_for(&self, resolved: &Path) -> Option<String> {
        if let Some(data_dir) = &self.data_dir
            && path_starts_with_case(resolved, data_dir)
        {
            return Some(forbidden(
                "access to tinyBot's own data folder, which holds its key and settings",
            ));
        }
        for root in &self.denied {
            if path_starts_with_case(resolved, &root.resolved) {
                return Some(forbidden(
                    "opening a path inside a folder on the denied list",
                ));
            }
        }
        None
    }

    /// Refuses a command argument that resolves into a denied folder or
    /// tinyBot's own data folder. Relative arguments resolve against the
    /// actual working folder, and the value after `=` is checked too.
    pub fn check_argument_path(
        &self,
        home_dir: Option<&Path>,
        cwd: &Path,
        argument: &str,
    ) -> Result<(), String> {
        let mut candidates: Vec<&str> = Vec::new();
        if !argument.is_empty() {
            candidates.push(argument);
        }
        if let Some((_, value)) = argument.split_once('=')
            && !value.is_empty()
        {
            candidates.push(value);
        }
        for candidate in candidates {
            let Ok(resolved) = resolve_path_from(candidate, home_dir, cwd) else {
                continue;
            };
            if let Some(reason) = self.reason_for(&resolved) {
                return Err(reason);
            }
        }
        Ok(())
    }
}

/// Authorizes a file tool path under the Files switch and deny list. When
/// `config_dir` is given, tinyBot's own data folder is always refused by a
/// fixed rule that the user cannot remove.
pub fn authorize_file_path(
    settings: &Settings,
    home_dir: Option<&Path>,
    config_dir: Option<&Path>,
    raw_path: &str,
    must_exist: bool,
    require_dir: bool,
) -> Result<PathBuf, String> {
    let resolved = resolve_user_path(raw_path, home_dir)?;
    let guard = PathGuard::new(settings, home_dir, config_dir);
    if let Some(reason) = guard.reason_for(&resolved) {
        return Err(reason);
    }

    if must_exist || require_dir {
        let metadata = fs::metadata(&resolved).map_err(|err| {
            with_full_disk_access_hint(format!("path '{raw_path}' is not accessible: {err}"), &err)
        })?;
        if require_dir && !metadata.is_dir() {
            return Err(format!("path '{raw_path}' is not a directory"));
        }
    }
    Ok(resolved)
}

/// Authorizes a working folder for `run_exec`, Codex or Claude: any existing
/// directory that is not inside a denied folder.
pub fn authorize_working_directory(
    settings: &Settings,
    home_dir: Option<&Path>,
    raw_path: &str,
) -> Result<PathBuf, String> {
    let resolved = resolve_user_path(raw_path, home_dir)?;
    let guard = PathGuard::new(settings, home_dir, None);
    if let Some(reason) = guard.reason_for(&resolved) {
        return Err(reason);
    }
    let metadata = fs::metadata(&resolved).map_err(|err| {
        with_full_disk_access_hint(
            format!("working folder '{raw_path}' is not accessible: {err}"),
            &err,
        )
    })?;
    if !metadata.is_dir() {
        return Err(format!("working folder '{raw_path}' is not a directory"));
    }
    Ok(resolved)
}

pub fn looks_like_path(value: &str) -> bool {
    value == "~"
        || value.starts_with("~/")
        || value.starts_with("~\\")
        || Path::new(value).is_absolute()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_disk_access_hint_only_macos_eperm_and_missing() {
        let eperm = io::Error::from_raw_os_error(EPERM_CODE);
        let eacces = io::Error::from_raw_os_error(13);
        let hinted = with_full_disk_access_hint_for("cannot open".into(), &eperm, true, true);
        assert!(hinted.contains("Full Disk Access"), "{hinted}");
        assert!(hinted.contains("Desktop, Documents and Mail"), "{hinted}");
        assert!(!hinted.contains("If this is a Mac"), "{hinted}");

        assert_eq!(
            with_full_disk_access_hint_for("cannot open".into(), &eperm, false, true),
            "cannot open"
        );
        assert_eq!(
            with_full_disk_access_hint_for("cannot open".into(), &eperm, true, false),
            "cannot open"
        );
        assert_eq!(
            with_full_disk_access_hint_for("cannot open".into(), &eacces, true, true),
            "cannot open"
        );
        assert_eq!(
            with_full_disk_access_hint_for(
                "cannot open".into(),
                &io::Error::from(io::ErrorKind::NotFound),
                true,
                true,
            ),
            "cannot open"
        );
    }
}
