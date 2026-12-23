import ExpoModulesCore
import UIKit

/// The system's blur over what lies behind the view, as strong as JavaScript states and on its way there with the
/// screen's frames. During a pull its way is the finger's.
final class Haze: ExpoView, Ticking {
  private let pane = UIVisualEffectView(effect: nil)
  /// Stands still part of the way from no blur to the whole effect: that is how far the blur goes.
  private var animator: UIViewPropertyAnimator?
  private var dark = true
  private var strength = 0.0
  private var passage: Passage<Double>?
  var endless: Bool { false }
  var seen: Bool { window != nil }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    pane.isUserInteractionEnabled = false
    pane.frame = bounds
    pane.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(pane)
    // The system ends every animator when the app leaves the screen.
    NotificationCenter.default.addObserver(self, selector: #selector(redraw), name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  deinit { animator?.stopAnimation(true) }

  /// - Parameter given: `{ strength, dark, timing? }` as JSON; the strength is a share of the system's own blur.
  func take(_ given: String) {
    guard let data = given.data(using: .utf8), let json = (try? JSONSerialization.jsonObject(with: data)) as? Json else { return }
    let to = (json["strength"] as? NSNumber)?.doubleValue ?? 0
    let night = (json["dark"] as? NSNumber)?.boolValue ?? true
    if night != dark { dark = night; clear() }
    if to != strength {
      let from = passage?.at(nowMs()) ?? strength
      passage = Timing(json["timing"] as? Json).map { Passage(from, to, $0, fades: true) { $0 + ($1 - $0) * $2 } }
      strength = to
      if passage != nil { Ticker.shared.add(self) }
    }
    show(passage?.at(nowMs()) ?? strength)
  }

  func tick(_ now: Double) -> Bool {
    if let passage = passage, passage.since < 0 { passage.since = now - 8 }
    if passage?.done(now) == true { passage = nil }
    show(passage?.at(now) ?? strength)
    return passage != nil
  }

  private func show(_ part: Double) {
    if part < 0.001 { clear(); return }
    if animator == nil {
      let effect = UIBlurEffect(style: dark ? .dark : .light)
      let made = UIViewPropertyAnimator(duration: 1, curve: .linear) { [pane] in pane.effect = effect }
      made.pausesOnCompletion = true
      animator = made
    }
    animator?.fractionComplete = CGFloat(min(part, 1))
  }

  private func clear() {
    animator?.stopAnimation(true)
    animator = nil
    pane.effect = nil
  }

  @objc private func redraw() { clear(); show(passage?.at(nowMs()) ?? strength) }
}
