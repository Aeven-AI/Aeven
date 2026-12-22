package io.aeven.motion

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ObjectAnimator
import android.animation.TimeInterpolator
import android.animation.ValueAnimator
import android.graphics.BlendMode
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.RenderEffect
import android.graphics.Shader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Property
import android.view.View
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UIManager
import com.facebook.react.bridge.UIManagerListener
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.common.UIManagerType
import com.facebook.react.views.scroll.ReactScrollView
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.util.WeakHashMap
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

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

class MaskStop : Record {
  @Field val alpha: Double = 1.0
  /** Place along the gradient: a share of its length plus points. */
  @Field val part: Double = 0.0
  @Field val points: Double = 0.0
}

class Mask : Record {
  /** Direction in degrees, 0 to the top and 90 to the right. */
  @Field val angle: Double = 180.0
  @Field val stops: List<MaskStop> = emptyList()
  /** Width of the mask's picture as a share of the view's. */
  @Field val size: Double = 1.0
  /** `mask-position` as a share, at rest and where a sweep takes it. */
  @Field val from: Double = 0.0
  @Field val to: Double = 0.0
  @Field val sweepMs: Double = 0.0
  /** Share of the sweep's time after which it waits at its end. */
  @Field val until: Double = 1.0
  @Field val curve: List<Double>? = null
}

/**
 * What the GPU does to a view's finished picture: a Gaussian blur and a mask. Both are render effects, so a change of
 * either draws no view again.
 */
private class Effects {
  var sigma = 0f
  var mask: Mask? = null
  var position = 0.0
  var sweep: ValueAnimator? = null

  fun apply(view: View) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    // Skia's relation between a blur's radius and its deviation.
    val radius = (sigma - 0.5f) / 0.57735f
    val blur = if (radius <= 0f) null else RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP)
    val shader = mask?.let { shaderOf(it, view) }
    view.setRenderEffect(if (shader == null) blur
      else RenderEffect.createBlendModeEffect(blur ?: RenderEffect.createOffsetEffect(0f, 0f), RenderEffect.createShaderEffect(shader), BlendMode.DST_IN))
  }

  private fun shaderOf(mask: Mask, view: View): Shader? {
    val height = view.height.toFloat()
    val width = view.width * mask.size.toFloat()
    if (width <= 0f || height <= 0f || mask.stops.size < 2) return null
    val left = (view.width - width) * position.toFloat()
    val radians = Math.toRadians(mask.angle)
    val dx = sin(radians).toFloat()
    val dy = -cos(radians).toFloat()
    val length = abs(width * dx) + abs(height * dy)
    val density = view.resources.displayMetrics.density
    var last = 0f
    val places = FloatArray(mask.stops.size) { at ->
      val stop = mask.stops[at]
      last = max(last, (stop.part + stop.points * density / length).toFloat())
      last
    }
    val colors = IntArray(mask.stops.size) { at -> Color.argb((mask.stops[at].alpha * 255).roundToInt(), 0, 0, 0) }
    val x = left + width / 2
    val y = height / 2
    return LinearGradient(x - dx * length / 2, y - dy * length / 2, x + dx * length / 2, y + dy * length / 2, colors, places, Shader.TileMode.CLAMP)
  }

  fun run(view: View) {
    sweep?.cancel()
    sweep = null
    val mask = mask ?: return
    position = mask.from
    if (mask.sweepMs <= 0 || !view.isAttachedToWindow) return
    val curve = curveOf(mask.curve)
    sweep = ValueAnimator.ofFloat(0f, 1f).apply {
      duration = mask.sweepMs.toLong()
      repeatCount = ValueAnimator.INFINITE
      interpolator = LinearInterpolator()
      addUpdateListener {
        val share = curve.getInterpolation(min(1f, it.animatedFraction / mask.until.toFloat()))
        val next = mask.from + (mask.to - mask.from) * share
        if (next != position) {
          position = next
          apply(view)
        }
      }
      start()
    }
  }

  companion object {
    private val all = WeakHashMap<View, Effects>()

    fun of(view: View): Effects = all.getOrPut(view) {
      Effects().also { effects ->
        view.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
          if (effects.mask != null && (right - left != oldRight - oldLeft || bottom - top != oldBottom - oldTop)) effects.apply(view)
        }
        view.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
          override fun onViewAttachedToWindow(view: View) { if (effects.sweep == null) effects.run(view) }
          override fun onViewDetachedFromWindow(view: View) {
            effects.sweep?.cancel()
            effects.sweep = null
          }
        })
      }
    }
  }
}

private fun curveOf(curve: List<Double>?): TimeInterpolator =
  if (curve == null) LinearInterpolator() else PathInterpolator(curve[0].toFloat(), curve[1].toFloat(), curve[2].toFloat(), curve[3].toFloat())

/** A Gaussian blur of a view's content, by its standard deviation in pixels. */
private object Blur : Property<View, Float>(Float::class.java, "blur") {
  override fun get(view: View): Float = Effects.of(view).sigma

  override fun set(view: View, sigma: Float) {
    val effects = Effects.of(view)
    effects.sigma = sigma
    effects.apply(view)
  }
}

/**
 * Scrolls that belong to a layout the UI thread has not mounted yet. React Native runs a scroll before it mounts the
 * rows it was computed for, where the old content ends it; here it follows the mount, before the frame is drawn.
 */
@OptIn(UnstableReactNativeAPI::class)
private class Scrolls : UIManagerListener {
  private class Wanted(val view: ReactScrollView, val y: Int, val by: Int, val content: Int, val since: Long)

  private var waiting: Wanted? = null

  /**
   * @param y the wanted offset, or -1 to move by [by] from wherever the reader is.
   * @param content the content's height the offset was computed for.
   */
  fun scroll(view: ReactScrollView, y: Int, by: Int, content: Int) {
    val before = waiting?.takeIf { it.view === view }
    // Two shifts of one layout add up; a stated place replaces what came before it.
    val sum = if (y < 0 && before != null) (if (before.y < 0) by + before.by else by) else by
    val place = if (y < 0 && before != null && before.y >= 0) before.y + by else y
    waiting = Wanted(view, place, sum, content, SystemClock.uptimeMillis())
    settle()
  }

  private fun settle() {
    val wanted = waiting ?: return
    val laidOut = wanted.view.getChildAt(0)?.height ?: 0
    // A layout replaced by a newer one never mounts.
    if (abs(laidOut - wanted.content) > 1 && SystemClock.uptimeMillis() - wanted.since < 250) return
    waiting = null
    val y = (if (wanted.y < 0) wanted.view.scrollY + wanted.by else wanted.y).coerceIn(0, max(0, laidOut - wanted.view.height))
    wanted.view.scrollToPreservingMomentum(wanted.view.scrollX, y)
  }

  override fun didMountItems(uiManager: UIManager) = settle()
  override fun didDispatchMountItems(uiManager: UIManager) = settle()
  override fun willDispatchViewUpdates(uiManager: UIManager) {}
  override fun willMountItems(uiManager: UIManager) {}
  override fun didScheduleMountItems(uiManager: UIManager) {}
}

/**
 * Animates translation and alpha as render properties: no frame measures, lays out or draws the views again. A fading
 * view is kept in a GPU texture for as long as it fades, since its children would otherwise be blended anew every frame.
 */
class MotionModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val scrolls = Scrolls()
  private var listening = false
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

    Function("mask") { tag: Int, mask: Mask? ->
      main.post {
        val view = appContext.findView<View>(tag) ?: return@post
        val effects = Effects.of(view)
        effects.mask = mask
        effects.run(view)
        effects.apply(view)
      }
      Unit
    }

    Function("scroll") { tag: Int, y: Double?, by: Double, content: Double ->
      main.post {
        val view = appContext.findView<View>(tag) as? ReactScrollView ?: return@post
        listen()
        val density = view.resources.displayMetrics.density
        scrolls.scroll(view, if (y == null) -1 else (y * density).roundToInt(), (by * density).roundToInt(), (content * density).roundToInt())
      }
      Unit
    }
  }

  @OptIn(UnstableReactNativeAPI::class)
  private fun listen() {
    if (listening) return
    val context = appContext.reactContext as? ReactContext ?: return
    UIManagerHelper.getUIManager(context, UIManagerType.FABRIC)?.addUIManagerEventListener(scrolls)
    listening = true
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
      interpolator = curveOf(curve)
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
