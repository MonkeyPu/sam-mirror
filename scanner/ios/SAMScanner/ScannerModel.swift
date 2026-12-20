/* SAM Scanner — the glue: the camera, the stream, and what the screen says about them. */

import Foundation
import SwiftUI

@MainActor
final class ScannerModel: ObservableObject {

    @Published var link = StreamClient.State.searching
    @Published var line = "looking for SAM on this Wi-Fi…"
    @Published var cameraLine = "camera idle"
    @Published var streaming = false
    @Published var frames = 0
    @Published var fps: Double = 0
    @Published var depthSize = "—"
    @Published var validPct: Double = 0
    @Published var range = "—"
    @Published var hostLine = ""

    let capture = CaptureController()
    private let client = StreamClient()
    private var stamps: [Double] = []

    init() {
        capture.onState = { [weak self] msg in
            DispatchQueue.main.async { self?.cameraLine = msg }
        }
        capture.onFrame = { [weak self] frame in
            guard let self else { return }
            self.client.send(frame: frame)
            DispatchQueue.main.async { self?.note(frame) }
        }
        client.onState = { [weak self] state, text in
            DispatchQueue.main.async {
                self?.link = state
                self?.line = text
                self?.hostLine = text
                if state == .connected && self?.streaming == true { self?.capture.start() }
            }
        }
        client.onCommand = { [weak self] cmd in
            DispatchQueue.main.async {
                switch cmd {
                case "start": self?.start()
                case "stop":  self?.stop()
                default: break
                }
            }
        }
    }

    func begin() {
        client.start()
    }

    func connect(host: String, port: Int) {
        client.connect(host: host, port: port)
    }

    func start() {
        streaming = true
        frames = 0
        stamps.removeAll()
        capture.start()
    }

    func stop() {
        streaming = false
        capture.stop()
    }

    private func note(_ f: DepthFrame) {
        frames += 1
        depthSize = "\(f.depthW)×\(f.depthH)"
        validPct = f.validRatio * 100
        range = f.near > 0 ? String(format: "%.2f – %.2f m", f.near, f.far) : "no valid depth"
        let now = Date().timeIntervalSince1970
        stamps.append(now)
        if stamps.count > 16 { stamps.removeFirst() }
        if let a = stamps.first, stamps.count > 1, now > a {
            fps = Double(stamps.count - 1) / (now - a)
        }
    }
}
