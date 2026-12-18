//! Local folder authorization and credential-directory hard-reject policy
//! (tinyBot design v7 §5.2, §5.3, §9.1).

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Access mode for an authorized local folder (v7 §5.2 `[[folders]]`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderMode {
    Ro,
    Rw,
}

/// An authorized folder entry configured locally in `settings.toml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthorizedFolder {
    pub alias: String,
    pub path: PathBuf,
    pub mode: FolderMode,
}

#[derive(Debug, Error)]
pub enum PolicyError {
    #[error("invalid folder reference `{0}`: expected `alias:/relative-path`")]
    InvalidFolderRef(String),

    #[error("unknown folder alias `{0}`")]
    UnknownAlias(String),

    #[error("folder `{alias}` is read-only; local agent CLI requires an `rw` folder")]
    ReadOnlyFolder { alias: String },

    #[error("path traversal or invalid path segment rejected: `{0}`")]
    PathTraversal(String),

    #[error("authorized root `{0}` does not exist or is not a directory")]
    InvalidAuthorizedRoot(PathBuf),

    #[error("working directory `{0}` does not exist or is not a directory")]
    InvalidWorkingDirectory(PathBuf),

    #[error("path `{candidate}` escapes authorized root `{root}` (including symlink resolution)")]
    EscapesAuthorizedRoot { candidate: PathBuf, root: PathBuf },

    #[error("credential directory hard-rejected: `{candidate}` overlaps protected path `{protected}`")]
    CredentialDirectoryRejected {
        candidate: PathBuf,
        protected: PathBuf,
    },
}

/// Home-relative paths that must never be accessed, mounted as `cwd`, or
/// encompassed by an authorized root (v7 §5.2, §9.1).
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

/// Absolute system paths that must never be mounted as `cwd`.
pub const CREDENTIAL_SYSTEM_PATHS: &[&str] = &["/Library/Keychains", "/etc/ssh"];

/// Compute the list of protected credential paths for a given `home_dir`.
///
/// Includes both lexical paths (so even non-existent `~/.codex` or `~/.ssh` are
/// still rejected) and canonicalized paths (so macOS `/var` -> `/private/var`
/// or symlinked home directories cannot bypass the check).
pub fn canonical_credential_roots(home_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();

    if let Some(home) = home_dir {
        let mut homes = vec![home.to_path_buf()];
        if let Ok(canon_home) = std::fs::canonicalize(home)
            && canon_home != home
        {
            homes.push(canon_home);
        }

        for h in homes {
            for rel in CREDENTIAL_HOME_RELATIVE_PATHS {
                let candidate = h.join(rel);
                if let Ok(canon) = std::fs::canonicalize(&candidate)
                    && canon != candidate
                {
                    roots.push(canon);
                }
                roots.push(candidate);
            }
        }
    }

    for sys in CREDENTIAL_SYSTEM_PATHS {
        let p = PathBuf::from(sys);
        if let Ok(canon) = std::fs::canonicalize(&p)
            && canon != p
        {
            roots.push(canon);
        }
        roots.push(p);
    }

    roots
}

/// Evaluates local folder authorization and hard-reject credential rules.
#[derive(Debug, Clone)]
pub struct FolderPolicy {
    folders: Vec<AuthorizedFolder>,
    home_dir: Option<PathBuf>,
}

impl FolderPolicy {
    pub fn new(folders: Vec<AuthorizedFolder>) -> Self {
        let home_dir = std::env::var_os("HOME").map(PathBuf::from);
        Self { folders, home_dir }
    }

    pub fn with_home_dir(folders: Vec<AuthorizedFolder>, home_dir: Option<PathBuf>) -> Self {
        Self { folders, home_dir }
    }

    /// Resolve a v7 §5.2 `alias:/relative-path` reference (e.g. `proj:/` or
    /// `proj:/crates/foo`) to a validated canonical `rw` directory.
    pub fn resolve_rw_alias_ref(&self, folder_ref: &str) -> Result<PathBuf, PolicyError> {
        if folder_ref.contains('\0') {
            return Err(PolicyError::PathTraversal(folder_ref.to_string()));
        }

        let Some((alias, raw_rel)) = folder_ref.split_once(":/") else {
            return Err(PolicyError::InvalidFolderRef(folder_ref.to_string()));
        };

        if alias.is_empty() {
            return Err(PolicyError::InvalidFolderRef(folder_ref.to_string()));
        }

        let folder = self
            .folders
            .iter()
            .find(|f| f.alias == alias)
            .ok_or_else(|| PolicyError::UnknownAlias(alias.to_string()))?;

        if folder.mode != FolderMode::Rw {
            return Err(PolicyError::ReadOnlyFolder {
                alias: alias.to_string(),
            });
        }

        let rel_path = Path::new(raw_rel);
        for comp in rel_path.components() {
            match comp {
                Component::Normal(_) | Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err(PolicyError::PathTraversal(folder_ref.to_string()));
                }
            }
        }

        let canonical_root = self.validate_authorized_root(&folder.path)?;
        let joined = if raw_rel.is_empty() {
            canonical_root.clone()
        } else {
            canonical_root.join(rel_path)
        };

        self.validate_cwd_within_root(&joined, &canonical_root)
    }

    /// Validate a raw filesystem path against all authorized `rw` folders.
    pub fn validate_rw_path(&self, candidate: &Path) -> Result<PathBuf, PolicyError> {
        if candidate.to_string_lossy().contains('\0') {
            return Err(PolicyError::PathTraversal(
                candidate.to_string_lossy().into_owned(),
            ));
        }

        let canonical_candidate = std::fs::canonicalize(candidate)
            .map_err(|_| PolicyError::InvalidWorkingDirectory(candidate.to_path_buf()))?;
        if !canonical_candidate.is_dir() {
            return Err(PolicyError::InvalidWorkingDirectory(canonical_candidate));
        }

        // Credential directory hard-reject always runs first so callers see the
        // exact security reason even if an authorized folder misconfigured it.
        self.check_credential_hard_reject(&canonical_candidate)?;

        let mut matched_ro = false;
        for folder in &self.folders {
            let Ok(canonical_root) = std::fs::canonicalize(&folder.path) else {
                continue;
            };
            if canonical_candidate.starts_with(&canonical_root) {
                if folder.mode != FolderMode::Rw {
                    matched_ro = true;
                    continue;
                }
                self.check_credential_hard_reject(&canonical_root)?;
                return Ok(canonical_candidate);
            }
        }

        if matched_ro {
            return Err(PolicyError::ReadOnlyFolder {
                alias: candidate.to_string_lossy().into_owned(),
            });
        }

        Err(PolicyError::EscapesAuthorizedRoot {
            candidate: canonical_candidate,
            root: self
                .folders
                .first()
                .map(|f| f.path.clone())
                .unwrap_or_default(),
        })
    }

    fn validate_authorized_root(&self, root: &Path) -> Result<PathBuf, PolicyError> {
        let canonical_root = std::fs::canonicalize(root)
            .map_err(|_| PolicyError::InvalidAuthorizedRoot(root.to_path_buf()))?;
        if !canonical_root.is_dir() {
            return Err(PolicyError::InvalidAuthorizedRoot(canonical_root));
        }
        self.check_credential_hard_reject(&canonical_root)?;
        Ok(canonical_root)
    }

    fn validate_cwd_within_root(
        &self,
        candidate: &Path,
        canonical_root: &Path,
    ) -> Result<PathBuf, PolicyError> {
        let canonical_candidate = std::fs::canonicalize(candidate)
            .map_err(|_| PolicyError::InvalidWorkingDirectory(candidate.to_path_buf()))?;
        if !canonical_candidate.is_dir() {
            return Err(PolicyError::InvalidWorkingDirectory(canonical_candidate));
        }

        self.check_credential_hard_reject(&canonical_candidate)?;

        if !canonical_candidate.starts_with(canonical_root) {
            return Err(PolicyError::EscapesAuthorizedRoot {
                candidate: canonical_candidate,
                root: canonical_root.to_path_buf(),
            });
        }

        Ok(canonical_candidate)
    }

    fn check_credential_hard_reject(&self, canonical_path: &Path) -> Result<(), PolicyError> {
        for protected in canonical_credential_roots(self.home_dir.as_deref()) {
            // Reject both:
            // 1. `canonical_path` is equal to or inside a credential directory
            //    (e.g. `~/.ssh`, `~/.codex/sessions`, `~/.claude`).
            // 2. `canonical_path` is an ancestor of a credential directory
            //    (e.g. `~` or `/` or `~/Library`), which would grant write
            //    access over credential directories inside `cwd`.
            if canonical_path.starts_with(&protected) || protected.starts_with(canonical_path) {
                return Err(PolicyError::CredentialDirectoryRejected {
                    candidate: canonical_path.to_path_buf(),
                    protected,
                });
            }
        }
        Ok(())
    }
}
