package io.aeven.motion

import android.text.Editable
import android.text.Spanned
import android.text.TextWatcher
import android.text.style.TabStopSpan
import android.text.style.UpdateLayout
import android.widget.EditText
import java.lang.ref.WeakReference
import java.util.WeakHashMap
import kotlin.math.roundToInt

private open class Stop(private val at: Int) : TabStopSpan {
  override fun getTabStop(): Int = at
}

/** The last stop of a set: a layout reads its stops again when this one comes. */
private class LastStop(at: Int) : Stop(at), UpdateLayout

/**
 * Tab stops every `columns` blanks of a field's own font. Android puts one every 20 px unless the text carries its
 * stops, and React Native replaces the text, and with it the stops, at each change it makes.
 */
internal class TabStops(private val field: EditText, private val columns: Int) : TextWatcher {
  fun set(text: Editable) {
    if (text.indexOf('\t') < 0 || text.getSpans(0, text.length, LastStop::class.java).isNotEmpty()) return
    for (stop in text.getSpans(0, text.length, Stop::class.java)) text.removeSpan(stop)
    val step = field.paint.measureText(" ".repeat(columns))
    for (stop in 1..STOPS) {
      val at = (stop * step).roundToInt()
      text.setSpan(if (stop == STOPS) LastStop(at) else Stop(at), 0, text.length, Spanned.SPAN_INCLUSIVE_INCLUSIVE)
    }
  }

  override fun beforeTextChanged(text: CharSequence, start: Int, count: Int, after: Int) = Unit
  override fun onTextChanged(text: CharSequence, start: Int, before: Int, count: Int) = Unit
  override fun afterTextChanged(text: Editable) { set(text) }

  companion object {
    /** Android reads stops one by one; past the last of these a tab falls back to the platform's width. */
    private const val STOPS = 128
    /** The field holds its stops as a listener; held strongly here they would keep the field, which they know. */
    private val fields = WeakHashMap<EditText, WeakReference<TabStops>>()

    /** Gives a field its stops, or with no columns takes them away. */
    fun give(field: EditText, columns: Int) {
      fields.remove(field)?.get()?.let { field.removeTextChangedListener(it) }
      if (columns <= 0) return
      val stops = TabStops(field, columns)
      fields[field] = WeakReference(stops)
      field.addTextChangedListener(stops)
      field.text?.let { stops.set(it) }
    }
  }
}
