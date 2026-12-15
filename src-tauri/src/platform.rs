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
}
