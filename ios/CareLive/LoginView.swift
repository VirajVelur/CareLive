import SwiftUI

struct LoginView: View {
    @Environment(CareAPI.self) private var api
    @State private var creating = false
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false
    @State private var showServer = false

    var body: some View {
        @Bindable var api = api
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(spacing: 10) {
                        Image(systemName: "cross.case.fill").font(.title2)
                        Text("CareLive").font(.title2.weight(.heavy))
                    }
                    Text("Every dose, who gave it, and when.")
                        .font(.system(size: 34, weight: .heavy)).fixedSize(horizontal: false, vertical: true)
                    Text("Shared with your whole care team, and with your AI agent.")
                        .font(.body)
                    HStack(spacing: 6) {
                        ForEach(Array(["M", "T", "W", "T", "F", "S", "S"].enumerated()), id: \.offset) { i, d in
                            RoundedRectangle(cornerRadius: 8).strokeBorder(.black, lineWidth: 2)
                                .background(RoundedRectangle(cornerRadius: 8).fill(.white.opacity(0.3)))
                                .overlay { if i < 4 { Capsule().fill(Color(red: 1, green: 0.84, blue: 0.88)).overlay(Capsule().stroke(.black, lineWidth: 1.5)).frame(width: 18, height: 9) } else { Text(d).font(.caption.bold()) } }
                                .aspectRatio(1, contentMode: .fit)
                        }
                    }
                    .padding(.top, 8)
                    .accessibilityHidden(true)
                }
                .foregroundStyle(Color(red: 0.016, green: 0.078, blue: 0.051))
                .padding(24)
                .padding(.top, 40)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.emerald)

                VStack(alignment: .leading, spacing: 16) {
                    Picker("", selection: $creating) {
                        Text("Sign in").tag(false)
                        Text("Create account").tag(true)
                    }
                    .pickerStyle(.segmented)

                    if creating {
                        field("Your name") { TextField("", text: $name).textContentType(.name) }
                    }
                    field("Email") {
                        TextField("", text: $email).textContentType(.emailAddress).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                    field("Password") { SecureField("", text: $password).textContentType(creating ? .newPassword : .password) }

                    if let error { Text(error).foregroundStyle(Color.warn).font(.callout.weight(.semibold)) }

                    Button {
                        Task { await submit() }
                    } label: {
                        Text(creating ? "Create account" : "Sign in").font(.headline).frame(maxWidth: .infinity, minHeight: 48)
                    }
                    .buttonStyle(.borderedProminent).tint(.emerald).foregroundStyle(.black)
                    .disabled(busy || email.isEmpty || password.isEmpty)

                    Text("Demo: asha@example.com or ben@example.com, password carelive-demo-2026.")
                        .font(.footnote).foregroundStyle(.secondary)

                    DisclosureGroup("Server", isExpanded: $showServer) {
                        TextField("http://localhost:4100", text: $api.serverURL)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                            .textFieldStyle(.roundedBorder)
                        Text("On a real iPhone, use your Mac's address, like http://192.168.1.20:4100.").font(.footnote).foregroundStyle(.secondary)
                    }
                    .font(.callout)
                }
                .padding(24)
            }
        }
        .ignoresSafeArea(edges: .top)
    }

    private func field<C: View>(_ label: String, @ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.subheadline.weight(.semibold))
            content()
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 10).strokeBorder(.secondary.opacity(0.4), lineWidth: 1.5))
        }
    }

    private func submit() async {
        busy = true; error = nil
        defer { busy = false }
        do {
            if creating { try await api.signup(name: name, email: email, password: password) }
            else { try await api.login(email: email, password: password) }
            password = ""
        } catch { self.error = error.localizedDescription }
    }
}
