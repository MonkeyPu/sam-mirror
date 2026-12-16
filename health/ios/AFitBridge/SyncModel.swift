import Foundation
import HealthKit
import SwiftUI
import UIKit

/// The whole state of the app: what access looks like, what Health holds, what the Mac said.
@MainActor
final class SyncModel: ObservableObject {
    @AppStorage("host") var host: String = "192.168.1.38"
    @AppStorage("port") var port: Int = 8787
    @AppStorage("token") var token: String = ""
    @AppStorage("autoSync") var autoSync: Bool = true

    @Published var authorisationAsked = false
    @Published var latest: [HealthRecord] = []
    @Published var connection = "not checked"
    @Published var lastSync = "never"
    @Published var note = ""
    @Published var busy = false

    private let store = HKHealthStore()
    private var lastSyncDate: Date?

    private var client: SyncClient { SyncClient(host: host, port: port, token: token) }

    var healthAvailable: Bool { HealthReader.available }

    // MARK: access

    func askForHealthAccess() async {
        do {
            try await HealthReader.requestAccess(store: store)
            authorisationAsked = true
            note = "Access sheet answered. HealthKit never says which items were allowed — "
                 + "anything missing below is either not written or not shared."
        } catch {
            note = error.localizedDescription
        }
        await refreshLatest()
    }

    func refreshLatest() async {
        guard healthAvailable else { return }
        let recs = await HealthReader.latest(store: store)
        latest = recs.sorted { $0.start > $1.start }
    }

    // MARK: connection

    func checkConnection() async {
        do {
            let p = try await client.ping()
            connection = p.ok ? "Mac reachable (api \(p.api))" : "Mac answered oddly"
        } catch {
            connection = error.localizedDescription
        }
    }

    // MARK: sync

    /// Sends everything HealthKit has that the Mac has not been told about yet. The Mac
    /// deduplicates by sample UUID as well, so a double send costs nothing.
    func syncNow(manual: Bool = false) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        if !authorisationAsked { await askForHealthAccess() }

        let since = lastSyncDate ?? Calendar.current.date(byAdding: .day, value: -30, to: Date())
        var records = await HealthReader.since(store: store, since ?? Date(), limit: 300)
        if records.isEmpty {                       // nothing recent: send the newest of each type
            records = await HealthReader.latest(store: store)
        }
        guard !records.isEmpty else {
            note = "Health has nothing to send for these types yet."
            await refreshLatest()
            return
        }
        do {
            let res = try await client.sync(records, device: UIDevice.current.name)
            lastSyncDate = Date()
            lastSync = Self.stamp.string(from: Date())
            connection = "Mac reachable"
            note = "Sent \(records.count) — \(res.added) new, \(res.duplicates) already there"
                 + (res.rejected?.isEmpty == false ? ", rejected: " + (res.rejected ?? []).joined(separator: "; ") : "")
                 + (res.total.map { " (Mac holds \($0))" } ?? "")
        } catch {
            note = error.localizedDescription
            if manual { connection = error.localizedDescription }
        }
        await refreshLatest()
    }

    private static let stamp: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .short
        f.timeStyle = .medium
        return f
    }()
}
