package io.aeven.motion

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Outline
import android.graphics.Rect
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.ViewTreeObserver
import android.webkit.WebView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.ceil

/** Older systems have no blur a view can use. */
private val BLURS = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

/**
 * A layer of the app that a [Backdrop] over it shows blurred. It draws its children into a node of their own, which the
 * screen and the backdrops share, so nothing in it is drawn twice.
 */
@SuppressLint("ViewConstructor")
class BackdropSource(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  internal val node: RenderNode? = if (BLURS) RenderNode("backdrop source") else null

  override fun dispatchDraw(canvas: Canvas) {
    if (node == null || !canvas.isHardwareAccelerated) return super.dispatchDraw(canvas)
    node.setPosition(0, 0, width, height)
    val recording = node.beginRecording()
    try {
      super.dispatchDraw(recording)
    } finally {
      node.endRecording()
    }
    canvas.drawRenderNode(node)
  }
}

/** Whether a web page shows in a view. */
private fun showsPage(view: View): Boolean = view.visibility == View.VISIBLE && when (view) {
  is WebView -> view.getGlobalVisibleRect(Rect())
  is ViewGroup -> (0 until view.childCount).any { showsPage(view.getChildAt(it)) }
  else -> false
}

/**
 * `backdrop-filter: blur()`: the part of a [BackdropSource] behind this view, blurred on the GPU. The view must not lie in
 * that source. The picture is only as large as the view and as fine as its blur can show, and the GPU keeps it until
 * something in the source changes or this view moves over it.
 *
 * A web page can be drawn in one place only: shown here as well, it goes blank. A popup over one blurs a picture of the
 * window as it was before the popup.
 */
@SuppressLint("ViewConstructor")
class Backdrop(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val node: RenderNode? = if (BLURS) RenderNode("backdrop").apply { setUseCompositingLayer(true, null) } else null
  private var source: BackdropSource? = null
  private var target = 0
  private var sigma = 0f
  /** The corner in pixels, and as a share of the view's sides. */
  private var radius = 0f
  private var share = 0f
  private var ground = Color.TRANSPARENT
  /** Pixels of the screen to one of the picture, each way. */
  private var coarse = 1f
  /** How far the picture goes on beyond the view, for the blur at its edge. */
  private var margin = 0
  /** Where the source's corner lies from this view's; NaN while nothing is recorded. */
  private var x = Float.NaN
  private var y = Float.NaN
  /** Whether this view lies over the whole window, as a popup does. */
  private var over = false
  private var pictured = false
  private var picture: Bitmap? = null
  private var watched: ViewTreeObserver? = null
  private val watch = ViewTreeObserver.OnPreDrawListener { follow(); true }

  init {
    setWillNotDraw(false)
    outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, maxOf(radius, minOf(view.width, view.height) * share))
    }
  }

  fun setTarget(tag: Int) {
    target = tag
    source = null
    forget()
  }

  /** @param points the standard deviation CSS states. */
  fun setSigma(points: Float) {
    sigma = points * resources.displayMetrics.density
    coarse = (sigma / 3).coerceIn(1f, 8f)
    margin = ceil(sigma * 2).toInt()
    if (BLURS) {
      // Skia's relation between a blur's radius and its deviation.
      val size = (sigma / coarse - 0.5f) / 0.57735f
      node?.setRenderEffect(if (size > 0) RenderEffect.createBlurEffect(size, size, Shader.TileMode.CLAMP) else null)
    }
    forget()
  }

  fun setRadius(points: Float) {
    radius = points * resources.displayMetrics.density
    round()
  }

  /** @param part the corner as a share of the view's shorter side. */
  fun setShare(part: Float) {
    share = part
    round()
  }

  private fun round() {
    clipToOutline = radius > 0 || share > 0
    invalidateOutline()
  }

  fun setOver(whole: Boolean) { over = whole }

  /** @param color what the page shows where the source has nothing. */
  fun setGround(color: Int) {
    ground = color
    forget()
  }

  private fun forget() {
    x = Float.NaN
    invalidate()
  }

  /** Before each frame: record the picture anew if this view lies elsewhere over its source than it did. */
  private fun follow() {
    val node = node ?: return
    if (width == 0 || height == 0) return
    val source = source ?: (appContext.findView<View>(target) as? BackdropSource)?.also { source = it } ?: return
    val shared = source.node ?: return
    // A popup grows into place. Its picture is the one of where it comes to rest, so its scale is left out.
    var left = 0f
    var top = 0f
    var at: View? = this
    while (at != null) {
      left += at.left + at.translationX - at.scrollX
      top += at.top + at.translationY - at.scrollY
      at = at.parent as? View
    }
    at = source
    while (at != null) {
      left -= at.left + at.translationX - at.scrollX
      top -= at.top + at.translationY - at.scrollY
      at = at.parent as? View
    }
    if (left == x && top == y) return
    if (over && !pictured && x.isNaN() && picture == null && showsPage(source)) photograph()
    x = left
    y = top
    node.setPosition(0, 0, ceil((width + 2 * margin) / coarse).toInt(), ceil((height + 2 * margin) / coarse).toInt())
    val canvas = node.beginRecording()
    try {
      canvas.drawColor(ground)
      canvas.scale(1 / coarse, 1 / coarse)
      canvas.translate(margin - left, margin - top)
      if (!pictured) canvas.drawRenderNode(shared)
      else picture?.let { canvas.drawBitmap(it, null, Rect(0, 0, source.width, source.height), null) }
    } finally {
      node.endRecording()
    }
    invalidate()
  }

  /** Take the picture from the window's last frame, in which this view does not show yet. */
  private fun photograph() {
    val window = (appContext.currentActivity as? Activity)?.window ?: return
    val whole = window.decorView
    val bitmap = Bitmap.createBitmap(ceil(whole.width / coarse).toInt(), ceil(whole.height / coarse).toInt(), Bitmap.Config.ARGB_8888)
    pictured = true
    PixelCopy.request(window, bitmap, { result ->
      if (result == PixelCopy.SUCCESS && pictured) {
        picture = bitmap
        forget()
      }
    }, Handler(Looper.getMainLooper()))
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    if (node?.hasDisplayList() != true || !canvas.isHardwareAccelerated) return
    canvas.save()
    canvas.clipRect(0, 0, width, height)
    canvas.translate(-margin.toFloat(), -margin.toFloat())
    canvas.scale(coarse, coarse)
    canvas.drawRenderNode(node)
    canvas.restore()
  }

  override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
    super.onSizeChanged(width, height, oldWidth, oldHeight)
    forget()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (node != null) watched = viewTreeObserver.also { it.addOnPreDrawListener(watch) }
  }

  override fun onDetachedFromWindow() {
    watched?.takeIf { it.isAlive }?.removeOnPreDrawListener(watch)
    watched = null
    source = null
    pictured = false
    picture = null
    x = Float.NaN
    node?.discardDisplayList()
    super.onDetachedFromWindow()
  }
}
