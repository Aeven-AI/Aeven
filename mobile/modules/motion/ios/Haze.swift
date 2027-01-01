import ExpoModulesCore
import UIKit

/// The system's blur over what lies behind the view, as strong as JavaScript states and on its way there with the
/// screen's frames. During a pull its way is the finger's.
final class Haze: ExpoView, Ticking, Returning {
  private let pane = UIVisualEffectView(effect: nil)
  /// Stands still part of the way from no blur to the whole effect: that is how far the blur goes.
  private var animator: UIViewPropertyAnimator?
  private var dark = true
  private let strength = Value(0.0, fades: true) { $0 + ($1 - $0) * $2 }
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

  /// The system drops a stopped animator's look with its window.
  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { return }
    redraw()
    if strength.moving { Ticker.shared.add(self) }
  }

  /// - Parameter given: `{ strength, dark, timing? }` as JSON; the strength is a share of the system's own blur.
  func take(_ given: String) {
    guard let data = given.data(using: .utf8), let json = (try? JSONSerialization.jsonObject(with: data)) as? Json else { return }
    let to = (json["strength"] as? NSNumber)?.doubleValue ?? 0
    let night = (json["dark"] as? NSNumber)?.boolValue ?? true
    if night != dark { dark = night; clear() }
    let timing = Timing(json["timing"] as? Json)
    strength.take(to, timing, Ticker.shared.now)
    if timing != nil { Turned.add(self) }
    if strength.moving { Ticker.shared.add(self) }
    show(strength.at(Ticker.shared.now))
  }

  func tick(_ now: Double) -> Bool {
    strength.tick(now)
    show(strength.at(now))
    return strength.moving
  }

  func goBack(_ at: Double) -> Bool {
    guard window != nil, strength.back(at, Ticker.shared.now) else { return false }
    Ticker.shared.add(self)
    return true
  }

  func comeBack(_ until: Double) {
    strength.comeBack(until, Ticker.shared.now)
    if strength.moving { Ticker.shared.add(self) }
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

  @objc private func redraw() { clear(); show(strength.at(Ticker.shared.now)) }
}
