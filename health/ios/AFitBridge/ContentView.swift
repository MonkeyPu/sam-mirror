import HealthKit
import SwiftUI

struct ContentView: View {
    @EnvironmentObject var model: SyncModel
    @Environment(\.scenePhase) private var scenePhase
    @State private var showToken = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Mac") {
                    TextField("Host or IP", text: $model.host)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                    HStack {
                        Text("Port")
                        TextField("8787", value: $model.port, format: .number.grouping(.never))
                            .multilineTextAlignment(.trailing)
                            .keyboardType(.numberPad)
                    }
                    HStack {
                        if showToken {
                            TextField("Token (health/data/token.txt)", text: $model.token)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        } else {
                            SecureField("Token (health/data/token.txt)", text: $model.token)
                        }
                        Button(showToken ? "hide" : "show") { showToken.toggle() }
                            .font(.footnote)
                    }
                    Button("Check connection") {
                        Task { await model.checkConnection() }
                    }
                    LabeledContent("Status", value: model.connection)
                    Toggle("Sync automatically when the app is open", isOn: $model.autoSync)
                }

                Section("Apple Health") {
                    if model.healthAvailable {
                        Button(model.authorisationAsked ? "Re-check access" : "Allow Apple Health access") {
                            Task { await model.askForHealthAccess() }
                        }
                    } else {
                        Text("No Health data store on this device.")
                            .foregroundStyle(.secondary)
                    }
                    if let first = model.latest.first {
                        LabeledContent("Newest sample", value: first.start)
                    }
                }

                Section("Latest measurements") {
                    if model.latest.isEmpty {
                        Text("Nothing readable yet. Weight, body fat, lean mass and BMI appear "
                             + "here only if AFit Health (or another app) has actually written "
                             + "them to Apple Health, and they were shared with this app.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(model.latest) { rec in
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(label(for: rec.type))  \(formatted(rec))")
                                    .font(.body.weight(.medium))
                                Text("\(friendly(rec.start)) · \(rec.source)")
                                    .font(.footnote)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }

                Section("Sync") {
                    Button("Sync now") {
                        Task { await model.syncNow(manual: true) }
                    }
                    .disabled(model.busy)
                    LabeledContent("Last sync", value: model.lastSync)
                    if !model.note.isEmpty {
                        Text(model.note)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    Text("iOS will not let this app run whenever it likes: nothing syncs while "
                         + "it is closed or in the background beyond a best-effort refresh. "
                         + "Open it and it syncs.")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("AFit Bridge")
            .onChange(of: scenePhase) { _, phase in
                guard phase == .active, model.autoSync else { return }
                Task {
                    await model.refreshLatest()
                    await model.syncNow()
                }
            }
            .task {
                await model.refreshLatest()
                await model.checkConnection()
            }
        }
    }

    private func label(for identifier: String) -> String {
        HealthCatalog.all.first { $0.identifier.rawValue == identifier }?.label ?? identifier
    }

    private func friendly(_ iso: String) -> String {
        let f = ISO8601DateFormatter()
        guard let d = f.date(from: iso) else { return iso }
        let out = DateFormatter()
        out.dateStyle = .medium
        out.timeStyle = .short
        return out.string(from: d)
    }

    private func formatted(_ rec: HealthRecord) -> String {
        let v = rec.value
        switch rec.type {
        case HKQuantityTypeIdentifier.bodyFatPercentage.rawValue:
            // HealthKit's percent unit is 0…1 in some paths and 0…100 in others
            let pct = v > 0 && v <= 1 ? v * 100 : v
            return String(format: "%.1f %%", pct)
        case HKQuantityTypeIdentifier.bodyMassIndex.rawValue:
            return String(format: "%.1f", v)
        case HKQuantityTypeIdentifier.bodyMass.rawValue, HKQuantityTypeIdentifier.leanBodyMass.rawValue:
            return String(format: "%.1f kg", v)
        default:
            return String(format: "%.1f %@", v, rec.unit)
        }
    }
}
