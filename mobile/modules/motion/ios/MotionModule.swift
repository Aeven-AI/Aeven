import ExpoModulesCore
import UIKit

struct Move: Record {
  @Field var x: Double?
  @Field var y: Double?
  @Field var placeMs: Double = 0
  @Field var placeDelayMs: Double = 0
  @Field var placeCurve: [Double]?
  @Field var opacity: Double?
  @Field var opacityMs: Double = 0
  @Field var opacityDelayMs: Double = 0
  @Field var opacityCurve: [Double]?
}

/// Animates transform and opacity with Core Animation, whose render server draws every frame outside this process.
public final class MotionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AevenMotion")

    Constants(["canBlur": false])

    Function("move") { (tag: Int, move: Move) in
      DispatchQueue.main.async { [weak self] in
        guard let layer = self?.appContext?.findView(withTag: tag, ofType: UIView.self)?.layer else { return }
        if move.x != nil || move.y != nil {
          let place = CATransform3DMakeTranslation(move.x ?? 0, move.y ?? 0, 0)
          Self.run(layer, "transform", from: layer.presentation()?.transform ?? layer.transform, to: place, move.placeMs, move.placeDelayMs, move.placeCurve)
          Self.still { layer.transform = place }
        }
        if let opacity = move.opacity {
          Self.run(layer, "opacity", from: layer.presentation()?.opacity ?? layer.opacity, to: Float(opacity), move.opacityMs, move.opacityDelayMs, move.opacityCurve)
          Self.still { layer.opacity = Float(opacity) }
        }
      }
    }
  }

  private static func run(_ layer: CALayer, _ key: String, from: Any, to: Any, _ ms: Double, _ delayMs: Double, _ curve: [Double]?) {
    let name = "aeven.\(key)"
    layer.removeAnimation(forKey: name)
    guard ms > 0 else { return }
    let animation = CABasicAnimation(keyPath: key)
    animation.fromValue = from
    animation.toValue = to
    animation.duration = ms / 1000
    animation.beginTime = delayMs > 0 ? layer.convertTime(CACurrentMediaTime(), from: nil) + delayMs / 1000 : 0
    animation.fillMode = .backwards
    if let c = curve, c.count == 4 { animation.timingFunction = CAMediaTimingFunction(controlPoints: Float(c[0]), Float(c[1]), Float(c[2]), Float(c[3])) }
    layer.add(animation, forKey: name)
  }

  /// Set a layer's own value without Core Animation's implicit movement.
  private static func still(_ change: () -> Void) {
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    change()
    CATransaction.commit()
  }
}
