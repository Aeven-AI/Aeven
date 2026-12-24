import UIKit

/// Tab stops every `columns` blanks of a text view's own font, where the system puts one every 28 points.
///
/// The stops are given to the layout, not written into the text as a paragraph style: React Native compares the
/// field's text with its own after every change and would set it again for each difference.
final class TabStops: NSObject, NSLayoutManagerDelegate {
  private static let fields = NSMapTable<UITextView, TabStops>(keyOptions: .weakMemory, valueOptions: .strongMemory)
  private let columns: CGFloat

  private init(columns: Int) { self.columns = CGFloat(columns) }

  /// Gives the text view inside a field its stops, or with no columns takes them away.
  static func give(_ field: UIView, columns: Int) {
    guard let text = textView(in: field) else { return }
    if columns <= 0 {
      if fields.object(forKey: text) != nil { text.layoutManager.delegate = nil }
      fields.removeObject(forKey: text)
      return
    }
    let stops = TabStops(columns: columns)
    fields.setObject(stops, forKey: text)
    text.layoutManager.delegate = stops
    text.layoutManager.invalidateLayout(forCharacterRange: NSRange(location: 0, length: text.textStorage.length), actualCharacterRange: nil)
  }

  private static func textView(in view: UIView) -> UITextView? {
    if let text = view as? UITextView { return text }
    for inner in view.subviews { if let text = textView(in: inner) { return text } }
    return nil
  }

  func layoutManager(
    _ layoutManager: NSLayoutManager, shouldUse action: NSLayoutManager.ControlCharacterAction, forControlCharacterAt characterIndex: Int
  ) -> NSLayoutManager.ControlCharacterAction {
    guard let text = layoutManager.textStorage, characterIndex < text.length else { return action }
    return (text.string as NSString).character(at: characterIndex) == 9 ? .whitespace : action
  }

  func layoutManager(
    _ layoutManager: NSLayoutManager, boundingBoxForControlGlyphAt glyphIndex: Int, for textContainer: NSTextContainer,
    proposedLineFragment proposedRect: CGRect, glyphPosition: CGPoint, characterIndex: Int
  ) -> CGRect {
    let font = layoutManager.textStorage?.attribute(.font, at: characterIndex, effectiveRange: nil) as? UIFont
    let blank = (" " as NSString).size(withAttributes: font.map { [.font: $0] } ?? [:]).width
    let step = max(blank * columns, 1)
    let x = glyphPosition.x - textContainer.lineFragmentPadding
    // A position that sits on a stop but for rounding belongs to the next stretch.
    let width = (floor(x / step + 0.001) + 1) * step - x
    return CGRect(x: glyphPosition.x, y: glyphPosition.y, width: width, height: proposedRect.height)
  }
}
