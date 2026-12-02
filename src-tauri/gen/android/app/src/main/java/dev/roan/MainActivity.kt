package dev.roan

import android.os.Bundle
import android.graphics.Color
import android.view.View
import android.webkit.WebView
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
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
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
    )
    super.onCreate(savedInstanceState)
  }

  /**
   * The soft keyboard must not sit on top of the composer.
   *
   * The window is edge-to-edge, so the webview keeps its full height when the
   * keyboard opens; the inset is handed to the page as a CSS variable and the
   * footer adds it to its padding. `visualViewport` in the page covers the
   * desktop and any Android version that resizes the webview instead; the flag
   * set here tells the page not to count the keyboard twice.
   */
  override fun onWebViewCreate(webView: WebView) {
    ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
      val density = resources.displayMetrics.density
      val keyboardPx = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
      val cssPx = (keyboardPx / density).toInt()
      val js = "document.documentElement.dataset.nativeKeyboard='1';" +
        "document.documentElement.style.setProperty('--keyboard-inset','" + cssPx + "px');" +
        "window.dispatchEvent(new CustomEvent('roan-keyboard',{detail:{height:" + cssPx + "}}));"
      webView.evaluateJavascript(js, null)
      insets
    }
    ViewCompat.requestApplyInsets(webView)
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
