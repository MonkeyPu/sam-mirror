/* SAM Scanner — the iPhone 13 companion app (Stage 1: prove the TrueDepth depth data).

   The camera side: the front-facing TrueDepth camera, read the way Apple documents it —
   an AVCaptureSession with two outputs on the same device:

     AVCaptureVideoDataOutput   the colour (RGB) frames
     AVCaptureDepthDataOutput   the infrared depth maps, raw (filtering off)

   and an AVCaptureDataOutputSynchronizer so a colour frame and its depth map are handed over
   together, with one timestamp. ARKit is deliberately not used: ARKit's scene depth is not
   available from the front camera, and world tracking has nothing to do with a phone lying on
   a desk. Nothing here touches Face ID — no LocalAuthentication, no face detection, no
   biometric APIs of any kind. The depth map is just a CVPixelBuffer of metres.

   Both outputs stay in the sensor's own landscape orientation and unmirrored, so the colour
   frame and the depth map line up pixel for pixel and the intrinsics describe the same picture.
   The mirror page does the horizontal flip for display only.
*/

import AVFoundation
import CoreImage
import Foundation
import UIKit

struct DepthFrame {
    let seq: Int
    let timestamp: Double
    let rgbW: Int, rgbH: Int
    let depthW: Int, depthH: Int
    let jpeg: Data
    let depth: Data                 // Float16 little-endian, row-major, 0 = no depth
    let fx: Double, fy: Double, cx: Double, cy: Double   // for the depth map's own size
    let accuracy: String
    let validRatio: Double
    let near: Double, far: Double   // metres, valid pixels only
    let lensCenter: [Double]
    let lensTable: [Double]
}

enum CaptureError: LocalizedError {
    case noTrueDepth
    case cannotAddInput
    case cannotAddOutput(String)
    case depthNotFloat32

    var errorDescription: String? {
        switch self {
        case .noTrueDepth:  return "This device has no front TrueDepth camera."
        case .cannotAddInput: return "The TrueDepth camera could not be added to the session."
        case .cannotAddOutput(let which): return "The \(which) output could not be added."
        case .depthNotFloat32: return "The depth map could not be converted to Float32."
        }
    }
}

final class CaptureController: NSObject, AVCaptureDataOutputSynchronizerDelegate {

    let session = AVCaptureSession()
    /// TrueDepth depth maps are emitted at most this often (the Wi-Fi link stays sane).
    var maxFPS: Double = 8

    /// Called with each synced colour + depth frame, on an internal queue.
    var onFrame: ((DepthFrame) -> Void)?
    /// Called with human-readable progress / problem lines.
    var onState: ((String) -> Void)?

    private let sessionQueue = DispatchQueue(label: "sam.capture.session")
    private let frameQueue = DispatchQueue(label: "sam.capture.frames")
    private let videoOutput = AVCaptureVideoDataOutput()
    private let depthOutput = AVCaptureDepthDataOutput()
    private var synchronizer: AVCaptureDataOutputSynchronizer?
    private var running = false
    private var configured = false
    private var seq = 0
    private var lastSent = 0.0
    private var depthSize = CGSize.zero
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    /// depth maps are sent at half resolution: 2×2 averaged, still Float16
    private let depthDownscale = 2

    // MARK: - lifecycle

    func start() {
        sessionQueue.async { [weak self] in
            guard let self else { return }
            do {
                try self.configureIfNeeded()
                if !self.session.isRunning {
                    self.session.startRunning()
                }
                self.running = true
                let msg = String(format: "TrueDepth running · depth %d×%d",
                                 Int(self.depthSize.width), Int(self.depthSize.height))
                self.onState?(msg)
            } catch {
                self.onState?("camera: \(error.localizedDescription)")
            }
        }
    }

    func stop() {
        sessionQueue.async { [weak self] in
            guard let self else { return }
            self.running = false
            if self.session.isRunning { self.session.stopRunning() }
            self.onState?("camera stopped")
        }
    }

    // MARK: - session configuration

    private func configureIfNeeded() throws {
        if configured { return }
        session.beginConfiguration()
        defer { session.commitConfiguration() }

        if session.canSetSessionPreset(.vga640x480) {
            session.sessionPreset = .vga640x480
        }

        // The front TrueDepth camera, not the plain front camera: only this one publishes depth.
        guard let device = AVCaptureDevice.default(.builtInTrueDepthCamera, for: .video, position: .front)
                ?? AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front)
        else { throw CaptureError.noTrueDepth }
        guard device.activeFormat.supportedDepthDataFormats.isEmpty == false else {
            throw CaptureError.noTrueDepth
        }

        let input = try AVCaptureDeviceInput(device: device)
        guard session.canAddInput(input) else { throw CaptureError.cannotAddInput }
        session.addInput(input)

        // pick the biggest depth format the device publishes (640×480 on iPhone 13)
        if let best = device.activeFormat.supportedDepthDataFormats.max(by: { a, b in
            let da = CMVideoFormatDescriptionGetDimensions(a.formatDescription)
            let db = CMVideoFormatDescriptionGetDimensions(b.formatDescription)
            return da.width * da.height < db.width * db.height
        }) {
            try? device.lockForConfiguration()
            device.activeDepthDataFormat = best
            device.unlockForConfiguration()
        }

        // ---- colour
        videoOutput.alwaysDiscardsLateVideoFrames = true
        videoOutput.videoSettings = [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA)
        ]
        videoOutput.setSampleBufferDelegate(nil, queue: nil)
        guard session.canAddOutput(videoOutput) else { throw CaptureError.cannotAddOutput("video") }
        session.addOutput(videoOutput)

        // ---- depth: filtering OFF, we want the raw measurements and do our own filtering
        depthOutput.isFilteringEnabled = false
        depthOutput.alwaysDiscardsLateDepthData = true
        guard session.canAddOutput(depthOutput) else { throw CaptureError.cannotAddOutput("depth") }
        session.addOutput(depthOutput)

        // Both outputs in the sensor's own orientation and unmirrored, so colour ↔ depth align.
        if let c = videoOutput.connection(with: .video) {
            if c.isVideoMirroringSupported {
                c.automaticallyAdjustsVideoMirroring = false
                c.isVideoMirrored = false
            }
        }
        if let dc = depthOutput.connection(with: .depthData) {
            if dc.isVideoMirroringSupported {
                dc.automaticallyAdjustsVideoMirroring = false
                dc.isVideoMirrored = false
            }
        }
        if let active = device.activeDepthDataFormat {
            let d = CMVideoFormatDescriptionGetDimensions(active.formatDescription)
            depthSize = CGSize(width: d.width, height: d.height)
        }

        let sync = AVCaptureDataOutputSynchronizer(dataOutputs: [videoOutput, depthOutput])
        sync.setDelegate(self, queue: frameQueue)
        synchronizer = sync
        configured = true

        onState?("depth format \(depthFormatName(device.activeDepthDataFormat)) · " +
                 "video \(Int(device.activeFormat.formatDescription.dimensions.width))×" +
                 "\(Int(device.activeFormat.formatDescription.dimensions.height))")
    }

    private func depthFormatName(_ f: AVCaptureDevice.Format?) -> String {
        guard let f else { return "—" }
        let sub = CMFormatDescriptionGetMediaSubType(f.formatDescription)
        switch sub {
        case kCVPixelFormatType_DepthFloat16: return "DepthFloat16"
        case kCVPixelFormatType_DepthFloat32: return "DepthFloat32"
        default: return String(format: "0x%08x", sub)
        }
    }

    /// The preview layer for the SwiftUI view, if the caller wants to see the picture.
    func makePreviewLayer() -> AVCaptureVideoPreviewLayer {
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        return layer
    }

    // MARK: - the synced pair

    func dataOutputSynchronizer(_ synchronizer: AVCaptureDataOutputSynchronizer,
                                didOutput collection: AVCaptureSynchronizedDataCollection) {
        guard running else { return }

        let now = CACurrentMediaTime()
        if now - lastSent < 1.0 / maxFPS { return }

        guard let videoData = collection.synchronizedData(for: videoOutput)
                as? AVCaptureSynchronizedSampleBufferData,
              let depthData = collection.synchronizedData(for: depthOutput)
                as? AVCaptureSynchronizedDepthData
        else { return }
        if videoData.sampleBufferWasDropped || depthData.depthDataWasDropped { return }
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(videoData.sampleBuffer) else { return }

        let av = depthData.depthData
        var converted = av
        if av.depthDataType != kCVPixelFormatType_DepthFloat32 {
            guard let c = try? av.converting(toDepthDataType: kCVPixelFormatType_DepthFloat32) else {
                return
            }
            converted = c
        }

        // ---- the depth map, as Float32
        let map = converted.depthDataMap
        CVPixelBufferLockBaseAddress(map, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(map, .readOnly) }
        let dw = CVPixelBufferGetWidth(map), dh = CVPixelBufferGetHeight(map)
        let rowBytes = CVPixelBufferGetBytesPerRow(map)
        guard let base = CVPixelBufferGetBaseAddress(map) else { return }

        // ---- 2×2 average into Float16, with the honest numbers for the header
        let k = depthDownscale
        let ow = dw / k, oh = dh / k
        guard ow > 0, oh > 0 else { return }
        var out = [Float16](repeating: 0, count: ow * oh)
        var valid = 0
        var lo = Float.greatestFiniteMagnitude, hi = 0.0
        var sum = 0.0
        for y in 0..<oh {
            let rowBase = base + (y * k) * rowBytes
            for x in 0..<ow {
                var acc = 0.0
                var n = 0
                for j in 0..<k {
                    let row = rowBase + j * rowBytes
                    for i in 0..<k {
                        let v = row.assumingMemoryBound(to: Float32.self)[x * k + i]
                        if v.isFinite, v > 0, v < 10 {      // 0 and absurd values mean "no depth"
                            acc += Double(v)
                            n += 1
                        }
                    }
                }
                if n > 0 {
                    let avg = acc / Double(n)
                    out[y * ow + x] = Float16(avg)
                    valid += 1
                    sum += avg
                    if avg < lo { lo = avg }
                    if avg > hi { hi = avg }
                }
            }
        }
        let total = ow * oh
        let depthData16 = out.withUnsafeBufferPointer { Data(buffer: $0) }

        // ---- the colour frame, downscaled to 640 px on its long side and JPEG'd
        guard let jpeg = encodeJPEG(pixelBuffer, maxSide: 640) else { return }
        let vw = CVPixelBufferGetWidth(pixelBuffer), vh = CVPixelBufferGetHeight(pixelBuffer)

        // ---- calibration: the intrinsics are published for the reference dimensions, so scale
        // them to the depth map we just built (same aspect) — the consumer needs nothing else.
        var fx = 0.0, fy = 0.0, cx = 0.0, cy = 0.0
        var lensCenter: [Double] = [], lensTable: [Double] = []
        if let calib = converted.cameraCalibrationData {
            let m = calib.intrinsicMatrix                // column-major 3×3
            let refW = Double(calib.intrinsicMatrixReferenceDimensions.width)
            if refW > 0 {
                let s = Double(ow) / refW
                fx = Double(m[0][0]) * s
                fy = Double(m[1][1]) * s
                cx = Double(m[2][0]) * s
                cy = Double(m[2][1]) * s
            }
            let c = calib.lensDistortionCenter
            lensCenter = [Double(c.x), Double(c.y)]
            if let table = calib.lensDistortionLookupTable {
                lensTable = table.withUnsafeBytes { raw in
                    raw.bindMemory(to: Float32.self).map { Double($0) }
                }
            }
        }

        let accuracy: String
        switch converted.depthDataAccuracy {
        case .absolute: accuracy = "absolute"
        case .relative: accuracy = "relative"
        @unknown default: accuracy = "unknown"
        }

        seq += 1
        lastSent = now
        let frame = DepthFrame(
            seq: seq,
            timestamp: CMSampleBufferGetPresentationTimeStamp(videoData.sampleBuffer).seconds,
            rgbW: vw, rgbH: vh,
            depthW: ow, depthH: oh,
            jpeg: jpeg, depth: depthData16,
            fx: fx, fy: fy, cx: cx, cy: cy,
            accuracy: accuracy,
            validRatio: total > 0 ? Double(valid) / Double(total) : 0,
            near: valid > 0 ? lo : 0, far: valid > 0 ? hi : 0,
            lensCenter: lensCenter, lensTable: lensTable
        )
        onFrame?(frame)
    }

    private func encodeJPEG(_ pixelBuffer: CVPixelBuffer, maxSide: Int) -> Data? {
        let image = CIImage(cvPixelBuffer: pixelBuffer)
        let w = image.extent.width, h = image.extent.height
        let scale = min(1, CGFloat(maxSide) / max(w, h))
        let scaled = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        guard let cg = ciContext.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cg).jpegData(compressionQuality: 0.55)
    }
}

// MARK: - the wire format the Mac backend reads

enum FrameCodec {
    /// "SAMS" | uint32 header length | header JSON | JPEG | Float16 depth
    static func encode(_ f: DepthFrame) -> Data {
        var header: [String: Any] = [
            "t": "frame",
            "seq": f.seq,
            "ts": f.timestamp,
            "rgb": ["w": f.rgbW, "h": f.rgbH, "n": f.jpeg.count, "enc": "jpeg"],
            "depth": ["w": f.depthW, "h": f.depthH, "fmt": "f16", "unit": "m",
                      "scale": 1.0, "accuracy": f.accuracy, "downscale": 2],
            "intr": ["fx": f.fx, "fy": f.fy, "cx": f.cx, "cy": f.cy,
                     "w": f.depthW, "h": f.depthH],
            "stats": ["valid": f.validRatio, "near": f.near, "far": f.far],
        ]
        if !f.lensCenter.isEmpty {
            header["lens"] = ["center": f.lensCenter, "table": f.lensTable]
        }
        guard let json = try? JSONSerialization.data(withJSONObject: header) else { return Data() }
        var out = Data("SAMS".utf8)
        var n = UInt32(json.count).bigEndian
        out.append(Data(bytes: &n, count: 4))
        out.append(json)
        out.append(f.jpeg)
        out.append(f.depth)
        return out
    }
}
