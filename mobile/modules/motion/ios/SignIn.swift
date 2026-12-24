import Foundation
import WebKit

/// Keeps the sign-in of web pages shown in the app and the app's own the same.
///
/// iOS holds their cookies in two stores. Each renewal replaces the token the next one needs, so the store that did not
/// make the last renewal holds a spent token, and using that ends the session. The newest token goes to both stores.
final class SignIn: NSObject, WKHTTPCookieStoreObserver {
  private static let names: Set<String> = ["accessToken", "refreshToken"]
  private let host: String
  private var pages: WKHTTPCookieStore { WKWebsiteDataStore.default().httpCookieStore }

  init(host: String) {
    self.host = host
    super.init()
    DispatchQueue.main.async { self.pages.add(self) }
  }

  func cookiesDidChange(in cookieStore: WKHTTPCookieStore) { level {} }

  /// Give both stores the newer token of each name. A token missing from one store is left to that store: it signed out.
  func level(_ done: @escaping () -> Void) {
    DispatchQueue.main.async {
      self.pages.getAllCookies { all in
        let own = HTTPCookieStorage.shared
        let group = DispatchGroup()
        for name in Self.names {
          let mine: (HTTPCookie) -> Bool = { $0.name == name && $0.domain == self.host }
          guard let page = all.first(where: mine), let app = own.cookies?.first(where: mine), page.value != app.value else { continue }
          if Self.issued(page) >= Self.issued(app) { own.setCookie(page) } else {
            group.enter()
            self.pages.setCookie(app) { group.leave() }
          }
        }
        group.notify(queue: .main, execute: done)
      }
    }
  }

  /// When a token was made, as the token itself says.
  private static func issued(_ cookie: HTTPCookie) -> Double {
    let parts = cookie.value.split(separator: ".")
    guard parts.count == 3 else { return 0 }
    var text = parts[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    text += String(repeating: "=", count: (4 - text.count % 4) % 4)
    guard let data = Data(base64Encoded: text), let claims = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return 0 }
    return (claims["iat"] as? NSNumber)?.doubleValue ?? 0
  }
}
