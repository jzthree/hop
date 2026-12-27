import AppKit
import WebKit

// Real downloads through a hop window that is never shown: what the card says
// from the click to the end, and where the file goes.
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let origin = URL(string: "http://127.0.0.1:\(CommandLine.arguments[1])/")!
let folder = URL(fileURLWithPath: CommandLine.arguments[2])
let pictures = CommandLine.arguments.count > 3 ? URL(fileURLWithPath: CommandLine.arguments[3]) : nil
Downloads.shared.folder = folder

let w = WebWindowController(url: origin, origin: origin, frameName: "HarnessDownloads") { _ in }
func cards() -> [DownloadCard] { DownloadStack.of(w.webView).arrangedSubviews.compactMap { $0 as? DownloadCard } }
func click(_ path: String) {
    w.webView.evaluateJavaScript("var a=document.createElement('a');a.href='\(path)';a.download='lab film.mp4';document.body.appendChild(a);a.click();1") { _, e in if let e { print("FAIL: click \(e)"); exit(1) } }
}
func picture(_ name: String) {
    guard let pictures, let c = cards().last else { return }
    w.webView.layoutSubtreeIfNeeded()
    c.wantsLayer = true
    guard let rep = c.bitmapImageRepForCachingDisplay(in: c.bounds) else { return }
    c.cacheDisplay(in: c.bounds, to: rep)
    try? rep.representation(using: .png, properties: [:])?.write(to: pictures.appendingPathComponent("\(name).png"))
}
func wait(_ label: String, tries: Int = 160, _ ok: @escaping () -> Bool, then: @escaping () -> Void) {
    if ok() { print("ok: \(label)"); then(); return }
    if tries == 0 { print("FAIL: \(label) — \(cards().map { "\($0.titleText) | \($0.detailText) | \($0.buttonTitles)" })"); exit(1) }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { wait(label, tries: tries - 1, ok, then: then) }
}
let exists = { (n: String) in FileManager.default.fileExists(atPath: folder.appendingPathComponent(n).path) }

wait("the page loads", { !w.webView.isLoading }) {
    click("/file")
    wait("a card appears at the click, with Cancel", tries: 20, { cards().first?.buttonTitles == ["Cancel"] }) {
        wait("it says how far it is", { cards()[0].detailText.contains(" of 3.9 MB") }) {
            picture("running")
            wait("it says when it is saved", { cards()[0].phase == .saved && cards()[0].titleText == "lab film.mp4" && cards()[0].buttonTitles == ["Show in Finder", "Open"] && exists("lab film.mp4") }) {
                picture("saved")
                click("/file")
                wait("a second one of that name is not written over the first", { cards().count == 2 && cards()[1].titleText == "lab film 2.mp4" }) {
                    cards()[1].onCancel?()
                    wait("cancelled, and says so", { cards()[1].phase == .cancelled && cards()[1].detailText == "Download cancelled" }) {
                        click("/refused/plot.pdf/download")
                        wait("refused by the server: said, and nothing saved", { cards().last!.titleText == "plot.pdf" && cards().last!.detailText.contains("error (404)") && cards().last!.buttonTitles == ["Dismiss"] }) {
                            picture("failed")
                            click("/cut")
                            wait("cut off half way: said", { cards().count >= 2 && cards().last!.detailText.hasPrefix("Not downloaded:") && !cards().last!.detailText.contains("404") }) {
                                wait("the saved one leaves by itself", tries: 260, { !cards().contains { $0.phase == .saved } }) { exit(0) }
                            }
                        }
                    }
                }
            }
        }
    }
}
app.run()
