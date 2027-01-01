import ObjectiveC
import QuartzCore
import UIKit

typealias Json = [String: Any]

private func number(_ value: Any?) -> Double? { (value as? NSNumber)?.doubleValue }
private func numbers(_ value: Any?) -> [Double]? { (value as? [Any])?.compactMap(number) }
private func flag(_ value: Any?, _ otherwise: Bool) -> Bool { (value as? NSNumber)?.boolValue ?? otherwise }

/// The clock every movement reads, in milliseconds; a display link's timestamps count on it too.
func nowMs() -> Double { CACurrentMediaTime() * 1000 }

/// A CSS timing function: a cubic Bézier curve, evenly spaced points of `linear()`, or equal steps; none is linear.
func curveOf(_ json: Json?) -> (Double) -> Double {
  if let b = numbers(json?["bezier"]), b.count == 4 {
    let (x1, y1, x2, y2) = (b[0], b[1], b[2], b[3])
    let along = { (a: Double, c: Double, t: Double) -> Double in ((1 - 3 * c + 3 * a) * t + (3 * c - 6 * a)) * t * t + 3 * a * t }
    let slope = { (a: Double, c: Double, t: Double) -> Double in 3 * (1 - 3 * c + 3 * a) * t * t + 2 * (3 * c - 6 * a) * t + 3 * a }
    return { share in
      if share <= 0 { return 0 }
      if share >= 1 { return 1 }
      var t = share
      for _ in 0..<8 {
        let off = along(x1, x2, t) - share
        if abs(off) < 1e-5 { return along(y1, y2, t) }
        let rise = slope(x1, x2, t)
        if abs(rise) < 1e-6 { break }
        t -= off / rise
      }
      // Newton's steps left the curve's range: halve instead.
      var low = 0.0, high = 1.0
      t = share
      for _ in 0..<24 {
        let at = along(x1, x2, t)
        if abs(at - share) < 1e-5 { break }
        if at < share { low = t } else { high = t }
        t = (low + high) / 2
      }
      return along(y1, y2, t)
    }
  }
  if let points = numbers(json?["points"]), points.count > 1 {
    return { share in
      let at = share * Double(points.count - 1)
      let index = min(max(Int(at), 0), points.count - 2)
      return points[index] + (points[index + 1] - points[index]) * (at - Double(index))
    }
  }
  if let steps = number(json?["steps"]), steps > 0 { return { share in floor(share * steps) / steps } }
  return { $0 }
}

struct Timing {
  let ms: Double
  let delayMs: Double
  let curve: (Double) -> Double
  init?(_ json: Json?) {
    guard let json = json, let ms = number(json["ms"]) else { return nil }
    self.ms = ms
    delayMs = number(json["delayMs"]) ?? 0
    curve = curveOf(json["curve"] as? Json)
  }
}

/// Where a transform puts a box: shares of its own size plus points, factors and degrees.
struct Pose: Equatable {
  var values: [Double]
  static let rest = Pose(values: [0, 0, 0, 0, 1, 1, 0])
  init(values: [Double]) { self.values = values }
  init(_ json: Json) {
    values = ["xPart", "x", "yPart", "y", "scaleX", "scaleY", "rotate"].map { number(json[$0]) ?? ($0.hasPrefix("scale") ? 1 : 0) }
  }
  func toward(_ other: Pose, _ share: Double) -> Pose { Pose(values: zip(values, other.values).map { $0 + ($1 - $0) * share }) }
}

/// One CSS animation of transform and opacity.
struct Play {
  let places: [(Double, Pose)]
  let opacities: [(Double, Double)]
  let timing: Timing
  /// Number of runs; negative for an endless animation.
  let count: Double
  let alternate: Bool
  let reverse: Bool
  /// Whether the first frame shows during the delay and the last one after the end.
  let before: Bool
  let after: Bool
  init?(_ json: Json) {
    guard let timing = Timing(json["timing"] as? Json) else { return nil }
    let frames = (json["frames"] as? [Json]) ?? []
    places = frames.compactMap { frame in (frame["place"] as? Json).map { (number(frame["at"]) ?? 0, Pose($0)) } }
    opacities = frames.compactMap { frame in number(frame["opacity"]).map { (number(frame["at"]) ?? 0, $0) } }
    self.timing = timing
    count = number(json["count"]) ?? 1
    alternate = flag(json["alternate"], false)
    reverse = flag(json["reverse"], false)
    before = flag(json["before"], false)
    after = flag(json["after"], false)
  }
}

/// The values a view belongs at, how it gets there, and the animations over them.
struct Move {
  let place: Pose
  let opacity: Double
  /// Standard deviation of a Gaussian blur over the view's picture, in points.
  let blur: Double
  /// Fixed point of scale and rotation: share and points across, share and points down.
  let origin: [Double]?
  let placing: Timing?
  let fading: Timing?
  let softening: Timing?
  /// How each gets back to where it was: a tap or a finger can take the change back before the page does.
  let placingBack: Timing?
  let fadingBack: Timing?
  let softeningBack: Timing?
  /// Whether `plays` replace the animations under way, which otherwise go on.
  let replay: Bool
  let plays: [Play]
  /// Whether its changes are its own, and stay when a sidebar that moved at the same time is taken back.
  let alone: Bool
  init(_ json: Json) {
    place = (json["place"] as? Json).map { Pose($0) } ?? .rest
    opacity = number(json["opacity"]) ?? 1
    blur = number(json["blur"]) ?? 0
    origin = numbers(json["origin"])
    placing = Timing(json["placing"] as? Json)
    fading = Timing(json["fading"] as? Json)
    softening = Timing(json["softening"] as? Json)
    let back = json["back"] as? Json
    placingBack = Timing(back?["placing"] as? Json)
    fadingBack = Timing(back?["fading"] as? Json)
    softeningBack = Timing(back?["softening"] as? Json)
    replay = flag(json["replay"], false)
    alone = flag(json["alone"], false)
    plays = ((json["plays"] as? [Json]) ?? []).compactMap { Play($0) }
  }
}

/// A linear gradient whose alpha shows or hides a view's picture.
struct Mask {
  /// Direction in degrees, 0 to the top and 90 to the right.
  let angle: Double
  /// Alpha, then the place along the gradient: a share of its length plus points.
  let stops: [(alpha: Double, part: Double, points: Double)]
  /// Width of the mask's picture as a share of the view's.
  let size: Double
  /// `mask-position` as a share, at rest and where a sweep takes it.
  let from: Double
  let to: Double
  let sweepMs: Double
  /// Share of the sweep's time after which it waits at its end.
  let until: Double
  let curve: (Double) -> Double
  init(_ json: Json) {
    angle = number(json["angle"]) ?? 180
    stops = ((json["stops"] as? [Json]) ?? []).map { (alpha: number($0["alpha"]) ?? 1, part: number($0["part"]) ?? 0, points: number($0["points"]) ?? 0) }
    size = number(json["size"]) ?? 1
    from = number(json["from"]) ?? 0
    to = number(json["to"]) ?? 0
    sweepMs = number(json["sweepMs"]) ?? 0
    until = number(json["until"]) ?? 1
    curve = curveOf(json["curve"] as? Json)
  }
}

/// A value on its way to where it belongs.
final class Passage<T> {
  private let from: T
  private let to: T
  private let timing: Timing
  private let blend: (T, T, Double) -> T
  private let fades: Bool
  private let scrub = Scrub.current
  var since = -1.0
  init(_ from: T, _ to: T, _ timing: Timing, fades: Bool = false, _ blend: @escaping (T, T, Double) -> T) { self.fades = fades; self.from = from; self.to = to; self.timing = timing; self.blend = blend }
  private func elapsed(_ now: Double) -> Double { scrub?.elapsed(now) ?? (since < 0 ? -1 : now - since) }
  func done(_ now: Double) -> Bool { scrub?.held != true && elapsed(now) >= timing.delayMs + timing.ms }
  func at(_ now: Double) -> T {
    if fades, let scrub = scrub { return blend(from, to, scrub.faded(now, timing.delayMs + timing.ms)) }
    let time = elapsed(now) - timing.delayMs
    return time <= 0 ? from : time >= timing.ms ? to : blend(from, to, timing.curve(time / timing.ms))
  }
}

/// One change of a value: where it came from and went, how, and when.
private struct Turn<T> { let from: T; let to: T; let timing: Timing; let at: Double; let back: Timing }

/// A value of a view, on its way to where it belongs or there, with the last change a finger or a tap can take back.
final class Value<T: Equatable> {
  /// Where it belongs.
  private(set) var rest: T
  private let blend: (T, T, Double) -> T
  private let fades: Bool
  private var passage: Passage<T>?
  private var turn: Turn<T>?
  /// Where JavaScript still has a value that was taken back, and since when.
  private var left: T?
  private var leftAt = 0.0
  /// How far apart, in milliseconds, the parts of one change can be.
  private let together = 60.0

  init(_ rest: T, fades: Bool = false, _ blend: @escaping (T, T, Double) -> T) { self.rest = rest; self.fades = fades; self.blend = blend }

  var moving: Bool { passage != nil }
  /// When it last changed, if that can be taken back.
  var turnedAt: Double? { turn.flatMap { $0.to == rest ? $0.at : nil } }
  func at(_ now: Double) -> T { passage?.at(now) ?? rest }

  func tick(_ now: Double) {
    guard let passage = passage else { return }
    // The clock starts a frame after the one that mounted the view, whose values are on screen already.
    if passage.since < 0 { passage.since = now - 8 }
    if passage.done(now) { self.passage = nil }
  }

  /// JavaScript has it at `next`.
  func take(_ next: T, _ timing: Timing?, back: Timing? = nil, _ now: Double) {
    if next == rest {
      // JavaScript has come after what was taken back: from here that is one change with all it changed itself.
      if left != nil { turn = turn.map { Turn(from: $0.from, to: $0.to, timing: timing ?? $0.timing, at: now, back: back ?? $0.back) } }
      left = nil
      return
    }
    // It still says where the value was before that.
    if next == left { return }
    left = nil
    go(next, timing, back, now)
  }

  /// How its last change is taken back.
  var timingBack: Timing? { turn?.back }

  /// Take back the change of a time.
  /// - Returns: whether the value changed then.
  func back(_ at: Double, _ now: Double) -> Bool {
    guard let turn = turn, turn.to == rest, abs(turn.at - at) <= together else { return false }
    left = rest
    leftAt = now
    go(turn.from, turn.back, turn.timing, now)
    return true
  }

  /// Go where JavaScript still has it, unless it was taken back again after a time.
  func comeBack(_ until: Double, _ now: Double) {
    guard let to = left, leftAt <= until else { return }
    left = nil
    go(to, turn?.back, turn?.timing, now)
  }

  /// Be where it belongs at once.
  func stop() { passage = nil }

  private func go(_ next: T, _ timing: Timing?, _ back: Timing?, _ now: Double) {
    passage = timing.map { Passage(at(now), next, $0, fades: fades, blend) }
    turn = timing.map { Turn(from: rest, to: next, timing: $0, at: now, back: back ?? $0) }
    rest = next
  }
}

/// What can go back on its last change together with a sidebar.
protocol Returning: AnyObject {
  /// - Returns: whether anything of it changed at that time.
  func goBack(_ at: Double) -> Bool
  /// Go where JavaScript still has it, except for what was taken back after a time.
  func comeBack(_ until: Double)
}

/// All that moved with a way back.
enum Turned {
  private static let all = NSHashTable<AnyObject>.weakObjects()
  static func add(_ item: Returning) { all.add(item) }
  /// Take back all that changed together with a view's last movement.
  /// - Returns: what did, or nil where that is not known.
  static func back(_ view: UIView) -> [Returning]? {
    guard let at = Worn.known(view)?.motion?.movedAt else { return nil }
    return all.allObjects.compactMap { $0 as? Returning }.filter { $0.goBack(at) }
  }
}

/// A critically damped spring that starts at the finger's speed, in points per millisecond.
private final class Spring {
  private let from: Double
  private let to: Double
  private let span: Double
  private let omega: Double
  private let pace: Double
  var since = -1.0
  init(from: Double, to: Double, speed: Double, response: Double) {
    self.from = from
    self.to = to
    span = max(abs(to - from), 1)
    omega = 2 * Double.pi / response
    pace = speed * 1000 / span
  }
  private func left(_ now: Double) -> Double {
    let seconds = since < 0 ? 0 : (now - since) / 1000
    return (-1 + (pace - omega) * seconds) * exp(-omega * seconds)
  }
  /// Its speed, in ways per second.
  private func rate(_ now: Double) -> Double {
    let seconds = since < 0 ? 0 : (now - since) / 1000
    return (pace - omega * (pace - omega) * seconds) * exp(-omega * seconds)
  }
  func at(_ now: Double) -> Double { done(now) ? to : from + (to - from) * (1 + left(now)) }
  /// At its end and slow: a fast flick takes it past its end and back, and a frame can fall right on the end meanwhile.
  func done(_ now: Double) -> Bool { since >= 0 && now > since && ((abs(left(now)) * span < 0.5 && abs(rate(now)) * span < 30) || now - since > 1000) }
}

private final class Playing {
  private let play: Play
  var since = -1.0
  init(_ play: Play) { self.play = play }
  var fades: Bool { play.opacities.count > 1 && play.count >= 0 }
  var endless: Bool { play.count < 0 }
  func done(_ now: Double) -> Bool { play.count >= 0 && since >= 0 && now - since >= play.timing.delayMs + play.timing.ms * play.count }

  /// How far through its keyframes the animation is, or nil while it has no effect.
  private func progress(_ now: Double) -> Double? {
    let time = (since < 0 ? 0 : now - since) - play.timing.delayMs
    if time < 0 && !play.before { return nil }
    let total = play.timing.ms <= 0 ? play.count : time / play.timing.ms
    let ended = play.count >= 0 && total >= play.count
    if ended && !play.after { return nil }
    let runs = time < 0 ? 0 : ended ? play.count : total
    var run = floor(runs)
    var share = runs - run
    if ended && share == 0 && run > 0 { run -= 1; share = 1 }
    let back = play.reverse != (play.alternate && run.truncatingRemainder(dividingBy: 2) == 1)
    return back ? 1 - share : share
  }
  func place(_ now: Double) -> Pose? { progress(now).flatMap { along(play.places, $0) { $0.toward($1, $2) } } }
  func opacity(_ now: Double) -> Double? { progress(now).flatMap { along(play.opacities, $0) { $0 + ($1 - $0) * $2 } } }

  /// CSS applies the timing function between each two keyframes, not over the whole animation.
  private func along<T>(_ track: [(Double, T)], _ share: Double, _ blend: (T, T, Double) -> T) -> T? {
    guard let last = track.last, let first = track.first else { return nil }
    guard let next = track.firstIndex(where: { $0.0 > share }) else { return last.1 }
    if next == 0 { return first.1 }
    let (start, from) = track[next - 1]
    let (end, to) = track[next]
    return blend(from, to, play.timing.curve((share - start) / (end - start)))
  }
}

/// What moves with the screen's frames.
protocol Ticking: AnyObject {
  /// - Returns: whether it still moves.
  func tick(_ now: Double) -> Bool
  /// Whether all that moves it repeats for ever.
  var endless: Bool { get }
  /// Whether any of it can show.
  var seen: Bool { get }
}

/// One display link for every view that moves. An endless animation nobody can see rests until it can show again.
final class Ticker: NSObject {
  static let shared = Ticker()
  private var moving: [ObjectIdentifier: Ticking] = [:]
  private var resting: [ObjectIdentifier: Ticking] = [:]
  private var link: CADisplayLink?
  private var last = 0.0
  /// The time to place a view at: while anything moves that is the last frame's, as the clock runs ahead of it.
  var now: Double { moving.isEmpty ? nowMs() : last }
  private var woke = 0.0

  func add(_ item: Ticking) {
    resting[ObjectIdentifier(item)] = nil
    if moving.isEmpty { last = nowMs() }
    moving[ObjectIdentifier(item)] = item
    if link == nil {
      let made = CADisplayLink(target: self, selector: #selector(frame(_:)))
      if #available(iOS 15.0, *) { made.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120) }
      made.add(to: .main, forMode: .common)
      link = made
    }
  }
  func remove(_ item: Ticking) {
    moving[ObjectIdentifier(item)] = nil
    resting[ObjectIdentifier(item)] = nil
  }
  /// The screen is about to be drawn: what rested may show now.
  func wake(_ now: Double) {
    if resting.isEmpty || now - woke < 200 { return }
    woke = now
    for item in Array(resting.values) where item.seen { add(item) }
  }
  @objc private func frame(_ link: CADisplayLink) {
    let now = max(last, link.timestamp * 1000)
    last = now
    for (key, item) in moving {
      if !item.tick(now) { moving[key] = nil }
      else if item.endless && !item.seen { moving[key] = nil; resting[key] = item }
    }
    if moving.isEmpty { link.invalidate(); self.link = nil }
  }
}

/// - Returns: whether any of a view can show: it and its parents are drawn, and it is not moved off the screen.
private func canShow(_ view: UIView) -> Bool {
  guard let window = view.window else { return false }
  var at: UIView? = view
  while let box = at {
    if box.isHidden || (box !== view && box.alpha == 0) { return false }
    at = box.superview
  }
  return view.convert(view.bounds, to: window).intersects(window.bounds)
}

/// A Gaussian blur over a view's own picture. The view is drawn once into a picture, which a layer beside the view shows
/// blurred in its place while the view itself is clear; each frame of a change blurs that picture again. The picture
/// is taken when the blur's strength is given and on the frames just after, which have the layout of that change; what
/// the view draws later shows only once the blur has gone, and a blurred view takes no touches.
final class Soft {
  private static let context = CIContext(options: [.cacheIntermediates: false])
  /// The blur, in points, from which on the picture is blurred at one pixel a point.
  private static let coarse = 4.0
  private weak var view: UIView?
  private let layer = CALayer()
  private var picture: CIImage?
  private var size = CGSize.zero
  private var at = CGPoint.zero
  /// How far the picture goes on beyond the view, for the blur at its edge.
  private var pad: CGFloat = 0
  private var drawn = -1.0
  /// How many more frames draw the view again: a change of content given with the strength is laid out by then.
  private var fresh = 3

  init(_ view: UIView) {
    self.view = view
    layer.actions = ["contents": NSNull(), "opacity": NSNull(), "transform": NSNull(), "position": NSNull(), "bounds": NSNull()]
  }

  /// Blur a small picture once, off the main thread: the first blur compiles Core Image's programs, which would
  /// otherwise hold up the first frames of the first blurred movement.
  static func warm() {
    DispatchQueue.global(qos: .utility).async {
      let picture = CIImage(color: CIColor(red: 0.5, green: 0.5, blue: 0.5, alpha: 0.5)).cropped(to: CGRect(x: 0, y: 0, width: 64, height: 64))
      _ = context.createCGImage(picture.applyingGaussianBlur(sigma: 4).cropped(to: picture.extent), from: picture.extent)
    }
  }

  var showing: Bool { layer.superlayer != nil }
  /// Whether a layout has moved or sized the view since its picture was placed.
  var moved: Bool { view.map { showing && ($0.bounds.size != size || $0.layer.position != at) } ?? false }
  /// The strength changes: the view is drawn again.
  func renew() { fresh = 3 }

  /// - Parameters:
  ///   - sigma: the blur's deviation now, in points.
  ///   - most: the largest it gets on this change.
  /// - Returns: whether the picture stands in for the view; a view without a size has none and shows itself.
  func show(_ sigma: Double, most: Double, _ matrix: CATransform3D, _ alpha: Double) -> Bool {
    guard let view = view, let parent = view.layer.superlayer, view.bounds.width > 0, view.bounds.height > 0 else { hide(); return false }
    if fresh > 0 || picture == nil || view.bounds.size != size || CGFloat(most * 3) > pad { take(view, most) }
    guard let picture = picture else { hide(); return false }
    if layer.superlayer !== parent { parent.insertSublayer(layer, above: view.layer) }
    at = view.layer.position
    layer.bounds = CGRect(x: 0, y: 0, width: size.width + pad * 2, height: size.height + pad * 2)
    layer.position = at
    layer.zPosition = view.layer.zPosition
    layer.transform = matrix
    layer.opacity = Float(alpha)
    if alpha <= 0 || abs(sigma - drawn) < 0.02 { return true }
    // A strong blur leaves nothing a picture of one pixel a point could not show, at a ninth of the work.
    let own = picture.extent
    let drawing = sigma < Soft.coarse ? own : CGRect(x: 0, y: 0, width: layer.bounds.width.rounded(), height: layer.bounds.height.rounded())
    let source = sigma < Soft.coarse ? picture : picture.transformed(by: CGAffineTransform(scaleX: drawing.width / own.width, y: drawing.height / own.height))
    let scale = Double(drawing.width / layer.bounds.width)
    layer.contents = Soft.context.createCGImage(source.applyingGaussianBlur(sigma: sigma * scale).cropped(to: drawing), from: drawing)
    drawn = sigma
    return true
  }

  private func take(_ view: UIView, _ most: Double) {
    fresh = max(0, fresh - 1)
    drawn = -1
    size = view.bounds.size
    pad = CGFloat((most * 3).rounded(.up))
    let format = UIGraphicsImageRendererFormat()
    format.scale = view.window?.screen.scale ?? UIScreen.main.scale
    format.opaque = false
    // The view is clear while its picture stands in for it.
    let opacity = view.layer.opacity
    view.layer.opacity = 1
    let image = UIGraphicsImageRenderer(size: CGSize(width: size.width + pad * 2, height: size.height + pad * 2), format: format).image { context in
      context.cgContext.translateBy(x: pad - view.bounds.origin.x, y: pad - view.bounds.origin.y)
      view.layer.render(in: context.cgContext)
    }
    view.layer.opacity = opacity
    picture = image.cgImage.map { CIImage(cgImage: $0) }
  }

  func hide() {
    if !showing { return }
    layer.removeFromSuperlayer()
    layer.contents = nil
    picture = nil
  }
}

/// Transform, opacity and blur of one view: the values CSS states, the transitions toward them and the animations over
/// them. Transform and opacity are layer properties, so no frame measures, lays out or draws a view again; a blur
/// draws the view once, see ``Soft``.
final class Motion: Ticking, Returning {
  private weak var view: UIView?
  private let place = Value(Pose.rest) { $0.toward($1, $2) }
  private let opacity = Value(1.0, fades: true) { $0 + ($1 - $0) * $2 }
  private let blur = Value(0.0) { $0 + ($1 - $0) * $2 }
  private var soft: Soft?
  private var plays: [Playing] = []
  private var origin: [Double]?
  private var held: (y: Double, spring: Spring?, stays: Bool)?
  /// What it last set, so a value React Native put there since is told from its own.
  private(set) var setTransform = CATransform3DIdentity
  private(set) var setOpacity: Float = 1
  private var alone = false

  init(_ view: UIView) { self.view = view }

  private var moving: Bool { held?.spring != nil || place.moving || opacity.moving || blur.moving || !plays.isEmpty }

  func take(_ move: Move) {
    let now = Ticker.shared.now
    if move.place != place.rest { lead(move.placing) }
    place.take(move.place, move.placing, back: move.placingBack, now)
    opacity.take(move.opacity, move.fading, back: move.fadingBack, now)
    let soft = blur.rest
    blur.take(move.blur, move.softening, back: move.softeningBack, now)
    if blur.rest != soft { self.soft?.renew() }
    if move.placing != nil || move.fading != nil || move.softening != nil { Turned.add(self) }
    if move.replay { plays = move.plays.map(Playing.init) }
    origin = move.origin
    alone = move.alone
    apply(now)
    if moving { Ticker.shared.add(self) }
  }

  /// The view a finger pulls says by its own transition when it is where.
  private func lead(_ timing: Timing?) { if let timing = timing, let scrub = Scrub.current, scrub.view === view { scrub.lead(timing) } }

  /// When the view last moved, if that can be taken back.
  var movedAt: Double? { place.turnedAt }

  func goBack(_ at: Double) -> Bool {
    guard view?.window != nil, !alone else { return false }
    let now = Ticker.shared.now
    if place.turnedAt == at { lead(place.timingBack) }
    let moved = place.back(at, now)
    let faded = opacity.back(at, now)
    let softened = blur.back(at, now)
    if softened { soft?.renew() }
    if moved || faded || softened { Ticker.shared.add(self) }
    return moved || faded || softened
  }

  func comeBack(_ until: Double) {
    let now = Ticker.shared.now
    place.comeBack(until, now)
    opacity.comeBack(until, now)
    blur.comeBack(until, now)
    if moving { Ticker.shared.add(self) }
  }

  var endless: Bool { held?.spring == nil && !place.moving && !opacity.moving && !blur.moving && !plays.isEmpty && plays.allSatisfy { $0.endless } }
  var seen: Bool { view.map(canShow) ?? false }

  /// Take the view from wherever its motion has it, and stop that motion.
  /// - Returns: how far down it is.
  func grab() -> Double {
    let y = Double(view?.layer.presentation()?.transform.m42 ?? view?.layer.transform.m42 ?? 0)
    place.stop()
    plays = []
    held = (y, nil, false)
    return y
  }
  func drag(_ y: Double) {
    held = (y, nil, false)
    apply(Ticker.shared.now)
  }
  /// Let the view go on to `to` by itself, at the finger's speed in points per millisecond toward it.
  func release(to: Double, speed: Double, response: Double, stays: Bool) {
    guard let from = held?.y else { return }
    held = (from, Spring(from: from, to: to, speed: speed, response: response), stays)
    Ticker.shared.add(self)
  }
  /// Give the view back to what CSS states.
  func drop() {
    if held == nil { return }
    held = nil
    apply(Ticker.shared.now)
  }

  func tick(_ now: Double) -> Bool {
    guard view != nil else { return false }
    let since = now - 8
    place.tick(now)
    opacity.tick(now)
    blur.tick(now)
    for play in plays where play.since < 0 { play.since = since }
    if let hold = held, let spring = hold.spring {
      if spring.since < 0 { spring.since = since }
      let y = spring.at(now)
      held = spring.done(now) ? (hold.stays ? (y, nil, false) : nil) : (y, spring, hold.stays)
    }
    apply(now)
    return held?.spring != nil || place.moving || opacity.moving || blur.moving || plays.contains { !$0.done(now) }
  }

  /// React Native or a new layout may have changed what the layer shows: put this motion's values back.
  func keep() {
    guard let layer = view?.layer else { return }
    // A blurred view that had no size when its blur was given gets its picture once it has one.
    let waits = blur.rest > 0.05 && soft?.showing != true && layer.bounds.width > 0 && layer.bounds.height > 0
    if !CATransform3DEqualToTransform(layer.transform, setTransform) || layer.opacity != setOpacity || soft?.moved == true || waits { apply(Ticker.shared.now) }
  }

  /// Take the blurred picture away with the view it stands for.
  func strip() {
    soft?.hide()
    soft = nil
  }

  func apply(_ now: Double) {
    guard let view = view else { return }
    var pose = place.at(now)
    var alpha = opacity.at(now)
    for play in plays {
      if let at = play.place(now) { pose = at }
      if let at = play.opacity(now) { alpha = at }
    }
    let size = view.bounds.size
    let v = pose.values
    let x = Double(size.width) * v[0] + v[1]
    let y = held?.y ?? (Double(size.height) * v[2] + v[3])
    var matrix = CATransform3DIdentity
    if v[4] != 1 || v[5] != 1 || v[6] != 0 {
      // The fixed point, from the layer's own anchor at its centre.
      let px = origin.map { Double(size.width) * $0[0] + $0[1] - Double(size.width) / 2 } ?? 0
      let py = origin.map { Double(size.height) * $0[2] + $0[3] - Double(size.height) / 2 } ?? 0
      matrix = CATransform3DMakeTranslation(CGFloat(-px), CGFloat(-py), 0)
      matrix = CATransform3DConcat(matrix, CATransform3DMakeScale(CGFloat(v[4]), CGFloat(v[5]), 1))
      matrix = CATransform3DConcat(matrix, CATransform3DMakeRotation(CGFloat(v[6] * Double.pi / 180), 0, 0, 1))
      matrix = CATransform3DConcat(matrix, CATransform3DMakeTranslation(CGFloat(px), CGFloat(py), 0))
    }
    matrix = CATransform3DConcat(matrix, CATransform3DMakeTranslation(CGFloat(x), CGFloat(y + Shift.of(view)), 0))
    let sigma = blur.at(now)
    setTransform = matrix
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    view.layer.transform = matrix
    var blurred = false
    if sigma > 0.05 {
      if soft == nil { soft = Soft(view) }
      blurred = soft?.show(sigma, most: max(sigma, blur.rest), matrix, alpha) ?? false
    } else {
      soft?.hide()
    }
    // A blurred view is clear: its picture shows in its place.
    setOpacity = blurred ? 0 : Float(alpha)
    view.layer.opacity = setOpacity
    CATransaction.commit()
  }
}

/// A gradient over a view's picture, as CSS `mask-image` draws one; a sweep moves it for ever.
final class Masking: Ticking {
  private weak var view: UIView?
  private let layer = CAGradientLayer()
  private var mask: Mask?
  private var position = 0.0
  private var since = -1.0

  init(_ view: UIView) { self.view = view }

  func take(_ next: Mask?) {
    mask = next
    since = -1
    position = next?.from ?? 0
    Ticker.shared.remove(self)
    guard let view = view else { return }
    guard let mask = next, mask.stops.count > 1 else {
      if view.layer.mask === layer { view.layer.mask = nil }
      return
    }
    apply()
    if mask.sweepMs > 0 { Ticker.shared.add(self) }
  }

  var endless: Bool { true }
  var seen: Bool { view.map(canShow) ?? false }

  func tick(_ now: Double) -> Bool {
    guard let mask = mask, view != nil, mask.sweepMs > 0 else { return false }
    if since < 0 { since = now }
    let run = ((now - since) / mask.sweepMs).truncatingRemainder(dividingBy: 1)
    let next = mask.from + (mask.to - mask.from) * mask.curve(min(1, run / mask.until))
    if next != position { position = next; apply() }
    return true
  }

  /// React Native clears a layer's mask when it restyles the view, and a new size needs a new gradient.
  func keep() {
    guard let view = view, mask != nil else { return }
    if view.layer.mask !== layer || layer.frame != view.bounds { apply() }
  }

  private func apply() {
    guard let view = view, let mask = mask else { return }
    let bounds = view.bounds
    let width = Double(bounds.width) * mask.size
    let height = Double(bounds.height)
    if width <= 0 || height <= 0 { return }
    let left = (Double(bounds.width) - width) * position
    let radians = mask.angle * Double.pi / 180
    let dx = sin(radians)
    let dy = -cos(radians)
    let length = abs(width * dx) + abs(height * dy)
    var last = 0.0
    let places = mask.stops.map { stop -> NSNumber in last = max(last, stop.part + stop.points / length); return NSNumber(value: last) }
    let x = left + width / 2
    let y = height / 2
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    layer.frame = bounds
    layer.colors = mask.stops.map { UIColor(white: 0, alpha: CGFloat($0.alpha)).cgColor }
    layer.locations = places
    layer.startPoint = CGPoint(x: (x - dx * length / 2) / Double(bounds.width), y: (y - dy * length / 2) / height)
    layer.endPoint = CGPoint(x: (x + dx * length / 2) / Double(bounds.width), y: (y + dy * length / 2) / height)
    if view.layer.mask !== layer { view.layer.mask = layer }
    CATransaction.commit()
  }

  func strip() {
    Ticker.shared.remove(self)
    if view?.layer.mask === layer { view?.layer.mask = nil }
  }
}

/// `position: sticky`: before each frame, holds a view at an edge of its scroller for as long as its parent lasts.
final class Sticky {
  private weak var view: UIView?
  private let top: Double?
  private let bottom: Double
  private var shift = 0.0

  init(_ view: UIView, _ edge: Json) {
    self.view = view
    top = number(edge["top"])
    bottom = number(edge["bottom"]) ?? 0
  }

  func place() {
    guard let view = view, let parent = view.superview else { return }
    // A frame holds the transform; the centre and the size do not.
    let own = Double(view.center.y - view.bounds.height / 2)
    let moved = Shift.of(view)
    var y = own + moved
    var box: UIView? = parent
    while let at = box, !(at is UIScrollView) {
      y += Double(at.center.y - at.bounds.height / 2) + Double(at.layer.transform.m42)
      box = at.superview
    }
    guard let scroller = box as? UIScrollView else { return }
    let offset = Double(scroller.contentOffset.y)
    let height = Double(view.bounds.height)
    var next: Double
    if let top = top { next = min(max(offset + top - y, 0), max(0, Double(parent.bounds.height) - own - height)) }
    else { next = min(max(offset + Double(scroller.bounds.height) - bottom - y - height, -max(0, own)), 0) }
    next += moved
    if next == shift && Double(view.layer.transform.m42) == shift { return }
    shift = next
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    view.layer.transform = CATransform3DMakeTranslation(0, CGFloat(next), 0)
    CATransaction.commit()
  }

  func strip() {
    guard let view = view, shift != 0, Double(view.layer.transform.m42) == shift else { return }
    view.layer.transform = CATransform3DIdentity
  }
}

/// `rides-keyboard`: holds the foot of a view, which ends above the home indicator at the window's foot, on the keyboard's
/// upper edge while the keyboard moves. The view's translation is the distance from where the layout has its foot to
/// where the keyboard comes to rest, set at once whenever either changes; the way there is one animation with the
/// keyboard's own duration and curve, which the system adds on top. So the page can take its new height in any frame
/// but the one in which the keyboard starts: a layout made there would be animated by the system as well.
final class Rider {
  private weak var view: UIView?
  private var watch: NSObjectProtocol?
  /// The keyboard's upper edge at rest, in the window; the window's safe foot until a keyboard has moved.
  private var line: CGFloat?
  private var moving = 0
  private var shift: CGFloat = 0
  private var rides = false

  /// The field in the view that the keyboard writes to.
  private static func focus(_ view: UIView) -> UIView? {
    if view.isFirstResponder { return view }
    for inner in view.subviews { if let found = focus(inner) { return found } }
    return nil
  }

  init(_ view: UIView) {
    self.view = view
    watch = NotificationCenter.default.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] note in self?.follow(note) }
  }

  private func follow(_ note: Notification) {
    guard let view = view, let window = view.window, let end = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue else { return }
    let seconds = (note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0
    let curve = (note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? NSNumber)?.uintValue ?? 0
    let rest = window.bounds.height - window.safeAreaInsets.bottom
    let next = min(window.convert(end, from: window.screen.coordinateSpace).minY, rest)
    // A keyboard raised for a field outside the view, or for one it would not cover, such as a search field at the head of
    // the page, leaves the view where the layout has it, and so does that keyboard's leaving.
    if next < rest { rides = Rider.focus(view).map { $0.convert($0.bounds, to: nil).maxY > next } ?? false }
    guard rides else { return }
    if seconds <= 0 { line = next; place(); return }
    moving += 1
    UIView.animate(withDuration: seconds, delay: 0, options: [UIView.AnimationOptions(rawValue: curve << 16), .beginFromCurrentState, .allowUserInteraction], animations: {
      self.line = next
      self.set(self.gap(view, window))
    }, completion: { _ in
      self.moving -= 1
      self.place()
    })
  }

  /// From where the layout has the view's foot to the keyboard's resting edge.
  private func gap(_ view: UIView, _ window: UIWindow) -> CGFloat {
    guard let parent = view.superview else { return 0 }
    // A frame holds the transform; the centre and the size do not.
    let foot = parent.convert(CGPoint(x: 0, y: view.center.y + view.bounds.height / 2), to: nil).y
    return (line ?? window.bounds.height - window.safeAreaInsets.bottom) - foot
  }

  private func set(_ next: CGFloat) {
    guard let view = view else { return }
    shift = next
    view.layer.transform = CATransform3DMakeTranslation(0, next, 0)
  }

  func place() {
    guard let view = view, let window = view.window else { return }
    let gap = gap(view, window)
    // At rest the view lies where the layout has it, unless the keyboard still covers its foot.
    let next = moving > 0 ? gap : min(0, gap)
    if next == shift && view.layer.transform.m42 == shift { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    set(next)
    CATransaction.commit()
  }

  func strip() {
    if let watch = watch { NotificationCenter.default.removeObserver(watch) }
    watch = nil
    guard let view = view, shift != 0, view.layer.transform.m42 == shift else { return }
    view.layer.transform = CATransform3DIdentity
  }
}

/// What this module put on one view. React Native hands the view of an unmounted box to a new one, which must not
/// inherit any of it.
final class Worn {
  private static var key: UInt8 = 0
  private static let views = NSHashTable<UIView>.weakObjects()
  private weak var view: UIView?
  private let tag: Int
  var motion: Motion?
  var masking: Masking?
  var sticky: Sticky?
  var rider: Rider?

  private init(_ view: UIView) { self.view = view; tag = view.tag }

  /// A view React Native does not take back into its pool goes without a word, and this with it.
  deinit {
    rider?.strip()
    if let masking = masking { Ticker.shared.remove(masking) }
    guard let motion = motion else { return }
    Ticker.shared.remove(motion)
    motion.strip()
  }

  static func known(_ view: UIView) -> Worn? { objc_getAssociatedObject(view, &key) as? Worn }
  static func of(_ view: UIView) -> Worn {
    if let worn = known(view), worn.tag == view.tag { return worn }
    strip(view)
    _ = hook
    let worn = Worn(view)
    objc_setAssociatedObject(view, &key, worn, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    views.add(view)
    return worn
  }
  func motionOf() -> Motion {
    if let motion = motion { return motion }
    let made = Motion(view!)
    motion = made
    return made
  }
  func maskingOf() -> Masking {
    if let masking = masking { return masking }
    let made = Masking(view!)
    masking = made
    return made
  }

  /// Take everything off a view: it leaves the tree, or belongs to another box now.
  static func strip(_ view: UIView) {
    guard let worn = known(view) else { return }
    objc_setAssociatedObject(view, &key, nil, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    views.remove(view)
    worn.masking?.strip()
    worn.sticky?.strip()
    worn.rider?.strip()
    if let motion = worn.motion {
      Ticker.shared.remove(motion)
      motion.strip()
      // Only what this module set is taken back; a value React Native gave the next box stays.
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      if CATransform3DEqualToTransform(view.layer.transform, motion.setTransform) { view.layer.transform = CATransform3DIdentity }
      if view.layer.opacity == motion.setOpacity { view.layer.opacity = 1 }
      CATransaction.commit()
    }
  }

  /// Before a frame is drawn: every view keeps what it was given, and sticky views take their places.
  static func keepAll() {
    for view in views.allObjects {
      guard let worn = known(view) else { continue }
      if worn.tag != view.tag { strip(view); continue }
      if view.window == nil { continue }
      worn.motion?.keep()
      worn.masking?.keep()
      worn.sticky?.place()
      worn.rider?.place()
    }
  }

  /// React Native's views say when they go back to its pool.
  private static let hook: Void = {
    guard let kind = NSClassFromString("RCTViewComponentView"),
          let original = class_getInstanceMethod(kind, NSSelectorFromString("prepareForRecycle")),
          let added = class_getInstanceMethod(UIView.self, #selector(UIView.aevenMotionRecycle)) else { return }
    method_exchangeImplementations(original, added)
  }()
}

extension UIView {
  /// Stands in for `prepareForRecycle` of React Native's views once exchanged, and calls the original under its own name.
  @objc dynamic func aevenMotionRecycle() {
    Worn.strip(self)
    aevenMotionRecycle()
  }
}
