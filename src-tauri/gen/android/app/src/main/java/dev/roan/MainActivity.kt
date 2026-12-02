package dev.roan

import android.os.Bundle
import android.webkit.WebView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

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
    // Android 15+ forces edge-to-edge for this target SDK, so `fitsSystemWindows`
    // no longer keeps the app out from under the bars. The webview is inset
    // natively instead: the system-bar insets become its padding, and the page
    // is laid out between the notification bar and the navigation bar on every
    // version — no padding computed in HTML.
    WindowCompat.setDecorFitsSystemWindows(window, false)
    super.onCreate(savedInstanceState)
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
      insets
    }
    ViewCompat.requestApplyInsets(holder)
  }

  override fun onNewIntent(intent: android.content.Intent) {
    super.onNewIntent(intent)
    takeSharedText(intent)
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
