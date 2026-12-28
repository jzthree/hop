import AppKit
import UserNotifications

// You asked a session something and went elsewhere: when it answers, a
// notification says so, and a click goes back to that session. Only your
// own questions (hop's Answers keeps them apart from what agents and
// schedules set going), and not for a session you have on screen. One per
// session: a newer answer replaces the older. Off with hop ▸ Notify When
// Answered. This Mac's hop only, as new views are.

struct AnswerNote: Equatable {
    let id: String
    let session: String
    let title: String
    let question: String
    let answer: String

    static func list(_ data: Data) -> [AnswerNote]? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = obj["answers"] as? [[String: Any]] else { return nil }
        return rows.compactMap { r in
            guard let id = r["id"] as? String, let s = r["session"] as? String else { return nil }
            return AnswerNote(id: id, session: s, title: r["sessionName"] as? String ?? s,
                              question: r["question"] as? String ?? "", answer: r["answer"] as? String ?? "")
        }
    }
}

/// Which answers have not been told yet. Asked for a while back each time
/// (one can be filed a few seconds after it was given), so each is kept to
/// once by its id.
struct AnswerNews {
    static let overlap: TimeInterval = 600
    private let start: Date
    private var told: [String] = []
    init(start: Date = Date()) { self.start = start }

    func since(_ now: Date = Date()) -> Int { Int(max(start, now.addingTimeInterval(-Self.overlap)).timeIntervalSince1970 * 1000) }

    /// The new ones, the last of each session only.
    mutating func take(_ list: [AnswerNote]) -> [AnswerNote] {
        let new = list.filter { !told.contains($0.id) }
        told = Array((told + new.map(\.id)).suffix(500))
        return new.enumerated().filter { i, a in !new[(i + 1)...].contains { $0.session == a.session } }.map(\.element)
    }
}

final class AnswerNotes: NSObject, UNUserNotificationCenterDelegate {
    static let shared = AnswerNotes()
    static let defaultsKey = "notifyWhenAnswered"
    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: defaultsKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: defaultsKey) }
    }

    private var timer: Timer?
    private var asking = false
    private var news = AnswerNews()

    /// At launch, before anything else: a click may be what opened the app.
    func start() {
        guard Bundle.main.bundleIdentifier != nil else { return }
        UNUserNotificationCenter.current().delegate = self
        timer?.invalidate(); timer = nil
        guard Self.enabled else { return }
        // macOS asks once; after that this only reads the answer.
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { ok, _ in
            Log.note("answer notifications \(ok ? "allowed" : "not allowed")")
        }
        news = AnswerNews()
        let t = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in self?.look() }
        t.tolerance = 1
        timer = t
    }

    func setEnabled(_ on: Bool) {
        Self.enabled = on
        start()
        if !on { UNUserNotificationCenter.current().removeAllDeliveredNotifications() }
    }

    private func look() {
        guard !asking, ServerChoice.current == .local, let d = LocalDaemon.read(), let token = Keychain.read(),
              let url = URL(string: "api/answers/news?since=\(news.since())", relativeTo: d.base) else { return }
        asking = true
        var req = URLRequest(url: url)
        req.timeoutInterval = 10
        req.httpShouldHandleCookies = false
        req.setValue("tunnel_session=\(token)", forHTTPHeaderField: "Cookie")
        URLSession.shared.dataTask(with: req) { [weak self] data, _, _ in
            let list = data.flatMap(AnswerNote.list)
            DispatchQueue.main.async {
                guard let self else { return }
                self.asking = false
                guard let list, Self.enabled else { return }
                let new = self.news.take(list)
                guard !new.isEmpty else { return }
                (NSApp.delegate as? AppDelegate)?.sessionsOnScreen { seen in
                    for a in new where !seen.contains(a.session) { self.tell(a) }
                }
            }
        }.resume()
    }

    private func tell(_ a: AnswerNote) {
        let c = UNMutableNotificationContent()
        c.title = "\(a.title) answered"
        c.subtitle = a.question
        c.body = a.answer.isEmpty ? "The turn is done." : a.answer
        c.sound = .default
        c.threadIdentifier = a.session
        c.userInfo = ["session": a.session, "answer": a.id]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "answer-\(a.session)", content: c, trigger: nil)) { err in
            if let err { Log.note("answer notification refused: \(err.localizedDescription)") }
        }
    }

    /// With hop in front, on another session: shown all the same.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier, let s = info["session"] as? String {
            let id = info["answer"] as? String ?? ""
            DispatchQueue.main.async { (NSApp.delegate as? AppDelegate)?.openSession(s, answer: id) }
        }
        done()
    }
}
