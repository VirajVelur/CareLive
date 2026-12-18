import SwiftUI

struct TodayView: View {
    let patientId: Int
    @Environment(CareAPI.self) private var api
    @State private var detail: PatientDetail?
    @State private var doses: [Dose] = []
    @State private var activity: [Activity] = []
    @State private var day = Date()
    @State private var giving: Dose?
    @State private var error: String?
    @State private var toast: String?
    @State private var showShift = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let detail { dutyBanner(detail) }
                    VStack(alignment: .leading, spacing: 16) {
                        dayHeader
                        if let a = detail?.nextAppointment, Calendar.current.isDateInToday(day) {
                            ApptRow(appt: a).padding(12)
                                .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(.secondary.opacity(0.3), lineWidth: 2))
                        }
                        if let error { Text(error).foregroundStyle(Color.warn).font(.callout.weight(.semibold)) }
                        if doses.isEmpty {
                            Text(detail?.medications.isEmpty == true ? "No medications yet. Add one in the Medications tab." : "No doses scheduled this day.")
                                .foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 80)
                                .background(RoundedRectangle(cornerRadius: 14).strokeBorder(style: StrokeStyle(lineWidth: 2, dash: [6])).foregroundStyle(.secondary.opacity(0.5)))
                        }
                        ForEach(doses) { d in DoseRow(dose: d, meId: api.me?.user.id ?? -1, onGive: { giving = d }, onUndo: { Task { await undo(d) } }) }
                        if !activity.isEmpty {
                            Text("Live activity").font(.title3.weight(.heavy)).padding(.top, 12)
                            ForEach(activity.prefix(12)) { a in
                                HStack(alignment: .top, spacing: 10) {
                                    Circle().fill(a.kind == "dose" ? Color.emerald : a.kind == "refill" ? Color.warn : .secondary.opacity(0.4)).frame(width: 9, height: 9).padding(.top, 6)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(a.message).font(.subheadline)
                                        Text(When.ago(a.createdAt)).font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                    }
                    .padding(16)
                }
            }
            .refreshable { await load() }
            .navigationTitle(detail?.patient.name ?? "Today")
            .navigationBarTitleDisplayMode(.inline)
            .task(id: patientId) { await load() }
            .task(id: patientId) { for await _ in api.liveUpdates() { await load() } }
            .task { while !Task.isCancelled { try? await Task.sleep(for: .seconds(60)); await load() } }   // due → overdue
            .sheet(item: $giving) { d in GiveSheet(patientId: patientId, dose: d) { msg in toast = msg; Task { await load() } } }
            .sheet(isPresented: $showShift) { ShiftSheet(patientId: patientId) { Task { await load() } } }
            .overlay(alignment: .bottom) {
                if let toast {
                    Text(toast).font(.callout.weight(.semibold)).padding(14).frame(maxWidth: .infinity)
                        .background(RoundedRectangle(cornerRadius: 12).fill(.primary)).foregroundStyle(Color(uiColor: .systemBackground))
                        .padding()
                        .task { try? await Task.sleep(for: .seconds(4)); self.toast = nil }
                }
            }
        }
    }

    private var dayHeader: some View {
        HStack(alignment: .lastTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(day.formatted(.dateTime.weekday(.wide).month().day())).font(.subheadline).foregroundStyle(.secondary)
                Text(Calendar.current.isDateInToday(day) ? "Today" : day.formatted(.dateTime.weekday(.wide))).font(.system(size: 34, weight: .heavy))
            }
            Spacer()
            Button { shift(-1) } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }.accessibilityLabel("Previous day")
            Button { day = Date(); Task { await load() } } label: { Text("Today").font(.subheadline.weight(.semibold)) }
            Button { shift(1) } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }.accessibilityLabel("Next day")
        }
    }

    private func dutyBanner(_ d: PatientDetail) -> some View {
        let me = api.me?.user.id
        let mine = d.onDuty.contains { $0.user.id == me }
        return HStack {
            VStack(alignment: .leading, spacing: 2) {
                if d.onDuty.isEmpty { Text("Nobody is on duty right now").font(.headline) }
                ForEach(d.onDuty) { s in
                    Text("\(s.user.id == me ? "You are" : "\(s.user.name) is") on duty").font(.headline)
                    + Text(" until \(When.time(s.endAt))").font(.subheadline)
                }
            }
            Spacer()
            Button(mine ? "End my shift" : "Start my shift") {
                if mine { Task { try? await api.endShift(patientId); await load() } } else { showShift = true }
            }
            .buttonStyle(.bordered).tint(.pillInk)
        }
        .foregroundStyle(Color.pillInk)
        .padding(16)
        .background(Color.pill)
    }

    private func shift(_ n: Int) { day = Calendar.current.date(byAdding: .day, value: n, to: day) ?? day; Task { await load() } }

    private func load() async {
        do {
            async let d = api.patient(patientId)
            async let s = api.schedule(patientId, day: day)
            async let a = api.activity(patientId)
            (detail, doses, activity) = try await (d, s.doses, a)
            error = nil
            await syncReminders()
        } catch { self.error = error.localizedDescription }
    }

    /// Keep this phone's reminders in step with the shared record (next 2 days of doses, upcoming appointments).
    private func syncReminders() async {
        guard let name = detail?.patient.name else { return }
        if !UserDefaults.standard.bool(forKey: "askedNotifications") {
            UserDefaults.standard.set(true, forKey: "askedNotifications")
            _ = await Reminders.requestPermission()
        }
        guard let upcoming = try? await api.schedule(patientId, day: Date(), days: 2), let appts = try? await api.appointments(patientId) else { return }
        await Reminders.sync(patientName: name, doses: upcoming.doses, appointments: appts)
    }

    private func undo(_ d: Dose) async {
        guard let id = d.administrationId else { return }
        do { try await api.undo(administrationId: id); toast = "Dose record removed."; await load() }
        catch { self.error = error.localizedDescription }
    }
}

struct DoseRow: View {
    let dose: Dose
    let meId: Int
    let onGive: () -> Void
    let onUndo: () -> Void

    private var label: String { ["given": "Given", "due": "Due now", "overdue": "Overdue", "upcoming": "Upcoming"][dose.status] ?? dose.status }
    private var color: Color { dose.status == "given" ? .emeraldInk : dose.status == "overdue" ? .warn : dose.status == "due" ? .primary : .secondary }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(spacing: 6) {
                Text(When.time(dose.scheduledFor)).font(.subheadline.weight(.heavy)).frame(width: 64, alignment: .trailing)
                Circle().fill(dose.status == "given" ? Color.emerald : dose.status == "overdue" ? Color.warn : dose.status == "due" ? Color.pill : Color.clear)
                    .overlay(Circle().strokeBorder(dose.status == "upcoming" ? Color.secondary : .clear, lineWidth: 2))
                    .frame(width: 16, height: 16).frame(width: 64, alignment: .trailing)
            }
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Text(dose.medication).font(.headline.weight(.heavy))
                    Text(dose.dose).font(.subheadline).foregroundStyle(.secondary)
                    Spacer()
                    Text(label).font(.caption.weight(.semibold)).padding(.horizontal, 8).padding(.vertical, 3)
                        .overlay(Capsule().strokeBorder(color, lineWidth: 1.5)).foregroundStyle(color)
                }
                if !dose.instructions.isEmpty { Text(dose.instructions).font(.subheadline).foregroundStyle(.secondary) }
                if let note = dose.note {
                    Text(note).font(.footnote).padding(8).frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: 8).fill(Color.pill)).foregroundStyle(Color.pillInk)
                }
                if dose.status == "given", let by = dose.givenBy {
                    Text(givenText(by)).font(.subheadline)
                    if by.id == meId || dose.recordedBy?.id == meId { Button("Undo", action: onUndo).font(.subheadline) }
                } else if dose.projected == true {
                    Text("Time depends on when the earlier dose is given.").font(.footnote).foregroundStyle(.secondary)
                } else {
                    Button(action: onGive) { Text("Give now").font(.subheadline.weight(.semibold)).frame(minHeight: 32) }
                        .buttonStyle(.borderedProminent).tint(dose.status == "upcoming" ? .secondary : .emerald)
                        .foregroundStyle(dose.status == "upcoming" ? .white : .black)
                }
            }
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 14).fill(dose.status == "given" ? Color.emerald.opacity(0.12) : .clear))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(dose.status == "given" ? .clear : color.opacity(dose.status == "upcoming" ? 0.3 : 1), lineWidth: dose.status == "due" ? 3 : 2))
        }
        .accessibilityElement(children: .combine)
    }

    private func givenText(_ by: User) -> String {
        var s = "\(by.id == meId ? "You" : by.name) gave it at \(When.time(dose.givenAt))"
        if let via = dose.via, via.hasPrefix("agent:") { s += " · recorded by \(via.dropFirst(6))" }
        else if let r = dose.recordedBy, r.id != by.id { s += " · recorded by \(r.name)" }
        if let n = dose.notes, !n.isEmpty { s += " · “\(n)”" }
        return s
    }
}

struct GiveSheet: View {
    let patientId: Int
    let dose: Dose
    let done: (String) -> Void
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @State private var at = Date()
    @State private var notes = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Scheduled for \(When.date(dose.scheduledFor)?.formatted(date: .abbreviated, time: .shortened) ?? "")")
                    if !dose.instructions.isEmpty { Text(dose.instructions).foregroundStyle(.secondary) }
                    if let note = dose.note { Text(note).foregroundStyle(Color.pillInk).listRowBackground(Color.pill) }
                }
                Section {
                    DatePicker("Given at", selection: $at, in: ...Date().addingTimeInterval(300), displayedComponents: [.hourAndMinute])
                    TextField("Note (optional)", text: $notes)
                }
                if let error { Section { Text(error).foregroundStyle(Color.warn) } }
            }
            .navigationTitle("Give \(dose.medication)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("I gave it") { Task { await save() } }.bold().disabled(busy)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func save() async {
        busy = true; defer { busy = false }
        do {
            let r = try await api.give(patientId, dose: dose, at: at, notes: notes)
            done(r.warnings.isEmpty ? "\(dose.medication) recorded. The team can see it now." : r.warnings.joined(separator: " "))
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

struct ShiftSheet: View {
    let patientId: Int
    let done: () -> Void
    @Environment(CareAPI.self) private var api
    @Environment(\.dismiss) private var dismiss
    @State private var hours = 8.0
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Stepper("For \(hours.formatted()) hours", value: $hours, in: 0.5...72, step: 0.5)
                if let error { Text(error).foregroundStyle(Color.warn) }
            }
            .navigationTitle("Start my shift").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("I'm on duty") { Task { do { try await api.startShift(patientId, hours: hours); done(); dismiss() } catch { self.error = error.localizedDescription } } }.bold()
                }
            }
        }
        .presentationDetents([.height(220)])
    }
}
