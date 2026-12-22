package io.aeven.motion

import android.content.Context
import android.graphics.Color
import android.graphics.Outline
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import eightbitlab.com.blurview.BlurTarget
import eightbitlab.com.blurview.BlurView
import eightbitlab.com.blurview.BlurViewFacade
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * `backdrop-filter: blur()`: the picture of a target view behind this one, blurred on the GPU and otherwise as it is.
 * The library's defaults add a noise texture, which CSS does not.
 */
class Backdrop(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val blur = BlurView(context)
  private var target = 0
  private var bound: BlurTarget? = null
  private var facade: BlurViewFacade? = null
  private var sigma = 0f
  private var radius = 0f
  private var ground = Color.TRANSPARENT

  init {
    addView(blur, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
    outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, radius)
    }
  }

  fun setTarget(tag: Int) {
    target = tag
    bind()
  }

  /** @param points the standard deviation CSS states. */
  fun setSigma(points: Float) {
    sigma = points * resources.displayMetrics.density
    if (bound != null) apply()
  }

  fun setRadius(points: Float) {
    radius = points * resources.displayMetrics.density
    clipToOutline = radius > 0
    invalidateOutline()
  }

  /** @param color what the page shows where the target has nothing. */
  fun setGround(color: Int) {
    ground = color
    if (bound != null) {
      facade?.setFrameClearDrawable(ColorDrawable(color))
      blur.invalidate()
    }
  }

  private fun bind() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !isAttachedToWindow) return
    val next = targetIn(appContext.findView<View>(target)) ?: return
    if (next === bound) return
    bound = next
    facade = blur.setupWith(next, 1f, false).setFrameClearDrawable(ColorDrawable(ground)).setOverlayColor(Color.TRANSPARENT)
    apply()
  }

  private fun apply() {
    // Skia's relation between a blur's radius and its deviation; the library multiplies by its scale factor, 1 here.
    val size = (sigma - 0.5f) / 0.57735f
    blur.setBlurEnabled(size > 0)
    if (size > 0) blur.setBlurRadius(size)
    blur.invalidate()
  }

  private fun targetIn(view: View?): BlurTarget? {
    if (view is BlurTarget) return view
    val group = view as? ViewGroup ?: return null
    return if (group.childCount > 0) group.getChildAt(0) as? BlurTarget else null
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    bind()
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    bound = null
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    blur.layout(0, 0, right - left, bottom - top)
    if (bound == null) bind()
  }
}
