import SwiftUI

// MARK: - Medications (care parameters)

struct MedicationsView: View {
    let patientId: Int
    @Environment(CareAPI.self) private var api
    @State private var meds: [Medication] = []
    @State private var editing: Medication?
    @State private var adding = false
    @State private var error: String?
    @State private var refilling: Medication?
    @State private var refillCount = "30"

    var body: some View {
        NavigationStack {
            List {
                if let error { Text(error).foregroundStyle(Color.warn) }
                ForEach(meds) { m in
                    Button { editing = m } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text("\(m.name) ").font(.headline) + Text(m.dose).foregroundStyle(.secondary)
                                Text(m.scheduleText).font(.subheadline).foregroundStyle(.secondary)
                                if !m.instructions.isEmpty { Text(m.instructions).font(.footnote).foregroundStyle(.secondary) }
                            }
                            Spacer()
                            if let left = m.daysLeft, let supply = m.supply {
                                Text("\(supply) left\n~\(left) day\(left == 1 ? "" : "s")").font(.caption.weight(.semibold)).multilineTextAlignment(.trailing)
                                    .padding(6).background(RoundedRectangle(cornerRadius: 6).fill(left <= 5 ? Color.warn.opacity(0.15) : Color.emerald.opacity(0.15)))
                                    .foregroundStyle(left <= 5 ? Color.warn : Color.emeraldInk)
                            }
                        }
                    }
                    .foregroundStyle(.primary)
                    .swipeActions { if m.supply != nil { Button("Refill") { refillCount = "30"; refilling = m }.tint(.emerald) } }
                    .contextMenu { if m.supply != nil { Button("Picked up a refill", systemImage: "shippingbox") { refillCount = "30"; refilling = m } } }
                }
                if meds.isEmpty { Text("No medications yet.").foregroundStyle(.secondary) }
            }
            .navigationTitle("Medications")
            .toolbar { Button { adding = true } label: { Label("Add medication", systemImage: "plus") } }
            .task(id: patientId) { await load() }
            .refreshable { await load() }
            .sheet(item: $editing) { m in MedicationForm(patientId: patientId, existing: m) { Task { await load() } } }
            .sheet(isPresented: $adding) { MedicationForm(patientId: patientId, existing: nil) { Task { await load() } } }
            .alert("Picked up \(refilling?.name ?? "")", isPresented: Binding(get: { refilling != nil }, set: { if !$0 { refilling = nil } })) {
                TextField("Doses", text: $refillCount).keyboardType(.numberPad)
                Button("Add to supply") {
                    guard let m = refilling, let n = Int(refillCount) else { return }
                    Task { do { _ = try await api.refill(patientId, medication: m.id, count: n); await load() } catch { self.error = error.localizedDescription } }
                }
                Button("Cancel", role: .cancel) {}
            } message: { Text("How many doses did you pick up?") }
        }
    }

    private func load() async {
        do { meds = try await api.patient(patientId).medications; error = nil } catch { self.error = error.localizedDescription }
    }
}

struct MedicationForm: View {
    let patientId: Int
    let existing: Medication?
    let done: () -> Void
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @State private var m = MedicationInput()
    @State private var timesText = "08:00"
    @State private var supplyText = ""
    @State private var error: String?
    @State private var confirmStop = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Medication") {
                    TextField("Name", text: $m.name)
                    TextField("Dose, like 10 mg", text: $m.dose)
                    TextField("Instructions, like “with food”", text: $m.instructions)
                }
                Section("Schedule") {
                    Picker("How often", selection: $m.scheduleType) {
                        Text("Set times every day").tag("fixed")
                        Text("Every N hours after the last dose").tag("interval")
                    }
                    if m.scheduleType == "fixed" {
                        TextField("Times, like 08:00, 20:00", text: $timesText).keyboardType(.numbersAndPunctuation)
                    } else {
                        Stepper("Every \(m.intervalHours.formatted()) hours", value: $m.intervalHours, in: 1...168, step: 1)
                        TextField("Usual time, like 08:00", text: $m.anchorTime).keyboardType(.numbersAndPunctuation)
                    }
                }
                Section {
                    TextField("Doses on hand (optional)", text: $supplyText).keyboardType(.numberPad)
                } footer: { Text("CareLive counts down as doses are given and warns the team before it runs out.") }
                if let error { Section { Text(error).foregroundStyle(Color.warn) } }
                if existing != nil {
                    Section { Button("Stop this medication", role: .destructive) { confirmStop = true } }
                }
            }
            .navigationTitle(existing == nil ? "Add medication" : "Edit \(existing!.name)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { Task { await save() } }.bold() }
            }
            .confirmationDialog("Stop \(existing?.name ?? "")? It leaves the schedule for everyone; past records stay.", isPresented: $confirmStop, titleVisibility: .visible) {
                Button("Stop medication", role: .destructive) { Task { do { try await api.stopMedication(patientId, existing!.id); done(); dismiss() } catch { self.error = error.localizedDescription } } }
            }
            .onAppear(perform: fill)
        }
    }

    private func fill() {
        guard let e = existing else { return }
        m = MedicationInput(name: e.name, dose: e.dose, instructions: e.instructions, scheduleType: e.scheduleType, times: e.times,
                            intervalHours: e.intervalHours ?? 24, anchorTime: e.anchorTime ?? "08:00", supply: e.supply)
        timesText = e.times.joined(separator: ", ")
        supplyText = e.supply.map(String.init) ?? ""
    }

    private func save() async {
        m.times = timesText.split(separator: ",").map { t in
            let s = t.trimmingCharacters(in: .whitespaces)
            return s.count == 4 && s.dropFirst().hasPrefix(":") ? "0" + s : s
        }
        m.supply = Int(supplyText.trimmingCharacters(in: .whitespaces))
        do { try await api.saveMedication(patientId, m, editing: existing?.id); done(); dismiss() }
        catch { self.error = error.localizedDescription }
    }
}

// MARK: - Team

struct TeamView: View {
    let patientId: Int
    @Environment(CareAPI.self) private var api
    @AppStorage("patientId") private var selected = 0
    @State private var detail: PatientDetail?
    @State private var email = ""
    @State private var message: String?
    @State private var addingPatient = false

    var body: some View {
        NavigationStack {
            List {
                if let me = api.me, me.patients.count > 1 {
                    Section("Caring for") {
                        Picker("Patient", selection: Binding(get: { patientId }, set: { selected = $0 })) {
                            ForEach(me.patients) { Text($0.name).tag($0.id) }
                        }
                    }
                }
                if let d = detail {
                    if !d.patient.notes.isNilOrEmpty { Section("Notes") { Text(d.patient.notes ?? "") } }
                    Section("Care team") {
                        ForEach(d.team) { t in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(t.name + (t.id == api.me?.user.id ? " (you)" : "")).font(.headline)
                                    Text(t.email).font(.subheadline).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if t.onDuty { Text("On duty").font(.caption.weight(.semibold)).padding(5).background(Capsule().fill(Color.emerald.opacity(0.18))) }
                                Text(t.role == "lead" ? "Lead" : "Caregiver").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        ForEach(d.invites, id: \.email) { i in HStack { Text(i.email); Spacer(); Text("Invited").foregroundStyle(.secondary) }.font(.subheadline) }
                    }
                    ShiftsSection(patientId: patientId, detail: d) { detail = try? await api.patient(patientId) }
                    if d.yourRole == "lead" {
                        Section {
                            TextField("Their email", text: $email).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                            Button("Add to care team") { Task { await add() } }.disabled(email.isEmpty)
                            if let message { Text(message).font(.footnote) }
                        } header: { Text("Add a caregiver") } footer: { Text("If they don't have an account yet, they join when they sign up with this email.") }
                    }
                }
                Section { Button("Start caring for someone new") { addingPatient = true } }
            }
            .navigationTitle("Team")
            .task(id: patientId) { detail = try? await api.patient(patientId) }
            .refreshable { detail = try? await api.patient(patientId) }
            .sheet(isPresented: $addingPatient) { NewPatientView(first: false) }
        }
    }

    private func add() async {
        do { try await api.invite(patientId, email: email); message = "Done."; email = ""; detail = try await api.patient(patientId) }
        catch { message = error.localizedDescription }
    }
}

extension Optional where Wrapped == String { var isNilOrEmpty: Bool { self?.isEmpty ?? true } }

struct NewPatientView: View {
    let first: Bool
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @AppStorage("patientId") private var selected = 0
    @State private var name = ""
    @State private var notes = ""
    @State private var error: String?
    @State private var catalog: [Condition] = []
    @State private var dx = DiagnosisDraft()

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Their name", text: $name)
                    TextField("Notes for the team (optional)", text: $notes, axis: .vertical)
                } footer: { Text(first ? "Start a care team, then add medications and invite the other caregivers. If someone already started one, ask them to add your email." : "") }
                if !catalog.isEmpty {
                    Section { Text("Diagnosis (optional)").font(.headline) }
                    DiagnosisEditor(catalog: catalog, draft: $dx)
                }
                if let error { Text(error).foregroundStyle(Color.warn) }
            }
            .task { catalog = (try? await api.conditions()) ?? [] }
            .navigationTitle("Who are you caring for?").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !first { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
                if first { ToolbarItem(placement: .cancellationAction) { Button("Sign out") { Task { await api.signOut() } } } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") { Task {
                        do { let d = try await api.createPatient(name: name, notes: notes, diagnoses: dx.payload(catalog)); selected = d.patient.id; try await api.refreshMe(); if !first { dismiss() } }
                        catch { self.error = error.localizedDescription }
                    } }.bold().disabled(name.isEmpty)
                }
            }
        }
    }
}

// MARK: - Settings: calendar, SI agents, account

struct SettingsView: View {
    @Environment(CareAPI.self) private var api
    @Environment(\.openURL) private var openURL
    @State private var code = ""
    @State private var readOnly = false
    @State private var agentMessage: String?
    @State private var copied = false
    @State private var remindersOn = Reminders.enabled

    var body: some View {
        NavigationStack {
            List {
                if let me = api.me {
                    Section {
                        Button {
                            if let u = URL(string: me.calendarUrl.replacingOccurrences(of: "https://", with: "webcal://").replacingOccurrences(of: "http://", with: "webcal://")) { openURL(u) }
                        } label: { Label("Subscribe in Calendar", systemImage: "calendar.badge.plus") }
                        Button {
                            UIPasteboard.general.string = me.calendarUrl; copied = true
                        } label: { Label(copied ? "Copied" : "Copy link for Google Calendar", systemImage: "doc.on.doc") }
                    } header: { Text("Medication calendar") } footer: {
                        Text("Every dose with a reminder 10 minutes before. Google Calendar: Other calendars → From URL → paste the link.")
                    }

                    Section {
                        ForEach(me.agents) { a in
                            HStack {
                                VStack(alignment: .leading) {
                                    Text(a.clientName).font(.headline)
                                    Text(a.scopes == "read" ? "Can only see" : "Can see and record doses").font(.subheadline).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button("Disconnect", role: .destructive) { Task { try? await api.disconnectAgent(a.id) } }.font(.subheadline)
                            }
                        }
                        TextField("Code from your agent, like ABCD-EFGH", text: $code).textInputAutocapitalization(.characters).autocorrectionDisabled()
                        Toggle("Only let it see (no recording)", isOn: $readOnly)
                        Button("Allow this agent") { Task { await approve() } }.disabled(code.count < 9)
                        if let agentMessage { Text(agentMessage).font(.footnote) }
                    } header: { Text("SI agents") } footer: {
                        Text("Claude Code: install the CareLive plugin, ask it to sign in, and enter the code it shows here. Claude Duet: add a custom connector with the address \(api.serverURL)/mcp.")
                    }

                    Section {
                        Toggle("Dose and appointment reminders", isOn: Binding(get: { remindersOn }, set: { on in remindersOn = on; Reminders.enabled = on; Task { if on { _ = await Reminders.requestPermission() } else { await Reminders.sync(patientName: "", doses: [], appointments: []) } } }))
                    } header: { Text("This phone") } footer: { Text("Reminders follow the shared record: if someone else gives a dose, your reminder for it goes away next time CareLive refreshes.") }

                    Section("Account") {
                        LabeledContent("Signed in as", value: me.user.name)
                        LabeledContent("Email", value: me.user.email)
                        LabeledContent("Server", value: api.serverURL)
                        Button("Sign out", role: .destructive) { Task { await api.signOut() } }
                    }
                }
            }
            .navigationTitle("Settings")
            .task { try? await api.refreshMe() }
        }
    }

    private func approve() async {
        do { let name = try await api.approveAgent(code: code, readOnly: readOnly); agentMessage = "\(name) is connected. Go back to it; it finishes signing in by itself."; code = ""; try await api.refreshMe() }
        catch { agentMessage = error.localizedDescription }
    }
}
