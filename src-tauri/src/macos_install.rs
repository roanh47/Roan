//! macOS self-install (LetsMove-style), std only.
//!
//! The DMG holds just `Roan.app` — no drag-to-Applications shortcut is
//! the install step. On first launch from the mounted DMG, Downloads,
//! Desktop or a Gatekeeper-translocated path, the app offers to move
//! itself to `/Applications` (or `~/Applications` when that is not
//! writable), copies itself there, relaunches from the new home and
//! cleans the old copy up. Already-installed and dev builds never move.
//! Declining is remembered per source path, so the offer is made once.
//!
//! The decision logic is pure and compiled everywhere so it is tested
//! on any platform; only the effect (dialog, copy, relaunch) is macOS.

use std::path::{Path, PathBuf};

/// What first launch should do with the running bundle.
#[derive(Debug, PartialEq, Eq)]
pub enum MoveDecision {
    /// Already home, a dev build, or somewhere we do not touch.
    Stay,
    /// Offer to install into this directory (`/Applications` or
    /// `~/Applications`).
    Offer { install_dir: PathBuf },
}

/// The `.app` bundle an executable lives in, if any.
pub fn bundle_of(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .find(|dir| dir.extension().is_some_and(|ext| ext == "app"))
        .map(Path::to_path_buf)
}

pub(crate) fn under(path: &Path, dir: &Path) -> bool {
    path == dir || path.starts_with(dir)
}

/// Pure decision: where the bundle is, where home is, whether
/// `/Applications` is writable, and whether this is a dev build.
pub fn decide(
    bundle: &Path,
    home: &Path,
    applications_writable: bool,
    dev_build: bool,
) -> MoveDecision {
    if dev_build {
        return MoveDecision::Stay;
    }
    let text = bundle.to_string_lossy();
    // Cargo build trees and translocation internals of other apps are
    // not install sources; our own translocated copy is.
    if text.contains("/target/debug/") || text.contains("/target/release/bundle/") {
        return MoveDecision::Stay;
    }
    let user_apps = home.join("Applications");
    if under(bundle, Path::new("/Applications")) || under(bundle, &user_apps) {
        return MoveDecision::Stay;
    }
    let translocated = text.contains("/AppTranslocation/");
    let launch_spot = translocated
        || under(bundle, Path::new("/Volumes"))
        || under(bundle, &home.join("Downloads"))
        || under(bundle, &home.join("Desktop"))
        || under(bundle, Path::new("/tmp"))
        || under(bundle, Path::new("/private/tmp"));
    if !launch_spot {
        return MoveDecision::Stay;
    }
    MoveDecision::Offer {
        install_dir: if applications_writable {
            PathBuf::from("/Applications")
        } else {
            user_apps
        },
    }
}

#[cfg(not(target_os = "macos"))]
#[allow(dead_code)]
pub fn offer_self_install() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home() -> PathBuf {
        PathBuf::from("/Users/roan")
    }

    #[test]
    fn bundle_is_found_from_the_executable() {
        assert_eq!(
            bundle_of(Path::new("/Volumes/Roan/Roan.app/Contents/MacOS/Roan")),
            Some(PathBuf::from("/Volumes/Roan/Roan.app"))
        );
        assert_eq!(bundle_of(Path::new("/usr/local/bin/roan")), None);
    }

    #[test]
    fn dmg_downloads_and_translocation_offer_applications() {
        for bundle in [
            "/Volumes/Roan/Roan.app",
            "/Users/roan/Downloads/Roan.app",
            "/Users/roan/Desktop/Roan.app",
            "/private/var/folders/ab/AppTranslocation/XYZ/d/Roan.app",
        ] {
            assert_eq!(
                decide(Path::new(bundle), &home(), true, false),
                MoveDecision::Offer {
                    install_dir: PathBuf::from("/Applications")
                },
                "{bundle}"
            );
        }
    }

    #[test]
    fn unwritable_applications_falls_back_to_the_users_folder() {
        assert_eq!(
            decide(
                Path::new("/Users/roan/Downloads/Roan.app"),
                &home(),
                false,
                false
            ),
            MoveDecision::Offer {
                install_dir: PathBuf::from("/Users/roan/Applications")
            }
        );
    }

    #[test]
    fn installed_dev_and_elsewhere_never_move() {
        for bundle in [
            "/Applications/Roan.app",
            "/Users/roan/Applications/Roan.app",
            "/Users/roan/code/Roan/src-tauri/target/release/bundle/macos/Roan.app",
            "/opt/Roan.app",
        ] {
            assert_eq!(
                decide(Path::new(bundle), &home(), true, false),
                MoveDecision::Stay,
                "{bundle}"
            );
        }
        assert_eq!(
            decide(Path::new("/Volumes/Roan/Roan.app"), &home(), true, true),
            MoveDecision::Stay,
            "dev builds never move"
        );
    }
}
