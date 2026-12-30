import AppKit
import WebKit

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
func check(_ ok: Bool, _ label: String) { print("\(ok ? "ok" : "FAIL"): \(label)"); if !ok { Keychain.clear(); exit(1) } }
func code() -> String {
    let p = Process(), out = Pipe()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    p.arguments = ["node", CommandLine.arguments[1], "code", CommandLine.arguments[2]]
    p.standardOutput = out
    try! p.run(); p.waitUntilExit()
    return String(data: out.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)!.trimmingCharacters(in: .whitespacesAndNewlines)
}

let delegate = AppDelegate()
app.delegate = delegate // (its launch steps too: it connects)
Task { @MainActor in
    // The example in RFC 7636, which hop's side follows.
    check(SignIn.challenge(for: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk") == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", "the secret's challenge is as hop reads it")
    check(SignIn.secret() != SignIn.secret() && SignIn.secret().count == 43, "each sign-in has its own secret")
    func js(_ s: String) async -> String { (try? await delegate.windows.first?.webView.evaluateJavaScript(s)) as? String ?? "" }
    func until(_ label: String, _ ok: () async -> Bool) async {
        for _ in 0..<100 { if await ok() { return check(true, label) }; try? await Task.sleep(nanoseconds: 100_000_000) }
        check(false, "\(label) (title \(await js("document.title")), \(await js("document.body.innerText").prefix(80)))")
    }
    let asks: () async -> Bool = { await js("document.querySelector('h1')?.textContent || ''") == "Sign in to hop" }
    await until("with no sign-in, the app asks", asks)
    check(Keychain.read() == nil, "and has made none for itself")
    let d = LocalDaemon.read()!
    let bad = await d.trade(code: "made-up", secret: SignIn.secret())
    check(bad == nil, "a made-up code gets nothing")
    delegate.signInWithCode()
    await until("a code goes on hop's own login page") { await js("document.title") == "Verify Identity" }
    _ = await js("document.getElementById('fullToken').value = '\(code())'; document.getElementById('authForm').submit(); ''")
    await until("the right code is kept as the app's sign-in") { Keychain.read() != nil }
    await until("and shows hop") { await js("(location.pathname.startsWith('/') && document.title !== 'Verify Identity' && location.host) || ''").hasPrefix("127.0.0.1") }
    let token = Keychain.read()!
    let saved = await d.savedSignIn()
    if case .ok(let t) = saved { check(t == token, "it is used at the next launch") } else { check(false, "it is used at the next launch") }
    await d.signOut(token)
    delegate.windows.first?.webView.reload()
    await until("ended by hop, the app asks again", asks)
    check(Keychain.read() == nil, "and forgets the old one")
    let left = await SessionCookie.inPages()
    check(left == nil, "in its pages too")
    exit(0)
}
app.run()
