package io.aeven.motion

import android.view.View
import android.view.ViewTreeObserver
import java.util.WeakHashMap

/**
 * Rows of a long list that lie far from the reader. The system walks every view of a scroller before each frame, also
 * those off the screen, so a long chat costs each frame a share of its time. A resting row is left out of that walk and
 * keeps its place and its content.
 */
internal object Resting {
  /** A resting view and the tag it had when it came to rest: a view that is used again for another element has another. */
  private val views = WeakHashMap<View, Int>()
  private var watched: ViewTreeObserver? = null
  private val watch = ViewTreeObserver.OnPreDrawListener { hold(); true }

  fun rest(view: View, tag: Int) {
    views[view] = tag
    place(view, HashMap())
    if (watched?.isAlive != true) watched = view.viewTreeObserver.also { it.addOnPreDrawListener(watch) }
  }

  fun wake(view: View) {
    if (views.remove(view) != null) view.visibility = View.VISIBLE
  }

  /**
   * Before each frame. React Native shows a view again whenever it lays it out, and a scroll the app has not heard of
   * yet may bring a resting row close: within a screen of the window it is shown whatever the app last said.
   */
  private fun hold() {
    if (views.isEmpty()) {
      watched?.takeIf { it.isAlive }?.removeOnPreDrawListener(watch)
      watched = null
      return
    }
    val tops = HashMap<View, Float>()
    val each = views.entries.iterator()
    while (each.hasNext()) {
      val entry = each.next()
      val view = entry.key
      if (view.id != entry.value) each.remove()
      else if (!view.isAttachedToWindow) { each.remove(); view.visibility = View.VISIBLE }
      else place(view, tops)
    }
  }

  private fun place(view: View, tops: HashMap<View, Float>) {
    val parent = view.parent as? View ?: return
    val top = tops.getOrPut(parent) { topOf(parent) } - parent.scrollY + view.top + view.translationY
    val screen = view.rootView.height
    val wanted = if (top + view.height > -screen && top < 2 * screen) View.VISIBLE else View.INVISIBLE
    if (view.visibility != wanted) view.visibility = wanted
  }

  /** Where a view's top edge lies in the window. */
  private fun topOf(view: View): Float {
    var top = 0f
    var at: View? = view
    while (at != null) {
      top += at.top + at.translationY
      at = (at.parent as? View)?.also { top -= it.scrollY }
    }
    return top
  }
}
