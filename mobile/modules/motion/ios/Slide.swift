import UIKit
import WebKit

/// The time of a movement whose pace a finger sets. All transitions ordered while it pulls run by this clock, which
/// stands where the pulled view is under the finger, so whatever moves and fades along does so in step.
final class Scrub {
  /// The pull under way.
  static var current: Scrub?
  private static let catchUpMs = 80.0
  weak var view: UIView?
  /// How far the finger has taken the view, as a share of its way.
  var share = 0.0
  private var timing: Timing?
  private var begun = 0.0
  private var left = -1.0
  private var since = 0.0
  private var runs = false
  var held: Bool { !runs }

  init(_ view: UIView) { self.view = view }

  /// The pulled view's own transition, which says when it is where.
  func lead(_ timing: Timing) {
    if self.timing != nil { return }
    self.timing = timing
    begun = nowMs()
  }

  func elapsed(_ now: Double) -> Double {
    guard let timing = timing else { return 0 }
    if runs {
      if left < 0 { left = under(timing, share); since = now }
      return left + max(0, now - since)
    }
    // The transitions arrive a moment after the pull began: they catch up with the finger instead of jumping to it.
    return under(timing, share * min(1, max(0, now - begun) / Scrub.catchUpMs))
  }

  /// How far a fade that ends at a time is. It goes as far as the finger, as the view covers most of its way in a small
  /// part of its time; let go, it goes evenly on to its end.
  func faded(_ now: Double, _ end: Double) -> Double {
    let time = elapsed(now)
    if !runs { return share * min(1, max(0, now - begun) / Scrub.catchUpMs) }
    return time >= end ? 1 : share + (1 - share) * (time - left) / (end - left)
  }

  /// The time at which the view has covered a share of its way; never quite the end, as the finger can go back.
  private func under(_ timing: Timing, _ share: Double) -> Double {
    var low = 0.0, high = 0.999
    for _ in 0..<14 {
      let middle = (low + high) / 2
      if timing.curve(middle) < share { low = middle } else { high = middle }
    }
    return timing.delayMs + timing.ms * low
  }

  /// The finger has let go: the time goes on by itself from here.
  func run() { runs = true }
}

/// Lets a finger pull a sidebar to its side. JavaScript orders the sidebar's closing as the pull starts; the finger sets
/// its pace. The gesture belongs to the window: that closing rearranges the views under the finger, and one of a view
/// taken out for that would end there.
final class Slides: NSObject, UIGestureRecognizerDelegate {
  private struct Side { weak var view: UIView?; let tag: Int; let way: Double }
  private let told: (Int, String) -> Void
  /// The open sidebars.
  private var sides: [Int: Side] = [:]
  private var pull: (side: Side, scrub: Scrub, width: Double)?
  private var next: Side?
  private let windows = NSHashTable<UIWindow>.weakObjects()
  /// How long, in milliseconds, a finger's speed counts on after it lets go.
  private static let coast = 200.0

  init(told: @escaping (Int, String) -> Void) { self.told = told }

  func side(_ tag: Int, _ view: UIView, _ side: String?) {
    guard let side = side else { sides[tag] = nil; return }
    sides[tag] = Side(view: view, tag: tag, way: side == "left" ? -1 : 1)
    guard let window = view.window, !windows.contains(window) else { return }
    windows.add(window)
    let made = UIPanGestureRecognizer(target: self, action: #selector(pulled(_:)))
    made.maximumNumberOfTouches = 1
    made.delegate = self
    window.addGestureRecognizer(made)
  }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard let pan = recognizer as? UIPanGestureRecognizer, let window = pan.view, pull == nil else { return false }
    let speed = pan.velocity(in: window)
    var inside: [UIView] = []
    var at = window.hitTest(pan.location(in: window), with: nil)
    while let view = at {
      if let side = sides[view.tag], side.view === view {
        if Double(speed.x) * side.way <= abs(Double(speed.y)) { return false }
        // What scrolls sideways itself keeps the finger, and a page decides about its own touches.
        if inside.contains(where: { $0 is WKWebView || scrolls($0, side.way) }) { return false }
        next = side
        return true
      }
      inside.append(view)
      at = view.superview
    }
    return false
  }

  private func scrolls(_ view: UIView, _ way: Double) -> Bool {
    guard let scroller = view as? UIScrollView, scroller.isScrollEnabled else { return false }
    let inset = scroller.adjustedContentInset
    let end = scroller.contentSize.width + inset.right - scroller.bounds.width
    return way < 0 ? scroller.contentOffset.x < end - 1 : scroller.contentOffset.x > 1 - inset.left
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

  @objc private func pulled(_ pan: UIPanGestureRecognizer) {
    if pan.state == .began, let side = next, let view = side.view {
      let scrub = Scrub(view)
      pull = (side, scrub, max(1, Double(view.bounds.width)))
      Scrub.current = scrub
      cancelOthers(view, pan)
      told(side.tag, "start")
    }
    next = nil
    guard let (side, scrub, width) = pull else { return }
    let travel = Double(pan.translation(in: pan.view).x) * side.way
    switch pan.state {
    case .began, .changed:
      scrub.share = min(max(travel / width, 0), 1)
    case .ended, .cancelled, .failed:
      pull = nil
      Scrub.current = nil
      let speed = Double(pan.velocity(in: pan.view).x) * side.way / 1000
      let closes = pan.state == .ended && travel + speed * Slides.coast > width / 2
      if closes { scrub.run() }
      // What JavaScript does not send back goes on to its end.
      else { DispatchQueue.main.asyncAfter(deadline: .now() + 1) { scrub.run() } }
      told(side.tag, closes ? "close" : "open")
    default: break
    }
  }
}

/// Everything else that follows a gesture's finger lets go of it: a scroller inside, and React Native's own touches.
func cancelOthers(_ view: UIView, _ pan: UIPanGestureRecognizer) {
  var inside = view.hitTest(pan.location(in: view), with: nil)
  while let at = inside, at !== view {
    if let scroller = at as? UIScrollView { scroller.panGestureRecognizer.isEnabled = false; scroller.panGestureRecognizer.isEnabled = true }
    inside = at.superview
  }
  var around: UIView? = view
  while let at = around {
    for other in at.gestureRecognizers ?? [] where other !== pan && NSStringFromClass(type(of: other)).contains("TouchHandler") {
      other.isEnabled = false
      other.isEnabled = true
    }
    around = at.superview
  }
}
