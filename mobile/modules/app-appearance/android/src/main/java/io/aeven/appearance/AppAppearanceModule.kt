package io.aeven.appearance

import android.app.UiModeManager
import android.content.Context
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Stores the app's own light or dark choice with Android, which paints the next cold start's splash screen from it before
 * any app code runs. Android 11 and older have no such setting; their splash follows the system.
 */
class AppAppearanceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AppAppearance")

    AsyncFunction("setPreference") { preference: String ->
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val context = appContext.reactContext
        val manager = context?.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
        manager?.setApplicationNightMode(
          when (preference) {
            "dark" -> UiModeManager.MODE_NIGHT_YES
            "light" -> UiModeManager.MODE_NIGHT_NO
            else -> UiModeManager.MODE_NIGHT_AUTO
          }
        )
      }
    }
  }
}
