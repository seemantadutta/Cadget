//! "Open in slicer": finds the slicers installed on this computer and starts one with exported files.
//! The UI only sends a slicer's id, never a program path, so it can't be used to run anything else.
//! "Other program…" keeps to that: the file dialog opens here, and the choice is stored here.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{json, Value};

/// The id of the program the user picked themselves.
const OTHER: &str = "other";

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

/// The installed slicers, as `[{id, name}]`, then the user's own program if there is one.
/// `store` is the file that remembers it.
pub fn installed(store: &Path) -> Value {
    let dirs = program_dirs();
    let known = SLICERS.iter().filter(|s| find(s, &dirs).is_some()).map(|s| json!({"id": s.id, "name": s.name}));
    known.chain(other(store).map(|p| json!({"id": OTHER, "name": program_name(&p), "path": p}))).collect()
}

fn program_name(p: &Path) -> String {
    p.file_stem().unwrap_or_default().to_string_lossy().into_owned()
}

/// A program we can start: an .exe on Windows, an app or an executable file elsewhere.
fn is_program(p: &Path) -> bool {
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or_default();
    if cfg!(windows) {
        p.is_file() && ext.eq_ignore_ascii_case("exe")
    } else {
        p.is_file() || (cfg!(target_os = "macos") && ext == "app" && p.is_dir())
    }
}

/// The user's own program, unless it is gone.
fn other(store: &Path) -> Option<PathBuf> {
    let p = PathBuf::from(std::fs::read_to_string(store).ok()?);
    is_program(&p).then_some(p)
}

/// Remembers the program the user picked in the file dialog.
pub fn set_other(store: &Path, program: &Path) -> Result<(), String> {
    if !is_program(program) {
        return Err(format!("{} is not a program", program.display()));
    }
    let path = program.to_str().ok_or("The program's path has characters Cadget can't store")?;
    if let Some(dir) = store.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    std::fs::write(store, path).map_err(|e| format!("{}: {e}", store.display()))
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

pub fn open(store: &Path, id: &str, root: &Path, files: &[String]) -> Result<(), String> {
    let (program, name) = if id == OTHER {
        let program = other(store).ok_or("The slicer you chose is gone. Choose it again in Preferences → Export.")?;
        let name = program_name(&program);
        (program, name)
    } else {
        let slicer = SLICERS.iter().find(|s| s.id == id).ok_or_else(|| format!("Unknown slicer: {id}"))?;
        let program = find(slicer, &program_dirs()).ok_or_else(|| format!("{} is not installed", slicer.name))?;
        (program, slicer.name.to_string())
    };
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
    crate::reaper::spawn_outliving_app(&mut cmd).map_err(|e| format!("Could not start {name}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::{find, installed, model_files, open, set_other, SLICERS};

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
    fn remembers_the_users_own_program() {
        let dir = std::env::temp_dir().join(format!("cadget-other-slicer-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = dir.join("config").join("slicer.txt"); // its folder doesn't exist yet
        let listed = |id: &str| installed(&store).as_array().unwrap().iter().find(|s| s["id"] == id).cloned();
        assert_eq!(listed("other"), None);

        let program = dir.join("My Slicer é.exe");
        assert!(set_other(&store, &program).is_err(), "it doesn't exist");
        std::fs::write(&program, "").unwrap();
        set_other(&store, &program).unwrap();
        assert_eq!(listed("other").unwrap()["name"], "My Slicer é");
        if cfg!(windows) {
            std::fs::write(dir.join("run.bat"), "").unwrap();
            assert!(set_other(&store, &dir.join("run.bat")).is_err());
        }

        std::fs::remove_file(&program).unwrap();
        assert_eq!(listed("other"), None);
        assert!(open(&store, "other", &dir, &[]).unwrap_err().contains("Choose it again"));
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
