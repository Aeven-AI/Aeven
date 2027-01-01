package io.aeven.cookies

import android.webkit.CookieManager
import androidx.webkit.CookieManagerCompat
import androidx.webkit.WebViewFeature
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.concurrent.thread

/**
 * Clears the cookies of the pages visited in the app's browser. The app's own requests keep their sign-in in the same
 * store, and Android can list no cookies and remove only all of them: the cookies of the addresses to keep are read with
 * every attribute first and written back after the removal.
 */
class AevenCookiesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AevenCookies")

    // Reading a cookie's attributes needs a system web view that offers it; without them a kept cookie would lose
    // its expiry and its flags.
    Function("canClear") { WebViewFeature.isFeatureSupported(WebViewFeature.GET_COOKIE_INFO) }

    AsyncFunction("clearExcept") { urls: List<String>, promise: Promise ->
      val manager = CookieManager.getInstance()
      val kept = urls.associateWith { CookieManagerCompat.getCookieInfo(manager, it) }
      manager.removeAllCookies {
        for ((url, cookies) in kept) for (cookie in cookies) manager.setCookie(url, cookie)
        // Writes to the disk, which the main thread does not wait for.
        thread(name = "cookies") { manager.flush(); promise.resolve(null) }
      }
    }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
  }
}
