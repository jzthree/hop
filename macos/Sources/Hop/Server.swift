import Foundation
import Security

// Where the window points, and how it gets in.
//
// "This Mac" (the default) is the hop daemon on this machine, reached on
// its own loopback port — never through the public tunnel, so typing does
// not make a round trip through the internet. You sign in once with Touch ID
// (SignIn.swift) or a code; the sign-in is kept in the Keychain and set as
// the login cookie. A remote hop (e.g. https://hop.example.org) is used like
// a browser would: its own login page, its cookie kept by the web view.

enum ServerChoice: Equatable {
    case local
    case remote(URL)

    static let defaultsKey = "server"

    static var current: ServerChoice {
        get {
            if let s = UserDefaults.standard.string(forKey: defaultsKey), let u = URL(string: s), u.scheme?.hasPrefix("http") == true {
                return .remote(u)
            }
            return .local
        }
        set {
            switch newValue {
            case .local: UserDefaults.standard.removeObject(forKey: defaultsKey)
            case .remote(let u): UserDefaults.standard.set(u.absoluteString, forKey: defaultsKey)
            }
        }
    }
}

struct LocalDaemon {
    let port: Int
    let secret: String
    /// hop's public address (its tunnel, e.g. https://hop.zhoulab.io): links
    /// agents print and pages share point there.
    var publicURL: URL? = nil

    var base: URL { URL(string: "http://127.0.0.1:\(port)/")! }

    static var hopHome: URL {
        if let h = ProcessInfo.processInfo.environment["HOP_HOME"], !h.isEmpty { return URL(fileURLWithPath: h) }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".hop2")
    }

    /// The running daemon's port and secret, from the file it writes at start.
    static func read() -> LocalDaemon? {
        let url = hopHome.appendingPathComponent(".tunnel-state")
        guard let data = try? Data(contentsOf: url),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let secret = obj["sessionSecret"] as? String, !secret.isEmpty else { return nil }
        let port = (obj["port"] as? Int) ?? Int(obj["port"] as? String ?? "") ?? 0
        let pub = (obj["url"] as? String).flatMap { URL(string: $0) }.flatMap { $0.host != nil && $0.scheme == "https" ? $0 : nil }
        return port > 0 ? LocalDaemon(port: port, secret: secret, publicURL: pub) : nil
    }

    /// Is it answering?
    func isUp() async -> Bool {
        var req = URLRequest(url: base.appendingPathComponent("health"))
        req.timeoutInterval = 2
        guard let (_, resp) = try? await URLSession.shared.data(for: req) else { return false }
        return (resp as? HTTPURLResponse)?.statusCode == 200
    }

    enum TokenCheck { case ok, rejected, unreachable }

    /// Does this sign-in still open hop — and if not, did hop say no, or not
    /// answer (still starting after a restart)?
    func check(_ token: String) async -> TokenCheck {
        var req = URLRequest(url: base.appendingPathComponent("api/auth"))
        req.timeoutInterval = 4
        // This cookie, not whatever the shared cookie jar holds.
        req.httpShouldHandleCookies = false
        req.setValue("tunnel_session=\(token)", forHTTPHeaderField: "Cookie")
        guard let (_, resp) = try? await URLSession.shared.data(for: req), let http = resp as? HTTPURLResponse else { return .unreachable }
        switch http.statusCode {
        case 200: return .ok
        case 401, 403: return .rejected
        default: return .unreachable
        }
    }

    /// A code from the sign-in window (SignIn.swift), for this app's own sign-in.
    func trade(code: String, secret: String) async -> String? {
        var req = URLRequest(url: base.appendingPathComponent("api/app-sign-in"))
        req.httpMethod = "POST"
        req.timeoutInterval = 10
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpShouldHandleCookies = false
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["code": code, "verifier": secret, "label": "hop for Mac · \(Host.current().localizedName ?? "Mac")"])
        guard let (data, resp) = try? await URLSession.shared.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return obj["token"] as? String
    }

    /// End a sign-in on hop's side too, not only forget it here.
    func signOut(_ token: String) async {
        var req = URLRequest(url: base.appendingPathComponent("api/logout"))
        req.httpMethod = "POST"
        req.timeoutInterval = 6
        req.httpShouldHandleCookies = false
        req.setValue("tunnel_session=\(token)", forHTTPHeaderField: "Cookie")
        _ = try? await URLSession.shared.data(for: req)
    }

    enum Saved { case ok(String), none, unreachable }

    /// The sign-in kept from last time, if hop still takes it. Patient with a
    /// hop that is still coming up (right after a restart it answers /health
    /// before it answers sign-ins): only a "no" means signing in again.
    func savedSignIn(attempts: Int = 20) async -> Saved {
        guard let saved = Keychain.read() else { return .none }
        var daemon = self
        for attempt in 0..<attempts {
            if attempt > 0 {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                if let fresh = LocalDaemon.read() { daemon = fresh } // (maybe another port)
            }
            let verdict = await daemon.check(saved)
            Log.note("sign-in attempt \(attempt + 1): saved login \(verdict)")
            switch verdict {
            case .ok: return .ok(saved)
            case .rejected: Keychain.clear(); return .none
            case .unreachable: continue
            }
        }
        return .unreachable
    }
}

/// The app's sign-in, in the login Keychain (never on disk in the clear).
enum Keychain {
    private static let service = "hop for Mac"
    private static let account = "local-sign-in"
    /// What the app gave itself before it asked its person to sign in.
    private static let oldAccount = "local-device-token"

    private static func item(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }
    private static var query: [String: Any] { item(account) }

    static func read() -> String? { read(query) }
    /// The old one, taken out: to be ended once there is a real sign-in.
    static func takeOld() -> String? {
        let q = item(oldAccount), token = read(q)
        SecItemDelete(q as CFDictionary)
        return token
    }
    private static func read(_ item: [String: Any]) -> String? {
        var q = item
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func write(_ token: String) {
        SecItemDelete(query as CFDictionary)
        var q = query
        q[kSecValueData as String] = Data(token.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(q as CFDictionary, nil)
    }

    static func clear() { SecItemDelete(query as CFDictionary) }
}

/// The app's sign-in to this Mac's hop, as hop itself sets it: HttpOnly, so
/// no page's script reads it (a cookie for 127.0.0.1 goes to
/// every page there, hop port apps included), and SameSite=Lax.
enum SessionCookie {
    static func make(_ token: String) -> HTTPCookie {
        HTTPCookie(properties: [
            .name: "tunnel_session", .value: token, .domain: "127.0.0.1", .path: "/",
            .expires: Date().addingTimeInterval(400 * 86400),
            HTTPCookiePropertyKey("HttpOnly"): "TRUE",
            .sameSitePolicy: HTTPCookieStringPolicy.sameSiteLax
        ])!
    }
}

extension SessionCookie {
    static let name = "tunnel_session"
    @MainActor static func inPages() async -> HTTPCookie? {
        await WebWindowController.dataStore.httpCookieStore.allCookies().first { $0.name == name && $0.domain == "127.0.0.1" }
    }
    @MainActor static func set(_ token: String) async { await WebWindowController.dataStore.httpCookieStore.setCookie(make(token)) }
    @MainActor static func clear() async {
        if let c = await inPages() { await WebWindowController.dataStore.httpCookieStore.deleteCookie(c) }
    }
}

/// The `hop` command, as the user's login shell finds it.
enum HopCLI {
    /// Start the daemon, detached: it outlives the app (quitting hop for Mac
    /// never stops a session). Readiness is the caller's to poll.
    static func start() -> Bool {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = ["-lc", "command -v hop >/dev/null || exit 127; nohup hop start >/dev/null 2>&1 &"]
        do { try p.run(); p.waitUntilExit(); return p.terminationStatus == 0 } catch { return false }
    }
}
