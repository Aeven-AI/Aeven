import UIKit

/// Lays a text view's lines out as React Native draws text that is only read: a tab stop every `columns` blanks of
/// the font where the system puts one every 28 points, and the letters in the middle of a line height where a text
/// view puts them at its bottom.
///
/// Both are given to the layout, not written into the text as attributes: React Native compares the field's text
/// with its own after every change and would set it again for each difference.
final class CodeField: NSObject, NSLayoutManagerDelegate {
  private static let fields = NSMapTable<UITextView, CodeField>(keyOptions: .weakMemory, valueOptions: .strongMemory)
  private let columns: CGFloat

  private init(columns: Int) { self.columns = CGFloat(columns) }

  /// Lays the text view inside a field out this way, or with no columns as the system does.
  static func give(_ field: UIView, columns: Int) {
    guard let text = textView(in: field) else { return }
    if columns <= 0 {
      if fields.object(forKey: text) != nil { text.layoutManager.delegate = nil }
      fields.removeObject(forKey: text)
      return
    }
    let stops = CodeField(columns: columns)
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
    let text = layoutManager.textStorage.flatMap { characterIndex < $0.length ? $0 : nil }
    let font = text?.attribute(.font, at: characterIndex, effectiveRange: nil) as? UIFont
    let blank = (" " as NSString).size(withAttributes: font.map { [.font: $0] } ?? [:]).width
    let step = max(blank * columns, 1)
    let x = glyphPosition.x - textContainer.lineFragmentPadding
    // A position that sits on a stop but for rounding belongs to the next stretch.
    let width = (floor(x / step + 0.001) + 1) * step - x
    return CGRect(x: glyphPosition.x, y: glyphPosition.y, width: width, height: proposedRect.height)
  }

  /// React Native's own rule for read text: half of what a line height leaves over the font's own goes below.
  func layoutManager(
    _ layoutManager: NSLayoutManager, shouldSetLineFragmentRect lineFragmentRect: UnsafeMutablePointer<CGRect>,
    lineFragmentUsedRect: UnsafeMutablePointer<CGRect>, baselineOffset: UnsafeMutablePointer<CGFloat>,
    in textContainer: NSTextContainer, forGlyphRange glyphRange: NSRange
  ) -> Bool {
    guard let text = layoutManager.textStorage else { return false }
    let at = layoutManager.characterIndexForGlyph(at: glyphRange.location)
    guard at < text.length,
      let style = text.attribute(.paragraphStyle, at: at, effectiveRange: nil) as? NSParagraphStyle,
      let font = text.attribute(.font, at: at, effectiveRange: nil) as? UIFont,
      style.maximumLineHeight >= font.lineHeight else { return false }
    baselineOffset.pointee -= (style.maximumLineHeight - font.lineHeight) / 2
    return true
  }
}
