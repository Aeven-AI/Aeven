package io.aeven.motion

import android.animation.TimeInterpolator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BlendMode
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RenderEffect
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import android.view.KeyboardShortcutGroup
import android.view.Menu
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsAnimation
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import android.view.inputmethod.InputMethodManager
import androidx.annotation.RequiresApi
import android.webkit.WebView
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.OverScroller
import android.widget.ScrollView
import com.facebook.drawee.drawable.ArrayDrawable
import com.facebook.drawee.drawable.DrawableParent
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UIManager
import com.facebook.react.bridge.UIManagerListener
import com.facebook.react.fabric.FabricUIManager
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.uimanager.PointerEvents
import com.facebook.react.uimanager.ReactOverflowView
import com.facebook.react.uimanager.ReactPointerEventsView
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.common.UIManagerType
import com.facebook.react.views.scroll.ReactScrollView
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.lang.ref.WeakReference
import java.util.Collections
import java.util.Locale
import java.util.WeakHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

private fun JSONObject.child(name: String): JSONObject? = optJSONObject(name)
private fun JSONObject.numbers(name: String): List<Double>? = optJSONArray(name)?.let { list -> List(list.length()) { list.getDouble(it) } }
private fun <T> JSONObject.list(name: String, read: (JSONObject) -> T): List<T>? = optJSONArray(name)?.let { list -> List(list.length()) { read(list.getJSONObject(it)) } }

/** A CSS timing function: a cubic Bézier curve, evenly spaced points of `linear()`, or equal steps. */
internal class Curve(json: JSONObject) {
  val bezier = json.numbers("bezier")
  val points = json.numbers("points")
  val steps = json.optInt("steps")
}

internal class Timing(json: JSONObject) {
  val ms = json.getDouble("ms")
  val delayMs = json.getDouble("delayMs")
  val curve = json.child("curve")?.let(::Curve)
}

/** Where a transform puts a box: shares of its own size plus points, factors and degrees. */
internal class Place(json: JSONObject) {
  val xPart = json.getDouble("xPart")
  val x = json.getDouble("x")
  val yPart = json.getDouble("yPart")
  val y = json.getDouble("y")
  val scaleX = json.getDouble("scaleX")
  val scaleY = json.getDouble("scaleY")
  val rotate = json.getDouble("rotate")
}

/** One keyframe. A frame without a place or an opacity leaves that one to the frames around it. */
internal class Frame(json: JSONObject) {
  val at = json.getDouble("at")
  val place = json.child("place")?.let(::Place)
  val opacity = if (json.has("opacity")) json.getDouble("opacity") else null
}

/** One CSS animation of transform and opacity. */
internal class Play(json: JSONObject) {
  val frames = json.list("frames", ::Frame).orEmpty()
  val timing = Timing(json.getJSONObject("timing"))
  /** Number of runs; negative for an endless animation. */
  val count = json.getDouble("count")
  val alternate = json.getBoolean("alternate")
  val reverse = json.getBoolean("reverse")
  /** Whether the first frame shows during the delay and the last one after the end. */
  val before = json.getBoolean("before")
  val after = json.getBoolean("after")
}

internal class Move(json: JSONObject) {
  val place = Place(json.getJSONObject("place"))
  val opacity = json.getDouble("opacity")
  /** Standard deviation of a Gaussian blur over the view's content, in points. */
  val blur = json.getDouble("blur")
  /** Fixed point of scale and rotation: share and points across, share and points down. */
  val origin = json.numbers("origin")
  /** How each value gets to its new place; absent to set it at once. */
  val placing = json.child("placing")?.let(::Timing)
  val fading = json.child("fading")?.let(::Timing)
  val softening = json.child("softening")?.let(::Timing)
  /** How each gets back to where it was. */
  private val back = json.child("back")
  val placingBack = back?.child("placing")?.let(::Timing)
  val fadingBack = back?.child("fading")?.let(::Timing)
  val softeningBack = back?.child("softening")?.let(::Timing)
  /** Whether [plays] replace the animations under way, which otherwise go on. */
  val replay = json.optBoolean("replay")
  val plays = json.list("plays", ::Play)
  /** Whether a fade may flatten the box into one picture, which cuts off what it draws outside itself. */
  val flat = json.optBoolean("flat", true)
  /** Whether its changes are its own, and stay when a sidebar that moved at the same time is taken back. */
  val alone = json.optBoolean("alone")
}

internal class MaskStop(json: JSONObject) {
  val alpha = json.getDouble("alpha")
  /** Place along the gradient: a share of its length plus points. */
  val part = json.getDouble("part")
  val points = json.getDouble("points")
}

internal class Mask(json: JSONObject) {
  /** Direction in degrees, 0 to the top and 90 to the right. */
  val angle = json.getDouble("angle")
  val stops = json.list("stops", ::MaskStop).orEmpty()
  /** Width of the mask's picture as a share of the view's. */
  val size = json.optDouble("size", 1.0)
  /** `mask-position` as a share, at rest and where a sweep takes it. */
  val from = json.optDouble("from", 0.0)
  val to = json.optDouble("to", 0.0)
  val sweepMs = json.optDouble("sweepMs", 0.0)
  /** Share of the sweep's time after which it waits at its end. */
  val until = json.optDouble("until", 1.0)
  val curve = json.child("curve")?.let(::Curve)
}

/**
 * What the GPU does to a view's finished picture: a Gaussian blur and a mask. Both are render effects, so a change of
 * either draws no view again.
 *
 * React Native clears a view's render effect and layer type with every change of its props. The view therefore keeps a
 * hardware layer while it has an effect: a layer that is gone shows that the effect is too, and [keep] restores both
 * before the frame is drawn.
 */
private class Effects {
  private var worn = false
  private var watched: ViewTreeObserver? = null
  var sigma = 0f
  var mask: Mask? = null
  var position = 0.0
  var sweep: Sweep? = null

  fun apply(view: View) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    // Skia's relation between a blur's radius and its deviation.
    val radius = (sigma - 0.5f) / 0.57735f
    val blur = if (radius <= 0f) null else RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP)
    val shader = mask?.let { shaderOf(it, view) }
    val effect = if (shader == null) blur
      else RenderEffect.createBlendModeEffect(blur ?: RenderEffect.createOffsetEffect(0f, 0f), RenderEffect.createShaderEffect(shader), BlendMode.DST_IN)
    view.setRenderEffect(effect)
    if (effect != null) view.setLayerType(View.LAYER_TYPE_HARDWARE, null)
    else if (worn) view.setLayerType(View.LAYER_TYPE_NONE, null)
    worn = effect != null
  }

  private fun keep(view: View) {
    if (worn && view.layerType != View.LAYER_TYPE_HARDWARE) apply(view)
  }

  private fun watch(view: View, listener: ViewTreeObserver.OnPreDrawListener) {
    unwatch(listener)
    watched = view.viewTreeObserver.also { it.addOnPreDrawListener(listener) }
  }

  private fun unwatch(listener: ViewTreeObserver.OnPreDrawListener) {
    watched?.takeIf { it.isAlive }?.removeOnPreDrawListener(listener)
    watched = null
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
    stop()
    val mask = mask ?: return
    position = mask.from
    if (mask.sweepMs <= 0 || !view.isAttachedToWindow) return
    sweep = Sweep(view, this, mask).also(Ticker::add)
  }

  /** The sweep holds its view, so it goes whenever the view leaves the window. */
  fun stop() {
    sweep?.let(Ticker::remove)
    sweep = null
  }

  companion object {
    private val all = WeakHashMap<View, Effects>()

    fun known(view: View): Effects? = all[view]

    fun of(view: View): Effects = all.getOrPut(view) {
      Effects().also { effects ->
        // The map holds its keys weakly, so nothing its values reach may hold the view.
        val held = WeakReference(view)
        val listener = ViewTreeObserver.OnPreDrawListener { held.get()?.let(effects::keep); true }
        if (view.isAttachedToWindow) effects.watch(view, listener)
        view.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
          if (effects.mask != null && (right - left != oldRight - oldLeft || bottom - top != oldBottom - oldTop)) effects.apply(view)
        }
        view.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
          override fun onViewAttachedToWindow(view: View) {
            effects.watch(view, listener)
            if (effects.sweep == null) effects.run(view)
          }
          override fun onViewDetachedFromWindow(view: View) {
            effects.unwatch(listener)
            effects.stop()
          }
        })
      }
    }
  }
}

/** A mask that goes over its view again and again, for as long as the view can be seen. */
private class Sweep(private val view: View, private val effects: Effects, private val mask: Mask) : Moving {
  private val curve = curveOf(mask.curve)
  private var since = -1L

  override fun tick(now: Long): Boolean {
    if (since < 0) since = now
    val run = ((now - since) / mask.sweepMs) % 1
    val next = mask.from + (mask.to - mask.from) * curve.getInterpolation(min(1.0, run / mask.until).toFloat())
    if (next != effects.position) {
      effects.position = next
      effects.apply(view)
    }
    return true
  }

  override fun endless() = true
  override fun seen() = canShow(view)
  override val drawing: ViewTreeObserver get() = view.viewTreeObserver
}

private fun curveOf(curve: Curve?): TimeInterpolator {
  curve?.bezier?.let { return PathInterpolator(it[0].toFloat(), it[1].toFloat(), it[2].toFloat(), it[3].toFloat()) }
  curve?.points?.let { points ->
    val values = FloatArray(points.size) { points[it].toFloat() }
    return TimeInterpolator { share ->
      val at = share * (values.size - 1)
      val index = at.toInt().coerceIn(0, values.size - 2)
      values[index] + (values[index + 1] - values[index]) * (at - index)
    }
  }
  val steps = curve?.steps ?: 0
  if (steps > 0) return TimeInterpolator { share -> floor(share * steps) / steps }
  return LinearInterpolator()
}

/** A place in pixels and shares, as the numbers between which movement interpolates. */
private class Pose(val values: FloatArray) {
  constructor(place: Place, density: Float) : this(floatArrayOf(
    place.xPart.toFloat(), place.x.toFloat() * density, place.yPart.toFloat(), place.y.toFloat() * density, place.scaleX.toFloat(), place.scaleY.toFloat(), place.rotate.toFloat(),
  ))

  fun toward(other: Pose, share: Float) = Pose(FloatArray(values.size) { values[it] + (other.values[it] - values[it]) * share })
  override fun equals(other: Any?) = other is Pose && values.contentEquals(other.values)
  override fun hashCode() = values.contentHashCode()

  companion object {
    val REST = Pose(floatArrayOf(0f, 0f, 0f, 0f, 1f, 1f, 0f))
  }
}

/**
 * The time of a movement whose pace a finger sets. All transitions ordered while it pulls run by this clock, which stands
 * where the pulled view is under the finger, so whatever moves and fades along does so in step.
 */
private class Scrub(val view: View, private val direct: Boolean = false) {
  /** How far the finger has taken the view, as a share of its way. */
  var share = 0f
  private var timing: Timing? = null
  private var curve: TimeInterpolator = LinearInterpolator()
  private var begun = 0L
  private var let = -1.0
  private var since = 0L
  private var runs = false
  val held get() = !runs

  /** The pulled view's own transition, which says when it is where. */
  fun lead(timing: Timing) {
    if (this.timing != null) return
    this.timing = timing
    curve = curveOf(timing.curve)
    begun = Ticker.now()
    // What moves with the view is ordered together with it. Anything ordered later in the pull keeps its own time.
    view.postDelayed({ if (current === this) current = null }, CATCH_UP_MS.toLong())
  }

  fun elapsed(now: Long): Double {
    val timing = timing ?: return 0.0
    if (runs) {
      if (let < 0) { let = under(timing, share); since = now }
      return let + (now - since)
    }
    // The transitions arrive a moment after the pull began: they catch up with the finger instead of jumping to it.
    return under(timing, share * caught(now))
  }

  /**
   * How far a fade that ends at a time is. It is through when the finger has taken the view as far as the view's own
   * transition has it at that time: a fade as long as the slide follows the finger all the way, and what is gone in the
   * slide's first moments is gone after the first part of the pull. Let go, it goes evenly on to its end.
   */
  fun faded(now: Long, end: Double): Float {
    val time = elapsed(now)
    val reach = timing?.let { if (it.ms <= 0) 1f else curve.getInterpolation(((end - it.delayMs) / it.ms).toFloat().coerceIn(0f, 1f)) } ?: 1f
    val pulled = if (reach <= 0f) 1f else min(1f, share / reach)
    if (!runs) return pulled * caught(now)
    return if (time >= end) 1f else pulled + (1 - pulled) * ((time - let) / (end - let)).toFloat()
  }

  private fun caught(now: Long) = if (direct) 1f else min(1f, (now - begun) / CATCH_UP_MS)

  /** The time at which the view has covered a share of its way; never quite the end, as the finger can go back. */
  private fun under(timing: Timing, share: Float): Double {
    var low = 0f
    var high = 0.999f
    repeat(14) { val middle = (low + high) / 2; if (curve.getInterpolation(middle) < share) low = middle else high = middle }
    return timing.delayMs + timing.ms * low
  }

  /** The finger has let go: the time goes on by itself from here. */
  fun run() { runs = true }

  companion object {
    private const val CATCH_UP_MS = 80f
    /** The pull under way. */
    var current: Scrub? = null
  }
}

/** A value on its way to where it belongs. */
private class Passage<T>(private val from: T, private val to: T, timing: Timing, private val fades: Boolean = false, private val blend: (T, T, Float) -> T) {
  private val ms = timing.ms
  private val delay = timing.delayMs
  private val curve = curveOf(timing.curve)
  private val scrub = Scrub.current
  var since = -1L

  private fun elapsed(now: Long): Double = scrub?.elapsed(now) ?: if (since < 0) -1.0 else (now - since).toDouble()

  fun done(now: Long) = scrub?.held != true && elapsed(now) >= delay + ms

  fun at(now: Long): T {
    if (fades && scrub != null) return blend(from, to, scrub.faded(now, delay + ms))
    val time = elapsed(now) - delay
    return if (time <= 0) from else if (time >= ms) to else blend(from, to, curve.getInterpolation((time / ms).toFloat()))
  }
}

/** A critically damped spring that starts at the finger's speed. */
private class Spring(private val from: Float, private val to: Float, speed: Float, response: Float) {
  private val span = max(abs(to - from), 1f)
  private val omega = 2 * PI / response
  private val pace = speed * 1000 / span
  var since = -1L

  private fun left(now: Long): Double {
    val seconds = if (since < 0) 0.0 else (now - since) / 1000.0
    return (-1 + (pace - omega) * seconds) * exp(-omega * seconds)
  }

  /** Its speed, in ways per second. */
  private fun rate(now: Long): Double {
    val seconds = if (since < 0) 0.0 else (now - since) / 1000.0
    return (pace - omega * (pace - omega) * seconds) * exp(-omega * seconds)
  }

  fun at(now: Long): Float = if (done(now)) to else (from + (to - from) * (1 + left(now))).toFloat()

  /** At its end and slow: a fast flick takes it past its end and back, and a frame can fall right on the end meanwhile. */
  fun done(now: Long) = since >= 0 && now > since && ((abs(left(now)) * span < 0.5 && abs(rate(now)) * span < 30) || now - since > 1000)
}

/** One change of a value: where it came from and went, how, when, and how it goes back. */
private class Turn<T>(val from: T, val to: T, val timing: Timing, val at: Long, val back: Timing)

/** A value of a view, on its way to where it belongs or there, with the last change a finger or a tap can take back. */
private class Value<T>(rest: T, private val fades: Boolean = false, private val blend: (T, T, Float) -> T) {
  /** Where it belongs. */
  var rest = rest
    private set
  private var passage: Passage<T>? = null
  private var turn: Turn<T>? = null
  /** Where JavaScript still has a value that was taken back, and since when. */
  private var left: T? = null
  private var leftAt = 0L

  val moving get() = passage != null
  /** When it last changed, if that can be taken back. */
  val turnedAt get() = turn?.takeIf { it.to == rest }?.at
  fun at(now: Long): T = passage?.at(now) ?: rest

  fun tick(now: Long, since: Long) {
    val passage = passage ?: return
    if (passage.since < 0) passage.since = since
    if (passage.done(now)) this.passage = null
  }

  /** JavaScript has it at [next]. @return whether that is news. */
  fun take(next: T, timing: Timing?, back: Timing?, now: Long): Boolean {
    if (next == rest) {
      // JavaScript has come after what was taken back: from here that is one change with all it changed itself.
      if (left != null) turn = turn?.let { Turn(it.from, it.to, timing ?: it.timing, now, back ?: it.back) }
      left = null
      return false
    }
    // It still says where the value was before that.
    if (next == left) return false
    left = null
    go(next, timing, back, now)
    return true
  }

  /** Take back the change of a time. @return its timing, or null if the value did not change then. */
  fun back(at: Long, now: Long): Timing? {
    val turn = turn?.takeIf { it.to == rest && abs(it.at - at) <= TOGETHER_MS } ?: return null
    val timing = turn.back
    left = rest
    leftAt = now
    go(turn.from, timing, turn.timing, now)
    return timing
  }

  /** Go where JavaScript still has it, unless it was taken back again after a time. */
  fun comeBack(until: Long, now: Long) {
    val to = left ?: return
    if (leftAt > until) return
    left = null
    go(to, turn?.back, turn?.timing, now)
  }

  /** How its last change is taken back. */
  fun timingBack(): Timing? = turn?.back

  /** Be where it belongs at once. */
  fun stop() { passage = null }

  private fun go(next: T, timing: Timing?, back: Timing?, now: Long) {
    passage = timing?.let { Passage(at(now), next, it, fades, blend) }
    turn = timing?.let { Turn(rest, next, it, now, back ?: it) }
    rest = next
  }

  private companion object { const val TOGETHER_MS = 60 }
}

/** A view a finger holds, or one on its way from where the finger let go. */
private class Held(var y: Float, val spring: Spring? = null, val stays: Boolean = false)

private class Playing(play: Play, density: Float) {
  private val timing = play.timing
  private val curve = curveOf(play.timing.curve)
  private val count = play.count
  private val alternate = play.alternate
  private val reverse = play.reverse
  private val before = play.before
  private val after = play.after
  private val places = play.frames.mapNotNull { frame -> frame.place?.let { frame.at.toFloat() to Pose(it, density) } }
  private val opacities = play.frames.mapNotNull { frame -> frame.opacity?.let { frame.at.toFloat() to it.toFloat() } }
  val fades = opacities.size > 1 && count >= 0
  val endless = count < 0
  var since = -1L

  fun done(now: Long) = count >= 0 && since >= 0 && now - since >= timing.delayMs + timing.ms * count

  /** How far through its keyframes the animation is, or null while it has no effect. */
  private fun progress(now: Long): Float? {
    val time = (if (since < 0) 0L else now - since) - timing.delayMs
    if (time < 0 && !before) return null
    val total = if (timing.ms <= 0) count else time / timing.ms
    val ended = count >= 0 && total >= count
    if (ended && !after) return null
    val runs = if (time < 0) 0.0 else if (ended) count else total
    var run = floor(runs)
    var share = runs - run
    if (ended && share == 0.0 && run > 0) { run -= 1; share = 1.0 }
    val back = reverse != (alternate && run % 2 == 1.0)
    return (if (back) 1 - share else share).toFloat()
  }

  fun place(now: Long): Pose? = progress(now)?.let { along(places, it) { from, to, share -> from.toward(to, share) } }
  fun opacity(now: Long): Float? = progress(now)?.let { along(opacities, it) { from, to, share -> from + (to - from) * share } }

  /** CSS applies the timing function between each two keyframes, not over the whole animation. */
  private fun <T> along(track: List<Pair<Float, T>>, share: Float, blend: (T, T, Float) -> T): T? {
    if (track.isEmpty()) return null
    val next = track.indexOfFirst { it.first > share }
    if (next < 0) return track.last().second
    if (next == 0) return track.first().second
    val (start, from) = track[next - 1]
    val (end, to) = track[next]
    return blend(from, to, curve.getInterpolation((share - start) / (end - start)))
  }
}

/**
 * Transform, opacity and blur of one view: the values CSS states, the transitions toward them and the animations over
 * them. All are render properties, so no frame measures, lays out or draws a view again. A fading view is kept in a GPU
 * texture for as long as it fades, since its children would otherwise be blended anew every frame.
 */
private class Motion(private val view: View) : Moving {
  private var tag = 0
  private val density = view.resources.displayMetrics.density
  private var place = placeAt(Pose.REST)
  private var opacity = strengthAt(1f)
  private var blur = strengthAt(0f)
  private var plays = emptyList<Playing>()
  private var origin: List<Double>? = null
  private var flat = true
  private var alone = false
  private var layered = false
  private var clipped = false
  private var held: Held? = null

  init {
    view.addOnLayoutChangeListener { _, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom ->
      if (right - left != oldRight - oldLeft || bottom - top != oldBottom - oldTop) apply(Ticker.now())
    }
    view.addOnAttachStateChangeListener(object : View.OnAttachStateChangeListener {
      override fun onViewAttachedToWindow(view: View) { if (moving()) Ticker.add(this@Motion) }
      override fun onViewDetachedFromWindow(view: View) { Ticker.remove(this@Motion) }
    })
  }

  private fun moving() = held?.spring != null || place.moving || opacity.moving || blur.moving || plays.isNotEmpty()

  fun take(tag: Int, move: Move) {
    if (tag != this.tag) {
      // React Native hands the view of an unmounted box to a new one.
      this.tag = tag
      place = placeAt(Pose.REST)
      opacity = strengthAt(1f)
      blur = strengthAt(0f)
      plays = emptyList()
      held = null
    }
    val now = Ticker.now()
    move.placing?.let { if (Pose(move.place, density) != place.rest) lead(it) }
    if (place.take(Pose(move.place, density), move.placing, move.placingBack, now) && move.placing != null) turned.add(view)
    if (opacity.take(move.opacity.toFloat(), move.fading, move.fadingBack, now)) {
      if (move.fading != null) turned.add(view)
      if (opacity.rest == 0f) view.findFocus()?.let(::unfocus)
    }
    if (blur.take(move.blur.toFloat() * density, move.softening, move.softeningBack, now) && move.softening != null) turned.add(view)
    if (move.replay) plays = move.plays.orEmpty().map { Playing(it, density) }
    origin = move.origin
    flat = move.flat
    alone = move.alone
    apply(now)
    // React Native makes views ahead of putting them in the window: one that never gets there must not move for ever.
    if (moving() && view.isAttachedToWindow) Ticker.add(this)
  }

  /** The view a finger pulls says by its own transition when it is where. */
  private fun lead(timing: Timing) { Scrub.current?.let { if (it.view === view) it.lead(timing) } }

  /** When the view last moved, if that can be taken back. */
  fun movedAt(): Long? = place.turnedAt

  /** Go back on what changed at a time. @return whether anything did. */
  fun goBack(at: Long): Boolean {
    if (alone) return false
    val now = Ticker.now()
    place.turnedAt?.let { if (it == at) place.timingBack()?.let(::lead) }
    val back = listOf(place.back(at, now), opacity.back(at, now), blur.back(at, now)).any { it != null }
    if (back) Ticker.add(this)
    return back
  }

  /** Go where JavaScript still has the view, except for what was taken back after a time. */
  fun comeBack(until: Long = Long.MAX_VALUE) {
    val now = Ticker.now()
    place.comeBack(until, now)
    opacity.comeBack(until, now)
    blur.comeBack(until, now)
    if (moving()) Ticker.add(this)
  }

  /** What goes out of sight gives up the keys, and the keyboard with them. */
  private fun unfocus(focused: View) {
    (view.context.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(view.windowToken, 0)
    focused.clearFocus()
  }

  override val drawing: ViewTreeObserver get() = view.viewTreeObserver

  /** @return whether all that moves the view repeats for ever. */
  override fun endless() = held?.spring == null && !place.moving && !opacity.moving && !blur.moving && plays.isNotEmpty() && plays.all { it.endless }

  override fun seen(): Boolean = canShow(view)

  /** Take the view from wherever its motion has it, and stop that motion. @return how far down it is. */
  fun grab(): Float {
    val y = view.translationY
    place.stop()
    plays = emptyList()
    held = Held(y)
    return y
  }

  fun drag(y: Float) {
    held = Held(y)
    apply(Ticker.now())
  }

  /** Let the view go on to [to] by itself, at the finger's [speed] in pixels per millisecond toward it. */
  fun release(to: Float, speed: Float, response: Float, stays: Boolean) {
    val from = held?.y ?: return
    held = Held(from, Spring(from, to, speed, response), stays)
    Ticker.add(this)
  }

  /** Give the view back to what CSS states. */
  fun drop() {
    if (held == null) return
    held = null
    apply(Ticker.now())
  }

  /** @return whether the view still moves. */
  override fun tick(now: Long): Boolean {
    // The clock starts a frame after the one that mounted the view, which draws all of it and takes longest. The first
    // frame's values are on screen already.
    val since = now - 8
    place.tick(now, since)
    opacity.tick(now, since)
    blur.tick(now, since)
    for (play in plays) if (play.since < 0) play.since = since
    held?.let { hold ->
      val spring = hold.spring ?: return@let
      if (spring.since < 0) spring.since = since
      hold.y = spring.at(now)
      if (spring.done(now)) held = if (hold.stays) Held(hold.y) else null
    }
    apply(now)
    return held?.spring != null || place.moving || opacity.moving || blur.moving || plays.any { !it.done(now) }
  }

  fun apply(now: Long) {
    var pose = place.at(now)
    var alpha = opacity.at(now)
    var fades = opacity.moving
    for (play in plays) {
      play.place(now)?.let { pose = it }
      play.opacity(now)?.let { alpha = it }
      if (play.fades && !play.done(now)) fades = true
    }
    val (xPart, x, yPart, y) = pose.values
    view.translationX = view.width * xPart + x
    view.translationY = (held?.y ?: (view.height * yPart + y)) + Shift.of(view)
    view.scaleX = pose.values[4]
    view.scaleY = pose.values[5]
    view.rotation = pose.values[6]
    origin?.let {
      view.pivotX = (view.width * it[0] + it[1] * density).toFloat()
      view.pivotY = (view.height * it[2] + it[3] * density).toFloat()
    }
    // The GPU has no texture for a box many screens high; its children then fade one by one.
    val layer = fades && flat && view.height <= 2 * view.resources.displayMetrics.heightPixels
    if (layered != layer) {
      layered = layer
      view.setLayerType(if (layered) View.LAYER_TYPE_HARDWARE else View.LAYER_TYPE_NONE, null)
    }
    view.alpha = alpha
    val sigma = blur.at(now)
    // A blur repeats the picture's edge beyond the view, which the page's own would not show.
    val clip = if (sigma > 0) Rect(0, 0, view.width, view.height) else null
    if (clip != view.clipBounds && (clip != null || clipped)) view.clipBounds = clip
    clipped = clip != null
    val effects = if (sigma > 0) Effects.of(view) else Effects.known(view)
    if (effects != null && effects.sigma != sigma) {
      effects.sigma = sigma
      effects.apply(view)
    }
  }

  companion object {
    private fun placeAt(rest: Pose) = Value(rest) { a, b, share -> a.toward(b, share) }
    private fun strengthAt(rest: Float) = Value(rest, fades = true) { a, b, share -> a + (b - a) * share }

    /** The view itself holds its motion, so both go together. */
    private const val KEY = 0x7e41564e

    /** The views whose last change has a way back. */
    private val turned = Collections.newSetFromMap(WeakHashMap<View, Boolean>())

    /** Take back all that changed together with a view's last movement. @return what did, or null where that is not known. */
    fun back(view: View): List<Motion>? {
      val at = known(view)?.movedAt() ?: return null
      return turned.filter { it.isAttachedToWindow }.mapNotNull(::known).filter { it.goBack(at) }
    }

    fun known(view: View): Motion? = view.getTag(KEY) as? Motion
    fun of(view: View): Motion = known(view) ?: Motion(view).also { view.setTag(KEY, it) }
  }
}

/** @return whether any of a view can show: the app is on the screen, the view and its parents are drawn, and it is not moved off the screen. */
private fun canShow(view: View): Boolean {
  if (view.windowVisibility != View.VISIBLE) return false
  var x = 0f
  var y = 0f
  var at: View = view
  while (true) {
    // The animation itself may be at the point where the view is clear.
    if (at.visibility != View.VISIBLE || (at !== view && at.alpha == 0f)) return false
    x += at.left + at.translationX
    y += at.top + at.translationY
    val parent = at.parent as? View ?: break
    x -= parent.scrollX
    y -= parent.scrollY
    at = parent
  }
  return x + view.width > 0 && y + view.height > 0 && x < at.width && y < at.height
}

/** What [Ticker] calls every frame. */
private interface Moving {
  /** @return whether it still moves. */
  fun tick(now: Long): Boolean
  fun endless() = false
  fun seen() = true
  val drawing: ViewTreeObserver
}

/** How far a [Fold] holds a view from its place, on top of the view's own motion. */
private object Shift {
  private class Entry(val tag: Int, val y: Int)
  private val all = WeakHashMap<View, Entry>()

  /** React Native hands the view of an unmounted box to a new one, which has no shift. */
  fun of(view: View): Int = all[view]?.takeIf { it.tag == view.id }?.y ?: 0

  fun set(view: View, y: Int) {
    val before = of(view)
    if (y == 0) all.remove(view) else all[view] = Entry(view.id, y)
    if (y != before) view.translationY += y - before
  }
}

/**
 * Folds a box in a scrolling list open or shut. The list is laid out once, with the box at its full height; the box is
 * then clipped to the part that is open, and everything below it stands higher by the rest. A shut box stays so until
 * React Native takes it out.
 */
private class Fold(private val view: View) : Moving, ViewTreeObserver.OnPreDrawListener, View.OnAttachStateChangeListener {
  private var passage: Passage<Float>? = null
  private var open = true
  /** The height the window has for the box: what lies below that opens and shuts unseen. */
  private var room = 0
  private var moved = emptySet<View>()
  private var watched: ViewTreeObserver? = null
  override val drawing: ViewTreeObserver get() = view.viewTreeObserver

  fun take(open: Boolean, timing: Timing) {
    val now = Ticker.now()
    val from = passage?.at(now) ?: if (open) 0f else 1f
    if (passage == null) {
      room = view.rootView.height - IntArray(2).also(view::getLocationInWindow)[1]
      view.addOnAttachStateChangeListener(this)
      watched = view.viewTreeObserver.also { it.addOnPreDrawListener(this) }
    }
    this.open = open
    passage = Passage(from, if (open) 1f else 0f, timing) { a, b, share -> a + (b - a) * share }
    place(now)
    Ticker.add(this)
  }

  override fun tick(now: Long): Boolean {
    val passage = passage ?: return false
    if (passage.since < 0) passage.since = now - 8
    place(now)
    if (!passage.done(now)) return true
    ended(view.id)
    if (open) stop()
    return false
  }

  /** A mount during the movement can bring in rows that have yet to move along. */
  override fun onPreDraw(): Boolean { place(Ticker.now()); return true }
  override fun onViewAttachedToWindow(view: View) {}
  override fun onViewDetachedFromWindow(view: View) = stop()

  private fun place(now: Long) {
    val share = passage?.at(now) ?: return
    val shown = if (share >= 1) view.height else (max(0, min(view.height, room)) * share).roundToInt()
    val missing = view.height - shown
    val below = LinkedHashSet<View>()
    var node = view
    var parent = node.parent as? ViewGroup
    while (parent != null && parent !is ReactScrollView) {
      for (at in 0 until parent.childCount) parent.getChildAt(at).let { if (it !== node && it.top >= node.bottom) below.add(it) }
      node = parent
      parent = node.parent as? ViewGroup
    }
    for (row in moved) if (row !in below) Shift.set(row, 0)
    for (row in below) Shift.set(row, -missing)
    moved = below
    val clip = if (missing == 0) null else Rect(0, 0, view.width, shown)
    if (clip != view.clipBounds) view.clipBounds = clip
    // A list that gets shorter takes a reader near its end along.
    val scroller = parent as? ReactScrollView ?: return
    val end = max(0, node.height - missing - scroller.height)
    if (!open && scroller.scrollY > end) scroller.scrollTo(scroller.scrollX, end)
  }

  private fun stop() {
    Ticker.remove(this)
    passage = null
    for (row in moved) Shift.set(row, 0)
    moved = emptySet()
    view.clipBounds = null
    view.removeOnAttachStateChangeListener(this)
    watched?.takeIf { it.isAlive }?.removeOnPreDrawListener(this)
    watched = null
    view.setTag(KEY, null)
  }

  companion object {
    /** The view itself holds its fold, so both go together. */
    private const val KEY = 0x7e41564f
    /** Told the tag of a box that has come to the end of its folding. */
    var ended: (Int) -> Unit = {}
    fun of(view: View): Fold = view.getTag(KEY) as? Fold ?: Fold(view).also { view.setTag(KEY, it) }
  }
}

/** One frame callback for every view that moves. An endless animation nobody can see rests until the screen changes. */
/** How many frames after a motion's start may run late without the motion skipping ahead. */
private const val FRESH_FRAMES = 3

/** The most of a motion that one of those frames shows: a frame of a 60 Hz screen. */
private const val FRAME_MS = 17L

private object Ticker : Choreographer.FrameCallback {
  private val moving = LinkedHashSet<Moving>()
  private val resting = LinkedHashSet<Moving>()
  private val watched = WeakHashMap<ViewTreeObserver, Unit>()
  private var posted = false
  private var frame = 0L
  /** The wall's time at the last frame. */
  private var wall = 0L
  /** The frames still to come that may carry the work of a motion's start. */
  private var fresh = 0

  /**
   * The time to place a view at. While anything moves that is the last frame's: the clock on the wall is ahead of the
   * next frame's time when this one runs late, and a view placed by it would step back.
   */
  fun now(): Long = if (moving.isEmpty()) SystemClock.uptimeMillis() else frame

  fun add(motion: Moving) {
    if (moving.isEmpty()) { frame = SystemClock.uptimeMillis(); wall = frame }
    // A motion's first frames also lay out and draw what it moves, and after a pause the phone is slow to wake: they
    // often come late. The time they lose is taken out of the motion's clock, so it starts a moment later and whole,
    // where it would have started on time and skipped its first steps.
    if (moving.add(motion)) fresh = FRESH_FRAMES
    post()
  }

  fun remove(motion: Moving) {
    moving.remove(motion)
    resting.remove(motion)
  }

  /** Nothing becomes visible without the window being drawn. */
  private fun rest(motion: Moving) {
    moving.remove(motion)
    resting.add(motion)
    val drawing = motion.drawing
    if (watched.put(drawing, Unit) == null) drawing.addOnPreDrawListener { wake(); true }
  }

  private fun wake() {
    if (resting.isEmpty()) return
    for (motion in resting.toList()) if (motion.seen()) { resting.remove(motion); add(motion) }
  }

  private fun post() {
    if (posted || moving.isEmpty()) return
    posted = true
    Choreographer.getInstance().postFrameCallback(this)
  }

  override fun doFrame(nanos: Long) {
    posted = false
    val real = max(wall, nanos / 1_000_000)
    val passed = real - wall
    wall = real
    val now = frame + if (fresh > 0) min(passed, FRAME_MS) else passed
    if (fresh > 0) fresh--
    frame = now
    for (motion in moving.toList()) {
      if (!motion.tick(now)) moving.remove(motion)
      else if (motion.endless() && !motion.seen()) rest(motion)
    }
    post()
  }
}

/** How far down its scroller's content a view stands. */
private fun down(view: View): Int {
  var y = 0
  var box: View? = view
  while (box != null && box.parent !is ReactScrollView) {
    y += box.top
    box = box.parent as? View
  }
  return y
}

/**
 * A scroll in the time and on the curve browsers give `behavior: 'smooth'`. A finger, or any other scroll, ends it.
 * Stretches on its way without rows yet are passed over: the screen before them is followed by the one after them.
 */
private class Glide(private val view: ReactScrollView, private var to: Int, private val floor: Boolean, private val ms: Double) : Moving {
  /** Where it stands between two pixels. */
  private var place = view.scrollY.toDouble()
  private var at = view.scrollY
  private var since = -1L
  /** How much of the curve has passed. */
  private var gone = 0.0
  /** The stretches of content without rows yet, topmost first, as JavaScript last told them. */
  private var holes: List<Hole> = emptyList()
  class Hole(val top: Int, val bottom: Int)
  private var waits = false

  private fun step(goal: Int, passed: Double): Double {
    // Each step is its part of the way that is left, so a way that grows or shrinks meanwhile changes the speed and not the place.
    val room = view.height
    val ahead = if (goal <= place) emptyList() else holes.filter { it.bottom > place && it.top < goal + room }
    // A row above that changed its height can have moved an empty one into the screen: it is left at once.
    val over = ahead.sumOf { if (it.bottom <= goal) it.bottom - max((it.top - room).toDouble(), place) else 0.0 }
    var next = place + max(0.0, abs(goal - place) - over) * (passed - gone) / (1 - gone) * (if (goal < place) -1 else 1)
    for (hole in ahead) {
      val edge = (hole.top - room).toDouble()
      if (next <= edge) continue
      // What it ends on is not in yet: it waits before the empty rows.
      if (hole.bottom > goal) return max(place, edge)
      next = min(goal.toDouble(), hole.bottom + next - max(place, edge))
    }
    return next
  }

  override fun tick(now: Long): Boolean {
    if (all[view] !== this || view.scrollY != at) return false
    if (since < 0) since = now - 8
    val end = max(0, (view.getChildAt(0)?.height ?: 0) - view.height)
    val share = ((now - since) / ms).coerceIn(0.0, 1.0).toFloat()
    val goal = if (floor) end else min(to, end)
    val passed = (if (waits) GENTLE else CURVE).getInterpolation(share).toDouble()
    place = if (share >= 1 || passed >= 1) goal.toDouble() else step(goal, passed)
    gone = passed
    at = place.roundToInt()
    view.scrollTo(view.scrollX, at)
    if (share >= 1) all.remove(view)
    return share < 1
  }

  override val drawing: ViewTreeObserver get() = view.viewTreeObserver

  companion object {
    private val CURVE = PathInterpolator(0.4f, 0f, 0f, 1f)
    /** For a way whose rows are still coming in: it gathers speed more slowly, so that they are there when it arrives. */
    private val GENTLE = PathInterpolator(0.6f, 0f, 0.2f, 1f)
    private val all = WeakHashMap<ReactScrollView, Glide>()

    /** @param holes the stretches on the way without rows yet. */
    fun start(view: ReactScrollView, to: Int, floor: Boolean, ms: Double, holes: List<Hole>) {
      // A fling still under way would move the scroller beside the glide, which ends at any other scroll.
      view.abortAnimation()
      Glide(view, to, floor, ms).let { it.waits = holes.isNotEmpty(); all[view] = it; Ticker.add(it) }
      pass(view, holes)
    }
    /** The stretches without rows on the way of the travel under way are these now. */
    fun pass(view: ReactScrollView, holes: List<Hole>) { all[view]?.holes = holes }
    /** The stretches in a flat list of their tops and bottoms in points. */
    fun holesOf(edges: List<Double>, density: Float) = edges.chunked(2) { (top, bottom) -> Hole((top * density).roundToInt(), (bottom * density).roundToInt()) }
    fun stop() = all.clear()

    /** The scroller has moved along with its rows. */
    fun shift(view: ReactScrollView, by: Int) { all[view]?.run { place += by; to += by; at = view.scrollY } }
  }
}

/**
 * Commands to views, carried out with the mount of the tree JavaScript sent them for: a movement then starts in the frame
 * that shows what else changed, and a new view has its place before it is first drawn. A mount also resets what React Native itself had set, so views given a command before it are
 * [settle]d after it.
 */
@OptIn(UnstableReactNativeAPI::class)
private class Orders(private val find: (Int) -> View?, private val settle: (View) -> Unit) : UIManagerListener {
  private class Order(val tag: Int, val since: Long, val run: (View) -> Unit)

  private val main = Handler(Looper.getMainLooper())
  private val incoming = ConcurrentLinkedQueue<Order>()
  private val waiting = ArrayList<Order>()
  private val early = ArrayList<View>()

  fun give(tag: Int, run: (View) -> Unit) { incoming.add(Order(tag, SystemClock.uptimeMillis(), run)) }

  /** JavaScript has handed its tree over. A tree in which nothing but these commands is new has no mount to wait for. */
  fun flush() { main.post { Choreographer.getInstance().postFrameCallback { carryOut() } } }

  private fun carryOut() {
    while (true) waiting.add(incoming.poll() ?: break)
    if (waiting.isEmpty()) return
    val now = SystemClock.uptimeMillis()
    val iterator = waiting.iterator()
    while (iterator.hasNext()) {
      val order = iterator.next()
      val view = find(order.tag)
      if (view != null) {
        order.run(view)
        early.add(view)
      }
      // A view whose commit was replaced before it mounted never comes.
      if (view != null || now - order.since > 30_000) iterator.remove()
    }
  }

  override fun didMountItems(uiManager: UIManager) {
    for (view in early) settle(view)
    early.clear()
    carryOut()
  }

  override fun didDispatchMountItems(uiManager: UIManager) = carryOut()
  override fun willDispatchViewUpdates(uiManager: UIManager) {}
  override fun willMountItems(uiManager: UIManager) {}
  override fun didScheduleMountItems(uiManager: UIManager) {}
}

/**
 * Scrolls that belong to a layout the UI thread has not mounted yet. React Native runs a scroll before it mounts the
 * rows it was computed for, where the old content ends it; here it follows the mount, before the frame is drawn.
 */
@OptIn(UnstableReactNativeAPI::class)
private class Scrolls(private val find: (Int) -> View?) : UIManagerListener {
  private class Wanted(val view: ReactScrollView, val y: Int, val by: Int, val content: Int, val since: Long)

  private var waiting: Wanted? = null
  /** Whether each scroller was last sent to its end, where it then stays as its content or it itself changes height. */
  private val ends = WeakHashMap<ReactScrollView, Boolean>()
  private val watched = WeakHashMap<View, Boolean>()

  private fun follow(view: ReactScrollView) {
    val content = view.getChildAt(0) ?: return
    if (watched.put(content, true) == null) content.addOnLayoutChangeListener { of, _, top, _, bottom, _, oldTop, _, oldBottom ->
      (of.parent as? ReactScrollView)?.let { stay(it, oldBottom - oldTop, it.height, bottom - top) }
    }
    if (watched.put(view, true) == null) view.addOnLayoutChangeListener { _, _, top, _, bottom, _, oldTop, _, oldBottom ->
      val laidOut = view.getChildAt(0)?.height ?: 0
      stay(view, laidOut, oldBottom - oldTop, laidOut)
    }
  }

  /** Keep a reader who was at the end there, in the frame that draws the new height. */
  private fun stay(view: ReactScrollView, contentBefore: Int, heightBefore: Int, content: Int) {
    if (ends[view] != true || contentBefore == 0 || heightBefore == 0 || view.scrollY < contentBefore - heightBefore - 2) return
    val end = max(0, content - view.height)
    if (end != view.scrollY) view.scrollTo(view.scrollX, end)
  }

  /**
   * @param y the wanted offset, or -1 to move by [by] from wherever the reader is.
   * @param content the content's height the offset was computed for.
   */
  fun scroll(view: ReactScrollView, y: Int, by: Int, content: Int) {
    val before = waiting?.takeIf { it.view === view }
    // Two shifts of one layout add up; a stated place replaces what came before it.
    val sum = if (y < 0 && before != null) (if (before.y < 0) by + before.by else by) else by
    val place = if (y < 0 && before != null && before.y >= 0) before.y + by else y
    if (y >= 0) {
      ends[view] = y > 0 && y >= content - view.height - 2
      follow(view)
    }
    waiting = Wanted(view, place, sum, content, SystemClock.uptimeMillis())
    settle()
  }

  private fun settle() {
    val wanted = waiting ?: return
    val laidOut = wanted.view.getChildAt(0)?.height ?: 0
    // A layout replaced by a newer one never mounts.
    if (abs(laidOut - wanted.content) > 1 && SystemClock.uptimeMillis() - wanted.since < 250) return
    waiting = null
    val end = max(0, laidOut - wanted.view.height)
    // The end is that of the layout on screen, also when the one it was computed for has not come in time.
    val y = if (wanted.y >= 0 && ends[wanted.view] == true) end else (if (wanted.y < 0) wanted.view.scrollY + wanted.by else wanted.y).coerceIn(0, end)
    wanted.view.scrollToPreservingMomentum(wanted.view.scrollX, y)
  }

  private class Across(val x: Int, val content: Int, val since: Long) { var from: Int? = null }
  /** By the scroller's tag: the first scroll of a scroller can come before the scroller itself is mounted. */
  private val across = HashMap<Int, Across>()

  /** @param content the content's width the offset was computed for. */
  fun scrollAcross(tag: Int, x: Int, content: Int) {
    across[tag] = Across(x, content, SystemClock.uptimeMillis())
    settleAcross()
  }

  /** A strip in a closed pane gets its layout when the pane opens, so a mounted one waits for as long as it takes. */
  private fun settleAcross() {
    if (across.isEmpty()) return
    across.entries.removeAll { (tag, wanted) ->
      val view = find(tag) as? HorizontalScrollView ?: return@removeAll wanted.from != null || SystemClock.uptimeMillis() - wanted.since > 10_000
      // The reader moved it meanwhile.
      if (view.scrollX != (wanted.from ?: view.scrollX.also { wanted.from = it })) return@removeAll true
      val laidOut = view.getChildAt(0)?.width ?: 0
      val room = max(0, laidOut - view.width)
      val ready = view.width > 0 && (room >= wanted.x || abs(laidOut - wanted.content) <= 1)
      if (ready) view.scrollTo(min(wanted.x, room), 0)
      ready
    }
  }

  /** The rows in sight of a scroller's list, topmost first, and how far down its content each stood before a mount. */
  private data class Kept(val view: ReactScrollView, val list: ViewGroup, val rows: List<Pair<View, Int>>)

  private val lists = WeakHashMap<ViewGroup, Boolean>()
  private val kept = ArrayList<Kept>()

  /** Travel to an offset, or to the end and stay there. */
  fun glide(view: ReactScrollView, y: Int, floor: Boolean, ms: Double, holes: List<Glide.Hole>) {
    ends[view] = floor
    follow(view)
    Glide.start(view, y, floor, ms, holes)
  }

  /** Hold the topmost visible row of a list where the reader has it, whatever a mount changes above it. */
  fun keep(list: View) { if (list is ViewGroup) lists[list] = true }

  private fun scrollerOf(view: View): ReactScrollView? {
    var box = view.parent
    while (box is View && box !is ReactScrollView) box = box.parent
    return box as? ReactScrollView
  }

  override fun willMountItems(uiManager: UIManager) {
    kept.clear()
    for (list in lists.keys) {
      val view = scrollerOf(list)?.takeIf { it.isAttachedToWindow } ?: continue
      // At its end it stays there.
      if (ends[view] == true && view.scrollY >= (view.getChildAt(0)?.height ?: 0) - view.height - 2) continue
      val top = down(list)
      val rows = (0 until list.childCount).asSequence().map(list::getChildAt)
        .filter { it.height > 0 && it.visibility == View.VISIBLE && top + it.bottom > view.scrollY }
        .take(ROWS).map { it to top + it.top }.toList()
      kept.add(Kept(view, list, rows))
    }
  }

  private val fling by lazy {
    // The field React Native's own scroll view reads; where a maker of phones renamed it, the step below is not taken.
    try { ScrollView::class.java.getDeclaredField("mScroller").apply { isAccessible = true } } catch (e: ReflectiveOperationException) { null }
  }

  /**
   * How far a fling under way carries the scroller in this frame. Moving a flinging scroller starts its fling again from
   * where it is put, at the speed it has, and the new fling takes its first step a frame later: without this one the
   * glide stood still for a frame each time a row above the reader changed its height.
   */
  private fun step(view: ReactScrollView): Int {
    val scroller = fling?.get(view) as? OverScroller ?: return 0
    if (scroller.isFinished) return 0
    val from = scroller.currY
    return if (scroller.computeScrollOffset()) scroller.currY - from else 0
  }

  override fun didMountItems(uiManager: UIManager) {
    for ((view, list, rows) in kept) {
      // The topmost that is still there.
      val (row, before) = rows.find { (row) -> row.parent === list && row.height > 0 && row.visibility == View.VISIBLE } ?: continue
      val by = down(row) - before
      if (by == 0) continue
      view.scrollToPreservingMomentum(view.scrollX, (view.scrollY + by + step(view)).coerceIn(0, max(0, (view.getChildAt(0)?.height ?: 0) - view.height)))
      Glide.shift(view, by)
    }
    kept.clear()
    settle()
    settleAcross()
  }

  override fun didDispatchMountItems(uiManager: UIManager) { settle(); settleAcross() }
  override fun willDispatchViewUpdates(uiManager: UIManager) {}
  override fun didScheduleMountItems(uiManager: UIManager) {}

  private companion object { const val ROWS = 4 }
}

/**
 * `position: sticky`: holds a view at an edge of its scroller for as long as its parent lasts. It takes its place before
 * each frame, and with each step of the scroller: a fling takes its step while the frame is being drawn.
 */
private class Sticky(view: View, edge: JSONObject) : ViewTreeObserver.OnPreDrawListener, View.OnAttachStateChangeListener {
  private val held = WeakReference(view)
  private val tag = view.id
  private val density = view.resources.displayMetrics.density
  private val top = if (edge.has("top")) edge.getDouble("top").toFloat() * density else null
  private val bottom = edge.optDouble("bottom", 0.0).toFloat() * density
  private var watched: ViewTreeObserver? = null
  private var scroller: ReactScrollView? = null

  init {
    view.addOnAttachStateChangeListener(this)
    if (view.isAttachedToWindow) onViewAttachedToWindow(view)
  }

  override fun onViewAttachedToWindow(view: View) { watched = view.viewTreeObserver.also { it.addOnPreDrawListener(this) } }
  override fun onViewDetachedFromWindow(view: View) {
    watched?.takeIf { it.isAlive }?.removeOnPreDrawListener(this)
    watched = null
    follow(null)
  }

  private fun follow(next: ReactScrollView?) {
    if (next === scroller) return
    scroller?.let { followers[it]?.remove(this) }
    scroller = next
    if (next == null) return
    followers.getOrPut(next) {
      next.setOnScrollChangeListener { of, _, _, _, _ -> followers[of]?.toList()?.forEach { it.onPreDraw() } }
      LinkedHashSet()
    }.add(this)
  }

  fun stop(view: View) {
    view.removeOnAttachStateChangeListener(this)
    onViewDetachedFromWindow(view)
    view.translationY = 0f
    all.remove(view)
  }

  override fun onPreDraw(): Boolean {
    val view = held.get() ?: return true
    // React Native hands the view of an unmounted box to a new one.
    if (view.id != tag) stop(view) else place(view)
    return true
  }

  private fun place(view: View) {
    val moved = Shift.of(view)
    var y = view.top.toFloat() + moved
    var box = view.parent as? View
    while (box != null && box !is ReactScrollView) {
      y += box.top + box.translationY
      box = box.parent as? View
    }
    val scroller = box as? ReactScrollView ?: return
    follow(scroller)
    val parent = view.parent as View
    val shift = if (top != null) (scroller.scrollY + top - y).coerceIn(0f, max(0, parent.height - view.bottom).toFloat())
    else (scroller.scrollY + scroller.height - bottom - y - view.height).coerceIn(-max(0, view.top).toFloat(), 0f)
    if (view.translationY != shift + moved) view.translationY = shift + moved
  }

  companion object {
    private val all = WeakHashMap<View, Sticky>()
    private val followers = WeakHashMap<View, LinkedHashSet<Sticky>>()
    fun set(view: View, edge: JSONObject?) {
      all[view]?.stop(view)
      if (edge != null) all[view] = Sticky(view, edge)
    }
  }
}

/**
 * `rides-keyboard`: holds the foot of a view, which ends above the system's bar at the window's foot, on the keyboard's upper edge while the
 * keyboard moves. The page under it takes its new height once, at rest; whenever that layout lands, the view's own place
 * has changed by as much and the shift is gone in the same frame. A keyboard raised for a field it would not cover, such
 * as a search field at the head of the page, leaves the view where it is: nothing above the keyboard has to move.
 */
@RequiresApi(Build.VERSION_CODES.R)
private class Rider(view: View) : WindowInsetsAnimation.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE), ViewTreeObserver.OnPreDrawListener, View.OnAttachStateChangeListener, View.OnLayoutChangeListener {
  private val held = WeakReference(view)
  private val tag = view.id
  private val at = IntArray(2)
  private var watched: ViewTreeObserver? = null
  /** The keyboard's height while it moves; at rest the window's insets state it. */
  private var moving: Int? = null
  private var shift = 0f
  /** Whether the keyboard last raised was for a field it covers. */
  private var rides = true

  init {
    view.setWindowInsetsAnimationCallback(this)
    view.addOnAttachStateChangeListener(this)
    view.addOnLayoutChangeListener(this)
    if (view.isAttachedToWindow) onViewAttachedToWindow(view)
  }

  override fun onViewAttachedToWindow(view: View) { watched = view.viewTreeObserver.also { it.addOnPreDrawListener(this) } }
  override fun onViewDetachedFromWindow(view: View) {
    watched?.takeIf { it.isAlive }?.removeOnPreDrawListener(this)
    watched = null
  }

  // The keyboard's motion starts among the listeners that run before a frame is drawn, and the page's new height can
  // land there too, after this view has taken its place for that frame.
  override fun onLayoutChange(view: View, left: Int, top: Int, right: Int, bottom: Int, oldLeft: Int, oldTop: Int, oldRight: Int, oldBottom: Int) {
    if (view.id == tag) place(view)
  }

  // The window's insets state the keyboard's last height from here on, and the page may be laid out for it before the
  // first step: until that step the keyboard is still where it was.
  override fun onPrepare(animation: WindowInsetsAnimation) {
    if (animation.typeMask and WindowInsets.Type.ime() == 0) return
    moving = held.get()?.rootWindowInsets?.getInsets(WindowInsets.Type.ime())?.bottom ?: return
  }

  // The window's insets state where the keyboard comes to rest from here on.
  override fun onStart(animation: WindowInsetsAnimation, bounds: WindowInsetsAnimation.Bounds): WindowInsetsAnimation.Bounds {
    val view = held.get()
    if (animation.typeMask and WindowInsets.Type.ime() == 0 || view == null) return bounds
    val rest = view.rootWindowInsets?.getInsets(WindowInsets.Type.ime())?.bottom ?: return bounds
    if (rest <= (moving ?: 0)) return bounds
    val field = view.findFocus()
    rides = field != null && run { field.getLocationInWindow(at); at[1] + field.height > view.rootView.height - rest }
    return bounds
  }

  override fun onProgress(insets: WindowInsets, running: MutableList<WindowInsetsAnimation>): WindowInsets {
    if (running.any { it.typeMask and WindowInsets.Type.ime() != 0 }) {
      moving = insets.getInsets(WindowInsets.Type.ime()).bottom
      held.get()?.let(::place)
    }
    return insets
  }

  override fun onEnd(animation: WindowInsetsAnimation) {
    if (animation.typeMask and WindowInsets.Type.ime() == 0) return
    moving = null
    held.get()?.let(::place)
  }

  fun stop(view: View) {
    view.setWindowInsetsAnimationCallback(null)
    view.removeOnAttachStateChangeListener(this)
    view.removeOnLayoutChangeListener(this)
    onViewDetachedFromWindow(view)
    view.translationY -= shift
    shift = 0f
    all.remove(view)
  }

  override fun onPreDraw(): Boolean {
    val view = held.get() ?: return true
    // React Native hands the view of an unmounted box to a new one.
    if (view.id != tag) stop(view) else place(view)
    return true
  }

  private fun place(view: View) {
    val insets = view.rootWindowInsets ?: return
    val keyboard = moving ?: insets.getInsets(WindowInsets.Type.ime()).bottom
    // The page keeps clear of the system's bar at its foot, and so does the view until the keyboard is higher than that.
    val line = view.rootView.height - max(keyboard, insets.getInsets(WindowInsets.Type.systemBars()).bottom)
    view.getLocationInWindow(at)
    val gap = line - (at[1] - shift + view.height)
    // At rest the view lies where the layout has it, unless the keyboard still covers its foot.
    val next = if (!rides) 0f else if (moving == null) min(0f, gap) else gap
    if (next == shift) return
    view.translationY += next - shift
    shift = next
  }

  companion object {
    private val all = WeakHashMap<View, Rider>()
    fun set(view: View, rides: Boolean) {
      all[view]?.stop(view)
      if (rides) all[view] = Rider(view)
    }
  }
}

/**
 * Lets a finger pull a sidebar to its side. The sidebar and all that came with it go back the way they came, on the UI
 * thread; JavaScript hears of it when the sidebar is closed. Where that way is not known, as for a sidebar that was open
 * from the start, JavaScript orders the closing as the pull begins and the finger sets its pace.
 */
private class Slide(val view: View, private val left: Boolean, private val x: Float, private val y: Float, private val velocity: VelocityTracker, private val told: (String) -> Unit) {
  private val density = view.resources.displayMetrics.density
  private var scrub = Scrub(view)
  private var moved: List<Motion>? = null
  private var origin = 0f
  private var last = 0L
  var dragging = false
    private set

  private fun travel(event: MotionEvent) = (event.x - origin) * if (left) -1 else 1
  private val width get() = max(1, view.width)

  private fun begin() {
    val direct = Scrub(view, direct = true)
    Scrub.current = direct
    moved = Motion.back(view)
    if (moved != null) {
      scrub = direct
      // What JavaScript orders meanwhile keeps its own time.
      Scrub.current = null
      return
    }
    Scrub.current = scrub
    told("start")
  }

  private fun end(closes: Boolean) {
    Scrub.current = null
    val moved = moved
    if (moved == null) {
      if (closes) scrub.run()
      // What JavaScript does not send back goes on to its end.
      else view.postDelayed({ scrub.run() }, 1000)
      told(if (closes) "close" else "open")
    } else if (closes) {
      scrub.run()
      told("gone")
      // A sidebar JavaScript did not close comes back.
      val now = Ticker.now()
      view.postDelayed({ for (motion in moved) motion.comeBack(now) }, 2000)
    } else for (motion in moved) motion.comeBack()
  }

  /** @return whether the pull goes on, or may still become one. */
  fun touch(event: MotionEvent, cancel: () -> Unit): Boolean {
    velocity.addMovement(event)
    when (event.actionMasked) {
      MotionEvent.ACTION_POINTER_DOWN -> return dragging
      MotionEvent.ACTION_MOVE -> {
        if (!dragging) {
          val dx = (event.x - x) * if (left) -1 else 1
          val dy = abs(event.y - y)
          // A thumb moves in an arc: a pull may begin steep, and is refused only once it clearly goes another way.
          if (dx < SLOP * density || dx < dy * SLANT) return dx > -2 * SLOP * density && dy < 2 * SLOP * density
          dragging = true
          origin = event.x
          cancel()
          begin()
        }
        scrub.share = (travel(event) / width).coerceIn(0f, 1f)
        last = event.eventTime
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (!dragging) return false
        velocity.computeCurrentVelocity(1)
        val speed = if (event.eventTime - last < STALE_MS) velocity.xVelocity * if (left) -1 else 1 else 0f
        end(event.actionMasked == MotionEvent.ACTION_UP && travel(event) + speed * COAST_MS > width / 2)
        dragging = false
        return false
      }
    }
    return true
  }

  fun drop() {
    velocity.recycle()
    if (dragging) end(closes = false)
  }

  companion object {
    private const val SLOP = 8f
    private const val SLANT = 0.85f
    /** How long a finger's speed counts on after it lets go. */
    private const val COAST_MS = 200f
    private const val STALE_MS = 60
  }
}

/**
 * Lets a finger pull a sheet down, wholly on the UI thread: the sheet follows it in the frame the touch arrives in, and
 * its content gets a cancel, so nothing inside scrolls or is pressed meanwhile. A finger that starts on something that
 * can still scroll up scrolls that instead.
 */
private class Sheets(private val released: (Int) -> Unit, private val slid: (Int, String) -> Unit) {
  private class Pull(val sheet: View, val x: Float, val y: Float, val velocity: VelocityTracker) {
    var dragging = false
    var origin = 0f
    var base = 0f
    var offset = 0f
    var last = 0L
  }

  private var sheet: View? = null
  private var tag = 0
  private var pull: Pull? = null
  /** The open sidebars, and whether each stands on the left. */
  private val sides = LinkedHashMap<Int, Pair<View, Boolean>>()
  /** What lies beside an open sidebar, from where a finger can pull it as well. */
  private val beside = LinkedHashMap<Int, View>()
  /** The sidebars the finger can still pull; the one it pulls is the only one. */
  private var slides = emptyList<Slide>()
  /** Whether the finger that pulled is gone and another is still down: what it does is nobody's until all are up. */
  private var over = false
  /** The sidebar last closed on the left and on the right. */
  private val shut = HashMap<Boolean, WeakReference<View>>()

  /**
   * A tap on a sidebar's button: open or close it the way it last closed or opened, in this frame. JavaScript comes after
   * with the same change; where it does not, the sidebar goes back.
   */
  fun flip(left: Boolean) {
    val view = sides.values.lastOrNull { it.second == left }?.first ?: shut[left]?.get() ?: return
    if (!view.isAttachedToWindow || slides.any { it.dragging }) return
    val moved = Motion.back(view) ?: return
    val now = Ticker.now()
    view.postDelayed({ for (motion in moved) motion.comeBack(now) }, 2000)
  }

  fun side(tag: Int, view: View, side: String?) {
    if (side == null) { sides.remove(tag)?.let { (view, left) -> shut[left] = WeakReference(view) }; beside.remove(tag); return }
    if (side == "beside") beside[tag] = view else sides[tag] = view to (side == "left")
    watch(view)
  }

  fun set(tag: Int, view: View) {
    this.tag = tag
    sheet = view
    Motion.of(view).drop()
    watch(view)
  }

  /** Hear of touches in a view's window before the view does. */
  fun watch(view: View) {
    val window = (view.context as? ReactContext)?.currentActivity?.window ?: return
    val now = window.callback
    // After a reload the window still has the one of the module before.
    if (now !is Taps) window.callback = Taps(now) else if (now.sheets !== this) window.callback = Taps(now.inner)
  }

  fun clear(tag: Int) {
    if (tag != this.tag) return
    sheet = null
    drop()
  }

  private fun drop() {
    pull?.velocity?.recycle()
    pull = null
    for (slide in slides) slide.drop()
    slides = emptyList()
  }

  private fun start(event: MotionEvent) {
    drop()
    Glide.stop()
    sides.values.removeAll { !it.first.isAttachedToWindow }
    val sheet = sheet?.takeIf { it.isAttachedToWindow && it.isShown }
    val root = (sheet ?: sides.values.lastOrNull()?.first)?.rootView as? ViewGroup ?: return
    val inside = ArrayList<View>()
    if (!pathTo(root, event.x, event.y, inside)) return
    // Between two open sidebars, the finger's direction says which of them it pulls.
    val open = sides.entries.find { it.value.first in inside }?.let(::listOf) ?: if (beside.values.any(inside::contains)) sides.entries.toList() else emptyList()
    if (open.isNotEmpty()) {
      slides = open.mapNotNull { (tag, side) ->
        val (view, left) = side
        // What scrolls sideways itself keeps the finger, and a page decides about its own touches.
        if (inside.drop(inside.indexOf(view) + 1).any { it is WebView || it.canScrollHorizontally(if (left) 1 else -1) }) null
        else Slide(view, left, event.x, event.y, VelocityTracker.obtain().apply { addMovement(event) }) { slid(tag, it) }
      }
      return
    }
    val at = if (sheet == null) -1 else inside.indexOf(sheet)
    if (sheet == null || at < 0 || inside.drop(at + 1).any { it.canScrollVertically(-1) }) return
    pull = Pull(sheet, event.x, event.y, VelocityTracker.obtain().apply { addMovement(event) })
  }

  /** The views under a point, outermost first, following the topmost at every level; false when none takes touches. */
  private fun pathTo(view: View, x: Float, y: Float, path: MutableList<View>): Boolean {
    if (view.visibility != View.VISIBLE) return false
    val events = (view as? ReactPointerEventsView)?.pointerEvents
    if (events == PointerEvents.NONE) return false
    val inside = x >= 0 && y >= 0 && x < view.width && y < view.height
    val group = view as? ViewGroup
    // React Native lets Android draw a view's children outside it and clips them itself.
    val clips = group?.clipChildren != false || (view as? ReactOverflowView)?.overflow.let { it != null && it != "visible" }
    if (!inside && clips) return false
    path.add(view)
    if (group != null && events != PointerEvents.BOX_ONLY) for (index in group.childCount - 1 downTo 0) {
      val child = group.getChildAt(index)
      val point = floatArrayOf(x + group.scrollX - child.left, y + group.scrollY - child.top)
      if (!child.matrix.isIdentity) Matrix().also { child.matrix.invert(it) }.mapPoints(point)
      if (pathTo(child, point[0], point[1], path)) return true
    }
    if (inside && events != PointerEvents.BOX_NONE) return true
    path.removeAt(path.size - 1)
    return false
  }

  /** @return whether the touch belongs to the sheet rather than to its content. */
  fun touch(event: MotionEvent, cancel: () -> Unit): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN) { over = false; start(event); return false }
    if (over) return true
    // The first finger is the one that pulls: with it gone the pull is over, and the next one's place means nothing.
    if (event.actionMasked == MotionEvent.ACTION_POINTER_UP && event.actionIndex == 0 && (slides.any { it.dragging } || pull?.dragging == true)) {
      val up = MotionEvent.obtain(event.downTime, event.eventTime, MotionEvent.ACTION_UP, event.x, event.y, event.metaState)
      touch(up, cancel)
      up.recycle()
      over = true
      return true
    }
    if (slides.isNotEmpty()) {
      for (slide in slides) {
        val going = slide.touch(event, cancel)
        if (slide.dragging) {
          for (other in slides) if (other !== slide) other.drop()
          slides = listOf(slide)
          return true
        }
        if (!going) { slides = slides - slide; slide.drop() }
      }
      return false
    }
    val pull = pull ?: return false
    pull.velocity.addMovement(event)
    val density = pull.sheet.resources.displayMetrics.density
    when (event.actionMasked) {
      MotionEvent.ACTION_POINTER_DOWN -> if (!pull.dragging) { drop(); return false }
      MotionEvent.ACTION_MOVE -> {
        if (!pull.dragging) {
          val dx = event.x - pull.x
          val dy = event.y - pull.y
          if (abs(dx) < SLOP * density && abs(dy) < SLOP * density) return false
          if (dy <= abs(dx)) { drop(); return false }
          pull.dragging = true
          pull.origin = event.y
          pull.base = Motion.of(pull.sheet).grab()
          cancel()
        }
        val travel = pull.base + event.y - pull.origin
        val band = RUBBER_BAND * density
        pull.offset = if (travel < 0) -(1 - 1 / ((-travel * 0.55f) / band + 1)) * band else travel
        pull.last = event.eventTime
        Motion.of(pull.sheet).drag(pull.offset)
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
        if (!pull.dragging) { drop(); return false }
        pull.velocity.computeCurrentVelocity(1)
        val speed = if (event.eventTime - pull.last < STALE_MS) pull.velocity.yVelocity else 0f
        val height = pull.sheet.height.toFloat()
        val rests = pull.offset + speed * DECELERATION / (1 - DECELERATION)
        val closes = event.actionMasked == MotionEvent.ACTION_UP && pull.offset > 0 && rests > height / 2
        val motion = Motion.of(pull.sheet)
        if (closes) motion.release(height, speed, CLOSE_RESPONSE, stays = true)
        else motion.release(0f, if (pull.offset > 0) -speed else speed, SETTLE_RESPONSE, stays = false)
        drop()
        if (closes) released(tag)
      }
    }
    return pull.dragging
  }

  /** The window's callback with the sheet's gesture before it. */
  private inner class Taps(val inner: Window.Callback) : Window.Callback by inner {
    val sheets get() = this@Sheets
    override fun dispatchTouchEvent(event: MotionEvent): Boolean = touch(event) {
      val cancel = MotionEvent.obtain(event)
      cancel.action = MotionEvent.ACTION_CANCEL
      inner.dispatchTouchEvent(cancel)
      cancel.recycle()
    } || inner.dispatchTouchEvent(event)

    // Kotlin does not delegate an interface's default methods.
    override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>?, menu: Menu?, deviceId: Int) = inner.onProvideKeyboardShortcuts(data, menu, deviceId)
    override fun onPointerCaptureChanged(hasCapture: Boolean) = inner.onPointerCaptureChanged(hasCapture)
  }

  companion object {
    /** Finger travel, in points, before the gesture is read as a pull or as something else. */
    private const val SLOP = 6f
    /** UIScrollView's normal deceleration rate per millisecond. */
    private const val DECELERATION = 0.998f
    private const val STALE_MS = 60
    private const val RUBBER_BAND = 64f
    private const val CLOSE_RESPONSE = 0.38f
    private const val SETTLE_RESPONSE = 0.4f
  }
}

/** The picture inside the layers an image view keeps around it. */
private fun pictureIn(drawable: Drawable?): Drawable? = when (drawable) {
  is ArrayDrawable -> (0 until drawable.numberOfLayers).firstNotNullOfOrNull { pictureIn(drawable.getDrawable(it)) }
  is DrawableParent -> pictureIn(drawable.drawable)
  else -> drawable?.takeIf { it.intrinsicWidth > 0 && it.intrinsicHeight > 0 && !it.bounds.isEmpty }
}

/** A file's picture the way up it was taken, no larger in memory than its use at `side` pixels needs. Before Android 9 it lies as it was stored. */
private fun pictureAt(context: Context, address: Uri, side: Int): Bitmap {
  if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
    return context.contentResolver.openInputStream(address).use { BitmapFactory.decodeStream(it) } ?: throw IllegalArgumentException("This file is no picture.")
  }
  return ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, address)) { decoder, info, _ ->
    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
    decoder.setTargetSampleSize(max(1, min(info.size.width, info.size.height) / side))
  }
}

/** The average red, green and blue of a picture's lower half, from a drawing of it 16 pixels square. */
private fun lowerColour(picture: Drawable): List<Int> {
  val side = 16
  val small = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
  val bounds = picture.bounds
  val canvas = Canvas(small)
  canvas.scale(side.toFloat() / bounds.width(), side.toFloat() / bounds.height())
  canvas.translate(-bounds.left.toFloat(), -bounds.top.toFloat())
  // The view's own fade sets this again with its next frame.
  picture.alpha = 255
  picture.draw(canvas)
  val pixels = IntArray(side * side / 2)
  small.getPixels(pixels, 0, side, 0, side / 2, side, side / 2)
  return listOf(pixels.sumOf { Color.red(it) }, pixels.sumOf { Color.green(it) }, pixels.sumOf { Color.blue(it) }).map { it / pixels.size }
}

/** Moves, fades, blurs and masks mounted views on the UI thread and the GPU; JavaScript only starts a movement. */
class MotionModule : Module() {
  private val main = Handler(Looper.getMainLooper())
  private val scrolls = Scrolls { appContext.findView<View>(it) }
  private val orders = Orders({ appContext.findView<View>(it) }, { Motion.known(it)?.apply(Ticker.now()) })
  private val sheets = Sheets({ sendEvent("onSheetClosed", mapOf("tag" to it)) }) { tag, phase -> sendEvent("onSlide", mapOf("tag" to tag, "phase" to phase)) }
  private var listening = false

  override fun definition() = ModuleDefinition {
    Name("AevenMotion")
    allowManyRequests { appContext.reactContext }

    Events("onSheetClosed", "onSlide", "onFolded")

    // Android keeps the state of every view of an app that leaves the screen, and ends the app when that grows past its
    // limit, which a long conversation does. The app always starts without it.
    OnActivityEntersBackground { appContext.currentActivity?.findViewById<View>(android.R.id.content)?.isSaveFromParentEnabled = false }

    View(BackdropSource::class) {}
    View(Backdrop::class) {
      Prop("target") { view: Backdrop, tag: Int -> view.setTarget(tag) }
      Prop("sigma") { view: Backdrop, points: Float -> view.setSigma(points) }
      Prop("ground") { view: Backdrop, color: Int -> view.setGround(color) }
      Prop("radius") { view: Backdrop, points: Float -> view.setRadius(points) }
      Prop("share") { view: Backdrop, part: Float -> view.setShare(part) }
    }

    Constants("canBlur" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S), "canFold" to true, "canSlide" to true, "canInk" to true, "canFollowCaret" to true, "canRide" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R))

    Function("carry") { given: String ->
      listen()
      val list = JSONArray(given)
      for (at in 0 until list.length()) {
        val entry = list.getJSONArray(at)
        val tag = entry.getInt(0)
        val value = entry.optJSONObject(2)
        orders.give(tag, when (entry.getString(1)) {
          "move" -> Move(value!!).let { move -> { view -> Motion.of(view).take(tag, move) } }
          "stick" -> { view -> Sticky.set(view, value) }
          "fold" -> { val open = value!!.getBoolean("open"); val timing = Timing(value.getJSONObject("timing")); { view -> Fold.of(view).take(open, timing) } }
          "ink" -> { view -> value?.let { Ink.fade(view, it.getInt("id"), it.getDouble("ms"), it.getDouble("delay")) } }
          "keep" -> scrolls::keep
          "caret" -> { view -> (view as? EditText)?.let { field -> Caret.set(field, value?.let { (it.getDouble("edge") * field.resources.displayMetrics.density).roundToInt() }) } }
          "ride" -> { view -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Rider.set(view, value != null) }
          "slide" -> { view -> sheets.side(tag, view, value?.getString("side")) }
          else -> value?.let(::Mask).let { mask -> { view ->
            val effects = Effects.of(view)
            effects.mask = mask
            effects.run(view)
            effects.apply(view)
          } }
        })
      }
      orders.flush()
    }

    // The engine has no `Intl.DisplayNames`; the system knows the names.
    Function("languageName") { code: String, reader: String ->
      Locale.forLanguageTag(code).getDisplayName(Locale.forLanguageTag(reader))
    }

    // An activity that a notification or a link opened is ended by the system's own Back.
    Function("putAway") {
      val activity = appContext.currentActivity
      main.post { activity?.moveTaskToBack(true) }
      activity != null
    }

    // The keyboard goes, whichever view has the keys: React Native knows its own fields only, not a terminal or a page.
    Function("dropKeys") {
      main.post {
        // The window is asked, because a view can have lost its focus and left the keyboard up.
        appContext.currentActivity?.let { activity ->
          (activity.getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager).hideSoftInputFromWindow(activity.window.decorView.windowToken, 0)
          activity.currentFocus?.clearFocus()
        }
      }
      Unit
    }

    Function("flip") { left: Boolean ->
      main.post { sheets.flip(left) }
      Unit
    }

    Function("sheet") { tag: Int, pulls: Boolean ->
      listen()
      if (pulls) {
        orders.give(tag) { view -> sheets.set(tag, view) }
        orders.flush()
      } else {
        main.post { sheets.clear(tag) }
      }
      Unit
    }

    Function("codeField") { tag: Int, columns: Int ->
      orders.give(tag) { view -> (view as? EditText)?.let { TabStops.give(it, columns) } }
      orders.flush()
      Unit
    }

    AsyncFunction("lowerColour") { tag: Int ->
      pictureIn(appContext.findView<ImageView>(tag)?.drawable)?.let { lowerColour(it) }
    }.runOnQueue(Queues.MAIN)

    // The middle square of a picture on white, as a PNG without transparency, in a file of its own.
    AsyncFunction("square") { address: String, side: Int ->
      val context = appContext.reactContext ?: throw IllegalStateException("The app is closing.")
      val picture = pictureAt(context, Uri.parse(address), side)
      val icon = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
      val edge = min(picture.width, picture.height)
      val left = (picture.width - edge) / 2
      val top = (picture.height - edge) / 2
      Canvas(icon).apply {
        drawColor(Color.WHITE)
        drawBitmap(picture, Rect(left, top, left + edge, top + edge), Rect(0, 0, side, side), Paint(Paint.FILTER_BITMAP_FLAG))
      }
      icon.setHasAlpha(false)
      val file = File.createTempFile("square-", ".png", context.cacheDir)
      file.outputStream().use { icon.compress(Bitmap.CompressFormat.PNG, 100, it) }
      Uri.fromFile(file).toString()
    }

    Function("rest") { hide: List<Int>, show: List<Int> ->
      main.post {
        for (tag in show) appContext.findView<View>(tag)?.let { Resting.wake(it) }
        for (tag in hide) appContext.findView<View>(tag)?.let { Resting.rest(it, tag) }
      }
      Unit
    }

    Function("glide") { tag: Int, y: Double, floor: Boolean, ms: Double, holes: List<Double> ->
      listen()
      main.post {
        val view = appContext.findView<View>(tag) as? ReactScrollView ?: return@post
        sheets.watch(view)
        val density = view.resources.displayMetrics.density
        scrolls.glide(view, (y * density).roundToInt(), floor, ms, Glide.holesOf(holes, density))
      }
      Unit
    }

    Function("glidePast") { tag: Int, holes: List<Double> ->
      main.post {
        val view = appContext.findView<View>(tag) as? ReactScrollView ?: return@post
        Glide.pass(view, Glide.holesOf(holes, view.resources.displayMetrics.density))
      }
      Unit
    }

    Function("scrollAcross") { tag: Int, x: Double, content: Double ->
      listen()
      main.post {
        val density = appContext.reactContext?.resources?.displayMetrics?.density ?: return@post
        scrolls.scrollAcross(tag, (x * density).roundToInt(), (content * density).roundToInt())
      }
      Unit
    }

    Function("scroll") { tag: Int, y: Double?, by: Double, content: Double ->
      listen()
      main.post {
        val view = appContext.findView<View>(tag) as? ReactScrollView ?: return@post
        val density = view.resources.displayMetrics.density
        scrolls.scroll(view, if (y == null) -1 else (y * density).roundToInt(), (by * density).roundToInt(), (content * density).roundToInt())
      }
      Unit
    }
  }

  @OptIn(UnstableReactNativeAPI::class)
  private fun listen() {
    if (listening) return
    Fold.ended = { sendEvent("onFolded", mapOf("tag" to it)) }
    val context = appContext.reactContext as? ReactContext ?: return
    val manager = UIManagerHelper.getUIManager(context, UIManagerType.FABRIC) ?: return
    manager.addUIManagerEventListener(orders)
    manager.addUIManagerEventListener(scrolls)
    (manager as? FabricUIManager)?.let(Ink::register)
    listening = true
  }
}
