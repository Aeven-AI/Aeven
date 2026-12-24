import ExpoModulesCore

/// Stores the app's cookies the moment they change, and puts them back when the app starts. iOS keeps a changed cookie in
/// memory for some seconds before it stores it. An app ended in that time would start with the cookie before, and the
/// API refuses a refresh token that a newer one replaced: the user would be signed out.
public final class KeptCookies: ExpoAppDelegateSubscriber {
  private let queue = DispatchQueue(label: "io.aeven.cookies")
  private var stored: Data?

  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    putBack()
    NotificationCenter.default.addObserver(forName: .NSHTTPCookieManagerCookiesChanged, object: nil, queue: nil) { [weak self] _ in
      self?.queue.async { self?.store() }
    }
    queue.async { [weak self] in self?.store() }
    return true
  }

  private static let file: URL? = {
    let manager = FileManager.default
    guard let folder = try? manager.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true) else { return nil }
    return folder.appendingPathComponent("cookies.plist")
  }()

  private func store() {
    let kept = (HTTPCookieStorage.shared.cookies ?? []).filter { !$0.isSessionOnly }
      .sorted { ($0.domain, $0.path, $0.name) < ($1.domain, $1.path, $1.name) }
      .map { cookie in Dictionary(uniqueKeysWithValues: (cookie.properties ?? [:]).map { ($0.key.rawValue, $0.value is URL ? "\($0.value)" : $0.value) }) }
    guard var file = KeptCookies.file, let data = try? PropertyListSerialization.data(fromPropertyList: kept, format: .binary, options: 0), data != stored,
          (try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])) != nil else { return }
    stored = data
    // A sign-in stays on its device, as the system's own cookies do.
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? file.setResourceValues(values)
  }

  private func putBack() {
    guard let file = KeptCookies.file, let data = try? Data(contentsOf: file),
          let kept = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [[String: Any]] else { return }
    let cookies = kept.compactMap { one in HTTPCookie(properties: Dictionary(uniqueKeysWithValues: one.map { (HTTPCookiePropertyKey($0.key), $0.value) })) }
    let storage = HTTPCookieStorage.shared
    // One removed just before the app ended may be there still.
    for cookie in storage.cookies ?? [] where !cookies.contains(where: { $0.name == cookie.name && $0.domain == cookie.domain && $0.path == cookie.path }) { storage.deleteCookie(cookie) }
    for cookie in cookies { storage.setCookie(cookie) }
  }
}
