//! Folder authorization: `alias:/relative-path`, canonical path checks,
//! symlink/`..`/prefix-escape defeat, non-existent write targets, and the
//! credential-directory hard reject (v7 §5.2, §5.3, §9.1).

use std::collections::VecDeque;
use std::ffi::OsString;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

use super::settings::{FolderMode, FolderSettings};

/// Home-relative paths that must never be read, written, used as a working
/// directory, or encompassed by an authorized root (v7 §5.2, §9.1; G-agent).
pub const CREDENTIAL_HOME_RELATIVE_PATHS: &[&str] = &[
    ".ssh",
    ".codex",
    ".claude",
    ".claude.json",
    ".aws",
    ".gnupg",
    ".kube",
    ".docker",
    ".config/gh",
    ".config/gcloud",
    ".config/op",
    "Library/Keychains",
    "Library/Application Support/1Password",
];

/// Absolute system paths that must never be accessed through a folder.
pub const CREDENTIAL_SYSTEM_PATHS: &[&str] = &["/Library/Keychains", "/etc/ssh"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FolderAccess {
    Read,
    Write,
}

#[derive(Debug, Clone)]
struct AuthorizedRoot {
    canonical: PathBuf,
    mode: FolderMode,
}

/// Computes credential paths for `home_dir` in both lexical and canonical
/// forms, so non-existent `~/.codex`/`~/.ssh` and macOS `/var` -> `/private/var`
/// style paths are both covered.
pub fn credential_roots(home_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(home) = home_dir {
        let mut homes = vec![home.to_path_buf()];
        if let Ok(canonical_home) = fs::canonicalize(home)
            && canonical_home != home
        {
            homes.push(canonical_home);
        }
        for home_variant in homes {
            for relative in CREDENTIAL_HOME_RELATIVE_PATHS {
                let candidate = home_variant.join(relative);
                if let Ok(canonical) = fs::canonicalize(&candidate)
                    && canonical != candidate
                {
                    roots.push(canonical);
                }
                roots.push(candidate);
            }
        }
    }
    for system_path in CREDENTIAL_SYSTEM_PATHS {
        let path = PathBuf::from(system_path);
        if let Ok(canonical) = fs::canonicalize(&path)
            && canonical != path
        {
            roots.push(canonical);
        }
        roots.push(path);
    }
    roots
}

/// Rejects a path equal to, inside, or an ancestor of a credential directory.
pub fn reject_credential_path(candidate: &Path, home_dir: Option<&Path>) -> Result<(), String> {
    for protected in credential_roots(home_dir) {
        if candidate.starts_with(&protected) || protected.starts_with(candidate) {
            return Err(format!(
                "credential directory hard reject: {} overlaps protected path {}",
                candidate.display(),
                protected.display()
            ));
        }
    }
    Ok(())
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
        return Err(format!(
            "folder path {} must be absolute or start with ~/",
            path.display()
        ));
    }
    Ok(path)
}

fn resolve_authorized_roots(
    folders: &[FolderSettings],
    home_dir: Option<&Path>,
) -> Vec<AuthorizedRoot> {
    let mut roots = Vec::new();
    for folder in folders {
        let Ok(expanded) = expand_home(&folder.path, home_dir) else {
            continue;
        };
        let Ok(canonical) = canonicalize_deepest_existing_ancestor(&expanded) else {
            continue;
        };
        if !canonical.is_dir() {
            continue;
        }
        if reject_credential_path(&canonical, home_dir).is_err() {
            continue;
        }
        roots.push(AuthorizedRoot {
            canonical,
            mode: folder.mode,
        });
    }
    roots
}

/// Finds the real on-disk spelling for an existing canonical path by reading
/// parent directories. `canonicalize` preserves the caller's letter case on
/// case-insensitive filesystems, so e.g. `proj/PRIVATE` can otherwise compare
/// as different from the actual read-only `proj/private` directory.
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
fn canonicalize_deepest_existing_ancestor(path: &Path) -> Result<PathBuf, String> {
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
                return Err(format!("cannot inspect path {}: {err}", current.display()));
            }
        }
    }

    let canonical = fs::canonicalize(&current)
        .map_err(|err| format!("cannot canonicalize {}: {err}", current.display()))?;
    let mut real = real_on_disk_path(&canonical);
    for component in tail.into_iter().rev() {
        real.push(component);
    }
    Ok(real)
}

fn validate_relative_segments(raw_relative: &str) -> Result<(), String> {
    if raw_relative.contains('\0') {
        return Err("path contains a NUL byte".to_string());
    }
    if raw_relative.contains('\\') {
        return Err("backslash path separators are rejected".to_string());
    }
    for component in Path::new(raw_relative).components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir => {
                return Err("path traversal ('..') is rejected".to_string());
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err("absolute path after folder alias is rejected".to_string());
            }
        }
    }
    Ok(())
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
/// checked after symlink resolution so dangling symlinks cannot escape a root.
fn resolve_components(start: PathBuf, components: Vec<OwnedComponent>) -> Result<PathBuf, String> {
    let mut queue: VecDeque<OwnedComponent> = components.into_iter().collect();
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

fn resolve_input_components(
    folders: &[FolderSettings],
    home_dir: Option<&Path>,
    raw_path: &str,
) -> Result<PathBuf, String> {
    if raw_path.trim().is_empty() || raw_path.contains('\0') {
        return Err("path must be a non-empty string without NUL bytes".to_string());
    }
    if raw_path == "~" || raw_path.starts_with("~/") || raw_path.starts_with("~\\") {
        let expanded = expand_home(raw_path, home_dir)?;
        return resolve_components(PathBuf::new(), owned_components(&expanded));
    }
    if Path::new(raw_path).is_absolute() {
        return resolve_components(PathBuf::new(), owned_components(Path::new(raw_path)));
    }

    let Some((alias, raw_relative)) = matches_alias_ref(raw_path) else {
        return Err(format!(
            "path '{raw_path}' must be an absolute path or use alias:/relative-path"
        ));
    };
    let folder = folders
        .iter()
        .find(|entry| entry.alias == alias)
        .ok_or_else(|| format!("unknown folder alias '{alias}'"))?;
    validate_relative_segments(raw_relative)?;
    let expanded_root = expand_home(&folder.path, home_dir)?;
    let canonical_root = canonicalize_deepest_existing_ancestor(&expanded_root)
        .map_err(|err| format!("authorized root {} cannot be resolved: {err}", folder.path))?;
    if !canonical_root.is_dir() {
        return Err(format!(
            "authorized root {} is not a directory",
            folder.path
        ));
    }
    reject_credential_path(&canonical_root, home_dir)?;

    let relative_components = owned_components(Path::new(raw_relative));
    resolve_components(canonical_root, relative_components)
}

/// Authorizes a path for read or write against the configured folders.
///
/// Read and write modes are checked separately. Targets that do not exist yet
/// are resolved through their existing ancestors and any symlinks in them, so
/// writes cannot escape via a dangling or intermediate symlink.
pub fn authorize_path(
    folders: &[FolderSettings],
    home_dir: Option<&Path>,
    raw_path: &str,
    access: FolderAccess,
    must_exist: bool,
    require_dir: bool,
) -> Result<PathBuf, String> {
    let resolved = resolve_input_components(folders, home_dir, raw_path)?;
    let resolved = canonicalize_deepest_existing_ancestor(&resolved)?;
    reject_credential_path(&resolved, home_dir)?;

    if must_exist {
        let metadata = fs::metadata(&resolved)
            .map_err(|err| format!("path {} is not accessible: {err}", resolved.display()))?;
        if require_dir && !metadata.is_dir() {
            return Err(format!("path {} is not a directory", resolved.display()));
        }
    } else if require_dir {
        let metadata = fs::metadata(&resolved)
            .map_err(|err| format!("path {} is not accessible: {err}", resolved.display()))?;
        if !metadata.is_dir() {
            return Err(format!("path {} is not a directory", resolved.display()));
        }
    }

    let roots = resolve_authorized_roots(folders, home_dir);
    if roots.is_empty() {
        return Err("no authorized folder root is currently valid".to_string());
    }

    let mut matches: Vec<&AuthorizedRoot> = roots
        .iter()
        .filter(|root| resolved.starts_with(&root.canonical))
        .collect();
    if matches.is_empty() {
        return Err(format!(
            "path {} is outside every authorized folder",
            resolved.display()
        ));
    }

    let max_depth = matches
        .iter()
        .map(|root| root.canonical.components().count())
        .max()
        .unwrap_or(0);
    matches.retain(|root| root.canonical.components().count() == max_depth);

    match access {
        FolderAccess::Read => Ok(resolved),
        FolderAccess::Write => {
            if matches.iter().any(|root| root.mode != FolderMode::Rw) {
                return Err(format!(
                    "folder containing {} is read-only for write access",
                    resolved.display()
                ));
            }
            Ok(resolved)
        }
    }
}

/// Convenience wrapper for `run_exec`'s `cwd` and agent `cwd`: must be an
/// existing directory inside an `rw` folder.
pub fn authorize_rw_directory(
    folders: &[FolderSettings],
    home_dir: Option<&Path>,
    raw_path: &str,
) -> Result<PathBuf, String> {
    authorize_path(folders, home_dir, raw_path, FolderAccess::Write, true, true)
}
