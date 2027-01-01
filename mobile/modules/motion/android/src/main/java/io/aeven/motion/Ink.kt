package io.aeven.motion

import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.os.SystemClock
import android.text.TextPaint
import android.text.style.CharacterStyle
import android.view.Choreographer
import android.view.View
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.fabric.FabricUIManager
import com.facebook.react.views.text.internal.span.TextEffectSpan
import java.util.WeakHashMap
import java.util.concurrent.ConcurrentHashMap

/**
 * Words that fade in inside a paragraph. The paragraph's own drawing asks each word's span for its strength, so a fade
 * takes one drawing of that text per frame: no layout, no commit, no JavaScript. React Native makes the spans anew with
 * every change of the paragraph, so a word is known by its number. A word nobody ordered a fade for is drawn in full.
 */
internal object Ink : Choreographer.FrameCallback {
  private const val EFFECT = "aevenInk"

  private class Fade(val start: Long, val ms: Double) { fun share(now: Long) = ((now - start) / ms).coerceIn(0.0, 1.0) }

  private val fades = ConcurrentHashMap<Int, Fade>()
  /** The paragraphs with fading words, and until when. */
  private val drawn = WeakHashMap<View, Long>()
  private var runs = false
  /** One filter per strength: every fading word asks for one with each frame. */
  private val filters = arrayOfNulls<PorterDuffColorFilter>(256)

  private class Word(private val id: Int) : CharacterStyle(), TextEffectSpan {
    override fun updateDrawState(paint: TextPaint) {
      val fade = fades[id] ?: return
      // The span that sets the colour comes after this one and would undo an alpha; a filter holds whatever the colour.
      val strength = (fade.share(SystemClock.uptimeMillis()) * 255).toInt()
      paint.colorFilter = filters[strength] ?: PorterDuffColorFilter(strength shl 24, PorterDuff.Mode.DST_IN).also { filters[strength] = it }
    }
  }

  /** Tell React Native of the effect. It keeps the text it made to measure a paragraph, so its own registry has to know it. */
  @OptIn(UnstableReactNativeAPI::class)
  fun register(fabric: FabricUIManager) {
    fabric.textEffectRegistry.register(EFFECT) { props -> Word(props?.getInt("id") ?: 0) }
  }

  /**
   * Fade a word in from now, and draw its paragraph on every frame until the word stands in full.
   * @param view the paragraph.
   * @param id the word's number.
   * @param ms how long the fade takes.
   * @param delay how long the word stays unseen before.
   */
  fun fade(view: View, id: Int, ms: Double, delay: Double) {
    val start = SystemClock.uptimeMillis() + delay.toLong()
    fades[id] = Fade(start, ms)
    drawn[view] = maxOf(drawn[view] ?: 0, start + ms.toLong())
    view.invalidate()
    if (runs) return
    runs = true
    Choreographer.getInstance().postFrameCallback(this)
  }

  override fun doFrame(frameTimeNanos: Long) {
    val now = SystemClock.uptimeMillis()
    fades.entries.removeAll { it.value.share(now) >= 1 }
    val views = drawn.entries.iterator()
    while (views.hasNext()) {
      val (view, end) = views.next()
      view.invalidate()
      if (now >= end) views.remove()
    }
    runs = drawn.isNotEmpty()
    if (runs) Choreographer.getInstance().postFrameCallback(this)
  }
}
