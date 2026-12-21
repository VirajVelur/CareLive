import Foundation
import UserNotifications

/// Dose and appointment reminders scheduled on this phone. They are rebuilt from the shared record
/// every time it loads, so a dose someone else gives stops reminding you.
enum Reminders {
    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: "remindersOn") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "remindersOn") }
    }

    static func requestPermission() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }

    /// Replace all CareLive reminders with ones for the doses and appointments still ahead.
    /// Only doses on this person's shifts, or with nobody on duty, remind them: the rest belong to whoever is on shift.
    static func sync(patientName: String, doses: [Dose], appointments: [Appointment], meId: Int? = nil) async {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix("carelive-") }
        center.removePendingNotificationRequests(withIdentifiers: pending)
        guard enabled else { return }
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }

        let now = Date()
        var count = 0
        for d in doses where d.status != "given" && d.projected != true && (meId == nil || d.onDuty == nil || d.onDuty!.isEmpty || d.onDuty!.contains { $0.id == meId }) {
            guard let at = When.date(d.scheduledFor), at > now, count < 50 else { continue }
            let c = UNMutableNotificationContent()
            c.title = "\(d.medication) \(d.dose) for \(patientName)"
            c.body = d.note ?? (d.instructions.isEmpty ? "Due now. Check CareLive before giving it." : "\(d.instructions) Check CareLive before giving it.")
            c.sound = .default
            c.interruptionLevel = .timeSensitive
            await add(center, id: "carelive-dose-\(d.id)", content: c, at: at)
            count += 1
        }
        for a in appointments {
            guard let at = When.date(a.startsAt)?.addingTimeInterval(-3600), at > now else { continue }
            let c = UNMutableNotificationContent()
            c.title = "In 1 hour: \(a.title)"
            c.body = [a.location, a.escort.map { "\($0.name) is taking \(patientName)." } ?? "Nobody has said they're taking \(patientName)."].filter { !$0.isEmpty }.joined(separator: " · ")
            c.sound = .default
            await add(center, id: "carelive-appt-\(a.id)", content: c, at: at)
        }
    }

    private static func add(_ center: UNUserNotificationCenter, id: String, content: UNMutableNotificationContent, at: Date) async {
        let parts = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: at)
        let req = UNNotificationRequest(identifier: id, content: content, trigger: UNCalendarNotificationTrigger(dateMatching: parts, repeats: false))
        try? await center.add(req)
    }
}

/// Shows reminders as banners even while CareLive is open.
final class NotificationDelegate: NSObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationDelegate()
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .list]
    }
}
