import ExpoModulesCore
import ImageIO
import ObjectiveC
import UIKit

/// Runs just before Core Animation hands a frame to the render server, after everything the main queue did in this
/// turn of the run loop, React Native's mount included: what is set here is in the frame that shows the mount.
private final class BeforeFrame {
  private var observer: CFRunLoopObserver?
  private var work: [() -> Void] = []

  func add(_ run: @escaping () -> Void) {
    work.append(run)
    if observer != nil { return }
    // Core Animation commits at order 2,000,000.
    let made = CFRunLoopObserverCreateWithHandler(kCFAllocatorDefault, CFRunLoopActivity.beforeWaiting.rawValue, true, 1_999_000) { [weak self] _, _ in
      for run in self?.work ?? [] { run() }
    }
    CFRunLoopAddObserver(CFRunLoopGetMain(), made, .commonModes)
    observer = made
  }

  deinit { if let observer = observer { CFRunLoopObserverInvalidate(observer) } }
}

/// Commands to views, kept until React Native has mounted the view they name: a movement then starts in the frame that
/// shows what else changed, and a new view has its place before it is first drawn.
private final class Orders {
  private struct Order { let tag: Int; let since: Double; let run: (UIView) -> Void }
  private var waiting: [Order] = []
  private let find: (Int) -> UIView?

  init(find: @escaping (Int) -> UIView?) { self.find = find }

  func give(_ tag: Int, _ run: @escaping (UIView) -> Void) { waiting.append(Order(tag: tag, since: nowMs(), run: run)) }

  func carryOut() {
    if waiting.isEmpty { return }
    let now = nowMs()
    waiting = waiting.filter { order in
      if let view = find(order.tag) { order.run(view); return false }
      // A view whose commit was replaced before it mounted never comes.
      return now - order.since < 30_000
    }
  }
}

/// How far down its scroller's content a view stands, without what only moves it on the screen.
private func down(_ view: UIView) -> (y: Double, scroller: UIScrollView)? {
  var y = 0.0
  var box = view
  while let parent = box.superview {
    if let scroller = parent as? UIScrollView { return (y, scroller) }
    y += Double(box.center.y - box.bounds.height * box.layer.anchorPoint.y)
    box = parent
  }
  return nil
}

/// A scroll in the time and on the curve browsers give `behavior: 'smooth'`. A finger, or any other scroll, ends it.
/// Stretches on its way without rows yet are passed over: the screen before them is followed by the one after them.
private final class Glide: Ticking {
  private weak var view: UIScrollView?
  /// Where it stands between two pixels.
  private var place: Double
  private var to: Double
  private var at: Double
  /// How much of the curve has passed.
  private var gone = 0.0
  /// The stretches of content without rows yet, topmost first, as JavaScript last told them.
  private var holes: [Hole] = []
  struct Hole { let top: Double; let bottom: Double }
  private let floor: Bool
  private let ms: Double
  private var since = -1.0
  private static let curve = curveOf(["bezier": [0.4, 0, 0, 1]])
  /// For a way whose rows are still coming in: it gathers speed more slowly, so that they are there when it arrives.
  private static let gentle = curveOf(["bezier": [0.6, 0, 0.2, 1]])
  private var waits = false
  private var ended = false
  /// Runs when it has passed over rows: what is in sight now is new.
  var passed: () -> Void = {}

  init(_ view: UIScrollView, to: Double, floor: Bool, ms: Double) {
    self.view = view
    self.to = to
    self.floor = floor
    self.ms = ms
    place = Double(view.contentOffset.y)
    at = place
  }

  func pass(_ holes: [Hole]) {
    if since < 0 { waits = !holes.isEmpty }
    self.holes = holes
  }

  func tick(_ now: Double) -> Bool {
    guard let view = view, !view.isTracking, abs(Double(view.contentOffset.y) - at) < 1 else { ended = true; return false }
    if since < 0 { since = now - 8 }
    var over = false
    let end = max(0, Double(view.contentSize.height + view.adjustedContentInset.bottom - view.bounds.height))
    let share = min(max((now - since) / ms, 0), 1)
    let goal = floor ? end : min(to, end)
    let part = (waits ? Glide.gentle : Glide.curve)(share)
    if share >= 1 || part >= 1 {
      place = goal
    } else {
      // Each step is its part of the way that is left, so a way that grows or shrinks meanwhile changes the speed and not the place.
      let room = Double(view.bounds.height)
      let ahead = goal <= place ? [] : holes.filter { $0.bottom > place && $0.top < goal + room }
      // A row above that changed its height can have moved an empty one into the screen: it is left at once.
      let left = ahead.reduce(0.0) { $1.bottom <= goal ? $0 + $1.bottom - max($1.top - room, place) : $0 }
      var next = place + max(0, abs(goal - place) - left) * (part - gone) / (1 - gone) * (goal < place ? -1 : 1)
      for hole in ahead where next > hole.top - room {
        // What it ends on is not in yet: it waits before the empty rows.
        if hole.bottom > goal { next = max(place, hole.top - room); break }
        next = min(goal, hole.bottom + next - max(place, hole.top - room))
        over = true
      }
      place = next
    }
    gone = part
    view.contentOffset.y = CGFloat(place)
    at = Double(view.contentOffset.y)
    if over { passed() }
    ended = share >= 1
    return share < 1
  }

  /// A mount after the last step can have moved an empty row into the screen: it is passed over before the frame is drawn.
  func leave(_ view: UIScrollView) {
    if ended || holes.isEmpty || since < 0 || view !== self.view || view.isTracking { return }
    let room = Double(view.bounds.height)
    let end = max(0, Double(view.contentSize.height + view.adjustedContentInset.bottom - view.bounds.height))
    let goal = floor ? end : min(to, end)
    guard let hole = holes.first(where: { $0.bottom > place + 0.5 && $0.top < place + room - 0.5 }), hole.bottom <= goal else { return }
    place = hole.bottom
    view.contentOffset.y = CGFloat(place)
    at = Double(view.contentOffset.y)
    passed()
  }

  /// The scroller has moved along with its rows.
  func shift(_ view: UIScrollView, _ by: Double) {
    if view !== self.view { return }
    place += by
    to += by
    at = Double(view.contentOffset.y)
  }

  var endless: Bool { false }
  var seen: Bool { true }
}

/// The stretches in a flat list of their tops and bottoms.
private func holesOf(_ edges: [Double]) -> [Glide.Hole] { stride(from: 0, to: edges.count - 1, by: 2).map { Glide.Hole(top: edges[$0], bottom: edges[$0 + 1]) } }

/// Scrolls that belong to a layout the main thread has not mounted yet, and scrollers that stay at their end.
private final class Scrolls {
  private struct Wanted { let view: UIScrollView; let y: Double?; let by: Double; let content: Double; let since: Double }
  private var waiting: Wanted?
  /// Scrollers last sent to their end, where each stays as its content or it itself changes height, by the element each
  /// was for: React Native hands a view on once its element has gone, and the next page starts at its own top.
  private let ends = NSMapTable<UIScrollView, NSNumber>.weakToStrongObjects()
  private static var watchKey: UInt8 = 0

  private func staysAtEnd(_ view: UIScrollView) -> Bool { ends.object(forKey: view).map { $0.intValue == view.superview?.tag } ?? false }
  private func stayAtEnd(_ view: UIScrollView, _ stays: Bool) {
    if stays, let tag = view.superview?.tag { ends.setObject(NSNumber(value: tag), forKey: view) } else { ends.removeObject(forKey: view) }
  }

  private func end(_ view: UIScrollView, content: Double? = nil) -> Double {
    max(0, (content ?? Double(view.contentSize.height)) + Double(view.adjustedContentInset.bottom) - Double(view.bounds.height))
  }

  private func follow(_ view: UIScrollView) {
    if objc_getAssociatedObject(view, &Scrolls.watchKey) != nil { return }
    // The scroller holds its own observers, so both go together.
    let observers = [
      view.observe(\.contentSize, options: [.old, .new]) { [weak self] view, change in
        guard let before = change.oldValue, let after = change.newValue, before.height != after.height else { return }
        self?.stay(view, contentBefore: Double(before.height), heightBefore: Double(view.bounds.height))
      },
      view.layer.observe(\.bounds, options: [.old, .new]) { [weak self, weak view] _, change in
        guard let view = view, let before = change.oldValue, let after = change.newValue, before.height != after.height else { return }
        self?.stay(view, contentBefore: Double(view.contentSize.height), heightBefore: Double(before.height), offsetBefore: Double(before.origin.y))
      },
    ]
    objc_setAssociatedObject(view, &Scrolls.watchKey, observers, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
  }

  /// Keep a reader who was at the end there, in the frame that draws the new height.
  private func stay(_ view: UIScrollView, contentBefore: Double, heightBefore: Double, offsetBefore: Double? = nil) {
    // A finger holds the content where it is.
    if !staysAtEnd(view) || contentBefore == 0 || heightBefore == 0 || view.isTracking { return }
    let was = offsetBefore ?? Double(view.contentOffset.y)
    if was < contentBefore + Double(view.adjustedContentInset.bottom) - heightBefore - 2 { return }
    let to = end(view)
    if to != Double(view.contentOffset.y) { view.contentOffset = CGPoint(x: view.contentOffset.x, y: CGFloat(to)) }
  }

  /// - Parameters:
  ///   - y: the wanted offset, or nil to move by `by` from wherever the reader is.
  ///   - content: the content's height the offset was computed for.
  func scroll(_ view: UIScrollView, y: Double?, by: Double, content: Double) {
    let before = waiting.flatMap { $0.view === view ? $0 : nil }
    // Two shifts of one layout add up; a stated place replaces what came before it.
    let sum = y == nil && before != nil && before?.y == nil ? by + (before?.by ?? 0) : by
    let place = y == nil ? before?.y.map { $0 + by } : y
    if let y = y {
      stayAtEnd(view, y > 0 && y >= content - Double(view.bounds.height) - 2)
      follow(view)
    }
    waiting = Wanted(view: view, y: place, by: sum, content: content, since: nowMs())
    settle()
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.26) { [weak self] in self?.settle() }
  }

  private var gliding: Glide?
  /// Travel to an offset, or to the end and stay there.
  /// - Parameter holes: the stretches on the way without rows yet.
  func glide(_ view: UIScrollView, y: Double, floor: Bool, ms: Double, holes: [Glide.Hole]) {
    stayAtEnd(view, floor)
    follow(view)
    if let before = gliding { Ticker.shared.remove(before) }
    // A fling still under way would move the scroller beside the glide, which ends at any other scroll.
    if view.isDecelerating { view.setContentOffset(view.contentOffset, animated: false) }
    let made = Glide(view, to: y, floor: floor, ms: ms)
    made.pass(holes)
    made.passed = { [weak self, weak view] in if let view = view { self?.noteAll(view) } }
    gliding = made
    Ticker.shared.add(made)
  }
  /// The stretches without rows on the way of the travel under way are these now.
  func pass(_ holes: [Glide.Hole]) { gliding?.pass(holes) }

  /// The rows in sight of a list, topmost first, and how far down the scroller's content each stood in the last frame.
  private struct Row { weak var view: UIView?; let tag: Int; let y: Double }
  /// `tag`: the element the view stood for when it was given. React Native hands a view on once its element has gone.
  private final class Kept { let tag: Int; var rows: [Row] = []; init(_ tag: Int) { self.tag = tag } }
  private let lists = NSMapTable<UIView, Kept>.weakToStrongObjects()

  /// Hold the topmost visible row of a list where the reader has it, whatever a mount changes above it.
  func keep(_ list: UIView) { lists.setObject(Kept(list.tag), forKey: list) }

  /// Runs before each frame: moves the scroller along with the row it held in the last one.
  func hold() {
    for case let list as UIView in lists.keyEnumerator() {
      guard let kept = lists.object(forKey: list), kept.tag == list.tag, let (top, scroller) = down(list) else { continue }
      let y = { (row: UIView) in top + Double(row.center.y - row.bounds.height * row.layer.anchorPoint.y) }
      let shows = { (row: UIView) in !row.isHidden && row.bounds.height > 0 }
      let offset = Double(scroller.contentOffset.y)
      // At its end it stays there.
      if staysAtEnd(scroller) && offset >= end(scroller) - 2 { kept.rows = []; continue }
      if let row = kept.rows.first(where: { $0.view?.superview === list && $0.view?.tag == $0.tag && $0.view.map(shows) == true }), let view = row.view {
        let by = y(view) - row.y
        if abs(by) > 0.1 {
          scroller.contentOffset.y = CGFloat(min(max(offset + by, 0), end(scroller)))
          gliding?.shift(scroller, by)
        }
      }
      note(kept, of: list, top, scroller)
      gliding?.leave(scroller)
    }
  }
  /// Remember which rows are in sight, and where.
  private func note(_ kept: Kept, of list: UIView, _ top: Double, _ scroller: UIScrollView) {
    let y = { (row: UIView) in top + Double(row.center.y - row.bounds.height * row.layer.anchorPoint.y) }
    let from = Double(scroller.contentOffset.y)
    kept.rows = list.subviews.lazy.filter { !$0.isHidden && $0.bounds.height > 0 && y($0) + Double($0.bounds.height) > from }.prefix(4).map { Row(view: $0, tag: $0.tag, y: y($0)) }
  }
  private func noteAll(_ view: UIScrollView) {
    for case let list as UIView in lists.keyEnumerator() {
      if let kept = lists.object(forKey: list), let (top, scroller) = down(list), scroller === view { note(kept, of: list, top, scroller) }
    }
  }

  /// A sideways offset that waits for the content that makes room for it. `from`: where the strip stood meanwhile.
  private struct Across { let x: Double; let content: Double; let since: Double; var from: Double? }
  private var across: [Int: Across] = [:]
  private let find: (Int) -> UIScrollView?

  init(_ find: @escaping (Int) -> UIScrollView?) { self.find = find }

  /// - Parameter content: the content's width the offset was computed for.
  func scrollAcross(_ tag: Int, x: Double, content: Double) {
    across[tag] = Across(x: x, content: content, since: nowMs())
    settle()
  }

  /// A strip in a closed pane gets its layout when the pane opens, so a mounted one waits for as long as it takes.
  private func settleAcross() {
    for (tag, wanted) in across {
      guard let view = find(tag) else {
        if wanted.from != nil || nowMs() - wanted.since > 10_000 { across[tag] = nil }
        continue
      }
      let at = Double(view.contentOffset.x), laidOut = Double(view.contentSize.width), width = Double(view.bounds.width)
      // The reader moved it meanwhile.
      if let from = wanted.from, abs(from - at) > 0.5 { across[tag] = nil; continue }
      across[tag]?.from = at
      let room = max(0, laidOut - width)
      if width == 0 || (room < wanted.x && abs(laidOut - wanted.content) > 1) { continue }
      view.contentOffset.x = CGFloat(min(wanted.x, room))
      across[tag] = nil
    }
  }

  func settle() {
    if !across.isEmpty { settleAcross() }
    guard let wanted = waiting else { return }
    let laidOut = Double(wanted.view.contentSize.height)
    // A layout replaced by a newer one never mounts.
    if abs(laidOut - wanted.content) > 1 && nowMs() - wanted.since < 250 { return }
    waiting = nil
    let last = end(wanted.view)
    // The end is that of the layout on screen, also when the one it was computed for has not come in time.
    let y = wanted.y != nil && staysAtEnd(wanted.view) ? last : min(max(wanted.y ?? Double(wanted.view.contentOffset.y) + wanted.by, 0), last)
    if CGFloat(y) != wanted.view.contentOffset.y { wanted.view.contentOffset = CGPoint(x: wanted.view.contentOffset.x, y: CGFloat(y)) }
  }
}

/// Lets a finger pull a sheet down, wholly on the main thread: the sheet follows it in the frame the touch arrives in,
/// and its content gets a cancel, so nothing inside scrolls or is pressed meanwhile. A finger that starts on something
/// that can still scroll up scrolls that instead.
private final class Sheets: NSObject, UIGestureRecognizerDelegate {
  private let released: (Int) -> Void
  private weak var sheet: UIView?
  private var tag = 0
  private var pan: UIPanGestureRecognizer?
  private var base = 0.0
  private var offset = 0.0

  private static let rubberBand = 64.0
  /// UIScrollView's normal deceleration rate per millisecond.
  private static let deceleration = 0.998
  private static let closeResponse = 0.38
  private static let settleResponse = 0.4

  init(released: @escaping (Int) -> Void) { self.released = released }

  func set(_ tag: Int, _ view: UIView) {
    clear(self.tag)
    self.tag = tag
    sheet = view
    Worn.of(view).motionOf().drop()
    let made = UIPanGestureRecognizer(target: self, action: #selector(pulled(_:)))
    made.delegate = self
    view.addGestureRecognizer(made)
    pan = made
  }

  func clear(_ tag: Int) {
    if tag != self.tag { return }
    if let pan = pan { pan.view?.removeGestureRecognizer(pan) }
    pan = nil
    sheet = nil
  }

  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    guard let pan = recognizer as? UIPanGestureRecognizer, let sheet = sheet else { return false }
    let speed = pan.velocity(in: sheet)
    if speed.y <= abs(speed.x) { return false }
    var at = sheet.hitTest(pan.location(in: sheet), with: nil)
    while let view = at, view !== sheet {
      if let scroller = view as? UIScrollView, scroller.contentOffset.y > -scroller.adjustedContentInset.top { return false }
      at = view.superview
    }
    return true
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

  @objc private func pulled(_ pan: UIPanGestureRecognizer) {
    guard let sheet = sheet else { return }
    let motion = Worn.of(sheet).motionOf()
    switch pan.state {
    case .began:
      base = motion.grab()
      cancelOthers(sheet, pan)
      fallthrough
    case .changed:
      let travel = base + Double(pan.translation(in: sheet.superview).y)
      let band = Sheets.rubberBand
      offset = travel < 0 ? -(1 - 1 / ((-travel * 0.55) / band + 1)) * band : travel
      motion.drag(offset)
    case .ended, .cancelled, .failed:
      let speed = Double(pan.velocity(in: sheet.superview).y) / 1000
      let height = Double(sheet.bounds.height)
      let rests = offset + speed * Sheets.deceleration / (1 - Sheets.deceleration)
      let closes = pan.state == .ended && offset > 0 && rests > height / 2
      if closes { motion.release(to: height, speed: speed, response: Sheets.closeResponse, stays: true) }
      else { motion.release(to: 0, speed: offset > 0 ? -speed : speed, response: Sheets.settleResponse, stays: false) }
      if closes { released(tag) }
    default: break
    }
  }
}

/// Moves, fades and masks mounted views on their layers, with the screen's frames; JavaScript only starts a movement.
public final class MotionModule: Module {
  private let beforeFrame = BeforeFrame()
  private lazy var orders = Orders { [weak self] tag in self?.appContext?.findView(withTag: tag, ofType: UIView.self) }
  private lazy var scrolls = Scrolls { [weak self] tag in self?.scroller(tag) }
  private lazy var sheets = Sheets { [weak self] tag in self?.sendEvent("onSheetClosed", ["tag": tag]) }
  private var signIn: SignIn?
  private lazy var slides = Slides { [weak self] tag, phase in self?.sendEvent("onSlide", ["tag": tag, "phase": phase]) }
  private lazy var mounts = Mounts { [weak self] in
    self?.orders.carryOut()
    self?.scrolls.hold()
    self?.scrolls.settle()
  }
  private var listening = false

  /// Main thread only.
  private func listen() {
    mounts.start()
    if listening { return }
    listening = true
    Soft.warm()
    Fold.ended = { [weak self] tag in self?.sendEvent("onFolded", ["tag": tag]) }
    beforeFrame.add { [weak self] in
      self?.orders.carryOut()
      self?.scrolls.hold()
      self?.scrolls.settle()
      Caret.followAll()
      Fold.placeAll()
      Worn.keepAll()
      Ink.placeAll()
      Ticker.shared.wake(nowMs())
    }
  }

  private func picture(_ tag: Int) -> UIImage? {
    var open: [UIView] = appContext?.findView(withTag: tag, ofType: UIView.self).map { [$0] } ?? []
    while !open.isEmpty {
      let next = open.removeFirst()
      if let image = (next as? UIImageView)?.image { return image }
      open.append(contentsOf: next.subviews)
    }
    return nil
  }

  private func scroller(_ tag: Int) -> UIScrollView? {
    guard let view = appContext?.findView(withTag: tag, ofType: UIView.self) else { return nil }
    if let own = view as? UIScrollView { return own }
    var open = view.subviews
    while !open.isEmpty {
      let next = open.removeFirst()
      if let found = next as? UIScrollView { return found }
      open.append(contentsOf: next.subviews)
    }
    return nil
  }

  /// Wait until a view is on the screen. React Native makes views ahead of putting them in the window, and the screen
  /// shows one with the frame after that.
  private func awaitScreen(_ view: UIView, _ done: @escaping () -> Void) {
    let there = view.window != nil
    DispatchQueue.main.asyncAfter(deadline: .now() + (there ? 0.034 : 0.008)) { [weak self, weak view] in
      if there { done() } else if let view = view { self?.awaitScreen(view, done) }
    }
  }

  public func definition() -> ModuleDefinition {
    Name("AevenMotion")

    Events("onSheetClosed", "onSlide", "onFolded", "onSeen")

    // No view's content is blurred live here: `canSoften` blurs a picture of it, and the system's blur view what lies
    // behind a box.
    Constants(["canBlur": false, "canSoften": true, "canFold": true, "canHaze": true, "canSlide": true, "canInk": true, "canSee": true, "canFollowCaret": true, "canRide": true])

    View(Haze.self) {
      Prop("state") { (view: Haze, given: String) in view.take(given) }
    }

    Function("carry") { (given: String) in
      guard let data = given.data(using: .utf8), let list = (try? JSONSerialization.jsonObject(with: data)) as? [[Any]] else { return }
      var runs: [(Int, (UIView) -> Void)] = []
      for entry in list {
        guard entry.count >= 2, let tag = (entry[0] as? NSNumber)?.intValue, let kind = entry[1] as? String else { continue }
        let value = entry.count > 2 ? entry[2] as? Json : nil
        switch kind {
        case "move":
          guard let value = value else { continue }
          let move = Move(value)
          runs.append((tag, { view in Worn.of(view).motionOf().take(move) }))
        case "stick":
          runs.append((tag, { view in
            let worn = Worn.of(view)
            worn.sticky?.strip()
            worn.sticky = value.map { Sticky(view, $0) }
            worn.sticky?.place()
          }))
        case "fold":
          guard let value = value, let timing = Timing(value["timing"] as? Json) else { continue }
          let open = (value["open"] as? NSNumber)?.boolValue ?? true
          runs.append((tag, { view in Fold.of(view).take(open: open, timing: timing) }))
        case "ink":
          guard let value = value, let id = (value["id"] as? NSNumber)?.intValue, let ms = (value["ms"] as? NSNumber)?.doubleValue else { continue }
          let delay = (value["delay"] as? NSNumber)?.doubleValue ?? 0
          runs.append((tag, { view in Ink.fade(view, id: id, ms: ms, delay: delay) }))
        case "ride":
          runs.append((tag, { view in
            let worn = Worn.of(view)
            worn.rider?.strip()
            worn.rider = value == nil ? nil : Rider(view)
            worn.rider?.place()
          }))
        case "keep":
          runs.append((tag, { [weak self] view in self?.scrolls.keep(view) }))
        case "caret":
          let edge = (value?["edge"] as? NSNumber)?.doubleValue
          runs.append((tag, { view in Caret.set(view, edge: edge) }))
        case "seen":
          runs.append((tag, { [weak self] view in self?.awaitScreen(view) { self?.sendEvent("onSeen", ["tag": tag]) } }))
        case "slide":
          let side = value?["side"] as? String
          runs.append((tag, { [weak self] view in self?.slides.side(tag, view, side) }))
        default:
          let mask = value.map { Mask($0) }
          runs.append((tag, { view in Worn.of(view).maskingOf().take(mask) }))
        }
      }
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { return }
        self.listen()
        for (tag, run) in runs { self.orders.give(tag, run) }
        self.orders.carryOut()
      }
    }

    AsyncFunction("levelSignIn") { (host: String, promise: Promise) in
      if self.signIn == nil { self.signIn = SignIn(host: host) }
      self.signIn?.level { promise.resolve() }
    }

    // The engine has no `Intl.DisplayNames`; the system knows the names.
    Function("languageName") { (code: String, reader: String) in
      Locale(identifier: reader).localizedString(forIdentifier: code) ?? ""
    }

    // The keyboard goes, whichever view has the keys: React Native knows its own fields only, not a terminal or a page.
    Function("dropKeys") {
      DispatchQueue.main.async { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
    }

    Function("flip") { (left: Bool) in
      DispatchQueue.main.async { [weak self] in self?.slides.flip(left) }
    }

    Function("sheet") { (tag: Int, pulls: Bool) in
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { return }
        self.listen()
        if pulls { self.orders.give(tag) { [weak self] view in self?.sheets.set(tag, view) }; self.orders.carryOut() }
        else { self.sheets.clear(tag) }
      }
    }

    Function("codeField") { (tag: Int, columns: Int) in
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { return }
        self.orders.give(tag) { view in CodeField.give(view, columns: columns) }
        self.orders.carryOut()
      }
    }

    // The average colour of the lower half of the picture a view shows.
    AsyncFunction("lowerColour") { (tag: Int) -> [Int]? in
      guard let picture = self.picture(tag)?.cgImage else { return nil }
      let side = 16
      var data = [UInt8](repeating: 0, count: side * side * 4)
      guard let space = CGColorSpace(name: CGColorSpace.sRGB),
        let context = CGContext(data: &data, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
      else { return nil }
      context.draw(picture, in: CGRect(x: 0, y: 0, width: side, height: side))
      return (0..<3).map { part in
        let values = stride(from: side * side * 2 + part, to: data.count, by: 4).map { Int(data[$0]) }
        return values.reduce(0, +) / values.count
      }
    }.runOnQueue(.main)

    // The middle square of a picture on white, as a PNG without transparency, in a file of its own.
    AsyncFunction("square") { (address: URL, side: Double) -> String in
      // Read no larger than its use needs: a photo of 48 megapixels takes 190 MB in full.
      guard let source = CGImageSourceCreateWithURL(address as CFURL, nil), let about = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let across = (about[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue, let down = (about[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue, min(across, down) > 0,
            let read = CGImageSourceCreateThumbnailAtIndex(source, 0, [
              kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
              kCGImageSourceThumbnailMaxPixelSize: (side * max(across, down) / min(across, down)).rounded(.up),
            ] as CFDictionary) else { throw Exception(name: "NoPicture", description: "This file is no picture.") }
      let picture = UIImage(cgImage: read)
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      format.opaque = true
      let scale = side / min(picture.size.width, picture.size.height)
      let (width, height) = (picture.size.width * scale, picture.size.height * scale)
      let icon = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).pngData { drawing in
        UIColor.white.setFill()
        drawing.fill(CGRect(x: 0, y: 0, width: side, height: side))
        picture.draw(in: CGRect(x: (side - width) / 2, y: (side - height) / 2, width: width, height: height))
      }
      let file = FileManager.default.temporaryDirectory.appendingPathComponent("square-\(UUID().uuidString).png")
      try icon.write(to: file)
      return file.absoluteString
    }

    Function("glide") { (tag: Int, y: Double, floor: Bool, ms: Double, holes: [Double]) in
      DispatchQueue.main.async { [weak self] in
        guard let self = self, let view = self.scroller(tag) else { return }
        self.listen()
        self.scrolls.glide(view, y: y, floor: floor, ms: ms, holes: holesOf(holes))
      }
    }

    Function("glidePast") { (_: Int, holes: [Double]) in
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { return }
        self.scrolls.pass(holesOf(holes))
      }
    }

    Function("scrollAcross") { (tag: Int, x: Double, content: Double) in
      DispatchQueue.main.async { [weak self] in
        guard let self = self else { return }
        self.listen()
        self.scrolls.scrollAcross(tag, x: x, content: content)
      }
    }

    Function("scroll") { (tag: Int, y: Double?, by: Double, content: Double) in
      DispatchQueue.main.async { [weak self] in
        guard let self = self, let view = self.scroller(tag) else { return }
        self.listen()
        self.scrolls.scroll(view, y: y, by: by, content: content)
      }
    }
  }
}
