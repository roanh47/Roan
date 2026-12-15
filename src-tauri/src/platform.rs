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

/// Single-instance gate, std only (no single-instance crate).
///
/// The first desktop copy creates `~/.Roan/state/app.lock` and holds
/// it until exit. A second copy — a `roan://` link clicked while the
/// app runs, or a plain relaunch — forwards its link to the running
/// daemon (`POST /instance/link`, loopback + the control credential),
/// which broadcasts it to the open window; if a window heard it, the
/// second copy exits instead of opening a duplicate. If nobody heard
/// it (daemon down, no window, stale lock from a crash), the second
/// copy takes the lock over and opens normally. The link is never
/// printed: join links carry a secret.
#[cfg(desktop)]
fn roan_home() -> Option<std::path::PathBuf> {
    std::env::var_os("ROAN_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::home_dir().map(|dir| dir.join(".Roan")))
}

#[cfg(desktop)]
fn app_lock_path() -> Option<std::path::PathBuf> {
    roan_home().map(|home| home.join("state").join("app.lock"))
}

/// Create the lock with our pid; true when we are the first copy.
#[cfg(desktop)]
fn try_acquire_app_lock() -> bool {
    let Some(path) = app_lock_path() else {
        return true; // no home to lock in: never block the app opening
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
        Ok(mut file) => {
            use std::io::Write;
            let _ = write!(file, "{}", std::process::id());
            true
        }
        Err(_) => false,
    }
}

/// Remove the lock, but only while it still holds our pid.
#[cfg(desktop)]
pub fn release_app_lock() {
    let Some(path) = app_lock_path() else { return };
    if let Ok(contents) = std::fs::read_to_string(&path) {
        if contents.trim() == std::process::id().to_string() {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// POST the link to the running daemon; true when a window heard it.
#[cfg(desktop)]
fn forward_to_running(link: Option<&str>) -> bool {
    use std::io::{Read, Write};
    let Some(home) = roan_home() else { return false };
    let Ok(token) = std::fs::read_to_string(home.join("secrets").join("control-token")) else {
        return false;
    };
    let token = token.trim();
    if !is_control_token(token) {
        return false;
    }
    let port: u16 = std::env::var("ROAN_PORT")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(6769);
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) =
        std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_millis(300))
    else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(800)));
    let body = match link {
        Some(link) => format!("{{\"link\":{}}}", json_string(link)),
        None => "{}".to_string(),
    };
    let request = format!(
        "POST /instance/link HTTP/1.1\r\nhost: 127.0.0.1\r\nauthorization: Bearer {token}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut response = String::new();
    if stream.read_to_string(&mut response).is_err() {
        return false;
    }
    // The daemon answers {"ok":true,"clients":N}; a window heard it
    // exactly when N is not zero.
    response.contains("\"ok\":true") && !response.contains("\"clients\":0")
}

/// Minimal JSON string escaping for the one field we send.
#[cfg(desktop)]
fn json_string(text: &str) -> String {
    let mut out = String::from("\"");
    for ch in text.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// True when this copy should exit: a running window took the link.
/// False means open normally (first copy, or stale lock taken over).
#[cfg(desktop)]
pub fn second_copy_should_exit(link: Option<&str>) -> bool {
    if try_acquire_app_lock() {
        return false;
    }
    // The first copy may still be starting (daemon or window not up
    // yet), so forward with a short retry before giving up. A crash
    // leftover costs that retry once, then the lock is taken over;
    // lock age cannot tell a crash from a long-running primary, so
    // it is not consulted.
    for _ in 0..10 {
        if forward_to_running(link) {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
    }
    if let Some(path) = app_lock_path() {
        let _ = std::fs::remove_file(&path);
    }
    let _ = try_acquire_app_lock();
    false
}
