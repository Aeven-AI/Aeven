package io.aeven.motion

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ObjectAnimator
import android.graphics.RenderEffect
import android.graphics.Shader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Property
import android.view.View
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.util.WeakHashMap

class Move : Record {
  @Field val x: Double? = null
  @Field val y: Double? = null
  @Field val placeMs: Double = 0.0
  @Field val placeDelayMs: Double = 0.0
  @Field val placeCurve: List<Double>? = null
  @Field val opacity: Double? = null
  @Field val opacityMs: Double = 0.0
  @Field val opacityDelayMs: Double = 0.0
  @Field val opacityCurve: List<Double>? = null
  @Field val blur: Double? = null
  @Field val blurMs: Double = 0.0
  @Field val blurCurve: List<Double>? = null
}

/** A Gaussian blur of a view's content, by its standard deviation in pixels, drawn by the GPU. */
private object Blur : Property<View, Float>(Float::class.java, "blur") {
  private val current = WeakHashMap<View, Float>()

  override fun get(view: View): Float = current[view] ?: 0f

  override fun set(view: View, sigma: Float) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    current[view] = sigma
    // Skia's relation between a blur's radius and its deviation.
    val radius = (sigma - 0.5f) / 0.57735f
    view.setRenderEffect(if (radius <= 0f) null else RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP))
  }
}

/**
 * Animates translation and alpha as render properties: no frame measures, lays out or draws the views again. A fading
 * view is kept in a GPU texture for as long as it fades, since its children would otherwise be blended anew every frame.
 */
class MotionModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val running = WeakHashMap<View, HashMap<Property<View, Float>, ObjectAnimator>>()

  override fun definition() = ModuleDefinition {
    Name("AevenMotion")

    Constants("canBlur" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S))

    Function("move") { tag: Int, move: Move ->
      main.post {
        val view = appContext.findView<View>(tag) ?: return@post
        val density = view.resources.displayMetrics.density
        move.x?.let { run(view, View.TRANSLATION_X, (it * density).toFloat(), move.placeMs, move.placeDelayMs, move.placeCurve, false) }
        move.y?.let { run(view, View.TRANSLATION_Y, (it * density).toFloat(), move.placeMs, move.placeDelayMs, move.placeCurve, false) }
        move.opacity?.let { run(view, View.ALPHA, it.toFloat(), move.opacityMs, move.opacityDelayMs, move.opacityCurve, true) }
        move.blur?.let { run(view, Blur, (it * density).toFloat(), move.blurMs, 0.0, move.blurCurve, false) }
      }
      Unit
    }
  }

  private fun run(view: View, property: Property<View, Float>, to: Float, ms: Double, delayMs: Double, curve: List<Double>?, layer: Boolean) {
    val own = running.getOrPut(view) { HashMap() }
    own.remove(property)?.cancel()
    if (ms <= 0) {
      property.set(view, to)
      return
    }
    if (property.get(view) == to) return
    ObjectAnimator.ofFloat(view, property, to).apply {
      duration = ms.toLong()
      startDelay = delayMs.toLong()
      interpolator = if (curve == null) LinearInterpolator()
        else PathInterpolator(curve[0].toFloat(), curve[1].toFloat(), curve[2].toFloat(), curve[3].toFloat())
      if (layer) view.setLayerType(View.LAYER_TYPE_HARDWARE, null)
      addListener(object : AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: Animator) {
          if (own[property] === animation) own.remove(property)
          if (layer && own[property] == null) view.setLayerType(View.LAYER_TYPE_NONE, null)
        }
      })
      own[property] = this
      start()
    }
  }
}
