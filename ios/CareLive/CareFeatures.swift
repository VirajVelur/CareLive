import SwiftUI

// Session 6: diagnoses, the symptom checklist, and planned shifts (whoever is on shift gets that shift's doses).

// MARK: - Models

struct Diagnosis: Codable, Hashable {
    let condition: String
    var name: String? = nil
    var summary: String? = nil
    var stage: String? = nil
    var onsetYear: Int? = nil
    var type: String? = nil
    var treatment: String? = nil
    var oxygen: String? = nil
    func value(_ key: String) -> String? {
        switch key { case "stage": stage; case "onset_year": onsetYear.map(String.init); case "type": type; case "treatment": treatment; case "oxygen": oxygen; default: nil }
    }
}
struct ConditionField: Codable, Hashable { let key: String; let label: String; let options: [String]?; let type: String?; let placeholder: String? }
struct Condition: Codable, Identifiable, Hashable { let key: String; let name: String; let details: [ConditionField]; var id: String { key } }
struct ConditionList: Codable { let conditions: [Condition] }

struct Source: Codable, Hashable { let name: String; let url: String }
struct SymptomOption: Codable, Identifiable, Hashable { let id: String; let label: String; let level: String; let severeLevel: String?; let group: String }
struct SymptomOptions: Codable { let diagnoses: [Diagnosis]; let symptoms: [SymptomOption]; let otherNotice: String }
struct EntryResult: Codable, Identifiable, Hashable { let id: Int; let symptom: String; let level: String; let advice: String }
struct ChecklistResult: Codable { let level: String; let why: String; let advice: String; let disclaimer: String; let source: Source?; let entries: [EntryResult] }
struct DutyPerson: Codable, Hashable { let id: Int; let name: String }
struct ConditionInfo: Codable { struct Item: Codable { let condition: String; let name: String?; let medlineplus: Page? }; struct Page: Codable { let title: String?; let url: String }; let conditions: [Item] }

/// Diagnoses being edited: which conditions are ticked and the answers to their sub-questions.
struct DiagnosisDraft {
    var checked = Set<String>()
    var values: [String: [String: String]] = [:]
    var other = ""
    init(_ list: [Diagnosis] = [], catalog: [Condition] = []) {
        for d in list where d.condition != "other" {
            checked.insert(d.condition)
            for f in catalog.first(where: { $0.key == d.condition })?.details ?? [] { if let v = d.value(f.key) { values[d.condition, default: [:]][f.key] = v } }
        }
        other = list.filter { $0.condition == "other" }.compactMap(\.name).joined(separator: ", ")
    }
    func payload(_ catalog: [Condition]) -> [[String: String]] {
        var out: [[String: String]] = catalog.filter { checked.contains($0.key) }.map { c in
            var d = ["condition": c.key]
            for (k, v) in values[c.key] ?? [:] where !v.trimmingCharacters(in: .whitespaces).isEmpty { d[k] = v.trimmingCharacters(in: .whitespaces) }
            return d
        }
        for n in other.split(separator: ",").map({ $0.trimmingCharacters(in: .whitespaces) }) where !n.isEmpty { out.append(["condition": "other", "name": n]) }
        return out
    }
}

// MARK: - API

extension CareAPI {
    func conditions() async throws -> [Condition] { (try await request("GET", "/api/conditions") as ConditionList).conditions }
    func conditionInfo(_ id: Int) async throws -> ConditionInfo { try await request("GET", "/api/patients/\(id)/condition-info") }
    func setDiagnoses(_ id: Int, _ list: [[String: String]]) async throws {
        struct B: Encodable { let diagnoses: [[String: String]] }
        let _: PatientDetail = try await request("PUT", "/api/patients/\(id)", body: B(diagnoses: list))
    }
    func createPatient(name: String, notes: String, diagnoses: [[String: String]]) async throws -> PatientDetail {
        struct B: Encodable { let name: String; let notes: String; let diagnoses: [[String: String]] }
        return try await request("POST", "/api/patients", body: B(name: name, notes: notes, diagnoses: diagnoses))
    }
    func symptomOptions(_ id: Int) async throws -> SymptomOptions { try await request("GET", "/api/patients/\(id)/symptom-options") }
    func logSymptoms(_ id: Int, entries: [[String: String]]) async throws -> ChecklistResult {
        struct B: Encodable { let entries: [[String: String]] }
        return try await request("POST", "/api/patients/\(id)/symptoms", body: B(entries: entries))
    }
    func planShift(_ id: Int, start: Date?, hours: Double, forUser: Int?) async throws {
        struct B: Encodable { let hours: Double; let startAt: String?; let forUserId: Int? }
        struct R: Decodable {}
        let _: R = try await request("POST", "/api/patients/\(id)/duty", body: B(hours: hours, startAt: start.map(When.isoString), forUserId: forUser))
    }
    func dropShift(_ id: Int, _ shiftId: Int) async throws { struct R: Decodable {}; let _: R = try await request("DELETE", "/api/patients/\(id)/shifts/\(shiftId)") }
}

// MARK: - Diagnosis editor

struct DiagnosisEditor: View {
    let catalog: [Condition]
    @Binding var draft: DiagnosisDraft

    var body: some View {
        ForEach(catalog) { c in
            Section {
                Toggle(c.name, isOn: Binding(get: { draft.checked.contains(c.key) }, set: { on in if on { draft.checked.insert(c.key) } else { draft.checked.remove(c.key) } }))
                if draft.checked.contains(c.key) {
                    ForEach(c.details, id: \.key) { f in
                        let b = Binding(get: { draft.values[c.key]?[f.key] ?? "" }, set: { draft.values[c.key, default: [:]][f.key] = $0 })
                        if let opts = f.options {
                            Picker(f.label, selection: b) { Text("Not sure").tag(""); ForEach(opts, id: \.self) { Text($0).tag($0) } }
                        } else {
                            TextField(f.label, text: b, prompt: Text(f.type == "year" ? "\(f.label) (e.g. 2021)" : f.placeholder ?? f.label))
                                .keyboardType(f.type == "year" ? .numberPad : .default)
                        }
                    }
                }
            }
        }
        Section { TextField("Other diagnoses (comma separated)", text: $draft.other) } footer: {
            Text("A diagnosis gives the team a symptom checklist and guidance made for it, from groups like the National Institute on Aging and the CDC.")
        }
    }
}

struct DiagnosisForm: View {
    let patientId: Int
    let current: [Diagnosis]
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @State private var catalog: [Condition] = []
    @State private var draft = DiagnosisDraft()
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                DiagnosisEditor(catalog: catalog, draft: $draft)
                if let error { Text(error).foregroundStyle(Color.warn) }
            }
            .navigationTitle("Diagnosis").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { do { try await api.setDiagnoses(patientId, draft.payload(catalog)); dismiss() } catch { self.error = error.localizedDescription } } }.bold()
                }
            }
            .task { if let c = try? await api.conditions() { catalog = c; draft = DiagnosisDraft(current, catalog: c) } }
        }
    }
}

/// Diagnoses in the Health tab, with the National Library of Medicine's current page for each.
struct DiagnosisSection: View {
    let patientId: Int
    let diagnoses: [Diagnosis]
    let onEdit: () -> Void
    @Environment(CareAPI.self) private var api
    @Environment(\.openURL) private var openURL
    @State private var info: ConditionInfo?

    var body: some View {
        Section {
            if diagnoses.isEmpty { Text("No diagnosis added").foregroundStyle(.secondary) }
            ForEach(diagnoses, id: \.self) { d in Text(d.summary ?? d.name ?? d.condition) }
            ForEach(info?.conditions.compactMap(\.medlineplus) ?? [], id: \.url) { page in
                Button { if let u = URL(string: page.url) { openURL(u) } } label: { Label("\(page.title ?? "Read more") on MedlinePlus", systemImage: "book") }
            }
            Button(diagnoses.isEmpty ? "Add a diagnosis" : "Edit diagnosis", action: onEdit)
        } header: { Text("Diagnosis") } footer: {
            if !(info?.conditions.compactMap(\.medlineplus).isEmpty ?? true) { Text("MedlinePlus is the U.S. National Library of Medicine's site, kept up to date by NIH.") }
        }
        .task(id: diagnoses) { if !diagnoses.isEmpty { info = try? await api.conditionInfo(patientId) } }
    }
}

// MARK: - Symptom logger

struct SymptomChecklistSheet: View {
    let patientId: Int
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var options: SymptomOptions?
    @State private var picked = Set<String>()
    @State private var severity: [String: String] = [:]
    @State private var notes: [String: String] = [:]
    @State private var otherName = ""
    @State private var started = Date()
    @State private var showSigns = false
    @State private var result: ChecklistResult?
    @State private var error: String?
    @State private var busy = false

    private var emergencyPicked: Bool { options?.symptoms.contains { picked.contains($0.id) && $0.level == "emergency" } ?? false }

    var body: some View {
        NavigationStack {
            Form {
                if let r = result { resultView(r) } else if let o = options { checklist(o) } else { ProgressView() }
            }
            .navigationTitle("Log symptoms").navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .bottom) {
                if result == nil {
                    Button { openURL(URL(string: "tel:911")!) } label: { Label("Emergency? Call 911", systemImage: "phone.fill").font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6) }
                        .buttonStyle(.bordered).tint(Color.warn).padding(.horizontal).padding(.vertical, 8).background(.bar)
                }
            }
            .toolbar {
                if result == nil {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) { Button("Log it") { Task { await save() } }.bold().disabled(picked.isEmpty || busy) }
                } else {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.bold() }
                }
            }
            .task { do { options = try await api.symptomOptions(patientId) } catch { self.error = error.localizedDescription } }
        }
    }

    @ViewBuilder private func checklist(_ o: SymptomOptions) -> some View {
        if emergencyPicked {
            Section {
                Button { openURL(URL(string: "tel:911")!) } label: { Label("Call 911 now, then log it", systemImage: "phone.fill").font(.headline) }
                    .foregroundStyle(.white)
            }.listRowBackground(Color.warn)
        }
        Section {
            DatePicker("Started", selection: $started, in: ...Date())
        } header: { Text("When did it start?") }
        let usual = o.symptoms.filter { $0.level != "emergency" }, signs = o.symptoms.filter { $0.level == "emergency" }
        let groups = usual.reduce(into: [String]()) { if !$0.contains($1.group) { $0.append($1.group) } }
        ForEach(groups, id: \.self) { g in
            Section(g) { ForEach(usual.filter { $0.group == g }) { s in row(s) } }
        }
        Section("Something else") {
            Toggle("Other", isOn: bind("other"))
            if picked.contains("other") {
                Text(o.otherNotice).font(.subheadline.weight(.semibold)).foregroundStyle(Color.warn)
                TextField("What did you notice?", text: $otherName)
                severityPicker("other")
                TextField("Details (optional)", text: Binding(get: { notes["other"] ?? "" }, set: { notes["other"] = $0 }), axis: .vertical)
            }
        }
        if let error { Section { Text(error).foregroundStyle(Color.warn) } }
        Section {
            DisclosureGroup("911 warning signs", isExpanded: $showSigns) { ForEach(signs) { s in row(s) } }
        } footer: { Text("If you see any of these, call 911 first and log it later.") }
    }

    @ViewBuilder private func row(_ s: SymptomOption) -> some View {
        Toggle(isOn: bind(s.id)) {
            HStack { Text(s.label); if s.level == "emergency" { Spacer(); Text("911").font(.caption.weight(.bold)).padding(.horizontal, 6).padding(.vertical, 2).background(Capsule().fill(Color.warn)).foregroundStyle(.white) } }
        }
        if picked.contains(s.id) {
            if s.level != "emergency" { severityPicker(s.id) }
            TextField("Details (optional)", text: Binding(get: { notes[s.id] ?? "" }, set: { notes[s.id] = $0 }), axis: .vertical).font(.subheadline)
        }
    }

    private func severityPicker(_ id: String) -> some View {
        Picker("How bad?", selection: Binding(get: { severity[id] ?? "" }, set: { severity[id] = $0 })) {
            Text("Mild").tag("mild"); Text("Moderate").tag("moderate"); Text("Severe").tag("severe")
        }.pickerStyle(.segmented)
    }

    private func bind(_ id: String) -> Binding<Bool> {
        Binding(get: { picked.contains(id) }, set: { if $0 { picked.insert(id) } else { picked.remove(id) } })
    }

    @ViewBuilder private func resultView(_ r: ChecklistResult) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 8) {
                Text(Level.title(r.level)).font(.title2.weight(.heavy))
                Text(r.why)
                Text(r.advice).font(.headline)
                if let s = r.source { Text("Guidance based on \(s.name).").font(.footnote) }
                Text(r.disclaimer + " The team can see this now.").font(.footnote).opacity(0.85)
            }
            .foregroundStyle(r.level == "emergency" ? .white : r.level == "call_doctor" ? Color.pillInk : Color.emeraldInk)
            .listRowBackground(r.level == "emergency" ? Color.warn : r.level == "call_doctor" ? Color.pill : Color.emerald.opacity(0.15))
            if r.level == "emergency" { Button { openURL(URL(string: "tel:911")!) } label: { Label("Call 911", systemImage: "phone.fill").font(.headline) } }
        }
        if r.entries.count > 1 {
            Section("Each symptom") {
                ForEach(r.entries) { e in VStack(alignment: .leading, spacing: 4) { HStack { Text(e.symptom).font(.headline); Spacer(); LevelTag(level: e.level) }; Text(e.advice).font(.subheadline) } }
            }
        }
    }

    private func save() async {
        guard let o = options else { return }
        var entries: [[String: String]] = []
        for s in o.symptoms where picked.contains(s.id) {
            let sev = s.level == "emergency" ? "severe" : severity[s.id] ?? ""
            if sev.isEmpty { error = "Say how bad “\(s.label)” is."; return }
            entries.append(["code": s.id, "severity": sev, "notes": notes[s.id] ?? "", "noticed_at": started.ISO8601Format()])
        }
        if picked.contains("other") {
            if otherName.trimmingCharacters(in: .whitespaces).isEmpty { error = "Say what the other symptom is."; return }
            guard let sev = severity["other"], !sev.isEmpty else { error = "Say how bad “\(otherName)” is."; return }
            entries.append(["code": "other", "symptom": otherName, "severity": sev, "notes": notes["other"] ?? "", "noticed_at": started.ISO8601Format()])
        }
        busy = true; defer { busy = false }
        do { result = try await api.logSymptoms(patientId, entries: entries) } catch { self.error = error.localizedDescription }
    }
}

// MARK: - Shifts

struct ShiftSheet: View {
    let patientId: Int
    var plan = false
    var team: [TeamMember] = []
    var isLead = false
    let done: () -> Void
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @State private var hours = 8.0
    @State private var later = false
    @State private var start = Calendar.current.date(bySettingHour: 20, minute: 0, second: 0, of: Date().addingTimeInterval(86400)) ?? Date()
    @State private var who: Int = -1
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if isLead && team.count > 1 {
                    Picker("Who", selection: $who) { ForEach(team) { m in Text(m.id == api.me?.user.id ? "Me" : m.name).tag(m.id) } }
                }
                Picker("When", selection: $later) { Text("Starting now").tag(false); Text("Later").tag(true) }.pickerStyle(.segmented)
                if later { DatePicker("Starts", selection: $start, in: Date()..., displayedComponents: [.date, .hourAndMinute]) }
                Stepper("For \(hours.formatted()) hours", value: $hours, in: 0.5...72, step: 0.5)
                Text("The doses due during the shift go on that person's calendar, with reminders. If the shift is given up, they move back.").font(.footnote).foregroundStyle(.secondary)
                if let error { Text(error).foregroundStyle(Color.warn) }
            }
            .navigationTitle(plan ? "Plan a shift" : "Take a shift").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task {
                        do { try await api.planShift(patientId, start: later ? start : nil, hours: hours, forUser: who == api.me?.user.id || who < 0 ? nil : who); done(); dismiss() }
                        catch { self.error = error.localizedDescription }
                    } }.bold()
                }
            }
            .onAppear { later = plan; who = api.me?.user.id ?? -1 }
        }
        .presentationDetents([.medium, .large])
    }
}

struct ShiftsSection: View {
    let patientId: Int
    let detail: PatientDetail
    let reload: () async -> Void
    @Environment(CareAPI.self) private var api
    @State private var planning = false

    var body: some View {
        Section {
            let list = detail.upcomingShifts ?? []
            if list.isEmpty { Text("No shifts planned. Doses with nobody on duty show on everyone's calendar.").font(.subheadline).foregroundStyle(.secondary) }
            ForEach(list) { s in
                HStack {
                    VStack(alignment: .leading) {
                        Text(s.user.id == api.me?.user.id ? "You" : s.user.name).font(.headline)
                        Text("\(s.startLocal ?? When.time(s.startAt)) to \(s.endLocal ?? When.time(s.endAt))").font(.subheadline).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if s.user.id == api.me?.user.id || detail.yourRole == "lead" {
                        Button(s.user.id == api.me?.user.id ? "Give up" : "Remove") { Task { try? await api.dropShift(patientId, s.shiftId); await reload() } }.buttonStyle(.bordered)
                    }
                }
            }
            Button("Plan a shift") { planning = true }
        } header: { Text("Shifts this week") } footer: { Text("Whoever is on shift gets that shift's doses on their calendar.") }
        .sheet(isPresented: $planning) { ShiftSheet(patientId: patientId, plan: true, team: detail.team, isLead: detail.yourRole == "lead") { Task { await reload() } } }
    }
}
