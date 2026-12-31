import AppKit
import WebKit

// A new view comes to you: when an agent hands one over (`hop view`), it
// opens at once in a small window. One window for all of them: the newest
// shows, ‹ › goes through the latest fifty. Closed, it keeps its place:
// Window ▸ Latest Views (⌥⌘V, or the Dock icon's menu) brings it back where
// you left it. It does not take the keyboard — what you were typing keeps
// going where it was — and while you are in it (it has the keyboard, or the
// pointer is over it) a newer view waits its turn instead of replacing what
// you are reading. It comes to the front when a view arrives, and like any
// other window goes behind what you click next. Not over another
// app's full screen (a talk). Off with hop ▸ Pop Up New Views. This Mac's
// hop only, as the menu bar's usage.
//
// Keep Open gives the session of the view on show a window of its own, which
// stays: that session's views come to it from then on, not to the shared one,
// ‹ › goes through that session's, and its title says whether the agent is at
// work. Several kept open are a place to work with agents through their
// views (the page's own Reply box answers them). They come back when hop is
// opened again; closing one gives its session back to the shared window.

struct ViewItem: Equatable {
    let session: String
    let name: String
    let title: String
    let path: String
    let mtime: Int
    var key: String { "\(session)/\(name)" }

    /// The published list (hop's views/manifest.json); nil while it is half written.
    static func list(_ data: Data) -> [ViewItem]? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = obj["items"] as? [[String: Any]] else { return nil }
        return rows.compactMap { r in
            guard let s = r["session"] as? String, let n = r["name"] as? String,
                  let p = r["path"] as? String, p.hasPrefix("/view/"), let m = r["mtime"] as? Int else { return nil }
            let t = r["title"] as? String ?? ""
            return ViewItem(session: s, name: n, title: t.isEmpty ? n : t, path: p, mtime: m)
        }
    }
}

/// Which views are new since the app began watching: published, or published
/// again (a later time). An old file that turns up again is not news.
struct ViewNews {
    private var known: [String: Int]?
    private let since: Int
    init(since: Date = Date()) { self.since = Int(since.timeIntervalSince1970) - 60 }

    /// Oldest first. The first list is where watching starts: none of it is new.
    mutating func take(_ list: [ViewItem]) -> [ViewItem] {
        defer { known = Dictionary(list.map { ($0.key, $0.mtime) }, uniquingKeysWith: max) }
        guard let known else { return [] }
        return list.filter { $0.mtime > (known[$0.key] ?? since) }.sorted { $0.mtime < $1.mtime }
    }
}

/// What the window holds, and which one it shows.
struct ViewQueue {
    static let most = 50
    private(set) var items: [ViewItem] = []
    private(set) var index = 0
    var current: ViewItem? { items.indices.contains(index) ? items[index] : nil }

    /// `reading`: keep the one on show; the new ones wait after it.
    mutating func add(_ new: [ViewItem], reading: Bool) {
        let shown = current
        for v in new {
            // The one being read, published again: the new copy, in its place.
            if reading, v.key == shown?.key, let i = items.firstIndex(where: { $0.key == v.key }) { items[i] = v; continue }
            items.removeAll { $0.key == v.key }
            items.append(v)
        }
        while items.count > Self.most {
            guard let i = items.firstIndex(where: { !(reading && $0.key == shown?.key) }) else { break }
            items.remove(at: i)
        }
        if reading, let shown, let i = items.firstIndex(where: { $0.key == shown.key }) { index = i } else { index = max(0, items.count - 1) }
    }
    mutating func step(_ by: Int) { index = min(max(0, index + by), max(0, items.count - 1)) }
    mutating func clear() { items = []; index = 0 }

    /// The latest of the published list, what is gone from it out; the one it
    /// was left on stays on show, else the newest.
    mutating func fill(_ list: [ViewItem]) {
        let at = current?.key
        items = Array(list.sorted { $0.mtime < $1.mtime }.suffix(Self.most))
        if let at, !items.contains(where: { $0.key == at }), let v = list.first(where: { $0.key == at }) { items[0] = v }
        index = items.firstIndex { $0.key == at } ?? max(0, items.count - 1)
    }
}

final class ViewPanel: NSPanel {
    // Clicked, it takes the keyboard (scrolling, find, a page's own fields); Esc closes it.
    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { performClose(sender) }
}

/// What a session's row in hop's list says of it here.
struct ViewSession {
    let name: String
    let working: Bool
    /// By internal name.
    static func list(_ data: Data) -> [String: ViewSession]? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = obj["sessions"] as? [[String: Any]] else { return nil }
        var out: [String: ViewSession] = [:]
        for r in rows {
            guard let name = r["name"] as? String else { continue }
            out[r["internalName"] as? String ?? name] = ViewSession(name: r["displayName"] as? String ?? name, working: r["agentPhase"] as? String == "working")
        }
        return out
    }
}

/// Equal tiles for `n` windows, filling `area` row by row from the top.
func viewTiles(_ n: Int, in area: NSRect) -> [NSRect] {
    guard n > 0 else { return [] }
    let wide = area.width >= area.height
    var cols = Int(Double(n).squareRoot().rounded(.up))
    if !wide { cols = max(1, Int((Double(n) / Double(cols)).rounded(.up))) }
    let rows = Int((Double(n) / Double(cols)).rounded(.up))
    let h = (area.height / CGFloat(rows)).rounded(.down)
    return (0..<n).map { i in
        let row = i / cols
        // A short last row shares the whole width.
        let inRow = row == rows - 1 ? n - row * cols : cols
        let w = (area.width / CGFloat(inRow)).rounded(.down)
        return NSRect(x: area.minX + CGFloat(i % cols) * w, y: area.maxY - CGFloat(row + 1) * h, width: w, height: h)
    }
}

/// One window of views: the shared one (`session` nil), or a session's own.
final class ViewWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    let session: String?
    private(set) var queue = ViewQueue()
    private(set) var window: NSWindow?
    var info: [String: ViewSession] = [:] { didSet { dress() } }
    var onClose: ((ViewWindow) -> Void)?
    var onKeep: ((ViewItem, NSRect) -> Void)?
    private var web: WKWebView?
    private var shown: ViewItem?
    private let count = NSTextField(labelWithString: "")
    private var back: NSButton!, next: NSButton!, open: NSButton!, keep: NSButton!

    init(session: String?) { self.session = session }

    var isVisible: Bool { window?.isVisible == true || window?.isMiniaturized == true }
    private var reading: Bool {
        guard let w = window, w.isVisible else { return false }
        return w.isKeyWindow || (w.frame.contains(NSEvent.mouseLocation) && NSWindow.windowNumber(at: NSEvent.mouseLocation, belowWindowWithWindowNumber: 0) == w.windowNumber)
    }

    func fill(_ list: [ViewItem]) { queue.fill(list) }
    func clear() { queue.clear() }
    func select(_ item: ViewItem) { while let c = queue.current, c.key != item.key, queue.index > 0 { queue.step(-1) } }

    func arrive(_ new: [ViewItem]) {
        let inIt = reading
        queue.add(new, reading: inIt)
        show()
        // Left open behind a large window, it would take in new views unseen.
        // One kept open is a place of work and stays where it was put, as does
        // one in the Dock.
        if session == nil, !inIt, let w = window, w.isVisible { w.orderFrontRegardless() }
    }

    func show(at frame: NSRect? = nil) {
        guard let item = queue.current, let d = LocalDaemon.read(), let url = URL(string: item.path, relativeTo: d.base)?.absoluteURL else { return }
        let w = window ?? makeWindow(frame)
        if shown != item { shown = item; web?.load(URLRequest(url: url)) }
        dress()
        // In front as it opens, without activating hop; already open, it stays where it is.
        if !isVisible { w.orderFrontRegardless() }
    }

    private func dress() {
        guard let item = queue.current, let w = window else { return }
        w.title = item.title
        let s = info[item.session]
        w.subtitle = s.map { $0.working ? "\($0.name) · working" : $0.name } ?? ""
        let n = queue.items.count
        count.stringValue = n > 1 ? "\(queue.index + 1) of \(n)" : ""
        back.isHidden = n < 2; next.isHidden = n < 2; count.isHidden = n < 2
        back.isEnabled = queue.index > 0
        next.isEnabled = queue.index < n - 1
    }

    private func makeWindow(_ frame: NSRect?) -> NSWindow {
        let first = NSRect(x: 0, y: 0, width: 860, height: 680)
        let p: NSWindow
        if session == nil {
            p = ViewPanel(contentRect: first, styleMask: [.titled, .closable, .miniaturizable, .resizable, .nonactivatingPanel], backing: .buffered, defer: false)
            (p as? NSPanel)?.isFloatingPanel = false
            p.hidesOnDeactivate = false
            // Follows you between desktops; no .fullScreenAuxiliary, so never over a full screen.
            p.collectionBehavior = [.moveToActiveSpace]
        } else {
            p = NSWindow(contentRect: first, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
            p.tabbingMode = .disallowed
        }
        p.level = .normal
        p.isReleasedWhenClosed = false
        p.isRestorable = false
        p.animationBehavior = .none
        p.minSize = NSSize(width: 380, height: 280)
        p.appearance = HopTheme.appearance
        p.delegate = self

        let c = WKWebViewConfiguration()
        c.websiteDataStore = WebWindowController.dataStore
        // It opened by itself: nothing in it plays by itself.
        c.mediaTypesRequiringUserActionForPlayback = .all
        let w = WKWebView(frame: .zero, configuration: c)
        w.navigationDelegate = self
        w.uiDelegate = self
        w.allowsMagnification = true
        w.isInspectable = true
        p.contentView = w
        web = w

        func icon(_ symbol: String, _ label: String, _ action: Selector) -> NSButton {
            let b = NSButton(image: NSImage(systemSymbolName: symbol, accessibilityDescription: label)!, target: self, action: action)
            b.bezelStyle = .accessoryBarAction
            b.toolTip = label
            return b
        }
        back = icon("chevron.left", "Earlier view", #selector(goBack))
        next = icon("chevron.right", "Later view", #selector(goNext))
        keep = NSButton(title: "Keep open", target: self, action: #selector(keepOpen))
        keep.bezelStyle = .accessoryBarAction
        keep.toolTip = "A window of its own for this session's views"
        keep.isHidden = session != nil
        open = NSButton(title: "Open in hop", target: self, action: #selector(openInHop))
        open.bezelStyle = .accessoryBarAction
        count.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
        count.textColor = .secondaryLabelColor
        let row = NSStackView(views: [back, count, next, keep, open])
        row.spacing = 6
        row.edgeInsets = NSEdgeInsets(top: 0, left: 8, bottom: 0, right: 10)
        row.frame = NSRect(x: 0, y: 0, width: session == nil ? 310 : 230, height: 28)
        let bar = NSTitlebarAccessoryViewController()
        bar.view = row
        bar.layoutAttribute = .trailing
        p.addTitlebarAccessoryViewController(bar)

        // Top right the first time (a kept one: where it was kept from); after that, where you left it.
        if let frame {
            p.setFrame(frame, display: false)
        } else if let s = NSScreen.main?.visibleFrame {
            p.setFrame(NSRect(x: s.maxX - 880, y: s.maxY - 700, width: 860, height: 680).intersection(s), display: false)
        }
        p.setFrameAutosaveName(session.map { "HopView-\($0)" } ?? "HopViewPopup")
        window = p
        return p
    }

    @objc private func goBack() { queue.step(-1); show() }
    @objc private func goNext() { queue.step(1); show() }
    @objc private func keepOpen() {
        guard let v = queue.current, let w = window else { return }
        onKeep?(v, w.frame)
    }
    @objc private func openInHop() {
        guard let v = queue.current else { return }
        // The shared one has done its work; a kept one stays.
        if session == nil { window?.close() }
        (NSApp.delegate as? AppDelegate)?.openView(session: v.session, name: v.name, path: v.path)
    }

    func windowWillClose(_ notification: Notification) {
        shown = nil
        // Whatever the page was running stops with the window.
        web?.loadHTMLString("", baseURL: nil)
        onClose?(self)
    }

    // MARK: - Links: the view stays here, everything it links to opens elsewhere

    private func follow(_ url: URL) {
        let here = WebWindowController.localHopURL(for: url) ?? url
        if let d = LocalDaemon.read(), here.host == "127.0.0.1", here.port == d.port {
            (NSApp.delegate as? AppDelegate)?.openWindow(url: here, configuration: nil)
        } else if ["http", "https", "mailto"].contains(url.scheme ?? "") {
            NSWorkspace.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        let samePage = url.fragment != nil && url.absoluteString.split(separator: "#").first == webView.url?.absoluteString.split(separator: "#").first
        if action.navigationType == .linkActivated, action.targetFrame?.isMainFrame != false, !samePage {
            decisionHandler(.cancel)
            follow(url)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if response.canShowMIMEType { decisionHandler(.allow); return }
        // Never a download nobody asked for: say so, and let hop open it.
        decisionHandler(.cancel)
        if response.isForMainFrame {
            webView.loadHTMLString("<meta name=color-scheme content='light dark'><body style='font:14px -apple-system;display:grid;place-items:center;height:90vh;opacity:.7'>This file can't be shown here. Use Open in hop.", baseURL: nil)
        }
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // A click only: a page that opened by itself may not open more.
        if action.navigationType == .linkActivated, let url = action.request.url { follow(url) }
        return nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { if isVisible { webView.reload() } }
}

/// Watches what is published and sees each new view to its window.
final class ViewPopups: NSObject {
    static let shared = ViewPopups()
    static let defaultsKey = "popUpNewViews"
    static let keptKey = "keptViewSessions"
    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: defaultsKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: defaultsKey) }
    }

    private var timer: Timer?
    private var infoTimer: Timer?
    private var stamp: Date?
    private var reading = false
    private var quitting = false
    private var news = ViewNews()
    private var info: [String: ViewSession] = [:]
    let shared = ViewWindow(session: nil)
    private(set) var kept: [ViewWindow] = []
    var keptCount: Int { kept.count }

    override init() {
        super.init()
        shared.onKeep = { [weak self] item, frame in self?.keep(item, frame: frame) }
        NotificationCenter.default.addObserver(forName: NSApplication.willTerminateNotification, object: nil, queue: nil) { [weak self] _ in self?.quitting = true }
    }

    func start() {
        if kept.isEmpty { restoreKept() }
        watch()
    }

    private func watch() {
        timer?.invalidate(); timer = nil
        guard Self.enabled || !kept.isEmpty else { return }
        news = ViewNews(); stamp = nil
        look()
        // The file's date only; it is read when that changes.
        let t = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in self?.look() }
        t.tolerance = 0.5
        timer = t
    }

    func setEnabled(_ on: Bool) {
        Self.enabled = on
        if !on { shared.window?.close() }
        watch()
    }

    private func published() -> [ViewItem]? {
        guard ServerChoice.current == .local else { return nil }
        return (try? Data(contentsOf: LocalDaemon.hopHome.appendingPathComponent("views/manifest.json"))).flatMap(ViewItem.list)
    }

    private func look() {
        guard !reading else { return }
        guard ServerChoice.current == .local else { news = ViewNews(); stamp = nil; shared.clear(); return }
        let file = LocalDaemon.hopHome.appendingPathComponent("views/manifest.json")
        guard let date = (try? FileManager.default.attributesOfItem(atPath: file.path))?[.modificationDate] as? Date, date != stamp else { return }
        reading = true
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let list = (try? Data(contentsOf: file)).flatMap(ViewItem.list)
            DispatchQueue.main.async {
                guard let self else { return }
                self.reading = false
                guard let list else { return }  // half written: the next look reads it
                self.stamp = date
                let new = self.news.take(list)
                // Closed: ready with the latest for the next time it shows.
                if !self.shared.isVisible { self.shared.fill(list) }
                if !new.isEmpty { self.arrive(new) }
            }
        }
    }

    /// Asked for: where it was left, with the keyboard; in front already, away.
    func toggle() {
        if let p = shared.window, p.isVisible, p.isKeyWindow { p.performClose(nil); return }
        if !shared.isVisible {
            // Read now: with pop-ups off, nothing has been watching.
            guard let list = published(), !list.isEmpty else { NSSound.beep(); return }
            shared.fill(list)
        }
        shared.show()
        shared.window?.makeKeyAndOrderFront(nil)
        if let v = shared.queue.current, info[v.session] == nil { fetchInfo() } else { shared.info = info }
    }

    func arrive(_ new: [ViewItem]) {
        for w in kept {
            let own = new.filter { $0.session == w.session }
            if !own.isEmpty { w.arrive(own) }
        }
        let rest = new.filter { v in !kept.contains { $0.session == v.session } }
        if !rest.isEmpty, Self.enabled { shared.arrive(rest) }
        if new.contains(where: { info[$0.session] == nil }) { fetchInfo() }
    }

    // MARK: - Kept open

    private func keep(_ item: ViewItem, frame: NSRect) {
        if let w = kept.first(where: { $0.session == item.session }) { w.window?.makeKeyAndOrderFront(nil); return }
        // Where the shared one stood; that one closes, and opens for the next view.
        shared.window?.close()
        let w = addKept(item.session)
        w.fill((published() ?? [item]).filter { $0.session == item.session })
        w.select(item)
        w.show(at: frame)
        w.window?.makeKeyAndOrderFront(nil)
        saveKept()
        watch()
        fetchInfo()
    }

    private func addKept(_ session: String) -> ViewWindow {
        let w = ViewWindow(session: session)
        w.info = info
        w.onClose = { [weak self] w in
            guard let self, !self.quitting else { return }
            self.kept.removeAll { $0 === w }
            self.saveKept()
        }
        kept.append(w)
        return w
    }

    private func saveKept() {
        UserDefaults.standard.set(kept.compactMap(\.session), forKey: Self.keptKey)
        infoTimer?.invalidate(); infoTimer = nil
        guard !kept.isEmpty else { return }
        // Whether each agent is at work, while a window is there to say so.
        let t = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in
            if self?.kept.contains(where: { $0.window?.occlusionState.contains(.visible) == true }) == true { self?.fetchInfo() }
        }
        t.tolerance = 3
        infoTimer = t
    }

    private func restoreKept() {
        let was = UserDefaults.standard.stringArray(forKey: Self.keptKey) ?? []
        guard !was.isEmpty, let list = published() else { return }
        for s in was {
            let own = list.filter { $0.session == s }
            guard !own.isEmpty else { continue }
            let w = addKept(s)
            w.fill(own)
            w.show()
        }
        saveKept()
        fetchInfo()
    }

    /// Every kept window beside the others, on the screen the first is on.
    func tile() {
        let windows = kept.compactMap(\.window)
        guard let area = (windows.first?.screen ?? NSScreen.main)?.visibleFrame else { return }
        for (w, f) in zip(windows, viewTiles(windows.count, in: area)) {
            if w.isMiniaturized { w.deminiaturize(nil) }
            w.setFrame(f, display: true)
            w.orderFront(nil)
        }
        NSApp.activate(ignoringOtherApps: true)
    }

    /// Sessions by the name you know them by, and whether each is at work.
    private func fetchInfo() {
        guard ServerChoice.current == .local, let d = LocalDaemon.read(), let token = Keychain.read(), let url = URL(string: "api/sessions", relativeTo: d.base) else { return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 10
        req.httpShouldHandleCookies = false
        req.setValue("tunnel_session=\(token)", forHTTPHeaderField: "Cookie")
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard (resp as? HTTPURLResponse)?.statusCode == 200, let data, let info = ViewSession.list(data) else { return }
            DispatchQueue.main.async {
                guard let self else { return }
                self.info = info
                self.shared.info = info
                self.kept.forEach { $0.info = info }
            }
        }.resume()
    }
}
