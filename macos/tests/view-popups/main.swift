import AppKit

func check(_ ok: Bool, _ what: String) { if !ok { FileHandle.standardError.write(Data("FAIL: \(what)\n".utf8)); exit(1) } }
func view(_ s: String, _ n: String, _ m: Int) -> ViewItem { ViewItem(session: s, name: n, title: n, path: "/view/\(s)/\(n)/inline", mtime: m) }

let now = Int(Date().timeIntervalSince1970)
var news = ViewNews()
let old = view("a", "old.html", now - 9000)
check(news.take([old]).isEmpty, "what was there when watching began is not new")
check(news.take([view("a", "2.html", now + 2), view("b", "1.html", now + 1), old]).map(\.name) == ["1.html", "2.html"], "new ones, oldest first")
check(news.take([view("a", "2.html", now + 2), old]).isEmpty, "each once; one removed is not news")
check(news.take([view("a", "old.html", now + 5)]).map(\.name) == ["old.html"], "published again is new")
check(news.take([view("a", "old.html", now + 5), view("c", "found.html", now - 9000)]).isEmpty, "an old file that turns up is not")

var q = ViewQueue()
q.add([view("a", "1", 1), view("a", "2", 2)], reading: false)
check(q.current?.name == "2" && q.items.count == 2, "the newest shows")
q.step(-1); q.step(-1)
check(q.current?.name == "1", "back stops at the first")
q.add([view("b", "3", 3)], reading: true)
check(q.current?.name == "1" && q.items.count == 3, "the one being read stays")
q.add([view("a", "1", 4)], reading: true)
check(q.current?.mtime == 4 && q.items.count == 3 && q.index == 0, "published again while read: the new copy, same place")
q.add([view("b", "5", 5)], reading: false)
check(q.current?.name == "5", "not being read: the newest shows")
q.step(-9)
q.add((10..<90).map { view("z", "\($0)", $0) }, reading: true)
check(q.items.count == ViewQueue.most && q.current?.name == "1", "a bounded list, never dropping the one being read")

// Closed and asked for again.
var again = ViewQueue()
let list = (1...80).map { view("a", "\($0)", $0) }
again.fill(list.reversed())
check(again.items.count == ViewQueue.most && again.current?.name == "80", "asked for the first time: the latest, on the newest")
again.step(-3)
again.fill(list + [view("b", "81", 81)])
check(again.current?.name == "77" && again.items.last?.name == "81", "where it was left, the newer ones after it")
again.fill(list.filter { $0.name != "77" })
check(again.current?.name == "80", "gone since: the newest")
again.add([view("b", "90", 90)], reading: false)
check(again.current?.name == "90" && again.items.count == ViewQueue.most, "a new one still comes to the front")

let json = #"{"items":[{"session":"s","name":"f.html","title":"","path":"/view/s/f.html/inline","mtime":5},{"session":"s","name":"x","path":"https://elsewhere","mtime":6}]}"#
check(ViewItem.list(Data(json.utf8))?.map(\.title) == ["f.html"], "a view's own path only; its file name when untitled")
check(ViewItem.list(Data(json.dropLast(9).utf8)) == nil, "half written is not an empty list")
// Kept windows side by side: inside the screen, none over another.
let area = NSRect(x: 10, y: 20, width: 1600, height: 1000)
for n in 1...9 {
    let t = viewTiles(n, in: area)
    check(t.count == n && t.allSatisfy { area.contains($0) }, "\(n) tiles inside the screen")
    for i in 0..<n { for j in (i + 1)..<max(n, i + 1) { check(!t[i].intersects(t[j]), "\(n) tiles apart") } }
}
check(viewTiles(2, in: area)[0].width == 800 && viewTiles(0, in: area).isEmpty, "two share the width")
let rows = #"{"sessions":[{"name":"n","internalName":"s_1","displayName":"plot","agentPhase":"working"},{"name":"b","agentPhase":"done"}]}"#
let info = ViewSession.list(Data(rows.utf8))
check(info?["s_1"]?.name == "plot" && info?["s_1"]?.working == true && info?["b"]?.working == false, "names and who is at work")
print("view pop-ups: ok")
