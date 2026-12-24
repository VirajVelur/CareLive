import Foundation
import Security

private struct ServerError: Decodable { let error: String?; let message: String? }

struct APIError: LocalizedError { let message: String; let code: String?; var errorDescription: String? { message } }

/// Talks to the CareLive web server. The sign-in token lives in the Keychain.
@MainActor
@Observable
final class CareAPI {
    var serverURL: String { didSet { UserDefaults.standard.set(serverURL, forKey: "serverURL") } }
    private(set) var token: String? { didSet { Keychain.set(token, for: "carelive.token") } }
    var me: Me?
    var isSignedIn: Bool { token != nil }

    init() {
        serverURL = UserDefaults.standard.string(forKey: "serverURL") ?? "http://localhost:4100"
        token = Keychain.get("carelive.token")
    }

    private let decoder: JSONDecoder = { let d = JSONDecoder(); d.keyDecodingStrategy = .convertFromSnakeCase; return d }()
    private let encoder: JSONEncoder = { let e = JSONEncoder(); e.keyEncodingStrategy = .convertToSnakeCase; return e }()

    func request<T: Decodable>(_ method: String, _ path: String, body: (any Encodable)? = nil, as: T.Type = T.self) async throws -> T {
        guard let url = URL(string: serverURL.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "/")) + path) else {
            throw APIError(message: "The server address isn't valid.", code: nil)
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 15
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body { req.httpBody = try encoder.encode(body) }
        let data: Data, resp: URLResponse
        do { (data, resp) = try await URLSession.shared.data(for: req) }
        catch { throw APIError(message: "Can't reach CareLive at \(serverURL). Is the server running?", code: "OFFLINE") }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401, token != nil, !path.hasPrefix("/api/login") { signOutLocally() }
        guard (200..<300).contains(status) else {
            let e = try? decoder.decode(ServerError.self, from: data)
            throw APIError(message: e?.message ?? "Something went wrong (\(status)).", code: e?.error)
        }
        return try decoder.decode(T.self, from: data)
    }

    // MARK: Account
    func login(email: String, password: String) async throws {
        struct B: Encodable { let email: String; let password: String; let client = "iOS app" }
        let r: AuthResponse = try await request("POST", "/api/login", body: B(email: email, password: password))
        token = r.token
        try await refreshMe()
    }
    func signup(name: String, email: String, password: String) async throws {
        struct B: Encodable { let name: String; let email: String; let password: String; let client = "iOS app" }
        let r: AuthResponse = try await request("POST", "/api/signup", body: B(name: name, email: email, password: password))
        token = r.token
        try await refreshMe()
    }
    func refreshMe() async throws { me = try await request("GET", "/api/me") }
    func signOut() async {
        _ = try? await request("POST", "/api/logout", as: OK.self)
        signOutLocally()
    }
    private func signOutLocally() { token = nil; me = nil }

    // MARK: Care
    func patient(_ id: Int) async throws -> PatientDetail { try await request("GET", "/api/patients/\(id)") }
    func createPatient(name: String, notes: String) async throws -> PatientDetail {
        struct B: Encodable { let name: String; let notes: String }
        return try await request("POST", "/api/patients", body: B(name: name, notes: notes))
    }
    func schedule(_ id: Int, day: Date, days: Int = 1) async throws -> Schedule { try await request("GET", "/api/patients/\(id)/schedule?from=\(When.day(day))&days=\(days)") }
    func give(_ id: Int, dose: Dose, at: Date, notes: String) async throws -> RecordResult {
        struct B: Encodable { let medicationId: Int; let scheduledFor: String; let givenAt: String; let notes: String }
        return try await request("POST", "/api/patients/\(id)/doses", body: B(medicationId: dose.medicationId, scheduledFor: dose.scheduledFor, givenAt: When.isoString(at), notes: notes))
    }
    func undo(administrationId: Int) async throws { let _: OK = try await request("DELETE", "/api/doses/\(administrationId)") }
    func saveMedication(_ id: Int, _ m: MedicationInput, editing: Int?) async throws {
        if let editing { let _: Medication = try await request("PUT", "/api/patients/\(id)/medications/\(editing)", body: m) }
        else { let _: Medication = try await request("POST", "/api/patients/\(id)/medications", body: m) }
    }
    func stopMedication(_ id: Int, _ mid: Int) async throws { let _: OK = try await request("DELETE", "/api/patients/\(id)/medications/\(mid)") }
    func startShift(_ id: Int, hours: Double) async throws { struct B: Encodable { let hours: Double }; struct R: Decodable {}; let _: R = try await request("POST", "/api/patients/\(id)/duty", body: B(hours: hours)) }
    func endShift(_ id: Int) async throws { struct R: Decodable {}; let _: R = try await request("DELETE", "/api/patients/\(id)/duty") }
    func invite(_ id: Int, email: String) async throws { struct B: Encodable { let email: String }; struct R: Decodable {}; let _: R = try await request("POST", "/api/patients/\(id)/team", body: B(email: email)) }
    func symptoms(_ id: Int, days: Int = 14) async throws -> [Symptom] { (try await request("GET", "/api/patients/\(id)/symptoms?days=\(days)") as SymptomList).symptoms }
    func logSymptom(_ id: Int, symptom: String, severity: String, notes: String) async throws -> Escalation {
        struct B: Encodable { let symptom: String; let severity: String; let notes: String }
        return try await request("POST", "/api/patients/\(id)/symptoms", body: B(symptom: symptom, severity: severity, notes: notes))
    }
    func appointments(_ id: Int) async throws -> [Appointment] { (try await request("GET", "/api/patients/\(id)/appointments?days=90") as AppointmentList).appointments }
    func saveAppointment(_ id: Int, editing: Int?, title: String, start: Date, minutes: Int, location: String, notes: String, escortId: Int?) async throws {
        struct B: Encodable {
            let title: String; let startsAt: String; let durationMin: Int; let location: String; let notes: String; let escortId: Int?
            func encode(to e: Encoder) throws {
                var c = e.container(keyedBy: K.self)
                try c.encode(title, forKey: .title); try c.encode(startsAt, forKey: .startsAt); try c.encode(durationMin, forKey: .durationMin)
                try c.encode(location, forKey: .location); try c.encode(notes, forKey: .notes)
                if let escortId { try c.encode(escortId, forKey: .escortId) } else { try c.encodeNil(forKey: .escortId) }
            }
            enum K: String, CodingKey { case title, startsAt, durationMin, location, notes, escortId }
        }
        let body = B(title: title, startsAt: When.isoString(start), durationMin: minutes, location: location, notes: notes, escortId: escortId)
        if let editing { let _: Appointment = try await request("PUT", "/api/patients/\(id)/appointments/\(editing)", body: body) }
        else { let _: Appointment = try await request("POST", "/api/patients/\(id)/appointments", body: body) }
    }
    func deleteAppointment(_ id: Int, _ aid: Int) async throws { let _: OK = try await request("DELETE", "/api/patients/\(id)/appointments/\(aid)") }
    func refill(_ id: Int, medication: Int, count: Int) async throws -> Medication {
        struct B: Encodable { let count: Int }
        return try await request("POST", "/api/patients/\(id)/medications/\(medication)/refill", body: B(count: count))
    }
    func updateCare(_ id: Int, doctorName: String, doctorPhone: String, careNotes: String) async throws {
        struct B: Encodable { let doctorName: String; let doctorPhone: String; let careNotes: String }
        let _: PatientDetail = try await request("PUT", "/api/patients/\(id)", body: B(doctorName: doctorName, doctorPhone: doctorPhone, careNotes: careNotes))
    }
    func activity(_ id: Int) async throws -> [Activity] { (try await request("GET", "/api/patients/\(id)/activity?limit=40") as ActivityList).activity }
    func approveAgent(code: String, readOnly: Bool) async throws -> String {
        struct B: Encodable { let approve = true; let scopes: String }
        struct R: Decodable { let clientName: String }
        let r: R = try await request("POST", "/api/device/\(code.uppercased().trimmingCharacters(in: .whitespaces))", body: B(scopes: readOnly ? "read" : "read write"))
        return r.clientName
    }
    func disconnectAgent(_ agentId: String) async throws { let _: OK = try await request("DELETE", "/api/agents/\(agentId)"); try await refreshMe() }

    /// Live updates: the server streams an event whenever anyone on the team does something.
    func liveUpdates() -> AsyncStream<Void> {
        AsyncStream { cont in
            let task = Task {
                while !Task.isCancelled {
                    guard let token, let url = URL(string: serverURL + "/api/stream?token=" + (token.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")) else { break }
                    do {
                        let (bytes, _) = try await URLSession.shared.bytes(from: url)
                        for try await line in bytes.lines where line.hasPrefix("event: activity") { cont.yield() }
                    } catch {}
                    try? await Task.sleep(for: .seconds(3))   // reconnect
                }
                cont.finish()
            }
            cont.onTermination = { _ in task.cancel() }
        }
    }
}

enum Keychain {
    static func set(_ value: String?, for key: String) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: key]
        SecItemDelete(q as CFDictionary)
        guard let value else { return }
        var add = q; add[kSecValueData as String] = Data(value.utf8); add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }
    static func get(_ key: String) -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: key, kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
}
