import ExpoModulesCore
import WebKit

/// Clears the cookies of the pages visited in the app's browser and keeps those of the addresses named, which hold
/// the app's own sign-in. The app's requests and its web views each have a store, and both are cleared.
public final class AevenCookiesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AevenCookies")

    Function("canClear") { true }

    AsyncFunction("clearExcept") { (urls: [String], promise: Promise) in
      let hosts = urls.compactMap { URL(string: $0)?.host }
      // A cookie is kept when one of the hosts would receive it.
      let keeps: (HTTPCookie) -> Bool = { cookie in
        let domain = cookie.domain.hasPrefix(".") ? String(cookie.domain.dropFirst()) : cookie.domain
        return hosts.contains { $0 == domain || $0.hasSuffix("." + domain) }
      }
      let shared = HTTPCookieStorage.shared
      for cookie in shared.cookies ?? [] where !keeps(cookie) { shared.deleteCookie(cookie) }
      DispatchQueue.main.async {
        let store = WKWebsiteDataStore.default().httpCookieStore
        store.getAllCookies { cookies in
          let pending = DispatchGroup()
          for cookie in cookies where !keeps(cookie) {
            pending.enter()
            store.delete(cookie) { pending.leave() }
          }
          pending.notify(queue: .main) { promise.resolve(nil) }
        }
      }
    }
  }
}
