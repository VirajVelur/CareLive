import SwiftUI
import UserNotifications

extension Color {
    static let emerald = Color(red: 0, green: 0.659, blue: 0.420)          // #00a86b
    static let emeraldInk = Color(light: .init(red: 0, green: 0.478, blue: 0.306), dark: .init(red: 0.247, green: 0.839, blue: 0.604))
    static let pill = Color(light: .init(red: 1, green: 0.839, blue: 0.878), dark: .init(red: 0.29, green: 0.141, blue: 0.188))   // #ffd6e0
    static let pillInk = Color(light: .init(red: 0.231, green: 0.059, blue: 0.11), dark: .init(red: 1, green: 0.839, blue: 0.878))
    static let warn = Color(light: .init(red: 0.702, green: 0.149, blue: 0.118), dark: .init(red: 1, green: 0.541, blue: 0.502))

    init(light: Color, dark: Color) {
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(dark) : UIColor(light) })
    }
}

@main
struct CareLiveApp: App {
    @State private var api = CareAPI()

    init() { UNUserNotificationCenter.current().delegate = NotificationDelegate.shared }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(api)
                .tint(.emeraldInk)
        }
    }
}

struct RootView: View {
    @Environment(CareAPI.self) private var api
    @AppStorage("patientId") private var patientId = 0

    var body: some View {
        Group {
            if !api.isSignedIn {
                LoginView()
            } else if let me = api.me {
                if me.patients.isEmpty {
                    NewPatientView(first: true)
                } else {
                    TabView {
                        TodayView(patientId: currentPatient(me))
                            .tabItem { Label("Today", systemImage: "pills") }
                        MedicationsView(patientId: currentPatient(me))
                            .tabItem { Label("Medications", systemImage: "list.bullet.clipboard") }
                        HealthView(patientId: currentPatient(me))
                            .tabItem { Label("Health", systemImage: "heart.text.square") }
                        TeamView(patientId: currentPatient(me))
                            .tabItem { Label("Team", systemImage: "person.2") }
                        SettingsView()
                            .tabItem { Label("Settings", systemImage: "gearshape") }
                    }
                }
            } else {
                ProgressView("Loading…")
                    .task { try? await api.refreshMe() }
            }
        }
    }

    private func currentPatient(_ me: Me) -> Int {
        me.patients.contains(where: { $0.id == patientId }) ? patientId : me.patients[0].id
    }
}
