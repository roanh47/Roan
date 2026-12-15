//! macOS effect half of self-install: dialog, copy, relaunch, cleanup.
//! Decision logic lives in `macos_install` and is tested everywhere.

use super::macos_install::{bundle_of, decide, under, MoveDecision};
use std::path::{Path, PathBuf};

/// Where a declined offer is remembered (one source path per line).
fn declined_file(home: &Path) -> PathBuf {
    home.join(".Roan").join("state").join("macos-move-declined")
}

fn was_declined(home: &Path, bundle: &Path) -> bool {
    std::fs::read_to_string(declined_file(home))
        .map(|text| text.lines().any(|line| Path::new(line) == bundle))
        .unwrap_or(false)
}

fn remember_declined(home: &Path, bundle: &Path) {
    let file = declined_file(home);
    if let Some(parent) = file.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let mut text = std::fs::read_to_string(&file).unwrap_or_default();
    text.push_str(&bundle.to_string_lossy());
    text.push('\n');
    let _ = std::fs::write(&file, text);
}

fn run(program: &str, args: &[&std::ffi::OsStr]) -> bool {
    std::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

/// Ask, in a native dialog. True when the owner chose to move.
fn ask(install_dir: &Path, replacing: bool) -> bool {
    let where_to = if install_dir == Path::new("/Applications") {
        "Applications"
    } else {
        "your Applications folder"
    };
    let verb = if replacing { "replace the copy in" } else { "move itself to" };
    let script = format!(
        "display dialog \"Roan can {verb} {where_to} and relaunch from there, so it is installed properly.\" \
         with title \"Install Roan\" buttons {{\"Not now\", \"Move to Applications\"}} \
         default button \"Move to Applications\""
    );
    let output = std::process::Command::new("osascript")
        .args(["-e", &script])
        .output();
    match output {
        Ok(out) => String::from_utf8_lossy(&out.stdout).contains("Move to Applications"),
        Err(_) => false,
    }
}

/// Copy the bundle into place (replacing an older copy), clear the
/// quarantine flag the download earned, and return the new home.
fn install(bundle: &Path, install_dir: &Path) -> Option<PathBuf> {
    let name = bundle.file_name()?;
    let dest = install_dir.join(name);
    let staging = install_dir.join(format!(".Roan-installing-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(install_dir).ok()?;
    // ditto preserves the bundle exactly (symlinks, xattrs, modes).
    if !run("ditto", &[bundle.as_os_str(), staging.as_os_str()]) {
        let _ = std::fs::remove_dir_all(&staging);
        return None;
    }
    let backup = install_dir.join(format!(".Roan-replaced-{}", std::process::id()));
    let had_old = dest.exists();
    if had_old && std::fs::rename(&dest, &backup).is_err() {
        let _ = std::fs::remove_dir_all(&staging);
        return None;
    }
    if std::fs::rename(&staging, &dest).is_err() {
        if had_old {
            let _ = std::fs::rename(&backup, &dest);
        }
        let _ = std::fs::remove_dir_all(&staging);
        return None;
    }
    if had_old {
        let _ = std::fs::remove_dir_all(&backup);
    }
    // The owner already chose to launch this copy past Gatekeeper;
    // the installed copy should not be translocated or re-warned.
    let _ = run(
        "xattr",
        &[
            std::ffi::OsStr::new("-dr"),
            std::ffi::OsStr::new("com.apple.quarantine"),
            dest.as_os_str(),
        ],
    );
    Some(dest)
}

/// After relaunch: eject the DMG volume or trash the Downloads copy.
/// Delayed and detached, because this process is about to exit and the
/// relaunched copy must not race the cleanup.
fn schedule_cleanup(bundle: &Path, home: &Path) {
    let text = bundle.to_string_lossy().into_owned();
    let quote = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
    let script = if let Some(volume) = text
        .strip_prefix("/Volumes/")
        .and_then(|rest| rest.split('/').next())
        .map(|name| format!("/Volumes/{name}"))
    {
        format!("sleep 2; hdiutil detach {} >/dev/null 2>&1 || true", quote(&volume))
    } else if under(bundle, &home.join("Downloads")) || under(bundle, &home.join("Desktop")) {
        let trash = home.join(".Trash").join(
            bundle
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| "Roan.app".to_string()),
        );
        format!(
            "sleep 2; mv -f {} {} >/dev/null 2>&1 || true",
            quote(&text),
            quote(&trash.to_string_lossy())
        )
    } else {
        return;
    };
    let _ = std::process::Command::new("/bin/sh")
        .args(["-c", &script])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn();
}

/// First-launch hook. True when the app moved and relaunched, meaning
/// this copy should exit without opening a window or starting a daemon.
pub fn offer_self_install() -> bool {
    if std::env::var_os("ROAN_NO_SELF_INSTALL").is_some() {
        return false;
    }
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let Some(bundle) = bundle_of(&exe) else {
        return false;
    };
    let Some(home) = std::env::home_dir() else {
        return false;
    };
    let MoveDecision::Offer { install_dir } =
        decide(&bundle, &home, true, cfg!(debug_assertions))
    else {
        return false;
    };
    // /Applications is the target only when really writable (mode bits
    // lie under ACLs); prove it with a probe, else ~/Applications.
    let install_dir = if install_dir == Path::new("/Applications") {
        let probe = install_dir.join(format!(".roan-probe-{}", std::process::id()));
        let ok = std::fs::write(&probe, b"").is_ok();
        let _ = std::fs::remove_file(&probe);
        if ok { install_dir } else { home.join("Applications") }
    } else {
        install_dir
    };
    if was_declined(&home, &bundle) {
        return false;
    }
    let replacing = install_dir.join("Roan.app").exists();
    if !ask(&install_dir, replacing) {
        remember_declined(&home, &bundle);
        return false;
    }
    let Some(dest) = install(&bundle, &install_dir) else {
        return false; // copy failed: run from here, never strand the owner
    };
    schedule_cleanup(&bundle, &home);
    run(
        "open",
        &[std::ffi::OsStr::new("-n"), dest.as_os_str()],
    )
}

