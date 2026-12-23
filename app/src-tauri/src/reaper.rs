//! Nothing the app starts may outlive it: not the shells in its terminals, the agents running in
//! them, or the CAD engine.
//!
//! A clean quit closes them itself (`Terminals::close_all`). This module covers everything else:
//! a crash, the process being killed, or `tauri dev` restarting the app after a code change.
//!
//! On Windows the app puts itself in a job object that kills every process in it when the job's
//! last handle closes. Child processes join their parent's job automatically, so every
//! descendant is in it. The handle is never closed on purpose: Windows closes it when the app's
//! process ends, however it ends, and that ends the whole tree.
//!
//! The trade-off: a program started from a Cadget terminal also closes with the app, even a
//! GUI program such as an editor. That is the same as closing any terminal window.
//!
//! The exceptions are the installer of an update, which the app starts before it exits, and other
//! programs opened for the user: the browser and the slicer. They have to stay out of the job. See `let_new_children_outlive_app`.

/// The job, once the app is in it. A raw handle as a number, because handles are not `Sync`.
#[cfg(windows)]
static JOB: std::sync::OnceLock<usize> = std::sync::OnceLock::new();

/// Sets the job's limits: always kill on close, and optionally keep new processes out of the job.
#[cfg(windows)]
fn set_limits(job: windows_sys::Win32::Foundation::HANDLE, new_children_escape: bool) -> bool {
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::System::JobObjects::{
        JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK,
    };

    // SAFETY: `info` is a zeroed, correctly sized struct that outlives the call that reads it.
    unsafe {
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if new_children_escape {
            info.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK;
        }
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const core::ffi::c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) != 0
    }
}

#[cfg(windows)]
pub fn kill_children_with_app() {
    use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;

    // SAFETY: plain Win32 calls on a job handle created here.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            eprintln!("cadget: could not create a job object; terminals may outlive a crash");
            return;
        }
        if !set_limits(job, false) || AssignProcessToJobObject(job, GetCurrentProcess()) == 0 {
            eprintln!("cadget: could not join a job object; terminals may outlive a crash");
            return;
        }
        let _ = JOB.set(job as usize);
        // `job` is intentionally leaked; see the module docs.
    }
}

/// Elsewhere a clean quit still closes every terminal. A crash or kill can leave shells running
/// on macOS and Linux for now.
#[cfg(not(windows))]
pub fn kill_children_with_app() {}

/// While on, processes the app starts are not in its job, so they keep running when it exits.
/// Everything started earlier still ends with the app. Only for starting an update's installer;
/// for other programs use `spawn_outliving_app`.
#[cfg(windows)]
pub fn let_new_children_outlive_app(on: bool) -> Result<(), String> {
    match JOB.get() {
        Some(&job) if !set_limits(job as _, on) => {
            Err(format!("Could not prepare the update: {}", std::io::Error::last_os_error()))
        }
        _ => Ok(()), // no job: nothing ends with the app anyway
    }
}

#[cfg(not(windows))]
pub fn let_new_children_outlive_app(_on: bool) -> Result<(), String> {
    Ok(())
}

/// Starts a program that stays open when the app closes.
pub fn spawn_outliving_app(cmd: &mut std::process::Command) -> std::io::Result<()> {
    let _ = let_new_children_outlive_app(true);
    let started = cmd.spawn();
    let _ = let_new_children_outlive_app(false);
    started.map(|_| ())
}

#[cfg(all(test, windows))]
mod tests {
    use super::{kill_children_with_app, let_new_children_outlive_app};
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{OpenProcess, TerminateProcess, WaitForSingleObject};

    const SYNCHRONIZE_AND_TERMINATE: u32 = 0x0010_0000 | 0x0001;

    fn long_running_child() -> u32 {
        Command::new("ping").args(["-n", "60", "127.0.0.1"]).stdout(Stdio::null()).spawn().unwrap().id()
    }

    /// Not a test by itself: plays the app for the test below, in a process that may join the job.
    #[test]
    fn stand_in_for_the_app() {
        let Some(pid_file) = std::env::var_os("CADGET_TEST_REAPER") else { return };
        kill_children_with_app();
        let terminal = long_running_child();
        let_new_children_outlive_app(true).unwrap();
        let installer = long_running_child();
        let_new_children_outlive_app(false).unwrap();
        let late_terminal = long_running_child();
        std::fs::write(pid_file, format!("{terminal} {installer} {late_terminal}")).unwrap();
        std::process::exit(0); // like the updater does
    }

    /// Waits for the process to end; true if it is still running after `wait`.
    fn outlives(pid: u32, wait: Duration) -> bool {
        // SAFETY: plain Win32 calls; the handle is checked and closed here.
        unsafe {
            let h = OpenProcess(SYNCHRONIZE_AND_TERMINATE, 0, pid);
            if h.is_null() {
                return false;
            }
            let running = WaitForSingleObject(h, wait.as_millis() as u32) == WAIT_TIMEOUT;
            if running {
                TerminateProcess(h, 0);
            }
            CloseHandle(h);
            running
        }
    }

    #[test]
    fn only_the_installer_outlives_the_app() {
        let started = Instant::now();
        // A file, not a pipe: the installer would hold the pipe open and keep us waiting for it
        let pid_file = std::env::temp_dir().join(format!("cadget-reaper-{}", std::process::id()));
        let status = Command::new(std::env::current_exe().unwrap())
            .args(["reaper::tests::stand_in_for_the_app", "--exact"])
            .env("CADGET_TEST_REAPER", &pid_file)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
        let text = std::fs::read_to_string(&pid_file).unwrap();
        let _ = std::fs::remove_file(&pid_file);
        let pids: Vec<u32> = text.split_whitespace().map(|p| p.parse().unwrap()).collect();
        let terminal = outlives(pids[0], Duration::from_secs(5));
        let late_terminal = outlives(pids[2], Duration::from_secs(5));
        let installer = outlives(pids[1], Duration::from_secs(1));
        assert!(started.elapsed() < Duration::from_secs(50), "too slow to tell: the children end by themselves");
        assert_eq!((terminal, installer, late_terminal), (false, true, false));
    }
}
