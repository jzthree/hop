import AppKit

// The menu bar's usage pies, off screen: worked out from a reading as the
// web panel does, and drawn. Writes the drawing (8x) to the path given.

func check(_ ok: Bool, _ what: String) { if !ok { FileHandle.standardError.write(Data("FAIL: \(what)\n".utf8)); exit(1) } }

let now = Date()
let ms = now.timeIntervalSince1970 * 1000
let H = 3_600_000.0
let fresh = ms - 60_000
let overview: [String: Any] = ["agents": [
    "codex": [
        ["isDefault": true, "label": "default", "login": ["loggedIn": true], "usageAt": fresh,
         "usage": ["meters": [["id": "w", "label": "Week", "percent": 92.0, "resetsAt": ms + 40 * H]]]],
        ["isDefault": false, "label": "spent", "login": ["loggedIn": true], "usageAt": fresh,
         "usage": ["meters": [["id": "w", "label": "Week", "percent": 100.0, "resetsAt": ms - 1000]]]]
    ],
    "claude": [
        ["isDefault": false, "label": "team", "login": ["loggedIn": true], "usageAt": fresh,
         "usage": ["meters": [["id": "session", "label": "5-hour", "percent": 27.0, "resetsAt": ms + 2 * H],
                              ["id": "week", "label": "Week", "percent": 25.0, "resetsAt": ms + 90 * H],
                              ["id": "week:Fable", "label": "Fable week", "percent": 100.0, "resetsAt": ms + 90 * H, "model": "Fable"]]]],
        ["isDefault": true, "label": "default", "login": ["loggedIn": true], "usageAt": ms - 3 * H,
         "usage": ["meters": [["id": "week", "label": "Week", "percent": 60.0, "resetsAt": ms + 9 * H]]]],
        ["isDefault": false, "label": "gone", "login": ["loggedIn": false], "usageAt": NSNull(), "usage": NSNull()]
    ],
    "antigravity": [
        ["isDefault": true, "label": "default", "login": ["loggedIn": true], "usageAt": fresh,
         "usage": ["meters": [["id": "g", "label": "Gemini week", "percent": 31.5, "resetsAt": ms + H, "models": ["Gemini"]],
                              ["id": "c", "label": "Claude and GPT week", "percent": 66.6, "resetsAt": ms + H, "models": ["Claude"]]]]]
    ]
]]

let marks = UsageMark.from(overview: overview, now: now)
check(marks.map(\.agent) == ["codex", "codex", "claude", "claude", "claude", "antigravity"], "provider order")
check(marks[0].pies.count == 1 && marks[0].pies[0].percent == 92, "codex: its fullest window")
check(marks[1].pies[0].percent == 0, "a window that has reset is empty")
check(marks[2].pies.count == 2 && marks[2].pies[0] == (false, 27) && marks[2].pies[1] == (true, 100), "claude: account-wide and Fable apart")
check(marks[3].state == .stale, "an old reading is the last reading")
check(marks[4].state == .out, "signed out")
check(marks[5].pies[0].percent == 66.6, "antigravity: the fullest model group")
check(marks[2].line == "Claude team: 5-hour 27% · Week 25% · Fable week 100%", "the hover line: \(marks[2].line)")

let img = UsageMark.image(marks)
check(img.size == NSSize(width: 28, height: 22), "menu-bar size")
if CommandLine.arguments.count > 1 {
    let scale: CGFloat = 8
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(28 * scale), pixelsHigh: Int(22 * scale), bitsPerSample: 8,
                               samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    rep.size = img.size
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSColor.windowBackgroundColor.setFill(); NSRect(origin: .zero, size: img.size).fill()
    img.draw(in: NSRect(origin: .zero, size: img.size))
    NSGraphicsContext.restoreGraphicsState()
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
}
print("usage mark: ok (\(marks.count) accounts)")
