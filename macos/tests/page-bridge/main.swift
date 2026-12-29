import AppKit
import WebKit

// What a page framed inside a hop window (a published view) can reach of the
// app: not its messages, and not other apps or local files through a new window.
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let origin = URL(string: "http://127.0.0.1:\(CommandLine.arguments[1])/")!
var failed = false
func check(_ ok: Bool, _ label: String) { print("\(ok ? "ok" : "FAIL"): \(label)"); if !ok { failed = true } }

check(WebWindowController.opensOutside(URL(string: "https://example.org/paper")!), "a web link opens in the browser")
check(WebWindowController.opensOutside(URL(string: "mailto:someone@example.org")!), "a mail link opens in Mail")
check(!WebWindowController.opensOutside(URL(string: "file:///Applications/Calculator.app")!), "a local file or app is not opened")
check(!WebWindowController.opensOutside(URL(string: "x-other-app://do?thing=1")!), "another app's link is not opened")

let made = SessionCookie.make("made-up-token")
check(made.isHTTPOnly, "the app's sign-in cookie is HttpOnly")
check(made.sameSitePolicy == .sameSiteLax, "the app's sign-in cookie is SameSite=Lax")

var page: WebWindowController!
var sawFramed = false
func watch(_ tries: Int) {
    if NSApp.dockTile.badgeLabel == "9" { sawFramed = true }
    if tries == 0 {
        check(!sawFramed, "a framed page's message does not reach the app")
        page.webView.evaluateJavaScript("window.hopNative.post({ type: 'badge', count: 4 }); 1") { _, _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                check(NSApp.dockTile.badgeLabel == "4", "hop's own page still reaches the app")
                page.webView.evaluateJavaScript("document.cookie") { c, _ in
                    check(!((c as? String) ?? "").contains("tunnel_session"), "a page's script cannot read the sign-in cookie")
                    exit(failed ? 1 : 0)
                }
            }
        }
        return
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { watch(tries - 1) }
}
WebWindowController.dataStore.httpCookieStore.setCookie(made) {
    page = WebWindowController(url: origin.appendingPathComponent("page.html"), origin: origin, frameName: "HarnessBridge") { _ in }
    watch(60)
}
app.run()
