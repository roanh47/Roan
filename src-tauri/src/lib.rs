//! Roan desktop/mobile shell.
//!
//! The UI is a static bundle taken from `build.frontendDist` (`web/dist`) and
//! compiled into the binary by `tauri::generate_context!()`. Nothing is fetched
//! from a dev server, so the app opens standalone on first launch.
//!
//! Desktop only: the app *is* a node, so it starts its own daemon as a sidecar
//! the moment the window opens, and stops it when the app exits. Without this
//! the bundle ships a daemon nobody runs and the window opens onto "connecting".

mod macos_install;
#[cfg(target_os = "macos")]
mod macos_move;
mod platform;

use tauri::{Emitter, Manager};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// Where the running sidecar lives, so exit can stop it.
struct DaemonChild(std::sync::Mutex<Option<CommandChild>>);

#[cfg(desktop)]
fn stop_daemon(app: &tauri::AppHandle) {
    if let Some(state) = app.try_state::<DaemonChild>() {
        if let Some(mut child) = state.0.lock().ok().and_then(|mut guard| guard.take()) {
            let _ = child.kill();
        }
    }
}

#[cfg(desktop)]
fn spawn_daemon(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // The daemon registers the login entry when the owner asks for it; it
    // targets this app, because opening the app is what starts the daemon.
    let mut command = app.shell().sidecar("roan-daemon")?;
    if let Ok(exe) = std::env::current_exe() {
        command = command.env("ROAN_APP_EXE", exe.to_string_lossy().into_owned());
    }
    let (mut rx, child) = command.spawn()?;
    app.manage(DaemonChild(std::sync::Mutex::new(Some(child))));
    // The daemon's own output, forwarded: an installed app has no console, but
    // debug builds and CI both read stderr.
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => eprintln!("[daemon] {}", String::from_utf8_lossy(&line)),
                CommandEvent::Stderr(line) => eprintln!("[daemon] {}", String::from_utf8_lossy(&line)),
                _ => {}
            }
        }
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // macOS first launch from the DMG/Downloads: offer to move into
    // Applications and relaunch from there, before any lock or daemon.
    #[cfg(target_os = "macos")]
    if macos_move::offer_self_install() {
        return;
    }
    // Single instance on desktop: a second copy (deep link click or
    // relaunch) forwards its link through the running daemon to the
    // open window and exits; see platform::second_copy_should_exit.
    #[cfg(desktop)]
    {
        let argv: Vec<String> = std::env::args().collect();
        let link = platform::deep_link_in(argv.iter().map(|arg| arg.as_str()));
        if platform::second_copy_should_exit(link.as_deref()) {
            return;
        }
    }
    let mut builder = tauri::Builder::default()
        // The updater reads `plugins.updater.endpoints` from the config and
        // checks the signature against the public key before it installs.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_shell::init())
        .manage(platform::DeepLinkState::default())
        .invoke_handler(tauri::generate_handler![
            platform::notify,
            platform::take_deep_link
        ])
        .setup(|app| {
            // A roan:// link that cold-started the app (Windows and Linux
            // hand it over in argv) waits here until the UI asks for it.
            // A link clicked while the app runs never reaches here: the
            // second copy forwards it through the daemon (single-instance
            // gate above); macOS delivers to the running app through
            // RunEvent::Opened.
            let argv: Vec<String> = std::env::args().collect();
            if let Some(link) = platform::deep_link_in(argv.iter().map(|arg| arg.as_str())) {
                if let Some(state) = app.try_state::<platform::DeepLinkState>() {
                    if let Ok(mut guard) = state.0.lock() {
                        *guard = Some(link);
                    }
                }
            }
            #[cfg(desktop)]
            {
                // Ensure the credential before the daemon starts, so shell
                // and daemon hold the same value from the same file.
                let control_token = platform::ensure_control_token();
                spawn_daemon(app)?;
                // Hand it to our own webview. The page may still be
                // loading, so say it again shortly; the UI reconnects
                // with it whenever it lands.
                if let Some(token) = control_token {
                    let script = format!(
                        "window.__ROAN__={{...(window.__ROAN__||{{}}),controlToken:'{token}'}};                         window.dispatchEvent(new CustomEvent('roan-control-token',{{detail:{{token:'{token}'}}}}));"
                    );
                    if let Some(window) = app.get_webview_window("main") {
                        let _ = window.eval(&script);
                        let delayed = window.clone();
                        std::thread::spawn(move || {
                            for wait in [800, 2_500] {
                                std::thread::sleep(std::time::Duration::from_millis(wait));
                                let _ = delayed.eval(&script);
                            }
                        });
                    }
                }
            }
            Ok(())
        });

    #[cfg(desktop)]
    {
        builder = builder.on_window_event(|window, event| {
            // No orphan on 7411: when the window goes, the agent goes with it.
            if matches!(event, tauri::WindowEvent::Destroyed) {
                stop_daemon(window.app_handle());
            }
        });
    }

    builder
        .build(tauri::generate_context!())
        .expect("error while building Roan")
        .run(|app_handle, event| {
            // macOS hands roan:// links to the running app here.
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = &event {
                let texts: Vec<String> = urls.iter().map(|url| url.to_string()).collect();
                if let Some(link) = platform::deep_link_in(texts.iter().map(|url| url.as_str())) {
                    let _ = app_handle.emit("roan-deep-link", link);
                }
            }
            if matches!(event, tauri::RunEvent::Exit) {
                #[cfg(desktop)]
                {
                    platform::release_app_lock();
                    stop_daemon(app_handle);
                }
            }
        });
}
