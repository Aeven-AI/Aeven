import UIKit

/// Words that fade in inside a paragraph. Core Animation fades them through a mask on the paragraph's picture: a hole
/// where the words stand, and a box in it for each that grows opaque. The text is drawn once, and no frame needs the
/// app. A word is found in the text by its number, which its background colour holds; that colour is fully transparent.
final class Ink {
  private struct Fade { let id: Int; let start: Double; let ms: Double }
  private static var inks: [ObjectIdentifier: Ink] = [:]

  private weak var view: UIView?
  private let tag: Int
  private var fades: [Fade] = []
  private var size = CGSize.zero
  /// Whether a word was not in the text yet: the text it came with may be mounted after the order to fade it.
  private var missing = true
  private let mask = CALayer()
  private let rest = CAShapeLayer()
  private var boxes: [Int: [CALayer]] = [:]

  private init(_ view: UIView) {
    self.view = view
    tag = view.tag
    rest.fillRule = .evenOdd
    mask.addSublayer(rest)
  }

  /// Fade a word in from now.
  /// - Parameters:
  ///   - view: the paragraph.
  ///   - id: the word's number.
  ///   - ms: how long the fade takes.
  ///   - delay: how long the word stays unseen before.
  static func fade(_ view: UIView, id: Int, ms: Double, delay: Double) {
    guard view.responds(to: NSSelectorFromString("attributedText")) else { return }
    let key = ObjectIdentifier(view)
    if let ink = inks[key], ink.view !== view || ink.tag != view.tag { ink.strip(); inks[key] = nil }
    let ink = inks[key] ?? Ink(view)
    inks[key] = ink
    ink.fades.append(Fade(id: id, start: nowMs() + delay, ms: ms))
    ink.missing = true
  }

  /// Before a frame is drawn: the masks fit their texts, and those done with are gone.
  static func placeAll() {
    if inks.isEmpty { return }
    let now = nowMs()
    for (key, ink) in inks {
      ink.fades.removeAll { now >= $0.start + $0.ms }
      if let view = ink.view, view.tag == ink.tag, view.window != nil, !ink.fades.isEmpty { ink.place(view, now) }
      else { ink.strip(); inks[key] = nil }
    }
  }

  private var picture: CALayer? { view?.subviews.first { NSStringFromClass(type(of: $0)).contains("ParagraphTextView") }?.layer }

  private func strip() { if let picture = picture, picture.mask === mask { picture.mask = nil } }

  private func place(_ view: UIView, _ now: Double) {
    guard let picture = picture else { return }
    if picture.mask !== mask { picture.mask = mask }
    // A text that changed has yet to be drawn.
    if !missing && size == view.bounds.size && !picture.needsDisplay() { return }
    guard let text = view.value(forKey: "attributedText") as? NSAttributedString else { return }
    size = view.bounds.size
    let places = Ink.places(text, view.bounds.size, Set(fades.map { $0.id }))
    missing = fades.contains { places[$0.id] == nil }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    // What a glyph draws beyond the paragraph stays seen.
    let whole = view.bounds.insetBy(dx: -20, dy: -20)
    mask.frame = view.bounds
    rest.frame = mask.bounds
    let path = UIBezierPath(rect: whole)
    var kept: [Int: [CALayer]] = [:]
    for fade in fades {
      let rects = places[fade.id] ?? []
      for rect in rects { path.append(UIBezierPath(rect: rect)) }
      var layers = boxes[fade.id] ?? []
      while layers.count < rects.count {
        let made = CALayer()
        made.backgroundColor = UIColor.black.cgColor
        let grow = CABasicAnimation(keyPath: "opacity")
        grow.fromValue = 0
        grow.toValue = 1
        grow.duration = fade.ms / 1000
        grow.beginTime = made.convertTime(fade.start / 1000, from: nil)
        grow.fillMode = .both
        grow.isRemovedOnCompletion = false
        made.add(grow, forKey: "ink")
        mask.addSublayer(made)
        layers.append(made)
      }
      while layers.count > rects.count { layers.removeLast().removeFromSuperlayer() }
      for (layer, rect) in zip(layers, rects) { layer.frame = rect }
      kept[fade.id] = layers
    }
    // A word whose fade is over is part of the rest.
    for (id, layers) in boxes where kept[id] == nil { for layer in layers { layer.removeFromSuperlayer() } }
    boxes = kept
    rest.path = path.cgPath
    CATransaction.commit()
  }

  /// Where the words of some numbers stand, one box for each line they are on, laid out as React Native lays the text out.
  private static func places(_ text: NSAttributedString, _ size: CGSize, _ ids: Set<Int>) -> [Int: [CGRect]] {
    let storage = NSTextStorage(attributedString: text)
    let layout = NSLayoutManager()
    layout.usesFontLeading = false
    let container = NSTextContainer(size: size)
    container.lineFragmentPadding = 0
    layout.addTextContainer(container)
    storage.addLayoutManager(layout)
    var found: [Int: [CGRect]] = [:]
    storage.enumerateAttribute(.backgroundColor, in: NSRange(location: 0, length: storage.length)) { value, range, _ in
      guard let id = (value as? UIColor).flatMap(number), ids.contains(id) else { return }
      let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
      layout.enumerateLineFragments(forGlyphRange: glyphs) { line, _, container, lineGlyphs, _ in
        let own = NSIntersectionRange(glyphs, lineGlyphs)
        if own.length == 0 { return }
        let box = layout.boundingRect(forGlyphRange: own, in: container)
        found[id, default: []].append(CGRect(x: box.minX, y: line.minY, width: box.width, height: line.height))
      }
    }
    return found
  }

  /// The number a fully transparent colour holds.
  private static func number(_ color: UIColor) -> Int? {
    var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 1)
    guard color.getRed(&r, green: &g, blue: &b, alpha: &a), a == 0 else { return nil }
    let part = { (value: CGFloat) -> Int in Int((value * 255).rounded()) }
    let id = part(r) << 16 | part(g) << 8 | part(b)
    return id == 0 ? nil : id
  }
}
