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
    @State private var error: String?

    private var recentEmergency: Symptom? {
        symptoms.first { $0.level == "emergency" && (When.date($0.createdAt).map { Date().timeIntervalSince($0) < 6 * 3600 } ?? false) }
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
                    Button { logging = true } label: { Label("Log a symptom", systemImage: "stethoscope").font(.headline) }
                    ForEach(symptoms.prefix(15)) { s in
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(s.symptom).font(.headline)
                                Spacer()
                                LevelTag(level: s.level)
                            }
                            Text("\(s.severity.capitalized) · \(s.loggedBy) · \(When.ago(s.createdAt))\(s.via.hasPrefix("agent:") ? " · via \(s.via.dropFirst(6))" : "")")
                                .font(.caption).foregroundStyle(.secondary)
                            if !s.notes.isEmpty { Text(s.notes).font(.subheadline) }
                        }
                    }
                } header: { Text("Symptoms") } footer: {
                    Text("The whole team sees what you log. CareLive says whether to keep watching, call the doctor, or call 911. It's general guidance, not medical advice.")
                }

                Section("Appointments") {
                    ForEach(appts) { a in
                        Button { editingAppt = a } label: { ApptRow(appt: a) }.foregroundStyle(.primary)
                    }
                    if appts.isEmpty { Text("No appointments coming up.").foregroundStyle(.secondary) }
                    Button { addingAppt = true } label: { Label("Add appointment", systemImage: "calendar.badge.plus") }
                }

                if let p = detail?.patient {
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
            .sheet(isPresented: $logging, onDismiss: { Task { await load() } }) { SymptomSheet(patientId: patientId) }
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

struct SymptomSheet: View {
    let patientId: Int
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var symptom = ""
    @State private var severity = "mild"
    @State private var notes = ""
    @State private var result: Escalation?
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                if let r = result {
                    Section {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(Level.title(r.level)).font(.title2.weight(.heavy))
                            Text(r.why)
                            Text(r.advice).font(.headline)
                            Text(r.disclaimer + " The team can see this now.").font(.footnote).opacity(0.85)
                        }
                        .foregroundStyle(r.level == "emergency" ? .white : r.level == "call_doctor" ? Color.pillInk : Color.emeraldInk)
                        .listRowBackground(r.level == "emergency" ? Color.warn : r.level == "call_doctor" ? Color.pill : Color.emerald.opacity(0.15))
                        if r.level == "emergency" {
                            Button { openURL(URL(string: "tel:911")!) } label: { Label("Call 911", systemImage: "phone.fill").font(.headline) }
                        }
                    }
                } else {
                    Section {
                        Text("If someone can't breathe, has chest pain, collapses or shows signs of a stroke, call 911 now. Don't wait to log it.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    Section("What did you notice?") {
                        TextField("More confused than usual", text: $symptom)
                        Picker("How bad?", selection: $severity) {
                            Text("Mild").tag("mild"); Text("Moderate").tag("moderate"); Text("Severe").tag("severe")
                        }.pickerStyle(.segmented)
                        TextField("Details: when it started, temperature…", text: $notes, axis: .vertical).lineLimit(2...5)
                    }
                    if let error { Section { Text(error).foregroundStyle(Color.warn) } }
                }
            }
            .navigationTitle("Log a symptom").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if result == nil {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) { Button("Log it") { Task { await save() } }.bold().disabled(symptom.isEmpty || busy) }
                } else {
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.bold() }
                }
            }
        }
    }

    private func save() async {
        busy = true; defer { busy = false }
        do { result = try await api.logSymptom(patientId, symptom: symptom, severity: severity, notes: notes) }
        catch { self.error = error.localizedDescription }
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
