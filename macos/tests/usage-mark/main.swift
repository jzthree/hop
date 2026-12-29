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

// A login once: the folders signed in to it are one pie, with the latest of their readings.
func week(_ percent: Double) -> [String: Any] { ["meters": [["id": "w", "label": "Week", "percent": percent, "resetsAt": ms + 40 * H]]] }
let rotation: [String: Any] = ["agents": ["codex": [
    ["label": "excluded", "pooled": false, "usage": week(0)],
    ["label": "alias", "pooled": false, "login": ["email": "shared@example.test"], "usageAt": ms, "usage": week(0)],
    ["label": "work", "pooled": true, "login": ["email": "shared@example.test"], "usageAt": fresh, "usage": week(100)],
    ["label": "held", "pooled": false, "held": ["until": ms + H], "usage": week(100)],
    ["label": "legacy", "pooled": NSNull(), "usage": week(45)]
]]]
let visible = UsageMark.from(overview: rotation, now: now)
check(visible.map(\.name) == ["work", "legacy"], "only accounts in rotation, including exhausted ones")
check(visible[0].pies[0].percent == 100 && !visible[0].line.contains("alias"), "excluded aliases cannot change a pie or its tooltip")
let shared: [String: Any] = ["agents": [
    "codex": [
        ["isDefault": true, "label": "default", "plan": "pro", "login": ["loggedIn": true, "email": "me@x.org"], "usageAt": ms - 9 * 60_000, "usage": week(20)],
        ["isDefault": false, "label": "b", "plan": "pro", "login": ["loggedIn": true, "email": "other@x.org"], "usageAt": fresh, "usage": week(100)],
        ["isDefault": false, "label": "me", "plan": "pro", "login": ["loggedIn": true, "email": "Me@X.org"], "usageAt": fresh, "usage": week(26)],
        // Not known to be the same: no login read, signed out, the login on another plan.
        ["isDefault": false, "label": "unread", "login": NSNull(), "usageAt": fresh, "usage": week(1)],
        ["isDefault": false, "label": "out", "login": ["loggedIn": false, "email": "me@x.org"], "usageAt": NSNull(), "usage": NSNull()],
        ["isDefault": false, "label": "team", "plan": "team", "login": ["loggedIn": true, "email": "me@x.org"], "usageAt": fresh, "usage": week(3)]
    ],
    // The same login under another agent is that agent's own account.
    "claude": [["isDefault": true, "label": "default", "login": ["loggedIn": true, "email": "me@x.org"], "usageAt": fresh, "usage": week(50)]]
]]
let once = UsageMark.from(overview: shared, now: now)
check(once.map(\.name) == ["default · me", "b", "unread", "out", "team", "default"], "a login once, named by its folders: \(once.map(\.name))")
check(once[0].pies[0].percent == 26 && once[0].state == .ok, "the latest of its folders' readings")
check(once[4].pies[0].percent == 3 && once[5].agent == "claude", "another plan, and another agent, are their own")
check(once[0].line == "Codex default · me: Week 74% left", "the hover line names its folders: \(once[0].line)")

// A folder out on a quota of its own stands apart from its login's others, drawn empty.
let heldOverview: [String: Any] = ["agents": ["antigravity": [
    ["isDefault": true, "label": "default", "login": ["loggedIn": true, "email": "me@x.org"], "usageAt": fresh, "usage": week(11)],
    ["isDefault": false, "label": "gpta", "login": ["loggedIn": true, "email": "me@x.org"], "usageAt": fresh, "held": ["until": ms + 3600_000],
     "usage": ["meters": [["id": "week", "label": "Week", "percent": 11.0, "resetsAt": ms + 86400_000], ["id": "notice", "label": "Quota (from its own notice)", "percent": 100.0, "resetsAt": ms + 3600_000]]]]
]]]
let heldMarks = UsageMark.from(overview: heldOverview, now: now)
check(heldMarks.map(\.name) == ["default", "gpta"], "a held folder has its own circle: \(heldMarks.map(\.name))")
check(heldMarks[1].pies[0].percent == 100, "drawn empty while held")

let marks = UsageMark.from(overview: overview, now: now)
check(marks.map(\.agent) == ["codex", "codex", "claude", "claude", "claude", "antigravity"], "provider order")
check(marks[0].pies.count == 1 && marks[0].pies[0].percent == 92, "codex: its fullest window")
check(marks[1].pies[0].percent == 0, "a window that has reset is empty")
check(marks[2].pies.count == 2 && marks[2].pies[0] == (false, 27) && marks[2].pies[1] == (true, 100), "claude: account-wide and Fable apart")
check(marks[3].state == .stale, "an old reading is the last reading")
check(marks[4].state == .out, "signed out")
check(marks[5].pies[0].percent == 66.6, "antigravity: the fullest model group")
check(marks[2].line == "Claude team: 5-hour 73% left · Week 75% left · Fable week 0% left", "the hover line: \(marks[2].line)")

check(abs(UsageMark.waterHeight(0.5) - 0.5) < 1e-9 && UsageMark.waterHeight(0.1) > 0.15 && UsageMark.waterHeight(1) == 1, "water height by area")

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
