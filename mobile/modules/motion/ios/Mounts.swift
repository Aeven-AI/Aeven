import Expo
import React
import UIKit

/// Runs as React Native has changed the views, before Core Animation can send any of it to the screen: that happens at
/// the end of a turn of the run loop or with the screen's clock, whichever comes first.
final class Mounts: NSObject, RCTSurfacePresenterObserver {
  private let run: () -> Void
  private weak var presenter: NSObject?

  init(_ run: @escaping () -> Void) { self.run = run }

  /// Main thread only. - Returns: whether it runs from here on; not before React Native itself has started.
  @discardableResult
  func start() -> Bool {
    if presenter != nil { return true }
    guard let provider = UIApplication.shared.delegate as? ExpoReactNativeFactoryProvider, let factory = provider.reactNativeFactory,
          // Its host is a C++ type to Swift, with this as a public property. It has the methods of RCTSurfacePresenterStub
          // through a category, which a cast to that does not see.
          let found = factory.value(forKeyPath: "rootViewFactory.reactHost.surfacePresenter") as? NSObject else { return false }
    let add = #selector(RCTSurfacePresenterStub.add(_:))
    if !found.responds(to: add) { return false }
    found.perform(add, with: self)
    presenter = found
    return true
  }

  func didMountComponents(withRootTag rootTag: Int) { run() }
}
