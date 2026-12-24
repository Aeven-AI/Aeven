import ObjectiveC
import UIKit

/// How far a `Fold` holds a view from its place, on top of the view's own motion.
enum Shift {
  private final class Entry { let tag: Int; let y: Double; init(_ tag: Int, _ y: Double) { self.tag = tag; self.y = y } }
  private static var key: UInt8 = 0

  /// React Native hands the view of an unmounted box to a new one, which has no shift.
  static func of(_ view: UIView) -> Double {
    guard let entry = objc_getAssociatedObject(view, &key) as? Entry, entry.tag == view.tag else { return 0 }
    return entry.y
  }

  static func set(_ view: UIView, _ y: Double) {
    let before = of(view)
    if y == before { return }
    objc_setAssociatedObject(view, &key, y == 0 ? nil : Entry(view.tag, y), .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    if let motion = Worn.known(view)?.motion { motion.apply(Ticker.shared.now); return }
    view.layer.transform.m42 += CGFloat(y - before)
  }
}

/// Folds a box in a scrolling list open or shut. The list is laid out once, with the box at its full height; the box is
/// then clipped to the part that is open, and everything below it stands higher by the rest. A shut box stays so until
/// React Native takes it out.
final class Fold: Ticking {
  private static var all: [ObjectIdentifier: Fold] = [:]
  /// Told the tag of a box that has come to the end of its folding.
  static var ended: (Int) -> Void = { _ in }
  private let view: UIView
  private let tag: Int
  private let clip = CALayer()
  private var passage: Passage<Double>?
  private var open = true
  /// The height the window has for the box: what lies below that opens and shuts unseen.
  private var room = 0.0
  private var moved: [UIView] = []
  var endless: Bool { false }
  var seen: Bool { true }

  private init(_ view: UIView) {
    self.view = view
    tag = view.tag
    clip.backgroundColor = UIColor.black.cgColor
  }

  static func of(_ view: UIView) -> Fold {
    let key = ObjectIdentifier(view)
    if let known = all[key] {
      if known.tag == view.tag { return known }
      known.stop()
    }
    let made = Fold(view)
    all[key] = made
    return made
  }

  /// Before a frame is drawn: a mount during the movement can bring in rows that have yet to move along, or take the box out.
  static func placeAll() {
    for fold in Array(all.values) {
      if fold.view.window == nil || fold.view.tag != fold.tag { fold.stop() } else { fold.place(Ticker.shared.now) }
    }
  }

  func take(open: Bool, timing: Timing) {
    let now = Ticker.shared.now
    let from = passage?.at(now) ?? (open ? 0 : 1)
    if passage == nil, let window = view.window { room = Double(window.bounds.height - view.convert(CGPoint.zero, to: window).y) }
    self.open = open
    passage = Passage(from, open ? 1 : 0, timing) { $0 + ($1 - $0) * $2 }
    place(now)
    Ticker.shared.add(self)
  }

  func tick(_ now: Double) -> Bool {
    guard let passage = passage else { return false }
    if passage.since < 0 { passage.since = now - 8 }
    place(now)
    if !passage.done(now) { return true }
    Fold.ended(tag)
    if open { stop() }
    return false
  }

  /// A frame holds the transform; the centre and the size do not.
  private func top(_ view: UIView) -> Double { Double(view.center.y - view.bounds.height / 2) }

  private func place(_ now: Double) {
    guard let share = passage?.at(now) else { return }
    let height = Double(view.bounds.height)
    let scale = Double(view.window?.screen.scale ?? 1)
    let shown = share >= 1 ? height : (max(0, min(height, room)) * share * scale).rounded() / scale
    let missing = height - shown
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    var below: [UIView] = []
    var node = view
    while let parent = node.superview, !(node.superview is UIScrollView) {
      let bottom = top(node) + Double(node.bounds.height)
      for row in parent.subviews where row !== node && top(row) >= bottom - 0.01 { below.append(row) }
      node = parent
    }
    let kept = Set(below.map(ObjectIdentifier.init))
    for row in moved where !kept.contains(ObjectIdentifier(row)) { Shift.set(row, 0) }
    for row in below { Shift.set(row, -missing) }
    moved = below
    clip.frame = CGRect(x: 0, y: 0, width: view.bounds.width, height: CGFloat(shown))
    if missing > 0 { if view.layer.mask !== clip { view.layer.mask = clip } } else if view.layer.mask === clip { view.layer.mask = nil }
    // A list that gets shorter takes a reader near its end along.
    if !open, let scroller = node.superview as? UIScrollView {
      let inset = scroller.adjustedContentInset
      let end = max(-inset.top, scroller.contentSize.height - CGFloat(missing) + inset.bottom - scroller.bounds.height)
      if scroller.contentOffset.y > end { scroller.contentOffset.y = end }
    }
    CATransaction.commit()
  }

  private func stop() {
    Ticker.shared.remove(self)
    passage = nil
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    for row in moved { Shift.set(row, 0) }
    if view.layer.mask === clip { view.layer.mask = nil }
    CATransaction.commit()
    moved = []
    Fold.all[ObjectIdentifier(view)] = nil
  }
}
