import UIKit

/// Keeps the caret of a text view that grows inside a scroller in sight, as a browser does: the system scrolls the text
/// view itself, which is as tall as its text and has nowhere to go.
///
/// It looks before each frame, so the scroller moves in the frame that draws the longer text, and moves only when the
/// caret, the text or a height has changed: a reader who scrolls away from the caret stays there.
final class Caret {
  /// `content` can grow in a later mount than `height`, and only then is there room to scroll.
  private struct Place: Equatable { let at: Int; let length: Int; let height: CGFloat; let content: CGFloat; let room: CGFloat; let inner: CGFloat; let focused: Bool }
  private static let fields = NSMapTable<UIView, Caret>(keyOptions: .weakMemory, valueOptions: .strongMemory)

  private let tag: Int
  private let edge: CGFloat
  private var last: Place?
  /// Whether the text changed since the field lost the focus: only then is its end followed.
  private var arrived = false
  /// Where the scroller stood after the last look; anywhere else now, and the reader has scrolled it.
  private var stood: CGFloat?

  private init(tag: Int, edge: CGFloat) { self.tag = tag; self.edge = edge }

  /// - Parameter edge: how far from the scroller's edges the caret's line stays; nil lets the field go.
  static func set(_ field: UIView, edge: Double?) {
    if let edge = edge { fields.setObject(Caret(tag: field.tag, edge: CGFloat(edge)), forKey: field) } else { fields.removeObject(forKey: field) }
  }

  /// Runs before each frame.
  static func followAll() {
    guard fields.count > 0 else { return }
    for case let field as UIView in fields.keyEnumerator().allObjects {
      guard let caret = fields.object(forKey: field) else { continue }
      // React Native hands the view of an unmounted field to a new one.
      if field.tag != caret.tag { fields.removeObject(forKey: field) } else if field.window != nil { caret.follow(field) }
    }
  }

  private func follow(_ field: UIView) {
    guard let text = Caret.textView(in: field), let scroller = Caret.scroller(of: field) else { return }
    let length = text.textStorage.length
    let focused = text.isFirstResponder
    // Text that arrives in a field nobody types in, such as dictated words, is added at its end.
    let at = focused ? min(NSMaxRange(text.selectedRange), length) : length
    let place = Place(at: at, length: length, height: text.bounds.height, content: scroller.contentSize.height, room: scroller.bounds.height, inner: text.contentOffset.y, focused: focused)
    let before = last
    if let stood = stood, stood != scroller.contentOffset.y { arrived = false }
    stood = scroller.contentOffset.y
    // A finger on the scroller holds it: moving it then would be undone with the finger's next step.
    if place == before || scroller.isTracking { return }
    last = place
    arrived = !focused && (arrived || before == nil || before?.length != length)
    if !focused && !arrived { return }
    let end = scroller.contentSize.height + scroller.adjustedContentInset.bottom - scroller.bounds.height
    let start = -scroller.adjustedContentInset.top
    if end <= start { return }
    guard let position = text.position(from: text.beginningOfDocument, offset: at) else { return }
    let line = text.convert(text.caretRect(for: position), to: scroller)
    if line.isNull || line.isInfinite { return }
    let clear = min(edge, max(0, (scroller.bounds.height - line.height) / 2))
    let now = scroller.contentOffset.y
    var next = now
    if line.maxY + clear > now + scroller.bounds.height { next = line.maxY + clear - scroller.bounds.height }
    else if line.minY - clear < now { next = line.minY - clear }
    next = min(max(next, start), end)
    if abs(next - now) > 0.1 { scroller.contentOffset = CGPoint(x: scroller.contentOffset.x, y: next) }
    stood = scroller.contentOffset.y
  }

  private static func textView(in view: UIView) -> UITextView? {
    if let text = view as? UITextView { return text }
    for inner in view.subviews { if let text = textView(in: inner) { return text } }
    return nil
  }

  private static func scroller(of view: UIView) -> UIScrollView? {
    var box = view.superview
    while let parent = box {
      if let found = parent as? UIScrollView { return found }
      box = parent.superview
    }
    return nil
  }
}
