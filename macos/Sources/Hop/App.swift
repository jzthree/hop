import AppKit
import ServiceManagement
import WebKit

// hop for Mac. The window is hop's web app; this is everything around it:
// connecting (to this Mac's daemon, or to a remote
// hop), the menus — kept to what an app must own, so ⌘K, ⌘N, ⌘T, ⌘1… reach
// hop instead of a browser — reopening, and opening at login. Quitting the
// app never stops a session: the daemon is its own process.

final class AppDelegate: NSObject, NSApplicationDelegate {
    private var windows: [WebWindowController] = []
    private var base: URL?
    private var connecting = false
    private var portWatch: Timer?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = buildMenu()
        connect()
        // Usage for accounts in rotation.
        UsageMenuBar.shared.start()
        // A new view, in front as it is published.
        ViewPopups.shared.start()
        // An answer to a question you asked, when you are elsewhere.
        AnswerNotes.shared.start()
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        // (The view pop-up alone is not hop's window.)
        if !hasVisibleWindows || windows.isEmpty { connect() }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    // MARK: - Coming back where you left off

    /// Quitting (an update reopens the app) keeps every window's page and
    /// its per-window state; the next launch puts them back. A second and a
    /// half at most — a page that does not answer is not worth a stuck quit.
    private static let restoreKey = "hopRestoreWindows"
    private var restoreTaken = false

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let live = windows
        guard !live.isEmpty else { return .terminateNow }
        var saved = [Int: SavedWindow]()
        var replied = false
        let finish = {
            guard !replied else { return }
            replied = true
            let list = (0..<live.count).compactMap { saved[$0] }
            if !list.isEmpty, let data = try? JSONEncoder().encode(list) {
                UserDefaults.standard.set(data, forKey: Self.restoreKey)
            }
            NSApp.reply(toApplicationShouldTerminate: true)
        }
        let group = DispatchGroup()
        for (i, w) in live.enumerated() {
            group.enter()
            w.snapshot { s in
                if let s { saved[i] = s }
                group.leave()
            }
        }
        group.notify(queue: .main, execute: finish)
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: finish)
        return .terminateLater
    }

    /// The windows saved at the last quit, once per launch.
    private func takeRestore() -> [SavedWindow] {
        guard !restoreTaken else { return [] }
        restoreTaken = true
        guard let data = UserDefaults.standard.data(forKey: Self.restoreKey),
              let list = try? JSONDecoder().decode([SavedWindow].self, from: data) else { return [] }
        UserDefaults.standard.removeObject(forKey: Self.restoreKey)
        return list.filter { $0.path.hasPrefix("/") }
    }

    // MARK: - Connecting

    /// Point the window at the chosen hop, signing in on the way for this Mac's.
    /// `reload`: load the page again even when it is already on that hop
    /// (after a fresh sign-in).
    func connect(reload: Bool = false) {
        guard !connecting else { return }
        connecting = true
        Task { @MainActor in
            defer { connecting = false }
            switch ServerChoice.current {
            case .remote(let url):
                base = url
                show(url)
            case .local:
                // Right after a restart hop is still starting: give it time
                // (saying so) before calling it not running.
                var daemon: LocalDaemon? = nil
                for attempt in 0..<90 {
                    if let d = LocalDaemon.read(), await d.isUp() { daemon = d; break }
                    if attempt == 1 { showPage(Pages.starting()) }
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                }
                guard let daemon else {
                    Log.note("hop did not come up on this Mac")
                    showPage(Pages.notRunning())
                    watchForDaemon()
                    return
                }
                Log.note("hop is up on port \(daemon.port); signing in")
                switch await daemon.savedSignIn() {
                case .unreachable:
                    showPage(Pages.cannotSignIn())
                    return
                case .none:
                    // Whatever sign-in the pages still hold is not this person's.
                    await SessionCookie.clear()
                    askToSignIn(daemon)
                    return
                case .ok(let token):
                    await SessionCookie.set(token)
                }
                signingIn = false
                base = LocalDaemon.read()?.base ?? daemon.base
                show(base!, reload: reload)
                watchLocalPort()
                // Signed in now: the menu bar's pies can be read.
                UsageMenuBar.shared.refresh()
            }
        }
    }

    /// The daemon can come back on another port (a restart that could not
    /// reuse its old one): follow it, every window staying on its page.
    private func watchLocalPort() {
        portWatch?.invalidate()
        portWatch = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            guard let self, ServerChoice.current == .local, let base = self.base,
                  let now = LocalDaemon.read(), now.port != base.port else { return }
            Task { @MainActor in
                guard await now.isUp(), case .ok(let token) = await now.savedSignIn() else { return }
                await SessionCookie.set(token)
                self.base = now.base
                for w in self.windows {
                    var parts = URLComponents(url: w.webView.url ?? now.base, resolvingAgainstBaseURL: false) ?? URLComponents()
                    if parts.host == nil || parts.host == "127.0.0.1" {
                        parts.scheme = "http"; parts.host = "127.0.0.1"; parts.port = now.port
                        w.retarget(origin: now.base)
                        w.load(parts.url ?? now.base)
                    }
                }
            }
        }
    }

    /// While the window says hop is not running, keep looking: the moment
    /// it is (started from a terminal, or by itself after a restart), connect.
    private var daemonWatch: Timer?
    private func watchForDaemon() {
        daemonWatch?.invalidate()
        daemonWatch = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] t in
            guard let self, ServerChoice.current == .local, !self.connecting, let d = LocalDaemon.read() else { return }
            Task { @MainActor in
                guard await d.isUp() else { return }
                t.invalidate()
                self.daemonWatch = nil
                self.connect()
            }
        }
    }

    func startLocalDaemon() {
        showPage(Pages.starting())
        Task.detached {
            guard HopCLI.start() else {
                await MainActor.run { self.showPage(Pages.notRunning(error: "hop is not installed for this user (no `hop` on the login shell's PATH).")) }
                return
            }
            for _ in 0..<60 {
                if let d = LocalDaemon.read(), await d.isUp() { break }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
            await MainActor.run { self.connect() }
        }
    }

    // MARK: - Signing in

    /// The sign-in page, or hop's own login page for a code, is up.
    private var signingIn = false
    /// Where the window was when its sign-in ended.
    private var returnTo: URL?

    private func askToSignIn(_ daemon: LocalDaemon, error: String? = nil) {
        if !signingIn, let u = windows.first?.webView.url, u.host == "127.0.0.1" { returnTo = u }
        signingIn = true
        showPage(Pages.signIn(touchID: daemon.publicURL != nil, error: error))
    }

    func signInWithPasskey() {
        guard ServerChoice.current == .local, let daemon = LocalDaemon.read(), let pub = daemon.publicURL else { connect(); return }
        Task { @MainActor in
            switch await SignIn.shared.run(at: pub, daemon: daemon, over: windows.first?.window) {
            case .ok(let token): await signedIn(token)
            case .cancelled: askToSignIn(daemon)
            case .failed(let why): askToSignIn(daemon, error: why)
            }
        }
    }

    /// hop's own login page, in the window (password and code).
    func signInWithCode() {
        guard ServerChoice.current == .local, let daemon = LocalDaemon.read(), let w = windows.first else { connect(); return }
        base = daemon.base
        w.retarget(origin: daemon.base)
        w.load(daemon.base)
    }

    @MainActor private func signedIn(_ token: String) async {
        Keychain.write(token)
        if let old = Keychain.takeOld() { await LocalDaemon.read()?.signOut(old) }
        Log.note("signed in")
        await SessionCookie.set(token)
        for w in windows.dropFirst() { w.webView.reload() }
        connect(reload: true)
    }

    /// One of hop's pages for this Mac loaded. Its login page: the sign-in
    /// ran out, unless its person is typing a code there. Another page, just
    /// after that: the code was right, and the page's sign-in is the app's.
    private var lastRecovery = Date.distantPast
    func loadedLocalPage(login: Bool) {
        guard ServerChoice.current == .local else { return }
        if login {
            guard !signingIn, Date().timeIntervalSince(lastRecovery) > 60 else { return }
            lastRecovery = Date()
            Log.note("on hop's login page: signed out")
            connect(reload: true)
        } else if signingIn {
            Task { @MainActor in
                guard signingIn, let token = await SessionCookie.inPages()?.value, let d = LocalDaemon.read(), await d.check(token) == .ok else { return }
                signingIn = false
                await signedIn(token)
            }
        }
    }

    private func show(_ url: URL, reload: Bool = false) {
        // The first time hop is shown after a launch: every window back on
        // the page it had, with its state.
        let restore = takeRestore()
        if let first = restore.first, let target = URL(string: first.path, relativeTo: url)?.absoluteURL {
            Log.note("restoring \(restore.count) window(s)")
            let w = windows.first ?? openWindow(url: URL(string: "about:blank")!, configuration: nil)
            w.retarget(origin: url)
            w.seedSessionStorage(first.storage)
            w.load(target)
            w.showWindow(nil)
            w.window?.makeKeyAndOrderFront(nil)
            for extra in restore.dropFirst() {
                if let t = URL(string: extra.path, relativeTo: url)?.absoluteURL {
                    openWindow(url: t, configuration: nil, seed: extra.storage)
                }
            }
            NSApp.activate(ignoringOtherApps: true)
            return
        }
        if let w = windows.first {
            // The window may have been made for a page of the app's own ("hop
            // is starting") before hop was there: hop's pages are its pages
            // now. Without this, loading hop counted as leaving for another
            // site — it opened hop's login page in the browser instead.
            w.retarget(origin: url)
            let back = returnTo
            returnTo = nil
            if let back, var parts = URLComponents(url: back, resolvingAgainstBaseURL: false) {
                parts.port = url.port
                w.load(parts.url ?? url)
            } else if reload || w.webView.url?.host != url.host || w.webView.url?.port != url.port || w.webView.url?.scheme == nil { w.load(url) }
            w.showWindow(nil)
            w.window?.makeKeyAndOrderFront(nil)
        } else {
            _ = openWindow(url: url, configuration: nil)
        }
        NSApp.activate(ignoringOtherApps: true)
    }

    private func showPage(_ html: String) {
        let w = windows.first ?? openWindow(url: URL(string: "about:blank")!, configuration: nil)
        w.webView.loadHTMLString(html, baseURL: nil)
        w.showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @discardableResult
    func openWindow(url: URL, configuration: WKWebViewConfiguration?, seed: [String: String]? = nil) -> WebWindowController {
        let origin = base ?? url
        let name = windows.isEmpty ? "HopMain" : "HopWindow\(windows.count)"
        let w = WebWindowController(url: url, origin: origin, configuration: configuration, frameName: name, seed: seed) { [weak self] closed in
            self?.windows.removeAll { $0 === closed }
        }
        if !windows.isEmpty, let last = windows.last?.window {
            w.window?.setFrameTopLeftPoint(NSPoint(x: last.frame.minX + 28, y: last.frame.maxY - 28))
        }
        windows.append(w)
        w.showWindow(nil)
        return w
    }

    // MARK: - Menu actions

    @objc func newWindow(_ sender: Any?) {
        guard let base else { connect(); return }
        openWindow(url: base, configuration: nil)
    }

    @objc func reload(_ sender: Any?) {
        guard let w = keyWindowController() else { connect(); return }
        if w.webView.url?.scheme?.hasPrefix("http") == true { w.webView.reload() } else { connect() }
    }

    @objc func connectLocal(_ sender: Any?) {
        ServerChoice.current = .local
        connect()
    }

    @objc func connectRemote(_ sender: Any?) {
        let alert = NSAlert()
        alert.messageText = "Connect to a hop on another machine"
        alert.informativeText = "Its address, as you would open it in a browser. You sign in there once."
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        if case .remote(let u) = ServerChoice.current { field.stringValue = u.absoluteString }
        field.placeholderString = "https://hop.example.org"
        alert.accessoryView = field
        alert.addButton(withTitle: "Connect")
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = field
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        var text = field.stringValue.trimmingCharacters(in: .whitespaces)
        if !text.contains("://") { text = "https://" + text }
        guard let url = URL(string: text), url.host != nil else { return }
        ServerChoice.current = .remote(url)
        windows.forEach { $0.close() }
        windows.removeAll()
        connect()
    }

    @objc func signOutLocal(_ sender: Any?) {
        Task { @MainActor in
            if let token = Keychain.read() { await LocalDaemon.read()?.signOut(token) }
            Keychain.clear()
            connect()
        }
    }

    @objc func toggleOpenAtLogin(_ sender: NSMenuItem) {
        let service = SMAppService.mainApp
        do {
            if service.status == .enabled { try service.unregister() } else { try service.register() }
        } catch {
            let alert = NSAlert()
            alert.messageText = "Could not change Open at Login"
            alert.informativeText = "\(error.localizedDescription)\n\nMove hop to Applications first, then try again."
            alert.runModal()
        }
    }

    /// A hop window in front, on `path` when given (the usage popover's "open this session").
    func showMain(path: String?) {
        guard let base else { connect(); return }
        let w = keyWindowController() ?? openWindow(url: base, configuration: nil)
        if let path, let target = URL(string: path, relativeTo: base)?.absoluteURL { w.load(target) }
        w.showWindow(nil)
        w.window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    /// A view in hop's own reader, beside its session's others (the view
    /// pop-up's "Open in hop"). The page may still be loading: asked for a
    /// few seconds, then the view in a window of its own.
    func openView(session: String, name: String, path: String) {
        showMain(path: nil)
        guard let data = try? JSONSerialization.data(withJSONObject: [session, name]), let args = String(data: data, encoding: .utf8) else { return }
        func ask(_ left: Int) {
            guard let w = keyWindowController() else { return }
            w.webView.evaluateJavaScript("window.__hopOpenView ? (window.__hopOpenView(...\(args)), true) : false") { [weak self] done, _ in
                if done as? Bool == true { return }
                if left > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { ask(left - 1) }; return }
                if let self, let base = self.base, let url = URL(string: path, relativeTo: base)?.absoluteURL { self.openWindow(url: url, configuration: nil) }
            }
        }
        ask(12)
    }

    /// A session, from its answer's notification: hop in front, on it. The
    /// app may only just have been opened by the click, so asked for a while.
    func openSession(_ session: String, answer: String) {
        showMain(path: nil)
        guard let data = try? JSONSerialization.data(withJSONObject: [session, answer]), let args = String(data: data, encoding: .utf8) else { return }
        func ask(_ left: Int) {
            let again = { if left > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { ask(left - 1) } } }
            guard let w = keyWindowController() else { again(); return }
            w.webView.evaluateJavaScript("window.__hopOpenSession ? (window.__hopOpenSession(...\(args)), true) : false") { done, _ in
                if done as? Bool != true { again() }
            }
        }
        ask(60)
    }

    /// The sessions you are looking at: the front window's, when hop is the
    /// app in front; else none.
    func sessionsOnScreen(_ done: @escaping (Set<String>) -> Void) {
        guard NSApp.isActive, let w = windows.first(where: { $0.window === NSApp.keyWindow }) else { done([]); return }
        w.webView.evaluateJavaScript("window.__hopOnScreen ? window.__hopOnScreen() : []") { r, _ in done(Set(r as? [String] ?? [])) }
    }

    /// A hop window in front with Settings open (the usage popover's "Accounts…").
    func showSettingsWindow() {
        showMain(path: nil)
        keyWindowController()?.webView.evaluateJavaScript("window.__hopOpenSettings && window.__hopOpenSettings()", completionHandler: nil)
    }

    @objc func toggleUsageMenuBar(_ sender: Any?) {
        UsageMenuBar.shared.setEnabled(!UsageMenuBar.enabled)
    }

    @objc func showViewPopup(_ sender: Any?) { ViewPopups.shared.toggle() }
    @objc func tileKeptViews(_ sender: Any?) { ViewPopups.shared.tile() }

    /// The Dock icon's menu: back to the views from any app.
    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let m = NSMenu()
        let i = NSMenuItem(title: "Show Latest Views", action: #selector(showViewPopup(_:)), keyEquivalent: "")
        i.target = self
        m.addItem(i)
        return m
    }

    @objc func toggleViewPopups(_ sender: Any?) {
        ViewPopups.shared.setEnabled(!ViewPopups.enabled)
    }

    @objc func toggleAnswerNotes(_ sender: Any?) {
        // On, but macOS refuses hop's notifications: where to allow them.
        if AnswerNotes.enabled, AnswerNotes.shared.refused { AnswerNotes.shared.showSystemSettings(); return }
        AnswerNotes.shared.setEnabled(!AnswerNotes.enabled)
    }

    /// hop › Settings… (⌘,): the web page's own Settings (the same as its ⌘,).
    @objc func openSettings(_ sender: Any?) {
        guard let w = keyWindowController() else { return }
        w.webView.evaluateJavaScript("window.__hopOpenSettings && window.__hopOpenSettings()", completionHandler: nil)
    }

    @objc func zoomIn(_ sender: Any?) { keyWindowController()?.webView.pageZoom += 0.1 }
    @objc func zoomOut(_ sender: Any?) { if let v = keyWindowController()?.webView { v.pageZoom = max(0.5, v.pageZoom - 0.1) } }
    @objc func zoomReset(_ sender: Any?) { keyWindowController()?.webView.pageZoom = 1 }

    private func keyWindowController() -> WebWindowController? {
        windows.first { $0.window === NSApp.keyWindow } ?? windows.first
    }

    // MARK: - Menus

    private func buildMenu() -> NSMenu {
        let main = NSMenu()
        func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command], target: AnyObject? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            i.target = target
            return i
        }
        func submenu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
            let m = NSMenu(title: title)
            items.forEach { m.addItem($0) }
            let i = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            i.submenu = m
            return i
        }

        let openAtLogin = item("Open at Login", #selector(toggleOpenAtLogin(_:)), target: self)
        let usageInMenuBar = item("Show Usage in Menu Bar", #selector(toggleUsageMenuBar(_:)), target: self)
        let popUpViews = item("Pop Up New Views", #selector(toggleViewPopups(_:)), target: self)
        let notifyAnswers = item("Notify When Answered", #selector(toggleAnswerNotes(_:)), target: self)
        main.addItem(submenu("hop", [
            item("About hop", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item("Settings…", #selector(openSettings(_:)), ",", target: self),
            .separator(),
            submenu("Connect to", [
                item("This Mac", #selector(connectLocal(_:)), target: self),
                item("Another Machine…", #selector(connectRemote(_:)), target: self)
            ]),
            item("Sign Out on This Mac", #selector(signOutLocal(_:)), target: self),
            openAtLogin,
            usageInMenuBar,
            popUpViews,
            notifyAnswers,
            .separator(),
            item("Hide hop", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Show All", #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            item("Quit hop", #selector(NSApplication.terminate(_:)), "q")
        ]))
        // Edit: the responder-chain actions the web view needs for the
        // clipboard and undo. ⌘ keys hop does not claim still work.
        main.addItem(submenu("Edit", [
            item("Undo", Selector(("undo:")), "z"),
            item("Redo", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("Cut", #selector(NSText.cut(_:)), "x"),
            item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"),
            item("Select All", #selector(NSText.selectAll(_:)), "a")
        ]))
        main.addItem(submenu("View", [
            item("Reload", #selector(reload(_:)), "r", [.command, .shift]),
            .separator(),
            item("Actual Size", #selector(zoomReset(_:)), "0", [.command, .option], target: self),
            item("Zoom In", #selector(zoomIn(_:)), "=", [.command, .option], target: self),
            item("Zoom Out", #selector(zoomOut(_:)), "-", [.command, .option], target: self),
            .separator(),
            item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])
        ]))
        main.addItem(submenu("Window", [
            item("New Window", #selector(newWindow(_:)), "n", [.command, .option], target: self),
            item("Latest Views", #selector(showViewPopup(_:)), "v", [.command, .option], target: self),
            item("Arrange Kept Views", #selector(tileKeptViews(_:)), target: self),
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Zoom", #selector(NSWindow.performZoom(_:))),
            item("Close Window", #selector(NSWindow.performClose(_:)), "w", [.command, .shift]),
            .separator(),
            item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:)))
        ]))
        main.items.last?.submenu.map { NSApp.windowsMenu = $0 }
        for i in main.items { i.submenu?.items.forEach { if $0.target == nil, $0.action == #selector(reload(_:)) { $0.target = self } } }
        main.delegate = MenuState.shared
        MenuState.shared.openAtLogin = openAtLogin
        MenuState.shared.usageInMenuBar = usageInMenuBar
        MenuState.shared.popUpViews = popUpViews
        MenuState.shared.notifyAnswers = notifyAnswers
        popUpViews.menu?.delegate = MenuState.shared
        return main
    }
}

/// Ticks the menu's state as it opens.
final class MenuState: NSObject, NSMenuDelegate {
    static let shared = MenuState()
    weak var openAtLogin: NSMenuItem?
    weak var usageInMenuBar: NSMenuItem?
    weak var popUpViews: NSMenuItem?
    weak var notifyAnswers: NSMenuItem?
    func menuNeedsUpdate(_ menu: NSMenu) {}
    func menuWillOpen(_ menu: NSMenu) {
        openAtLogin?.state = SMAppService.mainApp.status == .enabled ? .on : .off
        usageInMenuBar?.state = UsageMenuBar.enabled ? .on : .off
        popUpViews?.state = ViewPopups.enabled ? .on : .off
        AnswerNotes.shared.readPermission()
        let refused = AnswerNotes.enabled && AnswerNotes.shared.refused
        notifyAnswers?.title = refused ? "Notify When Answered (Allow in System Settings…)" : "Notify When Answered"
        notifyAnswers?.state = AnswerNotes.enabled && !refused ? .on : .off
    }
}

/// The few pages the app draws itself, when there is no hop to show yet.
enum Pages {
    private static func page(_ title: String, _ body: String, _ actions: String) -> String {
        """
        <!doctype html><html><head><meta charset="utf-8"><style>
        :root { color-scheme: light dark; }
        body { margin: 0; height: 100vh; display: grid; place-items: center; font: 14px/1.5 -apple-system, sans-serif;
               background: light-dark(#f8f8fa, #17171c); color: light-dark(#1e1b2e, #e7e5ee); }
        main { max-width: 440px; text-align: center; padding: 24px; }
        h1 { font-size: 20px; margin: 0 0 8px; } p { margin: 0 0 18px; color: light-dark(#5b5770, #a8a4b8); }
        button { font: 600 13px -apple-system, sans-serif; border: 0; border-radius: 8px; padding: 8px 16px; margin: 0 4px;
                 background: #7c3aed; color: #fff; cursor: pointer; } button.quiet { background: light-dark(#e7e5ee, #2a2833); color: inherit; }
        code { font: 12px ui-monospace, monospace; }
        </style></head><body><main><h1>\(title)</h1><p>\(body)</p>\(actions)</main>
        <script>function post(t){ try { window.webkit.messageHandlers.hop.postMessage({type:t}); } catch(e){} }</script></body></html>
        """
    }
    static func notRunning(error: String? = nil) -> String {
        page("hop isn't running on this Mac",
             error ?? "Your sessions live in hop's background service. Start it here — quitting this app never stops it.",
             "<button onclick=\"post('start-daemon')\">Start hop</button><button class=quiet onclick=\"post('retry')\">Try again</button>")
    }
    static func starting() -> String {
        page("Starting hop…", "Bringing your sessions back. This takes a few seconds.", "")
    }
    static func signIn(touchID: Bool, error: String? = nil) -> String {
        let why = (error.map { $0.replacingOccurrences(of: "<", with: "&lt;") + "<br>" } ?? "")
        return touchID
            ? page("Sign in to hop", why + "Once a month, so that hop knows it's you when you approve something here.",
                   "<button onclick=\"post('sign-in')\">Sign in with Touch ID</button><button class=quiet onclick=\"post('sign-in-code')\">Use a code instead</button>")
            : page("Sign in to hop", why + "Touch ID needs hop's public address, which isn't connected right now.",
                   "<button onclick=\"post('sign-in-code')\">Use a code</button><button class=quiet onclick=\"post('retry')\">Try again</button>")
    }
    static func cannotSignIn() -> String {
        page("hop isn't answering", "It is running, but didn't answer this app. Run <code>hop status</code> in a terminal, then try again.",
             "<button onclick=\"post('retry')\">Try again</button>")
    }
}

