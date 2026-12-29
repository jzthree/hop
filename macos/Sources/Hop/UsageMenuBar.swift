import AppKit
import WebKit

// hop in the menu bar: usage for accounts in rotation as pellet drew it — one
// circle per account, full while its usage is all there and emptying as it
// is used, the water's area the share left (Codex teal, Claude amber with
// Fable's week in orchid on the right half, Antigravity blue) — so pellet
// can retire. A click opens hop's usage panel (`?usage=only`, the same one
// ⌘⇧U shows in the window) in a popover; a right-click has the rest.
//
// The numbers are the daemon's own readings (GET /api/accounts, read from
// each agent's CLI, which uses none of the limit), every three minutes and
// after the Mac wakes. This Mac's hop only: a remote hop has no icon.

final class UsageMenuBar: NSObject, NSPopoverDelegate {
    static let shared = UsageMenuBar()
    static let defaultsKey = "usageInMenuBar"
    /// On unless turned off (hop ▸ Show Usage in Menu Bar, or the icon's own menu).
    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: defaultsKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: defaultsKey) }
    }

    private var item: NSStatusItem?
    private var timer: Timer?
    private var popover: NSPopover?
    private var web: WKWebView?
    private var wakeObserver: NSObjectProtocol?

    func start() {
        guard Self.enabled else { stop(); return }
        if item == nil {
            let it = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
            it.button?.image = UsageMark.image([])
            it.button?.target = self
            it.button?.action = #selector(clicked(_:))
            it.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
            it.button?.toolTip = "hop · usage"
            item = it
        }
        refresh()
        timer?.invalidate()
        timer = Timer.scheduledTimer(withTimeInterval: 180, repeats: true) { [weak self] _ in self?.refresh() }
        if wakeObserver == nil {
            // The network is back a little after the Mac wakes.
            wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in
                DispatchQueue.main.asyncAfter(deadline: .now() + 15) { self?.refresh() }
            }
        }
    }

    func stop() {
        timer?.invalidate(); timer = nil
        popover?.close()
        if let item { NSStatusBar.system.removeStatusItem(item) }
        item = nil
    }

    func setEnabled(_ on: Bool) {
        Self.enabled = on
        if on { start() } else { stop() }
    }

    /// The daemon's readings, drawn: its last one at once (however old),
    /// then the one it reads now. Quiet when hop is not there (the icon keeps its last pies).
    func refresh() {
        fetch("api/accounts?cached=1")
        fetch("api/accounts")
    }

    private var drawnFresh = Date.distantPast
    private func fetch(_ path: String) {
        guard item != nil, ServerChoice.current == .local, let d = LocalDaemon.read(), let token = Keychain.read(),
              let url = URL(string: path, relativeTo: d.base) else { return }
        let cached = path.contains("cached=1")
        let asked = Date()
        var req = URLRequest(url: url)
        req.timeoutInterval = 30
        req.httpShouldHandleCookies = false
        req.setValue("tunnel_session=\(token)", forHTTPHeaderField: "Cookie")
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard (resp as? HTTPURLResponse)?.statusCode == 200, let data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            let marks = UsageMark.from(overview: obj)
            DispatchQueue.main.async {
                guard let self, let button = self.item?.button else { return }
                // The last reading never covers a fresh one that came first.
                if cached && self.drawnFresh > asked { return }
                if !cached { self.drawnFresh = Date() }
                button.image = UsageMark.image(marks)
                button.toolTip = marks.isEmpty ? "hop · usage" : marks.map(\.line).joined(separator: "\n")
            }
        }.resume()
    }

    @objc private func clicked(_ sender: NSStatusBarButton) {
        if NSApp.currentEvent?.type == .rightMouseUp { showMenu(); return }
        togglePopover(sender)
    }

    private func showMenu() {
        let menu = NSMenu()
        let open = NSMenuItem(title: "Open hop", action: #selector(openHop), keyEquivalent: ""); open.target = self
        let refresh = NSMenuItem(title: "Refresh Usage", action: #selector(refreshNow), keyEquivalent: ""); refresh.target = self
        let hide = NSMenuItem(title: "Hide from Menu Bar", action: #selector(hideIcon), keyEquivalent: ""); hide.target = self
        let quit = NSMenuItem(title: "Quit hop", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        [open, refresh, .separator(), hide, .separator(), quit].forEach { menu.addItem($0) }
        item?.menu = menu
        item?.button?.performClick(nil)
        item?.menu = nil
    }

    @objc private func openHop() { (NSApp.delegate as? AppDelegate)?.showMain(path: nil) }
    @objc private func refreshNow() { refresh(); if popover?.isShown == true { web?.reload() } }
    @objc private func hideIcon() { setEnabled(false) }

    /// When the popover last closed: a click on the icon closes a transient
    /// popover on its way down, and must not open it again on its way up.
    private var closedAt = Date.distantPast
    func popoverDidClose(_ notification: Notification) { closedAt = Date() }

    private func togglePopover(_ sender: NSStatusBarButton) {
        if let p = popover, p.isShown { p.performClose(nil); return }
        if Date().timeIntervalSince(closedAt) < 0.3 { return }
        guard ServerChoice.current == .local, let d = LocalDaemon.read() else { openHop(); return }
        let view: WKWebView
        if let w = web { view = w } else {
            view = WKWebView(frame: NSRect(x: 0, y: 0, width: 820, height: 620), configuration: WebWindowController.makeConfiguration())
            view.setValue(false, forKey: "drawsBackground")
            web = view
        }
        let target = URL(string: "?usage=only", relativeTo: d.base)!.absoluteURL
        // Loaded once (again only when hop moved port); each opening asks the
        // page for a new reading instead of reloading it, so it never opens blank.
        if view.url?.port != target.port || view.url == nil {
            view.load(URLRequest(url: target))
        } else {
            view.evaluateJavaScript("window.__hopUsageRefresh && window.__hopUsageRefresh()", completionHandler: nil)
        }
        let p = popover ?? NSPopover()
        if popover == nil {
            let vc = NSViewController()
            vc.view = view
            p.contentViewController = vc
            p.contentSize = NSSize(width: 820, height: 620)
            p.behavior = .transient
            p.animates = false
            p.delegate = self
            popover = p
        }
        // In front first: activating after showing took the key window away
        // from a transient popover, which closed it at once — the "click twice".
        NSApp.activate(ignoringOtherApps: true)
        p.show(relativeTo: sender.bounds, of: sender, preferredEdge: .minY)
        p.contentViewController?.view.window?.makeKey()
        refresh()
    }

    func closePopover() { popover?.performClose(nil) }
}
