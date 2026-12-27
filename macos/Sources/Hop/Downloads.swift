import AppKit
import WebKit

// Downloads, to ~/Downloads and never over an existing file. A browser shows
// its own list of them; here a small card in the window's corner says one has
// begun, how far it is, and how it ended: saved (Show in Finder, Open), or not
// and why. Every download is kept here, not by its window, so closing the
// window does not end it.

final class Downloads: NSObject, WKDownloadDelegate {
    static let shared = Downloads()
    /// Where files go (a test puts them elsewhere).
    var folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first!
    private(set) var cards: [ObjectIdentifier: DownloadCard] = [:]
    private var running: [ObjectIdentifier: WKDownload] = [:]

    func begin(_ download: WKDownload, in webView: WKWebView, name: String? = nil) {
        let id = ObjectIdentifier(download)
        running[id] = download
        let card = DownloadCard(name: name ?? Self.name(from: download.originalRequest?.url) ?? "Download", progress: download.progress)
        card.onCancel = { [weak self, weak download] in
            download?.cancel { _ in }
            self?.end(id, .cancelled)
        }
        cards[id] = card
        DownloadStack.of(webView).add(card)
        download.delegate = self
    }

    /// What to call it until the server says: a view's address is …/<file>/download.
    static func name(from url: URL?) -> String? {
        let parts = (url?.pathComponents ?? []).filter { $0 != "/" && $0 != "download" }
        return parts.last
    }

    /// A free name in the folder: "plot.pdf", "plot 2.pdf", …
    static func destination(in dir: URL, for name: String) -> URL {
        let ns = name as NSString, base = ns.deletingPathExtension, ext = ns.pathExtension
        var dest = dir.appendingPathComponent(name), n = 1
        while FileManager.default.fileExists(atPath: dest.path) {
            n += 1
            dest = dir.appendingPathComponent(ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)")
        }
        return dest
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let id = ObjectIdentifier(download)
        // hop's sign-in or error page in place of the file is not the file.
        if let http = response as? HTTPURLResponse, http.statusCode >= 400 {
            completionHandler(nil)
            end(id, .failed("hop answered with an error (\(http.statusCode))"))
            return
        }
        let dest = Self.destination(in: folder, for: suggestedFilename)
        cards[id]?.saving(to: dest)
        completionHandler(dest)
    }

    func downloadDidFinish(_ download: WKDownload) {
        let id = ObjectIdentifier(download)
        if let file = cards[id]?.file {
            // The Dock's Downloads stack bounces, as for a browser's download.
            DistributedNotificationCenter.default().post(name: .init("com.apple.DownloadFileFinished"), object: file.path)
        }
        NSSound(named: "Glass")?.play()
        end(id, .saved)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        Log.note("download failed: \(error.localizedDescription)")
        end(ObjectIdentifier(download), .failed(error.localizedDescription))
    }

    private func end(_ id: ObjectIdentifier, _ how: DownloadCard.Phase) {
        running[id] = nil
        // (The first ending stands: a cancel also reports a failure.)
        cards.removeValue(forKey: id)?.finish(how)
    }
}

/// The cards of one window, newest at the bottom, over the page.
final class DownloadStack: NSStackView {
    static func of(_ webView: WKWebView) -> DownloadStack {
        if let there = webView.subviews.compactMap({ $0 as? DownloadStack }).first { return there }
        let stack = DownloadStack()
        stack.orientation = .vertical
        stack.alignment = .trailing
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        webView.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.trailingAnchor.constraint(equalTo: webView.trailingAnchor, constant: -16),
            stack.bottomAnchor.constraint(equalTo: webView.bottomAnchor, constant: -16)
        ])
        return stack
    }
    func add(_ card: DownloadCard) {
        // Room for the last few; an older one that has ended goes first.
        let ended = arrangedSubviews.compactMap { $0 as? DownloadCard }.filter { $0.phase != .running }
        if arrangedSubviews.count >= 4, let old = ended.first { old.removeFromSuperview() }
        addArrangedSubview(card)
    }
}

final class DownloadCard: NSVisualEffectView {
    enum Phase: Equatable { case running, saved, cancelled, failed(String) }
    private(set) var phase = Phase.running
    private(set) var file: URL?
    var onCancel: (() -> Void)?

    private let progress: Progress
    private let icon = NSImageView()
    private let title = NSTextField(labelWithString: "")
    private let detail = NSTextField(labelWithString: "Starting download…")
    private let bar = NSProgressIndicator()
    private let buttons = NSStackView()
    private var tick: Timer?
    var detailText: String { detail.stringValue }
    var titleText: String { title.stringValue }
    var buttonTitles: [String] { buttons.arrangedSubviews.compactMap { ($0 as? NSButton)?.title } }

    init(name: String, progress: Progress) {
        self.progress = progress
        super.init(frame: .zero)
        material = .popover
        blendingMode = .withinWindow
        state = .active
        wantsLayer = true
        layer?.cornerRadius = 12
        layer?.borderWidth = 1
        layer?.borderColor = NSColor.separatorColor.cgColor
        translatesAutoresizingMaskIntoConstraints = false
        setAccessibilityElement(true)
        setAccessibilityRole(.group)

        title.stringValue = name
        title.font = .systemFont(ofSize: 13, weight: .semibold)
        title.lineBreakMode = .byTruncatingMiddle
        detail.font = .systemFont(ofSize: 12)
        detail.textColor = .secondaryLabelColor
        detail.lineBreakMode = .byTruncatingTail
        for l in [title, detail] { l.setContentCompressionResistancePriority(.defaultLow, for: .horizontal) }
        bar.style = .bar
        bar.controlSize = .small
        bar.isIndeterminate = true
        bar.startAnimation(nil)
        icon.symbolConfiguration = .init(pointSize: 20, weight: .medium)
        show(symbol: "arrow.down.circle", .controlAccentColor)
        buttons.spacing = 8
        setButtons([("Cancel", #selector(cancel))])

        let words = NSStackView(views: [title, detail, bar, buttons])
        words.orientation = .vertical
        words.alignment = .leading
        words.spacing = 4
        words.setCustomSpacing(8, after: detail)
        let row = NSStackView(views: [icon, words])
        row.alignment = .top
        row.spacing = 10
        row.edgeInsets = NSEdgeInsets(top: 12, left: 12, bottom: 12, right: 14)
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        NSLayoutConstraint.activate([
            widthAnchor.constraint(equalToConstant: 320),
            row.leadingAnchor.constraint(equalTo: leadingAnchor), row.trailingAnchor.constraint(equalTo: trailingAnchor),
            row.topAnchor.constraint(equalTo: topAnchor), row.bottomAnchor.constraint(equalTo: bottomAnchor),
            icon.widthAnchor.constraint(equalToConstant: 24), words.widthAnchor.constraint(equalToConstant: 260),
            words.bottomAnchor.constraint(equalTo: row.bottomAnchor, constant: -12), bar.widthAnchor.constraint(equalTo: words.widthAnchor)
        ])
        let t = Timer(timeInterval: 0.2, repeats: true) { [weak self] _ in self?.measure() }
        RunLoop.main.add(t, forMode: .common)
        tick = t
    }
    required init?(coder: NSCoder) { fatalError("not used") }
    deinit { tick?.invalidate() }

    func saving(to url: URL) {
        file = url
        title.stringValue = url.lastPathComponent
        detail.stringValue = "Downloading…"
        say("Downloading \(url.lastPathComponent)")
    }

    private func measure() {
        guard phase == .running, file != nil else { return }
        let done = progress.completedUnitCount, all = progress.totalUnitCount
        let size = { (n: Int64) in ByteCountFormatter.string(fromByteCount: n, countStyle: .file) }
        if all > 0 {
            bar.stopAnimation(nil)
            bar.isIndeterminate = false
            bar.doubleValue = 100 * Double(done) / Double(all)
            detail.stringValue = "\(size(done)) of \(size(all))"
        } else if done > 0 { detail.stringValue = "\(size(done)) so far" }
    }

    func finish(_ how: Phase) {
        guard phase == .running else { return }
        phase = how
        tick?.invalidate()
        bar.isHidden = true
        switch how {
        case .running: return
        case .saved:
            show(symbol: "checkmark.circle.fill", .systemGreen)
            detail.stringValue = "Saved to \(file?.deletingLastPathComponent().lastPathComponent ?? "Downloads")"
            setButtons([("Show in Finder", #selector(reveal)), ("Open", #selector(open))])
            leave(after: 8)
        case .cancelled:
            show(symbol: "xmark.circle", .secondaryLabelColor)
            detail.stringValue = "Download cancelled"
            setButtons([])
            leave(after: 3)
        case .failed(let why):
            // Stays until it is read.
            show(symbol: "exclamationmark.triangle.fill", .systemOrange)
            detail.stringValue = "Not downloaded: \(why)"
            detail.toolTip = why
            detail.lineBreakMode = .byWordWrapping
            detail.maximumNumberOfLines = 3
            detail.preferredMaxLayoutWidth = 258
            setButtons([("Dismiss", #selector(dismiss))])
        }
        say("\(title.stringValue): \(detail.stringValue)")
    }

    private func leave(after seconds: TimeInterval) {
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            guard let self, self.superview != nil else { return }
            // Not from under the pointer.
            if let w = self.window, self.bounds.contains(self.convert(w.mouseLocationOutsideOfEventStream, from: nil)) { self.leave(after: 2); return }
            NSAnimationContext.runAnimationGroup({ $0.duration = 0.25; self.animator().alphaValue = 0 }, completionHandler: { self.removeFromSuperview() })
        }
    }
    private func show(symbol: String, _ color: NSColor) {
        icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
        icon.contentTintColor = color
    }
    private func setButtons(_ list: [(String, Selector)]) {
        buttons.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for (name, action) in list {
            let b = NSButton(title: name, target: self, action: action)
            b.bezelStyle = .rounded
            b.controlSize = .small
            buttons.addArrangedSubview(b)
        }
        buttons.isHidden = list.isEmpty
    }
    /// For VoiceOver, which would not know the card appeared.
    private func say(_ text: String) {
        setAccessibilityLabel(text)
        NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                             userInfo: [.announcement: text, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
    }

    @objc private func cancel() { onCancel?() }
    @objc private func dismiss() { removeFromSuperview() }
    @objc private func reveal() { if let file { NSWorkspace.shared.activateFileViewerSelecting([file]) } }
    @objc private func open() { if let file { NSWorkspace.shared.open(file) } }
}
