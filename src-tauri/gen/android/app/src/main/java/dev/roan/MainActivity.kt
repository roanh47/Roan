package dev.roan

import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.os.FileObserver
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // Every device is a node: the foreground service owns the daemon, so it
    // keeps breathing after the app closes.
    val intent = android.content.Intent(this, RoanService::class.java)
    if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
      startForegroundService(intent)
    } else {
      startService(intent)
    }
    // getIntent() is the launch intent: the service intent above shadows
    // the ambient `intent`, and a share would park nothing.
    takeSharedText(getIntent())
    takeDeepLink(getIntent())
    // Android 15+ forces edge-to-edge for this target SDK, so `fitsSystemWindows`
    // no longer keeps the app out from under the bars. The webview is inset
    // natively instead: the system-bar insets become its padding, and the page
    // is laid out between the notification bar and the navigation bar on every
    // version — no padding computed in HTML.
    WindowCompat.setDecorFitsSystemWindows(window, false)
    super.onCreate(savedInstanceState)
    applyShellTheme()
    watchTheme()
    pushControlToken()
  }

  /**
   * The strip behind the system bars is painted by this window, not by the
   * page (the webview is inset out of it), so it has to carry the app's own
   * background — in both themes, with icons that stay legible on it.
   *
   * The theme travels in the synced config (`--theme` in the app is the same
   * setting); `system` follows the device like the page's `prefers-color-scheme`
   * does. A file observer keeps the window in step while a Settings screen
   * changes it, without a second bridge from JavaScript.
   */
  private fun applyShellTheme() {
    val theme = readThemeSetting()
    val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
      Configuration.UI_MODE_NIGHT_YES
    val light = theme == "light" || (theme == "system" && !night)
    val background = if (light) Color.parseColor("#f5f6f8") else Color.parseColor("#0e1013")
    window.decorView.setBackgroundColor(background)
    window.decorView.findViewById<android.view.View>(android.R.id.content)?.setBackgroundColor(background)
    @Suppress("DEPRECATION")
    run {
      window.statusBarColor = background
      window.navigationBarColor = background
    }
    WindowInsetsControllerCompat(window, window.decorView).apply {
      isAppearanceLightStatusBars = light
      isAppearanceLightNavigationBars = light
    }
    // The page's "system" theme resolves to the same answer as the bars: the
    // shell is the one that knows the device mode, and the WebView's own
    // prefers-color-scheme does not always agree with it.
    val value = if (light) "light" else "dark"
    webViewRef?.evaluateJavascript(
      "document.documentElement.dataset.shellTheme='" + value + "';" +
        "window.dispatchEvent(new CustomEvent('roan-shell-theme',{detail:{theme:'" + value + "'}}));",
      null,
    )
  }

  /** The synced theme setting, read without a JSON dependency. */
  private fun readThemeSetting(): String {
    val config = File(filesDir, ".Roan/config.json")
    if (!config.exists()) return "system"
    return try {
      val match = Regex("\"theme\"\\s*:\\s*\"(dark|light|system)\"").find(config.readText().take(4096))
      match?.groupValues?.get(1) ?: "system"
    } catch (error: Throwable) {
      "system"
    }
  }

  /** The page, so the resolved theme can be handed to it with the bars. */
  private var webViewRef: WebView? = null

  private var themeWatcher: FileObserver? = null

  private fun watchTheme() {
    if (themeWatcher != null) return
    val dir = File(filesDir, ".Roan")
    if (!dir.isDirectory) return
    @Suppress("DEPRECATION")
    themeWatcher = object : FileObserver(dir.absolutePath, CLOSE_WRITE or MOVED_TO) {
      override fun onEvent(event: Int, path: String?) {
        if (path == "config.json") runOnUiThread { applyShellTheme() }
      }
    }.also { it.startWatching() }
  }

  /**
   * Keeps the page out from under the system bars, and the composer above the
   * keyboard.
   *
   * The top inset (notification bar / cutout) and the bottom inset (navigation
   * bar) pad the webview itself, so the app is laid out between them. When the
   * keyboard is up, the navigation bar is behind it: the bottom padding goes to
   * zero and the page gets the keyboard height as `--keyboard-inset`, which its
   * footer adds to its own padding. `visualViewport` in the page covers the
   * desktop and any shell that resizes the webview instead.
   */
  override fun onWebViewCreate(webView: WebView) {
    webViewRef = webView
    applyShellTheme()
    // The page is not loaded yet when this view is created; the theme is handed
    // over again once the bundle exists, and once more for slow first paints.
    webView.postDelayed({ applyShellTheme(); pushControlToken() }, 800)
    webView.postDelayed({ applyShellTheme() }, 2_500)
    webView.postDelayed({ applyShellTheme() }, 6_000)
    // The insets go on the view that *holds* the webview, not on the webview
    // itself: a view padded on the inside still measures at its full height,
    // while padding the container shrinks the child, so the page's 100dvh is
    // exactly the area between the bars.
    val holder = window.decorView.findViewById<android.view.View>(android.R.id.content) ?: webView
    val density = resources.displayMetrics.density
    ViewCompat.setOnApplyWindowInsetsListener(holder) { view, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      // A keyboard covers the navigation bar; the page is padded for the
      // keyboard instead, so the two never add up.
      view.setPadding(0, bars.top, 0, if (ime > 0) 0 else bars.bottom)
      val keyboard = ((ime - bars.bottom).coerceAtLeast(0) / density).toInt()
      val js = "document.documentElement.dataset.nativeKeyboard='1';" +
        "document.documentElement.style.setProperty('--keyboard-inset','" + keyboard + "px');" +
        "window.dispatchEvent(new CustomEvent('roan-keyboard',{detail:{height:" + keyboard + "}}));"
      webView.evaluateJavascript(js, null)
      // Insets arrive after layout, which is the first moment the page exists
      // to hear which theme the bars are in; the page may also have reloaded.
      applyShellTheme()
      insets
    }
    ViewCompat.requestApplyInsets(holder)
  }

  override fun onResume() {
    super.onResume()
    applyShellTheme()
    pushControlToken()
  }

  /**
   * This device's control credential, handed to our own webview: the
   * daemon refuses the control socket without it. The daemon creates the
   * file on first start, so this is retried while the app settles, like
   * the theme. Only a well-formed token is ever embedded in the script.
   */
  private fun pushControlToken() {
    val file = File(filesDir, ".Roan/secrets/control-token")
    val token = try {
      if (file.exists()) file.readText().trim() else ""
    } catch (error: Throwable) {
      ""
    }
    if (!Regex("^[0-9a-f]{64}$").matches(token)) {
      webViewRef?.postDelayed({ pushControlToken() }, 1_500)
      return
    }
    webViewRef?.evaluateJavascript(
      "window.__ROAN__={...(window.__ROAN__||{}),controlToken:'" + token + "'};" +
        "window.dispatchEvent(new CustomEvent('roan-control-token',{detail:{token:'" + token + "'}}));",
      null,
    )
  }

  override fun onDestroy() {
    themeWatcher?.stopWatching()
    themeWatcher = null
    super.onDestroy()
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    takeSharedText(intent)
    takeDeepLink(intent)
  }

  /**
   * A roan:// link the OS handed us: parked in a one-slot inbox next to
   * the home, like shared text, and the daemon hands it to the UI exactly
   * once. The UI validates the shape; a bad link is refused there with a
   * reason, never acted on here.
   */
  private fun takeDeepLink(intent: android.content.Intent?) {
    val data = intent?.data ?: return
    if (data.scheme != "roan") return
    try {
      java.io.File(filesDir, "deep-link-inbox.txt").writeText(data.toString().take(20_000))
      android.util.Log.i("RoanDeepLink", "parked a roan:// link")
    } catch (error: Throwable) {
      android.util.Log.i("RoanDeepLink", "park failed: ${error.message}")
    }
  }

  /**
   * The Android share sheet pointing at Roan: the shared text lands in a
   * one-slot inbox that the daemon hands to the app on the next breath —
   * no bridge into the webview needed, and nothing is lost when the app
   * was cold.
   */
  private fun takeSharedText(intent: android.content.Intent?) {
    val text = intent?.getStringExtra(android.content.Intent.EXTRA_TEXT) ?: run {
      android.util.Log.i("RoanShare", "no EXTRA_TEXT on this intent")
      return
    }
    if (text.isBlank()) return
    try {
      java.io.File(filesDir, "shared-inbox.txt").writeText(text.take(20_000))
      android.util.Log.i("RoanShare", "parked ${text.length} chars")
    } catch (error: Throwable) {
      // A full disk refuses politely; the share just does not arrive.
      android.util.Log.i("RoanShare", "park failed: ${error.message}")
    }
  }
}
