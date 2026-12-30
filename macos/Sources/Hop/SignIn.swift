import AppKit
import AuthenticationServices
import CryptoKit

/// Signing in to this Mac's hop with a passkey (Touch ID), as a browser does.
/// macOS lets only a browser use a site's passkeys, so the page that asks is
/// hop's public address in the system's sign-in window; it hands back a code,
/// which this app trades, on this Mac, for a sign-in of its own
/// (lib/app-sign-in.js). The app never signs itself in: hop could not tell it
/// from any other program here, so nothing it asked for could count as yours.
@MainActor
final class SignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = SignIn()
    enum Outcome { case ok(String), cancelled, failed(String) }

    private var session: ASWebAuthenticationSession?
    private weak var anchor: NSWindow?

    nonisolated static func secret() -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { fatalError("no randomness") }
        return base64URL(Data(bytes))
    }
    nonisolated static func challenge(for secret: String) -> String { base64URL(Data(SHA256.hash(data: Data(secret.utf8)))) }
    private nonisolated static func base64URL(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    func run(at publicURL: URL, daemon: LocalDaemon, over window: NSWindow?) async -> Outcome {
        session?.cancel()
        anchor = window
        let secret = Self.secret()
        var page = URLComponents(url: publicURL.appendingPathComponent("app-sign-in"), resolvingAgainstBaseURL: false)!
        page.queryItems = [URLQueryItem(name: "challenge", value: Self.challenge(for: secret))]
        let (back, error): (URL?, Error?) = await withCheckedContinuation { done in
            let s = ASWebAuthenticationSession(url: page.url!, callbackURLScheme: "hop-mac") { done.resume(returning: ($0, $1)) }
            s.presentationContextProvider = self
            session = s
            s.start() // (when it cannot, it says so through the same callback)
        }
        session = nil
        if let e = error as? ASWebAuthenticationSessionError, e.code == .canceledLogin { return .cancelled }
        guard let back, let code = URLComponents(url: back, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "code" })?.value else {
            return .failed(error?.localizedDescription ?? "The sign-in window closed without an answer.")
        }
        guard let token = await daemon.trade(code: code, secret: secret) else { return .failed("That sign-in ran out. Try again.") }
        return .ok(token)
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { anchor ?? NSApp.keyWindow ?? ASPresentationAnchor() }
}
