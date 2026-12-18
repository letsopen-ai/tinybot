//! Folder tools: `fs_list`, `fs_read` and `fs_write`.
//!
//! Paths are authorized again at execution time with the live settings and
//! `authorize_path`, and the resolved canonical path is then opened. Writes go
//! through a temporary file in the destination directory followed by rename.
//! There is no delete tool.

use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::Value;

use crate::executor::{ExecutionOutcome, ExecutionRequest};
use crate::executors::{respond, tool_error};
use crate::permissions::folders::{FolderAccess, authorize_path};
use crate::permissions::settings::{FolderMode, Settings};

/// Maximum bytes readable/writable/listed per folder call (v7 §5.2, issue #17).
pub const MAX_FOLDER_BYTES: usize = 1024 * 1024;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

pub fn execute(
    request: &ExecutionRequest,
    settings: &Settings,
    home_dir: Option<&Path>,
) -> ExecutionOutcome {
    match request.tool_name.as_str() {
        "fs_list" => fs_list(request, settings, home_dir),
        "fs_read" => fs_read(request, settings, home_dir),
        "fs_write" => fs_write(request, settings, home_dir),
        other => tool_error(request, format!("unsupported folder tool '{other}'")),
    }
}

fn fs_list(
    request: &ExecutionRequest,
    settings: &Settings,
    home_dir: Option<&Path>,
) -> ExecutionOutcome {
    let path_value = match argument(request, "path") {
        Ok(value) => value,
        Err(reason) => return tool_error(request, reason),
    };

    match path_value {
        None | Some(Value::Null) => {
            if settings.folders.is_empty() {
                return tool_error(request, "no folders are currently authorized");
            }
            let mut output = String::new();
            for folder in &settings.folders {
                let mode = match folder.mode {
                    FolderMode::Ro => "ro",
                    FolderMode::Rw => "rw",
                };
                output.push_str(&format!("{} ({})\n", folder.alias, mode));
            }
            respond(request, output, false)
        }
        Some(Value::String(raw_path)) => {
            let resolved = match authorize_path(
                &settings.folders,
                home_dir,
                &raw_path,
                FolderAccess::Read,
                true,
                true,
            ) {
                Ok(resolved) => resolved,
                Err(reason) => return tool_error(request, reason),
            };
            let entries = match fs::read_dir(&resolved) {
                Ok(entries) => entries,
                Err(err) => {
                    return tool_error(
                        request,
                        format!("cannot list {}: {err}", resolved.display()),
                    );
                }
            };
            let mut names: Vec<(String, &'static str)> = Vec::new();
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                let kind = match entry.file_type() {
                    Ok(file_type) if file_type.is_dir() => "/",
                    Ok(file_type) if file_type.is_symlink() => "@",
                    _ => "",
                };
                names.push((name, kind));
            }
            names.sort_by(|left, right| left.0.cmp(&right.0));

            if names.is_empty() {
                return respond(request, "(empty directory)\n", false);
            }
            let mut output = String::new();
            for (name, kind) in names {
                let line = format!("{name}{kind}\n");
                if output.len() + line.len() > MAX_FOLDER_BYTES {
                    let marker = "[truncated: list exceeds 1 MiB]\n";
                    if output.len() + marker.len() <= MAX_FOLDER_BYTES {
                        output.push_str(marker);
                    }
                    break;
                }
                output.push_str(&line);
            }
            respond(request, output, false)
        }
        Some(_) => tool_error(request, "argument 'path' must be a string"),
    }
}

fn fs_read(
    request: &ExecutionRequest,
    settings: &Settings,
    home_dir: Option<&Path>,
) -> ExecutionOutcome {
    let raw_path = match required_string(request, "path") {
        Ok(path) => path,
        Err(reason) => return tool_error(request, reason),
    };
    let resolved = match authorize_path(
        &settings.folders,
        home_dir,
        &raw_path,
        FolderAccess::Read,
        true,
        false,
    ) {
        Ok(resolved) => resolved,
        Err(reason) => return tool_error(request, reason),
    };

    let metadata = match fs::metadata(&resolved) {
        Ok(metadata) => metadata,
        Err(err) => {
            return tool_error(
                request,
                format!("cannot inspect {}: {err}", resolved.display()),
            );
        }
    };
    if metadata.is_dir() {
        return tool_error(
            request,
            format!("{} is a directory; use fs_list", resolved.display()),
        );
    }
    if metadata.len() > MAX_FOLDER_BYTES as u64 {
        return tool_error(
            request,
            format!(
                "file is too large to read in one call ({} bytes; limit is 1 MiB)",
                metadata.len()
            ),
        );
    }

    let file = match fs::File::open(&resolved) {
        Ok(file) => file,
        Err(err) => {
            return tool_error(
                request,
                format!("cannot open {}: {err}", resolved.display()),
            );
        }
    };
    let mut bytes = Vec::new();
    if let Err(err) = file
        .take((MAX_FOLDER_BYTES as u64) + 1)
        .read_to_end(&mut bytes)
    {
        return tool_error(
            request,
            format!("cannot read {}: {err}", resolved.display()),
        );
    }
    if bytes.len() > MAX_FOLDER_BYTES {
        return tool_error(request, "file grew past the 1 MiB read limit");
    }
    if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
        return tool_error(
            request,
            format!(
                "binary file ({} bytes) cannot be returned as text",
                bytes.len()
            ),
        );
    }
    let text = String::from_utf8(bytes).expect("validated UTF-8");
    respond(request, text, false)
}

fn fs_write(
    request: &ExecutionRequest,
    settings: &Settings,
    home_dir: Option<&Path>,
) -> ExecutionOutcome {
    let raw_path = match required_string(request, "path") {
        Ok(path) => path,
        Err(reason) => return tool_error(request, reason),
    };
    let content = match required_string(request, "content") {
        Ok(content) => content,
        Err(reason) => return tool_error(request, reason),
    };
    if content.len() > MAX_FOLDER_BYTES {
        return tool_error(
            request,
            format!(
                "content is too large for one call ({} bytes; limit is 1 MiB)",
                content.len()
            ),
        );
    }

    let resolved = match authorize_path(
        &settings.folders,
        home_dir,
        &raw_path,
        FolderAccess::Write,
        false,
        false,
    ) {
        Ok(resolved) => resolved,
        Err(reason) => return tool_error(request, reason),
    };
    if resolved.is_dir() {
        return tool_error(
            request,
            format!(
                "{} is a directory; fs_write requires a file",
                resolved.display()
            ),
        );
    }
    let parent = match resolved.parent() {
        Some(parent) if parent.is_dir() => parent,
        _ => {
            return tool_error(
                request,
                format!("parent directory of {} does not exist", resolved.display()),
            );
        }
    };
    let file_name = match resolved.file_name() {
        Some(name) => name.to_string_lossy().into_owned(),
        None => return tool_error(request, "target path has no file name"),
    };

    let nonce = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_name = format!(".{file_name}.tinybot-tmp-{}-{nonce}", std::process::id());
    let temp_path = parent.join(temp_name);
    let write_result = (|| -> io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        let mut file = options.open(&temp_path)?;
        file.write_all(content.as_bytes())?;
        file.flush()?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp_path, &resolved)
    })();
    if let Err(err) = write_result {
        let _ = fs::remove_file(&temp_path);
        return tool_error(request, format!("cannot write {raw_path}: {err}"));
    }
    respond(
        request,
        format!("wrote {} bytes to {raw_path}", content.len()),
        false,
    )
}

fn argument(request: &ExecutionRequest, key: &str) -> Result<Option<Value>, String> {
    Ok(request
        .arguments
        .as_ref()
        .and_then(|args| args.get(key))
        .cloned())
}

fn required_string(request: &ExecutionRequest, key: &str) -> Result<String, String> {
    match request.arguments.as_ref().and_then(|args| args.get(key)) {
        Some(Value::String(value)) => Ok(value.clone()),
        Some(_) => Err(format!("argument '{key}' must be a string")),
        None => Err(format!("missing required argument '{key}'")),
    }
}
