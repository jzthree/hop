import AppKit
import WebKit

// hop in the menu bar: every agent account's usage as pellet drew it — one
// circle per account, full while its usage is all there and emptying as it
// is used, the water's area the share left (Codex teal, Claude amber with
// Fable's week in orchid on the right half, Antigravity blue) — so pellet
// can retire. A click opens hop's usage panel (`?usage=only`, the same one
// ⌘⇧U shows in the window) in a popover; a right-click has the rest.
//
// The numbers are the daemon's own readings (GET /api/accounts, read from
// each agent's CLI, which uses none of the limit), every three minutes and
// after the Mac wakes. This Mac's hop only: a remote hop has no icon.

private enum UsageColor {
    static func dynamic(_ light: (CGFloat, CGFloat, CGFloat), _ dark: (CGFloat, CGFloat, CGFloat)) -> NSColor {
        NSColor(name: nil) { a in
            let c = a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: c.0, green: c.1, blue: c.2, alpha: 1)
        }
    }
    static let codex = dynamic((0.06, 0.61, 0.56), (0.24, 0.78, 0.71))
    static let claude = dynamic((0.85, 0.47, 0.02), (0.94, 0.64, 0.23))
    static let fable = dynamic((0.71, 0.32, 0.79), (0.84, 0.55, 0.91))
    static let agy = dynamic((0.18, 0.44, 0.88), (0.48, 0.64, 1.0))
}

/// One account's pies, worked out as the web panel does (web/src/utils/usage.ts).
struct UsageMark {
    enum State { case ok, stale, unread, out }
    let agent: String
    let name: String
    /// (scoped, percent): Claude has two — its account-wide limits and its model-scoped one.
    let pies: [(scoped: Bool, percent: Double)]
    let state: State
    let line: String

    static let staleAfter: TimeInterval = 15 * 60

    /// An agent's accounts, a login once: two folders signed in to the same
    /// login are the same limits, so they are one pie — the latest of their
    /// readings — named by the login (the web panel's rule: accountGroups in
    /// web/src/utils/usage.ts).
    static func oneRowPerLogin(_ list: [[String: Any]]) -> [(account: [String: Any], name: String)] {
        func login(_ a: [String: Any]) -> String {
            let l = a["login"] as? [String: Any]
            guard (l?["loggedIn"] as? Bool) != false, let email = l?["email"] as? String else { return "" }
            return email.trimmingCharacters(in: .whitespaces)
        }
        func plan(_ a: [String: Any]) -> String { a["plan"] as? String ?? "" }
        func label(_ a: [String: Any]) -> String { (a["isDefault"] as? Bool) == true ? "default" : (a["label"] as? String ?? "?") }
        func read(_ a: [String: Any]) -> Bool { !(((a["usage"] as? [String: Any])?["meters"] as? [[String: Any]]) ?? []).isEmpty }
        func at(_ a: [String: Any]) -> Double { a["usageAt"] as? Double ?? 0 }
        var groups: [[[String: Any]]] = []
        for a in list {
            let who = login(a).lowercased()
            // The same login on another plan is another set of limits (a person's own plan, and their team's).
            if !who.isEmpty, let i = groups.firstIndex(where: { g in
                login(g[0]).lowercased() == who && g.allSatisfy { plan(a).isEmpty || plan($0).isEmpty || plan(a) == plan($0) }
            }) {
                groups[i].append(a)
            } else {
                groups.append([a])
            }
        }
        return groups.map { g in
            var shown: [String: Any]? = nil
            for a in g where read(a) && (shown == nil || at(a) > at(shown!)) { shown = a }
            let who = login(g[0])
            return (shown ?? g[0], who.isEmpty ? label(g[0]) : who)
        }
    }

    static func from(overview: [String: Any], now: Date = Date()) -> [UsageMark] {
        guard let agents = overview["agents"] as? [String: Any] else { return [] }
        let nowMs = now.timeIntervalSince1970 * 1000
        var out: [UsageMark] = []
        for agent in ["codex", "claude", "antigravity"] {
            for (a, name) in oneRowPerLogin((agents[agent] as? [[String: Any]]) ?? []) {
                let login = a["login"] as? [String: Any]
                let signedOut = (login?["loggedIn"] as? Bool) == false
                let usage = a["usage"] as? [String: Any]
                let meters = (usage?["meters"] as? [[String: Any]]) ?? []
                func used(_ m: [String: Any]) -> Double {
                    if (m["idle"] as? Bool) == true { return 0 }
                    if let r = m["resetsAt"] as? Double, r <= nowMs { return 0 }
                    return min(100, max(0, (m["percent"] as? Double) ?? 0))
                }
                func scoped(_ m: [String: Any]) -> Bool {
                    if let s = m["model"] as? String, !s.isEmpty { return true }
                    return !((m["models"] as? [String]) ?? []).isEmpty
                }
                var pies: [(Bool, Double)] = []
                if agent == "claude" {
                    let overall = meters.filter { !scoped($0) }.map(used).max()
                    let model = meters.filter(scoped).map(used).max()
                    if let overall { pies.append((false, overall)) }
                    if let model { pies.append((true, model)) }
                } else if let top = meters.map(used).max() {
                    pies.append((false, top))
                }
                let at = (a["usageAt"] as? Double).map { Date(timeIntervalSince1970: $0 / 1000) }
                let state: State = signedOut ? .out : (usage == nil || meters.isEmpty) ? .unread
                    : (at == nil || now.timeIntervalSince(at!) > staleAfter) ? .stale : .ok
                let parts = signedOut ? ["signed out"] : meters.map { m -> String in
                    let label = m["label"] as? String ?? ""
                    return (m["idle"] as? Bool) == true ? "\(label) not started" : "\(label) \(100 - Int(used(m).rounded()))% left"
                }
                let title = agent == "codex" ? "Codex" : agent == "claude" ? "Claude" : "Antigravity"
                out.append(UsageMark(agent: agent, name: name, pies: pies, state: state,
                                     line: "\(title) \(name): " + parts.joined(separator: " · ") + (state == .stale ? " (last reading)" : "")))
            }
        }
        return out
    }

    private func color(scoped: Bool) -> NSColor {
        agent == "codex" ? UsageColor.codex : agent == "antigravity" ? UsageColor.agy : scoped ? UsageColor.fable : UsageColor.claude
    }

    /// How high water stands in a circle holding `fraction` of its area, as a
    /// share of the diameter (web/src/utils/usage.ts's waterHeight).
    static func waterHeight(_ fraction: Double) -> Double {
        let f = min(1, max(0, fraction))
        if f <= 0 { return 0 }
        if f >= 1 { return 1 }
        func share(_ t: Double) -> Double { (acos(1 - t) - (1 - t) * sqrt(max(0, 2 * t - t * t))) / Double.pi }
        var lo = 0.0, hi = 2.0
        for _ in 0..<48 { let mid = (lo + hi) / 2; if share(mid) < f { lo = mid } else { hi = mid } }
        return (lo + hi) / 4
    }

    /// Its pies in a circle at `center` (AppKit's coordinates: y up).
    func draw(center c: NSPoint, radius r: CGFloat) {
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        let alpha: CGFloat = state == .ok ? 1 : 0.45
        let rimWidth = max(0.8, r / 5)
        let circle = NSBezierPath(ovalIn: NSRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r))
        NSColor.labelColor.withAlphaComponent(0.12 * alpha).setFill()
        circle.fill()
        // Water, its area the share left: one circle, or for Claude's two
        // limits the left half (account-wide) and the right half (Fable's).
        let inner = max(0.5, r - rimWidth / 2)
        let overall = pies.first(where: { !$0.scoped }), scoped = pies.first(where: { $0.scoped })
        let halves: [(pie: (scoped: Bool, percent: Double), side: CGFloat?)] = overall != nil && scoped != nil
            ? [(overall!, -1), (scoped!, 1)] : pies.prefix(1).map { ($0, nil) }
        for (pie, side) in halves {
            let left = 1 - min(100, max(0, pie.percent)) / 100
            guard left > 0 else { continue }
            NSGraphicsContext.saveGraphicsState()
            NSBezierPath(ovalIn: NSRect(x: c.x - inner, y: c.y - inner, width: 2 * inner, height: 2 * inner)).addClip()
            if let side { NSBezierPath(rect: NSRect(x: side < 0 ? c.x - inner : c.x, y: c.y - inner, width: inner, height: 2 * inner)).addClip() }
            let h = UsageMark.waterHeight(left) * 2 * inner
            color(scoped: pie.scoped).withAlphaComponent(alpha).setFill()
            NSBezierPath(rect: NSRect(x: c.x - inner, y: c.y - inner, width: 2 * inner, height: h)).fill()
            NSGraphicsContext.restoreGraphicsState()
        }
        if halves.count == 2 {
            let split = NSBezierPath()
            split.move(to: NSPoint(x: c.x, y: c.y - inner))
            split.line(to: NSPoint(x: c.x, y: c.y + inner))
            split.lineWidth = max(0.5, rimWidth * 0.6)
            NSColor.labelColor.withAlphaComponent(0.12 * alpha).setStroke()
            split.stroke()
        }
        let rim = NSBezierPath(ovalIn: NSRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r))
        rim.lineWidth = rimWidth
        if state == .unread || state == .out { rim.setLineDash([r / 2.2, r / 3], count: 2, phase: 0) }
        color(scoped: pies.first?.scoped ?? false).withAlphaComponent(alpha).setStroke()
        rim.stroke()
        if state == .stale {
            let slash = NSBezierPath()
            slash.move(to: NSPoint(x: c.x - r * 0.7, y: c.y - r * 0.7))
            slash.line(to: NSPoint(x: c.x + r * 0.7, y: c.y + r * 0.7))
            slash.lineWidth = rimWidth
            NSColor.secondaryLabelColor.setStroke()
            slash.stroke()
        }
    }

    /// Up to nine accounts in the menu bar: 1, 2 side by side, 2×2, 3×2, 3×3.
    static func image(_ marks: [UsageMark]) -> NSImage {
        let shown = Array(marks.prefix(9))
        let size = NSSize(width: 28, height: 22)
        let img = NSImage(size: size, flipped: false) { rect in
            guard !shown.isEmpty else {
                let r: CGFloat = 7
                let c = NSPoint(x: rect.midX, y: rect.midY)
                let p = NSBezierPath(ovalIn: NSRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r))
                p.lineWidth = 1.4
                NSColor.labelColor.withAlphaComponent(0.6).setStroke()
                p.stroke()
                return true
            }
            let n = shown.count
            let (cols, rows) = n <= 1 ? (1, 1) : n == 2 ? (2, 1) : n <= 4 ? (2, 2) : n <= 6 ? (3, 2) : (3, 3)
            let cell = min(rect.width / CGFloat(cols), rect.height / CGFloat(rows))
            let offX = (rect.width - CGFloat(cols) * cell) / 2, offY = (rect.height - CGFloat(rows) * cell) / 2
            for (i, m) in shown.enumerated() {
                let col = i % cols, row = i / cols
                // Rows from the top.
                let center = NSPoint(x: offX + cell * (CGFloat(col) + 0.5), y: rect.height - offY - cell * (CGFloat(row) + 0.5))
                m.draw(center: center, radius: cell / 2 - 0.5)
            }
            return true
        }
        img.isTemplate = false
        return img
    }
}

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
