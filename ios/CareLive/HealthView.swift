import SwiftUI

/// Symptoms (with escalation advice), appointments and the patient's care details.
struct HealthView: View {
    let patientId: Int
    @Environment(CareAPI.self) private var api
    @Environment(\.openURL) private var openURL
    @State private var detail: PatientDetail?
    @State private var symptoms: [Symptom] = []
    @State private var appts: [Appointment] = []
    @State private var logging = false
    @State private var editingAppt: Appointment?
    @State private var addingAppt = false
    @State private var editingCare = false
    @State private var editingDx = false
    @State private var error: String?

    private var recentEmergency: Symptom? {
        symptoms.first { $0.level == "emergency" && (When.date($0.noticedAt).map { Date().timeIntervalSince($0) < 6 * 3600 } ?? false) }
    }

    var body: some View {
        NavigationStack {
            List {
                if let e = recentEmergency {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("\(e.loggedBy) logged an emergency: \(e.symptom)").font(.headline)
                            Text("If it is still happening, call 911 now.")
                            Button { openURL(URL(string: "tel:911")!) } label: { Label("Call 911", systemImage: "phone.fill").bold() }
                                .buttonStyle(.borderedProminent).tint(.white).foregroundStyle(Color.warn)
                        }
                        .foregroundStyle(.white)
                        .listRowBackground(Color.warn)
                    }
                }
                if let error { Text(error).foregroundStyle(Color.warn) }

                Section {
                    Button { logging = true } label: { Label("Log symptoms", systemImage: "stethoscope").font(.headline) }
                    ForEach(symptoms.prefix(3)) { SymptomRow(s: $0) }
                    if symptoms.isEmpty { Text("Nothing logged in the last two weeks.").foregroundStyle(.secondary) }
                    NavigationLink { SymptomHistoryView(patientId: patientId) } label: { Label("Symptom history", systemImage: "list.bullet.clipboard") }
                } header: { Text("Symptoms") } footer: {
                    Text("The whole team sees what you log. CareLive also suggests when to call the doctor. It's general guidance, not medical advice.")
                }

                Section("Appointments") {
                    ForEach(appts) { a in
                        Button { editingAppt = a } label: { ApptRow(appt: a) }.foregroundStyle(.primary)
                    }
                    if appts.isEmpty { Text("No appointments coming up.").foregroundStyle(.secondary) }
                    Button { addingAppt = true } label: { Label("Add appointment", systemImage: "calendar.badge.plus") }
                }

                if let p = detail?.patient {
                    DiagnosisSection(patientId: patientId, diagnoses: p.diagnoses ?? []) { editingDx = true }
                    Section {
                        LabeledContent("Doctor", value: p.doctorName.isNilOrEmpty ? "Not set" : p.doctorName!)
                        if let phone = p.doctorPhone, !phone.isEmpty, let url = URL(string: "tel:" + phone.filter { "0123456789+".contains($0) }) {
                            Button { openURL(url) } label: { Label("Call \(phone)", systemImage: "phone") }
                        }
                        if !p.careNotes.isNilOrEmpty { Text(p.careNotes!).font(.subheadline) }
                        Button("Edit care details") { editingCare = true }
                    } header: { Text("Care details") }
                }
            }
            .navigationTitle("Health")
            .task(id: patientId) { await load() }
            .task(id: patientId) { for await _ in api.liveUpdates() { await load() } }
            .refreshable { await load() }
            .sheet(isPresented: $logging, onDismiss: { Task { await load() } }) { SymptomChecklistSheet(patientId: patientId) }
            .sheet(isPresented: $editingDx, onDismiss: { Task { await load() } }) { DiagnosisForm(patientId: patientId, current: detail?.patient.diagnoses ?? []) }
            .sheet(item: $editingAppt, onDismiss: { Task { await load() } }) { a in AppointmentForm(patientId: patientId, team: detail?.team ?? [], existing: a) }
            .sheet(isPresented: $addingAppt, onDismiss: { Task { await load() } }) { AppointmentForm(patientId: patientId, team: detail?.team ?? [], existing: nil) }
            .sheet(isPresented: $editingCare, onDismiss: { Task { await load() } }) { if let p = detail?.patient { CareDetailsForm(patientId: patientId, patient: p) } }
        }
    }

    private func load() async {
        do {
            async let d = api.patient(patientId)
            async let s = api.symptoms(patientId)
            async let a = api.appointments(patientId)
            (detail, symptoms, appts) = try await (d, s, a)
            error = nil
        } catch { self.error = error.localizedDescription }
    }
}

struct SymptomRow: View {
    let s: Symptom
    var timeOnly = false
    var body: some View {
        let d = When.date(s.noticedAt) ?? Date()
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(s.symptom).font(.headline)
                Spacer()
                LevelTag(level: s.level)
            }
            Text("\(s.severity.capitalized) · \(timeOnly ? d.formatted(date: .omitted, time: .shortened) : d.formatted(.dateTime.month(.abbreviated).day().hour().minute())) · \(s.loggedBy)\(s.via.hasPrefix("agent:") ? " via \(s.via.dropFirst(6))" : "")")
                .font(.caption).foregroundStyle(.secondary)
            if !s.notes.isEmpty { Text(s.notes).font(.subheadline) }
        }
    }
}

/// Everything the team logged, by day, with what keeps coming back. Can be shared with the doctor.
struct SymptomHistoryView: View {
    let patientId: Int
    @Environment(CareAPI.self) private var api
    @State private var days = 30
    @State private var items: [Symptom] = []
    @State private var error: String?

    private var repeats: [(name: String, count: Int)] {
        Dictionary(grouping: items, by: \.symptom).map { ($0.key, $0.value.count) }.filter { $0.1 > 1 }.sorted { ($0.1, $1.0) > ($1.1, $0.0) }
    }
    private var byDay: [(day: Date, items: [Symptom])] {
        Dictionary(grouping: items) { Calendar.current.startOfDay(for: When.date($0.noticedAt) ?? Date()) }.map { ($0.key, $0.value) }.sorted { $0.0 > $1.0 }
    }
    private var summary: String {
        (["CareLive symptom log, last \(days) days"] + items.map { s in
            "\((When.date(s.noticedAt) ?? Date()).formatted(date: .abbreviated, time: .shortened)): \(s.symptom) (\(s.severity))\(s.notes.isEmpty ? "" : ". \(s.notes)")"
        }).joined(separator: "\n")
    }

    var body: some View {
        List {
            Picker("Show", selection: $days) { Text("7 days").tag(7); Text("30 days").tag(30); Text("90 days").tag(90) }.pickerStyle(.segmented)
            if let error { Text(error).foregroundStyle(Color.warn) }
            if !repeats.isEmpty {
                Section("Keeps coming back") { ForEach(repeats.prefix(5), id: \.name) { r in LabeledContent(r.name, value: "\(r.count) times") } }
            }
            ForEach(byDay, id: \.day) { g in
                Section(g.day.formatted(.dateTime.weekday(.wide).month().day())) { ForEach(g.items) { SymptomRow(s: $0, timeOnly: true) } }
            }
            if items.isEmpty { Text("Nothing logged in this time.").foregroundStyle(.secondary) }
        }
        .navigationTitle("Symptom history").navigationBarTitleDisplayMode(.inline)
        .toolbar { ShareLink(item: summary).disabled(items.isEmpty) }
        .task(id: days) { do { items = try await api.symptoms(patientId, days: days); error = nil } catch { self.error = error.localizedDescription } }
    }
}

struct LevelTag: View {
    let level: String
    var body: some View {
        Text(Level.title(level)).font(.caption.weight(.semibold)).padding(.horizontal, 8).padding(.vertical, 3)
            .background(Capsule().fill(level == "emergency" ? Color.warn : level == "call_doctor" ? Color.pill : Color.emerald.opacity(0.15)))
            .foregroundStyle(level == "emergency" ? Color.white : level == "call_doctor" ? Color.pillInk : Color.emeraldInk)
    }
}

struct ApptRow: View {
    let appt: Appointment
    var body: some View {
        let d = When.date(appt.startsAt) ?? Date()
        HStack(alignment: .top, spacing: 12) {
            VStack(spacing: 0) {
                Text(d.formatted(.dateTime.month(.abbreviated))).font(.caption.weight(.bold)).frame(maxWidth: .infinity).padding(.vertical, 2).background(Color.emerald).foregroundStyle(.black)
                Text(d.formatted(.dateTime.day())).font(.title2.weight(.heavy)).padding(.vertical, 2)
            }
            .frame(width: 52).overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.primary, lineWidth: 2)).clipShape(RoundedRectangle(cornerRadius: 8))
            VStack(alignment: .leading, spacing: 3) {
                Text(appt.title).font(.headline)
                Text(d.formatted(date: .abbreviated, time: .shortened) + (appt.location.isEmpty ? "" : " · \(appt.location)")).font(.subheadline).foregroundStyle(.secondary)
                if let e = appt.escort { Text("\(e.name) is taking them").font(.subheadline) }
                else { Text("Nobody is taking them yet").font(.subheadline.weight(.semibold)).foregroundStyle(Color.warn) }
            }
        }
        .accessibilityElement(children: .combine)
    }
}

struct AppointmentForm: View {
    let patientId: Int
    let team: [TeamMember]
    let existing: Appointment?
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var start = Calendar.current.date(bySettingHour: 10, minute: 0, second: 0, of: Date().addingTimeInterval(86400)) ?? Date()
    @State private var minutes = 60
    @State private var location = ""
    @State private var notes = ""
    @State private var escort: Int? = nil
    @State private var error: String?
    @State private var confirmDelete = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("What, like “Neurologist: Dr. Rao”", text: $title)
                    DatePicker("When", selection: $start)
                    Stepper("\(minutes) minutes", value: $minutes, in: 15...480, step: 15)
                    TextField("Where", text: $location)
                }
                Section {
                    Picker("Who's taking them?", selection: $escort) {
                        Text("Not decided yet").tag(Int?.none)
                        ForEach(team) { Text($0.name).tag(Int?.some($0.id)) }
                    }
                    TextField("Notes: questions to ask, what to bring", text: $notes, axis: .vertical)
                }
                if let error { Section { Text(error).foregroundStyle(Color.warn) } }
                if existing != nil { Section { Button("Cancel appointment", role: .destructive) { confirmDelete = true } } }
            }
            .navigationTitle(existing == nil ? "Add appointment" : "Edit appointment").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { Task { await save() } }.bold().disabled(title.isEmpty) }
            }
            .confirmationDialog("Cancel this appointment for everyone?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Cancel appointment", role: .destructive) { Task { do { try await api.deleteAppointment(patientId, existing!.id); dismiss() } catch { self.error = error.localizedDescription } } }
            }
            .onAppear {
                guard let e = existing else { return }
                title = e.title; start = When.date(e.startsAt) ?? start; minutes = e.durationMin; location = e.location; notes = e.notes; escort = e.escort?.id
            }
        }
    }

    private func save() async {
        do { try await api.saveAppointment(patientId, editing: existing?.id, title: title, start: start, minutes: minutes, location: location, notes: notes, escortId: escort); dismiss() }
        catch { self.error = error.localizedDescription }
    }
}

struct CareDetailsForm: View {
    let patientId: Int
    let patient: PatientSummary
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @State private var doctor = ""
    @State private var phone = ""
    @State private var notes = ""
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section("Doctor") {
                    TextField("Name", text: $doctor)
                    TextField("Phone", text: $phone).keyboardType(.phonePad)
                }
                Section("Important notes") { TextField("Allergies, mobility, preferences…", text: $notes, axis: .vertical).lineLimit(3...8) }
                if let error { Section { Text(error).foregroundStyle(Color.warn) } }
            }
            .navigationTitle("Care details").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") { Task { do { try await api.updateCare(patientId, doctorName: doctor, doctorPhone: phone, careNotes: notes); dismiss() } catch { self.error = error.localizedDescription } } }.bold()
                }
            }
            .onAppear { doctor = patient.doctorName ?? ""; phone = patient.doctorPhone ?? ""; notes = patient.careNotes ?? "" }
        }
    }
}
