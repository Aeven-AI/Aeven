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
  /// Whether what it sets the pace of starts with the finger, and has nothing to catch up on.
  private let direct: Bool
  var held: Bool { !runs }

  init(_ view: UIView, direct: Bool = false) { self.view = view; self.direct = direct }

  private func caught(_ now: Double) -> Double { direct ? 1 : min(1, max(0, now - begun) / Scrub.catchUpMs) }

  /// The pulled view's own transition, which says when it is where.
  func lead(_ timing: Timing) {
    if self.timing != nil { return }
    self.timing = timing
    begun = nowMs()
    // What moves with the view is ordered together with it. Anything ordered later in the pull keeps its own time.
    DispatchQueue.main.asyncAfter(deadline: .now() + Scrub.catchUpMs / 1000) { [weak self] in if let own = self, Scrub.current === own { Scrub.current = nil } }
  }

  func elapsed(_ now: Double) -> Double {
    guard let timing = timing else { return 0 }
    if runs {
      if left < 0 { left = under(timing, share); since = now }
      return left + max(0, now - since)
    }
    // The transitions arrive a moment after the pull began: they catch up with the finger instead of jumping to it.
    return under(timing, share * caught(now))
  }

  /// How far a fade that ends at a time is. It is through when the finger has taken the view as far as the view's own
  /// transition has it at that time: a fade as long as the slide follows the finger all the way, and what is gone in the
  /// slide's first moments is gone after the first part of the pull. Let go, it goes evenly on to its end.
  func faded(_ now: Double, _ end: Double) -> Double {
    let time = elapsed(now)
    var reach = 1.0
    if let timing = timing, timing.ms > 0 { reach = timing.curve(min(1, max(0, (end - timing.delayMs) / timing.ms))) }
    let pulled = reach <= 0 ? 1 : min(1, share / reach)
    if !runs { return pulled * caught(now) }
    return time >= end ? 1 : pulled + (1 - pulled) * (time - left) / (end - left)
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

/// Lets a finger pull a sidebar to its side. The sidebar and all that came with it go back the way they came; JavaScript
/// hears of it when the sidebar is closed. Where that way is not known, as for a sidebar that was open from the start,
/// JavaScript orders the closing as the pull begins and the finger sets its pace. The gesture belongs to the window: that closing rearranges the views under the finger, and one of a view
/// taken out for that would end there.
final class Slides: NSObject, UIGestureRecognizerDelegate {
  private struct Side { weak var view: UIView?; let tag: Int; let way: Double }
  private let told: (Int, String) -> Void
  /// The open sidebars.
  private var sides: [Int: Side] = [:]
  /// What lies beside an open sidebar, from where a finger can pull it as well.
  private var beside: [Int: Side] = [:]
  /// The sidebar last closed on the left and on the right.
  private var shut: [Bool: Side] = [:]
  private var pull: (side: Side, scrub: Scrub, width: Double, moved: [Returning]?)?
  private var next: Side?
  private let windows = NSHashTable<UIWindow>.weakObjects()
  private var pans: [UIPanGestureRecognizer] = []
  /// How long, in milliseconds, a finger's speed counts on after it lets go.
  private static let coast = 200.0

  init(told: @escaping (Int, String) -> Void) { self.told = told }

  /// A reload of the app makes new ones: the window must not keep a gesture that answers to nobody.
  deinit {
    let pans = self.pans
    DispatchQueue.main.async { for pan in pans { pan.view?.removeGestureRecognizer(pan) } }
  }

  func side(_ tag: Int, _ view: UIView, _ side: String?) {
    guard let side = side else {
      if let gone = sides.removeValue(forKey: tag) { shut[gone.way < 0] = gone }
      beside[tag] = nil
      return
    }
    let one = Side(view: view, tag: tag, way: side == "left" ? -1 : 1)
    if side == "beside" { beside[tag] = one } else { sides[tag] = one }
    guard let window = view.window, !windows.contains(window) else { return }
    windows.add(window)
    let made = UIPanGestureRecognizer(target: self, action: #selector(pulled(_:)))
    made.maximumNumberOfTouches = 1
    made.delegate = self
    window.addGestureRecognizer(made)
    pans.append(made)
  }

  /// A tap on a sidebar's button: open or close it the way it last closed or opened, now. JavaScript comes after with the
  /// same change; where it does not, the sidebar goes back.
  func flip(_ left: Bool) {
    guard pull == nil, let view = (sides.values.first { ($0.way < 0) == left && $0.view?.window != nil } ?? shut[left])?.view, view.window != nil,
          let moved = Turned.back(view) else { return }
    comeBack(moved)
  }

  /// What JavaScript does not follow comes back.
  private func comeBack(_ moved: [Returning]) {
    let now = nowMs()
    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { for item in moved { item.comeBack(now) } }
  }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard let pan = recognizer as? UIPanGestureRecognizer, let window = pan.view, pull == nil else { return false }
    let speed = pan.velocity(in: window)
    var inside: [UIView] = []
    var at = window.hitTest(pan.location(in: window), with: nil)
    while let view = at {
      // Between two open sidebars, the finger's direction says which of them it pulls.
      let near = beside[view.tag].flatMap { $0.view === view ? sides.values.first { $0.view?.window != nil && Double(speed.x) * $0.way > 0 } : nil }
      if let side = sides[view.tag].flatMap({ $0.view === view ? $0 : nil }) ?? near {
        // A thumb moves in an arc: a pull may begin a little steep.
        if Double(speed.x) * side.way <= abs(Double(speed.y)) * 0.85 { return false }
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
      let direct = Scrub(view, direct: true)
      Scrub.current = direct
      let moved = Turned.back(view)
      // What JavaScript orders meanwhile keeps its own time.
      Scrub.current = nil
      let scrub = moved == nil ? Scrub(view) : direct
      pull = (side, scrub, max(1, Double(view.bounds.width)), moved)
      cancelOthers(pan.view ?? view, pan)
      if moved == nil {
        Scrub.current = scrub
        told(side.tag, "start")
      }
    }
    next = nil
    guard let (side, scrub, width, moved) = pull else { return }
    let travel = Double(pan.translation(in: pan.view).x) * side.way
    switch pan.state {
    case .began, .changed:
      scrub.share = min(max(travel / width, 0), 1)
    case .ended, .cancelled, .failed:
      pull = nil
      Scrub.current = nil
      let speed = Double(pan.velocity(in: pan.view).x) * side.way / 1000
      let closes = pan.state == .ended && travel + speed * Slides.coast > width / 2
      if let moved = moved {
        if closes {
          scrub.run()
          told(side.tag, "gone")
          comeBack(moved)
        } else { for item in moved { item.comeBack(.infinity) } }
        return
      }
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
