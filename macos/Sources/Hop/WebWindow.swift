import AppKit
import WebKit

// One hop window: a WKWebView on the chosen server, with what a browser
// would otherwise have provided — dialogs (hop asks before a kill, prompts
// for folder names), file pickers, downloads, links out to the default
// browser, and new windows for hop pages opened in a "new tab".

final class WebWindowController: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    let webView: WKWebView
    private var origin: URL
    private var onClose: ((WebWindowController) -> Void)?

    /// The app's web data (cookies, storage) is one shared store, so every
    /// window is signed in and sees the same per-browser settings.
    static let dataStore = WKWebsiteDataStore.default()

    init(url: URL, origin: URL, configuration: WKWebViewConfiguration? = nil, frameName: String = "HopMain",
         seed: [String: String]? = nil, onClose: @escaping (WebWindowController) -> Void) {
        self.origin = origin
        let config = configuration ?? WebWindowController.makeConfiguration()
        webView = HopWebView(frame: .zero, configuration: config)
        webView.allowsBackForwardNavigationGestures = false
        webView.allowsMagnification = true
        // Safari's Web Inspector can attach (Develop menu), as in a browser.
        webView.isInspectable = true
        webView.setValue(false, forKey: "drawsBackground")
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        // A plain title bar for now: a full-height page would put the window
        // buttons over hop's sidebar strip.
        window.title = "hop"
        window.titlebarSeparatorStyle = .none
        window.minSize = NSSize(width: 520, height: 400)
        window.tabbingMode = .disallowed
        window.backgroundColor = NSColor(name: nil) { a in
            a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(red: 0.075, green: 0.071, blue: 0.094, alpha: 1) : NSColor(red: 0.97, green: 0.97, blue: 0.98, alpha: 1)
        }
        window.appearance = HopTheme.appearance
        window.contentView = webView
        window.center()
        self.onClose = onClose
        super.init(window: window)
        // Named on the controller: showing the window puts the controller's
        // name over the window's own, and an empty one keeps no frame.
        shouldCascadeWindows = false
        windowFrameAutosaveName = frameName
        window.setFrameAutosaveName(frameName)
        window.delegate = self
        webView.navigationDelegate = self
        webView.uiDelegate = self
        if let seed { seedSessionStorage(seed) }
        webView.load(URLRequest(url: url))
    }

    /// Give the page back the per-window state it kept when the app quit
    /// (the open panel, the side column, the overview's filter and scroll —
    /// hop keeps these in sessionStorage, which a quit empties). Set before
    /// the page's own scripts run, once per window.
    func seedSessionStorage(_ storage: [String: String]) {
        guard !storage.isEmpty, let data = try? JSONSerialization.data(withJSONObject: storage),
              let json = String(data: data, encoding: .utf8) else { return }
        let source = "(function(){try{if(sessionStorage.getItem('__hopSeeded'))return;var d=\(json);for(var k in d)sessionStorage.setItem(k,d[k]);sessionStorage.setItem('__hopSeeded','1');}catch(e){}})();"
        webView.configuration.userContentController.addUserScript(
            WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    /// What this window would need to come back to: its page and its
    /// per-window state. Nil for a page that is not hop's.
    func snapshot(_ done: @escaping (SavedWindow?) -> Void) {
        guard webView.url?.scheme?.hasPrefix("http") == true else { done(nil); return }
        let js = "JSON.stringify({ path: location.pathname + location.search + location.hash, storage: Object.fromEntries(Object.keys(sessionStorage).filter(function (k) { return k !== '__hopSeeded'; }).map(function (k) { return [k, sessionStorage.getItem(k)]; })) })"
        webView.evaluateJavaScript(js) { result, _ in
            guard let s = result as? String, let d = s.data(using: .utf8),
                  let w = try? JSONDecoder().decode(SavedWindow.self, from: d) else { done(nil); return }
            done(w)
        }
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    static func makeConfiguration() -> WKWebViewConfiguration {
        let c = WKWebViewConfiguration()
        c.websiteDataStore = dataStore
        c.applicationNameForUserAgent = "Version/26.0 Safari/605.1.15 HopMac/\(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1")"
        c.preferences.isElementFullscreenEnabled = true
        c.preferences.javaScriptCanOpenWindowsAutomatically = true
        // The web app's hook into the shell: window.hopNative says it is
        // running here (and which build); messages come back on "hop".
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1"
        let marker = WKUserScript(source: "window.hopNative = { platform: 'mac', version: '\(version)', post: function (m) { try { window.webkit.messageHandlers.hop.postMessage(m); } catch (e) {} } };",
                                  injectionTime: .atDocumentStart, forMainFrameOnly: true)
        c.userContentController.addUserScript(marker)
        c.userContentController.add(HopMessages.shared, name: "hop")
        return c
    }

    func load(_ url: URL) { webView.load(URLRequest(url: url)) }
    /// The daemon moved (another port): its pages are still hop's.
    func retarget(origin: URL) { self.origin = origin }

    func windowWillClose(_ notification: Notification) {
        onClose?(self)
        onClose = nil
    }

    // MARK: - Navigation

    private func isHop(_ url: URL) -> Bool {
        if url.scheme == "about" || url.scheme == "blob" || url.scheme == "data" { return true }
        if url.host == origin.host && url.port == origin.port && url.scheme == origin.scheme { return true }
        // This Mac's hop, wherever it is listening now, is always the app's.
        if ServerChoice.current == .local, let d = LocalDaemon.read(), url.host == "127.0.0.1", url.port == d.port { return true }
        return false
    }

    /// A link to hop's public address (https://hop.zhoulab.io/s/…, as agents
    /// print them and pages share them) while this window talks to this Mac's
    /// hop: the same page here, on this Mac's address, where the app is
    /// signed in. It used to open in the browser.
    static func localHopURL(for url: URL) -> URL? {
        guard ServerChoice.current == .local, let d = LocalDaemon.read(), let pub = d.publicURL,
              url.scheme == "https", let host = url.host?.lowercased(), host == pub.host?.lowercased(),
              url.port == nil || url.port == pub.port || url.port == 443 else { return nil }
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) ?? URLComponents()
        parts.scheme = "http"; parts.host = "127.0.0.1"; parts.port = d.port
        return parts.url
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if action.shouldPerformDownload { decisionHandler(.download); return }
        // Only the main frame's own pages stay here; a link elsewhere (a
        // paper, GitHub, a Nebula on another host) opens in the browser.
        if action.targetFrame?.isMainFrame != false, let here = Self.localHopURL(for: url) {
            decisionHandler(.cancel)
            webView.load(URLRequest(url: here))
            return
        }
        if action.targetFrame?.isMainFrame != false, !isHop(url), url.scheme?.hasPrefix("http") == true {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        if url.scheme == "mailto" || url.scheme == "tel" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if let http = response.response as? HTTPURLResponse,
           let disposition = http.value(forHTTPHeaderField: "Content-Disposition"), disposition.lowercased().hasPrefix("attachment") {
            decisionHandler(.download)
            return
        }
        decisionHandler(response.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { Downloads.shared.begin(download, in: webView) }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { Downloads.shared.begin(download, in: webView, name: navigationResponse.response.suggestedFilename) }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        Log.note("loaded \(webView.url?.absoluteString ?? "-")")
        if webView.url?.host == "127.0.0.1", let d = LocalDaemon.read(), webView.url?.port == d.port {
            // (Asked of the page: webView.title can still be the last page's here.)
            webView.evaluateJavaScript("document.title") { title, _ in
                (NSApp.delegate as? AppDelegate)?.loadedLocalPage(login: title as? String == "Verify Identity")
            }
        }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        Log.note("load failed: \(error.localizedDescription)")
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        Log.note("could not open \(webView.url?.absoluteString ?? "-"): \(error.localizedDescription)")
    }

    // MARK: - What a browser provides

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        // hop's public address, "in a new tab": a new hop window on this Mac's address.
        if let here = Self.localHopURL(for: url) {
            _ = (NSApp.delegate as? AppDelegate)?.openWindow(url: here, configuration: nil)
            return nil
        }
        // hop's own page "in a new tab" (a session, a view): a new hop window.
        if isHop(url) {
            let controller = (NSApp.delegate as? AppDelegate)?.openWindow(url: url, configuration: configuration)
            return controller?.webView
        }
        // Anything else goes to the browser or Mail, as ViewPopups does. A
        // page (a view framed in this window, too) may open windows without
        // a click, and any address handed to macOS would open a local file,
        // an app, or another app's link.
        if Self.opensOutside(url) { NSWorkspace.shared.open(url) }
        else { Log.note("a page asked for a new window on a \(url.scheme ?? "?") address; not opened") }
        return nil
    }

    /// What a page's new window may hand to macOS: web and mail links.
    static func opensOutside(_ url: URL) -> Bool {
        ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "")
    }

    func webViewDidClose(_ webView: WKWebView) { window?.close() }

    /// Hold-Space dictation (the web app's Web Speech, WebKit's own
    /// recogniser): hop's own pages may listen without WebKit asking again
    /// on every page load; macOS still asks once for the microphone and for
    /// speech recognition (Info.plist says why). Any other page is refused.
    /// WebKit's private WKUIDelegate hook: without it, WebKit's default alert.
    @objc(_webView:requestSpeechRecognitionPermissionForOrigin:decisionHandler:)
    func webView(_ webView: WKWebView, requestSpeechRecognitionPermissionFor origin: WKSecurityOrigin, decisionHandler: @escaping (Bool) -> Void) {
        decisionHandler(isHop(origin))
    }

    /// The microphone for a page's own capture (getUserMedia): hop's pages
    /// without a prompt each time, others as WebKit decides (it asks).
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(type == .microphone && isHop(origin) ? .grant : .prompt)
    }

    private func isHop(_ o: WKSecurityOrigin) -> Bool {
        var c = URLComponents()
        c.scheme = o.protocol
        c.host = o.host
        if o.port != 0 { c.port = o.port }
        // (A default port is 0 in the origin and nil in a URL: left unset.)
        guard let url = c.url else { return false }
        return isHop(url)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        present(alert) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        present(alert) { completionHandler($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = prompt
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
        field.stringValue = defaultText ?? ""
        alert.accessoryView = field
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = field
        present(alert) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.canChooseFiles = true
        guard let window else { completionHandler(nil); return }
        panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
    }

    private func present(_ alert: NSAlert, then done: @escaping (NSApplication.ModalResponse) -> Void) {
        if let window { alert.beginSheetModal(for: window, completionHandler: done) } else { done(alert.runModal()) }
    }
}

/// Messages from hop's pages, on "hop": one handler for every window, set
/// once on each content controller as it is made. A window opened from a page
/// (a view's ↗, "Open in new tab") is handed its opener's configuration, and
/// with it the opener's content controller: a handler added per window was
/// added there a second time, which WebKit refuses by throwing, and the app
/// quit. Closing that window also took the opener's handler with it.
final class HopMessages: NSObject, WKScriptMessageHandler {
    static let shared = HopMessages()

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        // hop's own page is the window's main frame; WebKit offers the
        // handler to every frame, including a view framed inside it.
        guard message.frameInfo.isMainFrame else { return }
        guard let m = message.body as? [String: Any], let kind = m["type"] as? String else { return }
        switch kind {
        case "badge":
            let n = (m["count"] as? Int) ?? 0
            NSApp.dockTile.badgeLabel = n > 0 ? String(n) : nil
        case "theme":
            HopTheme.set(m["mode"] as? String)
        case "start-daemon":
            (NSApp.delegate as? AppDelegate)?.startLocalDaemon()
        case "sign-in":
            (NSApp.delegate as? AppDelegate)?.signInWithPasskey()
        case "sign-in-code":
            (NSApp.delegate as? AppDelegate)?.signInWithCode()
        case "retry":
            (NSApp.delegate as? AppDelegate)?.connect()
        case "usage-refresh":
            UsageMenuBar.shared.refresh()
        // An approval the app's own sign-in cannot give: hop's address, and
        // only that, in the browser.
        case "open-in-browser":
            if let d = LocalDaemon.read() { NSWorkspace.shared.open(d.publicURL ?? d.base) }
        // From the usage popover (UsageMenuBar).
        case "usage-close":
            UsageMenuBar.shared.closePopover()
        case "usage-settings":
            UsageMenuBar.shared.closePopover()
            (NSApp.delegate as? AppDelegate)?.showSettingsWindow()
        case "usage-open":
            UsageMenuBar.shared.closePopover()
            if let path = m["path"] as? String, path.hasPrefix("/") { (NSApp.delegate as? AppDelegate)?.showMain(path: path) }
        default: break
        }
    }
}

/// hop's own theme (the page's light / dark / system), so the windows'
/// title bars match the page and not only the Mac's appearance. Kept for the
/// next launch, so a window opens in it before its page has loaded.
enum HopTheme {
    private static let key = "HopThemeMode"
    static var appearance: NSAppearance? {
        switch UserDefaults.standard.string(forKey: key) {
        case "dark": return NSAppearance(named: .darkAqua)
        case "light": return NSAppearance(named: .aqua)
        default: return nil
        }
    }
    static func set(_ mode: String?) {
        let mode = ["dark", "light"].contains(mode ?? "") ? mode! : "system"
        UserDefaults.standard.set(mode, forKey: key)
        for w in NSApp.windows where w.contentView is WKWebView { w.appearance = appearance }
    }
}

/// A line in the app's log (Console.app, or stderr when run from a terminal).
enum Log {
    static func note(_ line: String) { FileHandle.standardError.write(Data("[hop] \(line)\n".utf8)) }
}

/// The web view, plus the one thing a page cannot do: know where a dragged
/// file is. Browsers never tell a page a dropped file's path, so hop copied
/// every dropped file up to the host — slow enough to feel frozen. As files
/// are dragged over the window their real paths are handed to the page
/// (window.__hopDragPaths), before its own drop event; the page passes them
/// to the daemon, which checks each is there (same name and size) and pastes
/// that path instead of copying the file.
final class HopWebView: WKWebView {
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self],
                                                         options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        let paths = urls.filter { $0.isFileURL }.map { $0.path }
        if !paths.isEmpty, let data = try? JSONSerialization.data(withJSONObject: paths),
           let json = String(data: data, encoding: .utf8) {
            evaluateJavaScript("window.__hopDragPaths = \(json);", completionHandler: nil)
        }
        return super.draggingEntered(sender)
    }

    /// Copy Image puts the picture on the clipboard as Preview does, and
    /// nothing else. WebKit's own copy also carries the image's URL and a web
    /// archive naming it; Google Docs pastes from those by fetching the URL
    /// from Google's servers — a hop URL behind its login (or 127.0.0.1) —
    /// and nothing pastes. WebKit still does the copy; what it wrote is then
    /// cut down to PNG and TIFF.
    ///
    /// The item's representedObject is WebKit's and must stay untouched: its
    /// forwardContextMenuAction: casts it to WKUserDataWrapper with a checked
    /// cast, and anything else there crashes the app. The original target and
    /// action are kept here instead, for the last menu opened (one at a time).
    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        for item in menu.items where item.identifier?.rawValue == "WKMenuItemIdentifierCopyImage" {
            guard let action = item.action, action != #selector(copyPictureOnly(_:)) else { continue }
            copyImageOriginal = CopyImageOriginal(item: item, target: item.target, action: action)
            item.target = self
            item.action = #selector(copyPictureOnly(_:))
        }
    }

    private struct CopyImageOriginal {
        weak var item: NSMenuItem?
        let target: AnyObject?
        let action: Selector
    }
    private var copyImageOriginal: CopyImageOriginal?

    @objc private func copyPictureOnly(_ sender: NSMenuItem) {
        guard let original = copyImageOriginal, original.item === sender else { return }
        let pasteboard = NSPasteboard.general
        let before = pasteboard.changeCount
        NSApp.sendAction(original.action, to: original.target, from: sender)
        Self.keepOnlyPicture(on: pasteboard, after: before, triesLeft: 60)
    }

    /// The web process writes the pasteboard over IPC, so wait for its copy to
    /// land (a new change count with image data), let the rest of that write
    /// finish, then replace it with the picture alone — unless something else
    /// has been copied meanwhile.
    private static func keepOnlyPicture(on pasteboard: NSPasteboard, after count: Int, triesLeft: Int) {
        let landed = pasteboard.changeCount != count
            && (pasteboard.data(forType: .png) != nil || pasteboard.data(forType: .tiff) != nil)
        guard landed else {
            if triesLeft > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                    keepOnlyPicture(on: pasteboard, after: count, triesLeft: triesLeft - 1)
                }
            }
            return
        }
        let copied = pasteboard.changeCount
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            guard pasteboard.changeCount == copied else { return }
            let tiff = pasteboard.data(forType: .tiff)
            let png = pasteboard.data(forType: .png)
                ?? tiff.flatMap { NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:]) }
            guard let png else { return }
            pasteboard.clearContents()
            pasteboard.setData(png, forType: .png)
            if let tiff { pasteboard.setData(tiff, forType: .tiff) }
        }
    }
}

/// One window as it was when the app quit (see AppDelegate's restore).
struct SavedWindow: Codable {
    let path: String
    let storage: [String: String]
}
