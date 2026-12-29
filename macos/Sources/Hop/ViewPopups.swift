import AppKit
import WebKit

// A new view comes to you: when an agent hands one over (`hop view`), it
// opens at once in a small window over whatever you are doing. One window
// for all of them, never one each: the newest shows, ‹ › goes through the
// latest fifty. Closed, it keeps its place: Window ▸ Latest Views (⌥⌘V, or the
// Dock icon's menu) brings it back where you left it. It does not take the keyboard — what you were typing keeps going
// where it was — and while you are in it (it has the keyboard, or the
// pointer is over it) a newer view waits its turn instead of replacing what
// you are reading. Not over another app's full screen (a talk). Off with
// hop ▸ Pop Up New Views. This Mac's hop only, as the menu bar's usage.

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

final class ViewPopups: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    static let shared = ViewPopups()
    static let defaultsKey = "popUpNewViews"
    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: defaultsKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: defaultsKey) }
    }

    private var timer: Timer?
    private var stamp: Date?
    private var reading = false
    private var news = ViewNews()
    private(set) var queue = ViewQueue()
    private var names: [String: String] = [:]
    private(set) var panel: ViewPanel?
    private var web: WKWebView?
    private var shown: ViewItem?
    private let count = NSTextField(labelWithString: "")
    private var back: NSButton!, next: NSButton!, open: NSButton!

    func start() {
        timer?.invalidate(); timer = nil
        guard Self.enabled else { return }
        news = ViewNews(); stamp = nil
        look()
        // The file's date only; it is read when that changes.
        let t = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in self?.look() }
        t.tolerance = 0.5
        timer = t
    }

    func setEnabled(_ on: Bool) {
        Self.enabled = on
        if on { start() } else { timer?.invalidate(); timer = nil; panel?.close() }
    }

    private func look() {
        guard !reading else { return }
        guard ServerChoice.current == .local else { news = ViewNews(); stamp = nil; queue.clear(); return }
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
                if self.panel?.isVisible != true { self.queue.fill(list) }
                if !new.isEmpty, Self.enabled { self.arrive(new) }
            }
        }
    }

    /// Asked for: where it was left, with the keyboard; in front already, away.
    func toggle() {
        if let p = panel, p.isVisible, p.isKeyWindow { p.performClose(nil); return }
        if panel?.isVisible != true {
            // Read now: with pop-ups off, nothing has been watching.
            guard ServerChoice.current == .local,
                  let list = (try? Data(contentsOf: LocalDaemon.hopHome.appendingPathComponent("views/manifest.json"))).flatMap(ViewItem.list), !list.isEmpty else { NSSound.beep(); return }
            queue.fill(list)
        }
        show()
        panel?.makeKeyAndOrderFront(nil)
        if let v = queue.current, names[v.session] == nil { fetchNames() }
    }

    func arrive(_ new: [ViewItem]) {
        let up = panel?.isVisible == true
        let busy = up && (panel!.isKeyWindow || panel!.frame.contains(NSEvent.mouseLocation))
        queue.add(new, reading: busy)
        show()
        if new.contains(where: { names[$0.session] == nil }) { fetchNames() }
    }

    private func show() {
        guard let item = queue.current, let d = LocalDaemon.read(), let url = URL(string: item.path, relativeTo: d.base)?.absoluteURL else { return }
        let p = panel ?? makePanel()
        if shown != item { shown = item; web?.load(URLRequest(url: url)) }
        dress()
        // In front, without activating hop.
        if !p.isVisible { p.orderFrontRegardless() }
    }

    private func dress() {
        guard let item = queue.current else { return }
        panel?.title = item.title
        panel?.subtitle = names[item.session] ?? ""
        let n = queue.items.count
        count.stringValue = n > 1 ? "\(queue.index + 1) of \(n)" : ""
        back.isHidden = n < 2; next.isHidden = n < 2; count.isHidden = n < 2
        back.isEnabled = queue.index > 0
        next.isEnabled = queue.index < n - 1
    }

    private func makePanel() -> ViewPanel {
        let p = ViewPanel(contentRect: NSRect(x: 0, y: 0, width: 860, height: 680),
                          styleMask: [.titled, .closable, .resizable, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isReleasedWhenClosed = false
        p.hidesOnDeactivate = false
        p.isFloatingPanel = true
        p.animationBehavior = .none
        // Follows you between desktops; no .fullScreenAuxiliary, so never over a full screen.
        p.collectionBehavior = [.moveToActiveSpace]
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
        open = NSButton(title: "Open in hop", target: self, action: #selector(openInHop))
        open.bezelStyle = .accessoryBarAction
        count.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
        count.textColor = .secondaryLabelColor
        let row = NSStackView(views: [back, count, next, open])
        row.spacing = 6
        row.edgeInsets = NSEdgeInsets(top: 0, left: 8, bottom: 0, right: 10)
        row.frame = NSRect(x: 0, y: 0, width: 230, height: 28)
        let bar = NSTitlebarAccessoryViewController()
        bar.view = row
        bar.layoutAttribute = .trailing
        p.addTitlebarAccessoryViewController(bar)

        // Top right the first time; after that, where you left it.
        if let s = NSScreen.main?.visibleFrame {
            p.setFrame(NSRect(x: s.maxX - 880, y: s.maxY - 700, width: 860, height: 680).intersection(s), display: false)
        }
        p.setFrameAutosaveName("HopViewPopup")
        panel = p
        return p
    }

    @objc private func goBack() { queue.step(-1); show() }
    @objc private func goNext() { queue.step(1); show() }
    @objc private func openInHop() {
        guard let v = queue.current else { return }
        panel?.close()
        (NSApp.delegate as? AppDelegate)?.openView(session: v.session, name: v.name, path: v.path)
    }

    func windowWillClose(_ notification: Notification) {
        shown = nil
        // Whatever the page was running stops with the window.
        web?.loadHTMLString("", baseURL: nil)
    }

    /// Sessions by the name you know them by.
    private func fetchNames() {
        guard let d = LocalDaemon.read(), let token = Keychain.read(), let url = URL(string: "api/sessions", relativeTo: d.base) else { return }
        var req = URLRequest(url: url)
        req.timeoutInterval = 10
        req.httpShouldHandleCookies = false
        req.setValue("tunnel_session=\(token)", forHTTPHeaderField: "Cookie")
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard (resp as? HTTPURLResponse)?.statusCode == 200, let data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let rows = obj["sessions"] as? [[String: Any]] else { return }
            var names: [String: String] = [:]
            for r in rows {
                guard let name = r["name"] as? String else { continue }
                names[r["internalName"] as? String ?? name] = r["displayName"] as? String ?? name
            }
            DispatchQueue.main.async { self?.names = names; self?.dress() }
        }.resume()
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

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { if panel?.isVisible == true { webView.reload() } }
}
