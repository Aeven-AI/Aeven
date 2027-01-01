package io.aeven.motion

import android.view.View
import android.view.ViewTreeObserver
import android.widget.EditText
import com.facebook.react.views.scroll.ReactScrollView
import java.lang.ref.WeakReference
import java.util.WeakHashMap
import kotlin.math.max
import kotlin.math.min

/**
 * Keeps the caret of a field that grows inside a scroller in sight, as a browser does. The app's scrollers do not scroll
 * to what a field asks for (`scrollsChildToFocus`), and a field that is as tall as its text has nothing to scroll itself.
 *
 * It looks before each frame, so the scroller moves in the frame that draws the longer text, and moves only when the
 * caret, the text or a height has changed: a reader who scrolls away from the caret stays there.
 */
internal class Caret private constructor(field: EditText, private val edge: Int) : ViewTreeObserver.OnPreDrawListener, View.OnAttachStateChangeListener {
  /** The caret's line from [top] to [bottom] in the scroller's content. Android lays the lines out some time after it takes the text. */
  private data class Place(val at: Int, val length: Int, val top: Int, val bottom: Int, val content: Int, val room: Int, val focused: Boolean)

  private val held = WeakReference(field)
  private val tag = field.id
  private var watched: ViewTreeObserver? = null
  private var last: Place? = null
  /** Whether the text changed since the field lost the focus: only then is its end followed. */
  private var arrived = false
  /** Where the scroller stood after the last look; anywhere else now, and the reader has scrolled it. */
  private var stood: Int? = null

  init {
    field.addOnAttachStateChangeListener(this)
    if (field.isAttachedToWindow) onViewAttachedToWindow(field)
  }

  override fun onViewAttachedToWindow(view: View) { watched = view.viewTreeObserver.also { it.addOnPreDrawListener(this) } }
  override fun onViewDetachedFromWindow(view: View) {
    watched?.takeIf { it.isAlive }?.removeOnPreDrawListener(this)
    watched = null
  }

  private fun stop(field: EditText) {
    field.removeOnAttachStateChangeListener(this)
    onViewDetachedFromWindow(field)
    fields.remove(field)
  }

  override fun onPreDraw(): Boolean {
    val field = held.get() ?: return true
    // React Native hands the view of an unmounted field to a new one.
    if (field.id != tag) stop(field) else follow(field)
    return true
  }

  private fun follow(field: EditText) {
    val layout = field.layout ?: return
    var y = field.top + field.totalPaddingTop - field.scrollY
    var box = field.parent as? View
    while (box != null && box !is ReactScrollView) {
      y += box.top
      box = box.parent as? View
    }
    val scroller = box as? ReactScrollView ?: return
    // Text that arrives in a field nobody types in, such as dictated words, is added at its end.
    val at = if (field.isFocused) field.selectionEnd.coerceIn(0, layout.text.length) else layout.text.length
    val content = scroller.getChildAt(0)?.height ?: 0
    val line = layout.getLineForOffset(at)
    val top = y + layout.getLineTop(line)
    val bottom = y + layout.getLineBottom(line)
    val place = Place(at, layout.text.length, top, bottom, content, scroller.height, field.isFocused)
    val before = last
    if (stood != null && stood != scroller.scrollY) arrived = false
    stood = scroller.scrollY
    if (place == before) return
    last = place
    arrived = !field.isFocused && (arrived || before == null || before.length != place.length)
    if (!field.isFocused && !arrived) return
    val end = max(0, content - scroller.height)
    if (end == 0) return
    val clear = min(edge, max(0, (scroller.height - (bottom - top)) / 2))
    val now = scroller.scrollY
    val next = when {
      bottom + clear > now + scroller.height -> bottom + clear - scroller.height
      top - clear < now -> top - clear
      else -> now
    }.coerceIn(0, end)
    if (next != now) scroller.scrollTo(scroller.scrollX, next)
    stood = scroller.scrollY
  }

  companion object {
    private val fields = WeakHashMap<EditText, Caret>()

    /** @param edge how far from the scroller's edges the caret's line stays, in pixels; null lets the field go. */
    fun set(field: EditText, edge: Int?) {
      fields[field]?.stop(field)
      if (edge != null) fields[field] = Caret(field, edge)
    }
  }
}
