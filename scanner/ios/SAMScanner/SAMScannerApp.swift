/* SAM Scanner — the iPhone 13's TrueDepth camera as SAM's scanner head (Stage 1).

   Hold the phone so its TrueDepth camera looks at the object, open SAM → Scanner on the Mac,
   and this app streams colour + depth to it over the local Wi-Fi. The Mac does the thinking;
   this app only captures and sends.
*/

import AVFoundation
import SwiftUI

@main
struct SAMScannerApp: App {
    @StateObject private var model = ScannerModel()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
                .onAppear { model.begin() }
        }
    }
}

struct ContentView: View {
    @EnvironmentObject var model: ScannerModel
    @State private var manual = ""

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            VStack(spacing: 14) {
                header
                preview
                stats
                controls
                manualEntry
                Spacer(minLength: 0)
            }
            .padding(18)
        }
    }

    private var header: some View {
        VStack(spacing: 6) {
            Text("SAM SCANNER")
                .font(.system(size: 13, weight: .semibold, design: .rounded))
                .tracking(3)
                .foregroundStyle(Color(red: 0.41, green: 0.95, blue: 1))
            HStack(spacing: 7) {
                Circle()
                    .fill(dotColour)
                    .frame(width: 8, height: 8)
                Text(model.line)
                    .font(.system(size: 13))
                    .foregroundStyle(.white.opacity(0.8))
                    .multilineTextAlignment(.center)
            }
            Text(model.cameraLine)
                .font(.system(size: 11))
                .foregroundStyle(.white.opacity(0.45))
        }
    }

    private var dotColour: Color {
        switch model.link {
        case .connected: return Color(red: 0.41, green: 0.95, blue: 1)
        case .connecting: return .yellow
        case .searching: return .orange
        case .offline: return .red
        }
    }

    private var preview: some View {
        CameraPreview(layer: model.capture.makePreviewLayer())
            .frame(height: 260)
            .clipShape(RoundedRectangle(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).stroke(.white.opacity(0.12)))
    }

    private var stats: some View {
        VStack(spacing: 6) {
            row("depth", model.depthSize)
            row("frames sent", "\(model.frames)")
            row("rate", String(format: "%.1f fps", model.fps))
            row("valid depth", String(format: "%.0f %%", model.validPct))
            row("range", model.range)
        }
        .padding(14)
        .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 16))
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack {
            Text(k.uppercased())
                .font(.system(size: 10, weight: .medium))
                .tracking(1.6)
                .foregroundStyle(.white.opacity(0.45))
            Spacer()
            Text(v)
                .font(.system(size: 13, weight: .medium, design: .monospaced))
                .foregroundStyle(.white.opacity(0.9))
        }
    }

    private var controls: some View {
        HStack(spacing: 10) {
            Button {
                model.streaming ? model.stop() : model.start()
            } label: {
                Text(model.streaming ? "STOP" : "START STREAMING")
                    .font(.system(size: 12, weight: .semibold))
                    .tracking(1.6)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
            }
            .background(Color(red: 0.41, green: 0.95, blue: 1).opacity(model.link == .connected ? 0.18 : 0.06),
                        in: RoundedRectangle(cornerRadius: 14))
            .foregroundStyle(Color(red: 0.41, green: 0.95, blue: 1))
            .disabled(model.link != .connected)

            Button {
                model.begin()
            } label: {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 15, weight: .semibold))
                    .padding(.vertical, 14)
                    .padding(.horizontal, 18)
            }
            .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 14))
            .foregroundStyle(.white)
        }
    }

    private var manualEntry: some View {
        HStack(spacing: 8) {
            TextField("mac.local:8000", text: $manual)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .keyboardType(.URL)
                .font(.system(size: 12, design: .monospaced))
                .padding(10)
                .background(Color.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
            Button("Connect") {
                let parts = manual.split(separator: ":")
                guard let h = parts.first else { return }
                let p = parts.count > 1 ? (Int(parts[1]) ?? 8000) : 8000
                model.connect(host: String(h), port: p)
            }
            .font(.system(size: 12, weight: .semibold))
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(Color.white.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
            .foregroundStyle(.white)
        }
    }
}

/// The live picture from the TrueDepth camera, so you can see what it is looking at.
struct CameraPreview: UIViewRepresentable {
    let layer: AVCaptureVideoPreviewLayer

    func makeUIView(context: Context) -> PreviewView {
        let v = PreviewView()
        v.backgroundColor = .black
        layer.frame = v.bounds
        layer.videoGravity = .resizeAspect
        v.layer.addSublayer(layer)
        v.preview = layer
        return v
    }

    func updateUIView(_ uiView: PreviewView, context: Context) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        uiView.preview?.frame = uiView.bounds
        CATransaction.commit()
    }

    final class PreviewView: UIView {
        var preview: AVCaptureVideoPreviewLayer?
        override func layoutSubviews() {
            super.layoutSubviews()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            preview?.frame = bounds
            CATransaction.commit()
        }
    }
}
