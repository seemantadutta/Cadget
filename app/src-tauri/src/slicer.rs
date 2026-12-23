//! "Open in slicer": finds the slicers installed on this computer and starts one with exported files.
//! The UI only sends a slicer's id, never a program path, so it can't be used to run anything else.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{json, Value};

struct Slicer {
    id: &'static str,
    name: &'static str,
    /// Below Program Files (or the per-user programs folder).
    windows: &'static str,
    /// In /Applications.
    mac: &'static str,
    /// On the PATH.
    linux: &'static str,
}

const SLICERS: [Slicer; 3] = [
    Slicer {
        id: "bambu",
        name: "Bambu Studio",
        windows: r"Bambu Studio\bambu-studio.exe",
        mac: "BambuStudio.app",
        linux: "bambu-studio",
    },
    Slicer {
        id: "orca",
        name: "OrcaSlicer",
        windows: r"OrcaSlicer\orca-slicer.exe",
        mac: "OrcaSlicer.app",
        linux: "orca-slicer",
    },
    Slicer {
        id: "prusa",
        name: "PrusaSlicer",
        windows: r"Prusa3D\PrusaSlicer\prusa-slicer.exe",
        mac: "PrusaSlicer.app",
        linux: "prusa-slicer",
    },
];

/// The folders programs are installed in.
fn program_dirs() -> Vec<PathBuf> {
    if cfg!(windows) {
        let var = |name: &str| std::env::var_os(name).map(PathBuf::from);
        let per_user = var("LOCALAPPDATA").map(|p| p.join("Programs"));
        [var("ProgramFiles"), per_user, var("ProgramFiles(x86)")].into_iter().flatten().collect()
    } else if cfg!(target_os = "macos") {
        vec![PathBuf::from("/Applications")]
    } else {
        std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default()
    }
}

fn find(s: &Slicer, dirs: &[PathBuf]) -> Option<PathBuf> {
    let program = if cfg!(windows) {
        s.windows
    } else if cfg!(target_os = "macos") {
        s.mac
    } else {
        s.linux
    };
    dirs.iter().map(|d| d.join(program)).find(|p| p.exists())
}

/// The installed slicers, as `[{id, name}]`.
pub fn installed() -> Value {
    let dirs = program_dirs();
    SLICERS.iter().filter(|s| find(s, &dirs).is_some()).map(|s| json!({"id": s.id, "name": s.name})).collect()
}

/// The files as full paths. Only existing models are accepted; relative paths are inside the project.
fn model_files(root: &Path, files: &[String]) -> Result<Vec<PathBuf>, String> {
    if files.is_empty() {
        return Err("There is no exported file to open".into());
    }
    files
        .iter()
        .map(|f| {
            let path = root.join(f); // an absolute path replaces the root
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
            if !["3mf", "stl", "step"].contains(&ext.as_str()) {
                return Err(format!("{f} is not a 3MF, STL or STEP file"));
            }
            let path = crate::clean_path(&path)?;
            if !path.is_file() {
                return Err(format!("{} is not a file", path.display()));
            }
            Ok(path)
        })
        .collect()
}

pub fn open(id: &str, root: &Path, files: &[String]) -> Result<(), String> {
    let slicer = SLICERS.iter().find(|s| s.id == id).ok_or_else(|| format!("Unknown slicer: {id}"))?;
    let program = find(slicer, &program_dirs()).ok_or_else(|| format!("{} is not installed", slicer.name))?;
    let files = model_files(root, files)?;
    let mut cmd = if cfg!(target_os = "macos") {
        let mut open = Command::new("open");
        open.arg("-a").arg(&program);
        open
    } else {
        Command::new(&program)
    };
    cmd.args(files).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // The slicer must stay open when Cadget closes
    crate::reaper::spawn_outliving_app(&mut cmd).map_err(|e| format!("Could not start {}: {e}", slicer.name))
}

#[cfg(test)]
mod tests {
    use super::{find, model_files, SLICERS};

    #[test]
    fn finds_only_what_is_installed() {
        let dir = std::env::temp_dir().join(format!("cadget-slicers-{}", std::process::id()));
        let orca = &SLICERS[1];
        let program = dir.join(if cfg!(windows) {
            orca.windows
        } else if cfg!(target_os = "macos") {
            orca.mac
        } else {
            orca.linux
        });
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, "").unwrap();
        let dirs = [dir.join("missing"), dir.clone()];
        assert_eq!(find(orca, &dirs), Some(program));
        assert_eq!(find(&SLICERS[0], &dirs), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn opens_only_existing_models() {
        let root = std::env::temp_dir().join(format!("cadget-models-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        for f in ["part.3mf", "run.exe"] {
            std::fs::write(root.join(f), "").unwrap();
        }
        let absolute = root.join("part.3mf").to_string_lossy().into_owned();
        let ok = model_files(&root, &["part.3mf".into(), absolute]).unwrap();
        assert!(ok[0].is_absolute() && ok[0] == ok[1], "{ok:?}");
        for bad in ["run.exe", "missing.3mf", "--help", ""] {
            assert!(model_files(&root, &[bad.into()]).is_err(), "{bad}");
        }
        assert!(model_files(&root, &[]).is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
