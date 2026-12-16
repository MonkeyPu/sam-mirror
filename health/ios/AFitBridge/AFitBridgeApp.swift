import SwiftUI

@main
struct AFitBridgeApp: App {
    @StateObject private var model = SyncModel()

    var body: some Scene {
        WindowGroup {
            ContentView().environmentObject(model)
        }
    }
}
