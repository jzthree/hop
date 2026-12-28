import AppKit

func check(_ ok: Bool, _ what: String) { if !ok { FileHandle.standardError.write(Data("FAIL: \(what)\n".utf8)); exit(1) } }
func a(_ id: String, _ s: String) -> AnswerNote { AnswerNote(id: id, session: s, title: s, question: "q", answer: "a") }

let t0 = Date(timeIntervalSince1970: 1_000_000)
var news = AnswerNews(start: t0)
check(news.since(t0.addingTimeInterval(5)) == 1_000_000_000, "nothing from before it began")
check(news.since(t0.addingTimeInterval(3600)) == 1_003_000_000, "then a while back, for one filed late")
check(news.take([a("1", "x"), a("2", "y")]).map(\.id) == ["1", "2"], "each answer")
check(news.take([a("1", "x"), a("2", "y"), a("3", "x")]).map(\.id) == ["3"], "once")
check(news.take([a("4", "x"), a("5", "y"), a("6", "x")]).map(\.id) == ["5", "6"], "a session's last only")
check(news.take([a("4", "x")]).isEmpty, "the one passed over stays passed over")

let json = #"{"answers":[{"id":"a_1","session":"s_1","sessionName":"plots","question":"q","answer":"done","answeredAt":5},{"id":7}]}"#
check(AnswerNote.list(Data(json.utf8)) == [AnswerNote(id: "a_1", session: "s_1", title: "plots", question: "q", answer: "done")], "reads hop's list")
check(AnswerNote.list(Data("{}".utf8)) == nil, "not a list")
print("ok")
