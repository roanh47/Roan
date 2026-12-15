//! Platform bits the shell does itself, with std only.
//!
//! No notification plugin: the desktop shells already ship a way to say
//! something (`notify-send`, `osascript`, a Windows toast through
//! PowerShell), and a crate for three shell-outs is a dependency the owner
//! did not ask for. Delivery is best-effort — a missing tool is an error
//! the web side logs and forgets, never a crash.

/// Escape a string for an AppleScript double-quoted literal.
#[cfg(target_os = "macos")]
fn applescript_escape(text: &str) -> String {
    text.replace('\\', "\\\\").replace('"', "\\\"")
}

/// Escape a string for a PowerShell single-quoted literal.
#[cfg(target_os = "windows")]
fn powershell_escape(text: &str) -> String {
    text.replace('\'', "''")
}

/// Escape text for the toast XML PowerShell builds.
#[cfg(target_os = "windows")]
fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The command that shows one notification on this OS, as (program, args).
/// Split from running it so the shapes are testable without a desktop.
fn notify_command(title: &str, body: &str) -> Option<(String, Vec<String>)> {
    #[cfg(target_os = "linux")]
    {
        Some((
            "notify-send".to_string(),
            vec![
                "--app-name=Roan".to_string(),
                title.to_string(),
                body.to_string(),
            ],
        ))
    }
    #[cfg(target_os = "macos")]
    {
        Some((
            "osascript".to_string(),
            vec![
                "-e".to_string(),
                format!(
                    "display notification \"{}\" with title \"{}\"",
                    applescript_escape(body),
                    applescript_escape(title)
                ),
            ],
        ))
    }
    #[cfg(target_os = "windows")]
    {
        // A toast needs an app id; the shell's own identifier is registered
        // by the installer. Without registration Windows shows nothing,
        // which is a delivery failure, not an error worth surfacing.
        let script = format!(
            "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; \
             $xml = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]::new(); \
             $xml.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>'); \
             $toast = [Windows.UI.Notifications.ToastNotification]::new($xml); \
             [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('dev.roan').Show($toast)",
            xml_escape(&powershell_escape(title)),
            xml_escape(&powershell_escape(body))
        );
        Some((
            "powershell".to_string(),
            vec![
                "-NoProfile".to_string(),
                "-NonInteractive".to_string(),
                "-Command".to_string(),
                script,
            ],
        ))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = (title, body);
        None
    }
}

/// Show one desktop notification. Called from the web UI when the daemon's
/// notify frame arrives and the window is not focused.
#[tauri::command]
pub fn notify(title: String, body: String) -> Result<(), String> {
    let (program, args) = notify_command(&title, &body)
        .ok_or_else(|| "notifications are not supported on this platform".to_string())?;
    let status = std::process::Command::new(&program)
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|error| format!("could not run {program}: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{program} exited with {status}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notify_command_names_the_platform_tool() {
        let command = notify_command("Roan finished", "The turn is done.");
        #[cfg(target_os = "linux")]
        assert_eq!(command.map(|(program, _)| program).as_deref(), Some("notify-send"));
        #[cfg(target_os = "macos")]
        assert_eq!(command.map(|(program, _)| program).as_deref(), Some("osascript"));
        #[cfg(target_os = "windows")]
        assert_eq!(command.map(|(program, _)| program).as_deref(), Some("powershell"));
        #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
        assert!(command.is_none());
    }

    #[test]
    fn deep_link_is_found_in_argv_and_nowhere_else() {
        let argv = ["Roan", "--flag", "roan://session/abc"];
        assert_eq!(deep_link_in(argv).as_deref(), Some("roan://session/abc"));
        assert_eq!(deep_link_in(["Roan", "https://example.com"]), None);
        assert_eq!(deep_link_in([] as [&str; 0]), None);
    }
}

/// The first `roan://` link in a list of strings (argv, opened urls), if
/// any. The shell does not validate the shape — the web side parses and
/// refuses with a reason the owner can read — it only recognises the
/// scheme so a stray argument is never treated as a link.
pub fn deep_link_in<'a>(items: impl IntoIterator<Item = &'a str>) -> Option<String> {
    items
        .into_iter()
        .find(|item| item.starts_with("roan://"))
        .map(|item| item.to_string())
}

/// Where a link that cold-started the app waits for the web side to ask.
/// A link that arrives while the app runs is emitted as an event instead;
/// both end at the same router in the UI.
#[derive(Default)]
pub struct DeepLinkState(pub std::sync::Mutex<Option<String>>);

/// Hand over the parked cold-start link, exactly once.
#[tauri::command]
pub fn take_deep_link(state: tauri::State<'_, DeepLinkState>) -> Option<String> {
    state.0.lock().ok().and_then(|mut guard| guard.take())
}

/// This device's control credential: `~/.Roan/secrets/control-token`, the
/// same file the daemon reads. The shell ensures it exists before spawning
/// the daemon so it can hand the value to its own webview; the daemon
/// adopts the file that is already there. Per-device identity material:
/// never synced, never logged.
#[cfg(desktop)]
pub fn ensure_control_token() -> Option<String> {
    let home = std::env::var_os("ROAN_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::home_dir().map(|dir| dir.join(".Roan")))?;
    let file = home.join("secrets").join("control-token");
    if let Ok(existing) = std::fs::read_to_string(&file) {
        let token = existing.trim();
        if is_control_token(token) {
            return Some(token.to_string());
        }
    }
    let token = random_hex(32)?;
    std::fs::create_dir_all(file.parent()?).ok()?;
    std::fs::write(&file, format!("{token}\n")).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
    }
    Some(token)
}

#[cfg(desktop)]
fn is_control_token(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

/// Hex from the OS random source, std only: /dev/urandom on Unix,
/// RtlGenRandom (advapi32) on Windows. No weak fallback: if the OS will
/// not give randomness, the daemon generates the token and the webview
/// waits for a reload rather than holding a guessable one.
#[cfg(desktop)]
fn random_hex(bytes: usize) -> Option<String> {
    let mut buffer = vec![0u8; bytes];
    #[cfg(unix)]
    {
        use std::io::Read;
        std::fs::File::open("/dev/urandom")
            .ok()?
            .read_exact(&mut buffer)
            .ok()?;
    }
    #[cfg(windows)]
    {
        #[link(name = "advapi32")]
        extern "system" {
            fn SystemFunction036(buffer: *mut u8, length: u32) -> u8;
        }
        let ok = unsafe { SystemFunction036(buffer.as_mut_ptr(), buffer.len() as u32) };
        if ok == 0 {
            return None;
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        return None;
    }
    Some(buffer.iter().map(|byte| format!("{byte:02x}")).collect())
}
