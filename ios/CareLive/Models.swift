import Foundation

// Shapes of the CareLive server's JSON (snake_case keys are converted automatically).

struct User: Codable, Identifiable, Hashable { let id: Int; let name: String; let email: String }

struct PatientSummary: Codable, Identifiable, Hashable { let id: Int; let name: String; let notes: String?; let role: String?; var doctorName: String? = nil; var doctorPhone: String? = nil; var careNotes: String? = nil; var diagnoses: [Diagnosis]? = nil }

struct Agent: Codable, Identifiable { let id: String; let clientName: String; let scopes: String; let createdAt: String; let lastUsedAt: String? }

struct Me: Codable { let user: User; let patients: [PatientSummary]; let agents: [Agent]; let calendarUrl: String; var teamCalendarUrl: String? = nil }

struct AuthResponse: Codable { let token: String; let user: User }

struct Shift: Codable, Identifiable { let shiftId: Int; let user: User; let startAt: String; let endAt: String; var startLocal: String? = nil; var endLocal: String? = nil; var id: Int { shiftId } }

struct TeamMember: Codable, Identifiable { let id: Int; let name: String; let email: String; let role: String; let onDuty: Bool }

struct Invite: Codable, Hashable { let email: String; let role: String }

struct Medication: Codable, Identifiable, Hashable {
    let id: Int
    let name: String
    let dose: String
    let instructions: String
    let scheduleType: String
    let times: [String]
    let intervalHours: Double?
    let anchorTime: String?
    let supply: Int?
    let daysLeft: Int?
    let scheduleText: String
}

struct PatientDetail: Codable {
    let patient: PatientSummary
    let yourRole: String
    let team: [TeamMember]
    let invites: [Invite]
    let onDuty: [Shift]
    let medications: [Medication]
    let nextAppointment: Appointment?
    var upcomingShifts: [Shift]? = nil
}

struct Appointment: Codable, Identifiable, Hashable {
    let id: Int
    let title: String
    let startsAt: String
    let durationMin: Int
    let location: String
    let notes: String
    let escort: User?
}
struct AppointmentList: Codable { let appointments: [Appointment] }

struct Symptom: Codable, Identifiable, Hashable {
    let id: Int
    let symptom: String
    let severity: String
    let notes: String
    let level: String          // watch | call_doctor | emergency
    let via: String
    let createdAt: String
    let noticedAt: String      // when it started
    let loggedBy: String
}
struct SymptomList: Codable { let symptoms: [Symptom] }
struct Escalation: Codable, Identifiable { let id: Int; let level: String; let why: String; let advice: String; let disclaimer: String }

enum Level {
    static func title(_ l: String) -> String { ["watch": "Keep watching", "call_doctor": "Call the doctor", "emergency": "Call 911"][l] ?? l }
}

struct Dose: Codable, Identifiable, Hashable {
    let medicationId: Int
    let medication: String
    let dose: String
    let instructions: String
    let scheduledFor: String
    let status: String          // given | due | overdue | upcoming
    let note: String?
    let projected: Bool?
    let administrationId: Int?
    let givenAt: String?
    let givenBy: User?
    let recordedBy: User?
    let via: String?
    let notes: String?
    var onDuty: [DutyPerson]? = nil
    var id: String { "\(medicationId)-\(scheduledFor)" }
}

struct Schedule: Codable { let from: String; let to: String; let doses: [Dose] }

struct RecordResult: Codable { let recorded: Dose?; let warnings: [String] }

struct Activity: Codable, Identifiable { let id: Int; let kind: String; let message: String; let createdAt: String }
struct ActivityList: Codable { let activity: [Activity] }

struct OK: Codable {}

struct MedicationInput: Encodable {
    var name = ""
    var dose = ""
    var instructions = ""
    var scheduleType = "fixed"
    var times: [String] = ["08:00"]
    var intervalHours: Double = 24
    var anchorTime = "08:00"
    var supply: Int? = nil
}

// MARK: - Dates

enum When {
    private static let iso: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()
    private static let isoPlain = ISO8601DateFormatter()
    static func date(_ s: String?) -> Date? { guard let s else { return nil }; return iso.date(from: s) ?? isoPlain.date(from: s) }
    static func isoString(_ d: Date) -> String { iso.string(from: d) }
    static func time(_ s: String?) -> String { date(s)?.formatted(date: .omitted, time: .shortened) ?? "" }
    static func day(_ d: Date) -> String {
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"; return f.string(from: d)
    }
    static func ago(_ s: String) -> String {
        guard let d = date(s) else { return "" }
        return d.formatted(.relative(presentation: .named))
    }
}

extension MedicationInput {
    enum CodingKeys: String, CodingKey { case name, dose, instructions, scheduleType, times, intervalHours, anchorTime, supply }
    // Send supply as an explicit null when cleared, so the server stops tracking it.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(name, forKey: .name); try c.encode(dose, forKey: .dose); try c.encode(instructions, forKey: .instructions)
        try c.encode(scheduleType, forKey: .scheduleType); try c.encode(times, forKey: .times)
        try c.encode(intervalHours, forKey: .intervalHours); try c.encode(anchorTime, forKey: .anchorTime)
        if let supply { try c.encode(supply, forKey: .supply) } else { try c.encodeNil(forKey: .supply) }
    }
}
