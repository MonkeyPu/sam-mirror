/* SAM Scanner — finding the Mac and streaming to it.

   Discovery: Bonjour, the service _samscan._tcp the Mac backend advertises with dns-sd.
   Transport: one WebSocket (URLSessionWebSocketTask) to ws://<mac>:8000/ws?role=iphone.
   Text messages are JSON (hello, commands from the mirror); binary messages are frames
   (FrameCodec). Frames are dropped, never queued, when the link is busy.
*/

import Foundation
import Network

final class StreamClient: NSObject, URLSessionWebSocketDelegate, NetServiceDelegate {

    enum State: String { case searching, connecting, connected, offline }

    var onState: ((State, String) -> Void)?
    /// a command from the mirror page: "start", "stop", "reset"
    var onCommand: ((String) -> Void)?

    private var browser: NWBrowser?
    private var resolvers: [NetService] = []
    private var task: URLSessionWebSocketTask?
    private var host: String?
    private var port: Int = 0
    private var reconnectAt: Double = 0
    private var sending = false
    private var open = false

    private lazy var session: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.waitsForConnectivity = false
        cfg.timeoutIntervalForRequest = 10
        return URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }()

    // MARK: - discovery

    func start() {
        if browser != nil { return }
        let params = NWParameters()
        params.includePeerToPeer = true
        let b = NWBrowser(for: .bonjour(type: "_samscan._tcp", domain: "local."), using: params)
        b.browseResultsChangedHandler = { [weak self] results, _ in
            for r in results {
                if case let .service(name, type, domain, _) = r.endpoint {
                    self?.resolve(name: name, type: type, domain: domain)
                }
            }
        }
        b.stateUpdateHandler = { [weak self] state in
            if case .failed = state { self?.onState?(.offline, "Bonjour search failed") }
        }
        b.start(queue: .main)
        browser = b
        onState?(.searching, "looking for SAM on this Wi-Fi…")
    }

    private func resolve(name: String, type: String, domain: String) {
        if resolvers.contains(where: { $0.name == name }) { return }
        let s = NetService(domain: domain, type: type, name: name)
        s.delegate = self
        s.resolve(withTimeout: 5)
        resolvers.append(s)
    }

    func netServiceDidResolveAddress(_ sender: NetService) {
        guard let h = sender.hostName, sender.port > 0 else { return }
        resolvers.removeAll { $0 === sender }
        connect(host: h, port: sender.port)
    }

    func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
        resolvers.removeAll { $0 === sender }
    }

    // MARK: - connection

    func connect(host: String, port: Int) {
        if open, self.host == host, self.port == port { return }
        self.host = host
        self.port = port
        closeSocket()
        guard let url = URL(string: "ws://\(host):\(port)/ws?role=iphone") else { return }
        onState?(.connecting, "connecting to \(host)…")
        let t = session.webSocketTask(with: url)
        t.maximumMessageSize = 8 * 1024 * 1024
        task = t
        t.resume()
        receive()
        send(hello())
    }

    func disconnect() {
        closeSocket()
        onState?(.searching, "looking for SAM on this Wi-Fi…")
    }

    private func closeSocket() {
        open = false
        sending = false
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
    }

    private func hello() -> String {
        let info: [String: Any] = [
            "t": "hello",
            "role": "iphone",
            "device": "iPhone (TrueDepth)",
            "depth": "AVCaptureDepthDataOutput",
            "app": "SAMScanner 1.0",
        ]
        let data = (try? JSONSerialization.data(withJSONObject: info)) ?? Data()
        return String(data: data, encoding: .utf8) ?? "{\"t\":\"hello\"}"
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didOpenWithProtocol `protocol`: String?) {
        open = true
        onState?(.connected, "connected to SAM at \(host ?? "?")")
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        open = false
        sending = false
        onState?(.searching, "connection closed — searching again…")
        scheduleReconnect()
    }

    private func scheduleReconnect() {
        let now = Date().timeIntervalSince1970
        if now < reconnectAt { return }
        reconnectAt = now + 2
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self, !self.open, let h = self.host, self.port > 0 else { return }
            self.connect(host: h, port: self.port)
        }
    }

    private func receive() {
        task?.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let msg):
                switch msg {
                case .string(let s):
                    if let data = s.data(using: .utf8),
                       let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                       let t = obj["t"] as? String {
                        if t == "command", let cmd = obj["cmd"] as? String {
                            self.onCommand?(cmd)
                        }
                    }
                case .data:
                    break
                @unknown default:
                    break
                }
                self.receive()
            case .failure:
                self.open = false
                self.sending = false
                self.onState?(.searching, "lost the Mac — searching again…")
                self.scheduleReconnect()
            }
        }
    }

    // MARK: - sending

    private func send(_ text: String) {
        task?.send(.string(text)) { _ in }
    }

    /// One frame, as one binary message. If the previous one is still going out, this one is
    /// dropped — a stale depth map is worth nothing. Encoding happens on the caller's queue,
    /// the socket is only touched on the main queue.
    func send(frame: DepthFrame) {
        let data = FrameCodec.encode(frame)
        guard !data.isEmpty else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.open, !self.sending, let t = self.task else { return }
            self.sending = true
            t.send(.data(data)) { [weak self] error in
                DispatchQueue.main.async {
                    self?.sending = false
                    if error != nil {
                        self?.onState?(.searching, "send failed — searching again…")
                    }
                }
            }
        }
    }
}
