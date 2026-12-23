import ExpoModulesCore
import UIKit

/// Runs when the app has launched: React Native's factory exists by then, and no surface has started.
public final class MotionAppStart: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    AevenTextFrames.seatCompressedText()
    return true
  }
}
