import Foundation

struct SyncResult: Decodable {
    let ok: Bool
    let added: Int
    let duplicates: Int
    let rejected: [String]?
    let total: Int?
}

struct PingResult: Decodable {
    let ok: Bool
    let service: String
    let api: Int
}

private struct SyncPayload: Encodable {
    let device: String
    let records: [HealthRecord]
}

enum SyncError: LocalizedError {
    case badConfiguration
    case http(Int, String)
    case transport(String)

    var errorDescription: String? {
        switch self {
        case .badConfiguration: return "Set the Mac's address and the token first."
        case .http(let code, let body):
            return code == 401 ? "The Mac rejected the token." : "Mac answered \(code). \(body)"
        case .transport(let why): return "Can't reach the Mac: \(why)"
        }
    }
}

/// Talks to health/server.py on the Mac. Plain HTTP only on the local network (ATS is
/// opened for local networking only), one bearer token, nothing stored anywhere else.
struct SyncClient {
    let host: String
    let port: Int
    let token: String

    private var base: URL? {
        let h = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !h.isEmpty else { return nil }
        return URL(string: "http://\(h):\(port)")
    }

    private var session: URLSession {
        let cfg = URLSessionConfiguration.ephemeral      // no cache, no cookies, no disk
        cfg.timeoutIntervalForRequest = 12
        cfg.timeoutIntervalForResource = 25
        cfg.waitsForConnectivity = false
        return URLSession(configuration: cfg)
    }

    func ping() async throws -> PingResult {
        guard let base else { throw SyncError.badConfiguration }
        let url = base.appendingPathComponent("health/ping")
        let (data, resp) = try await send(URLRequest(url: url))
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
            throw SyncError.http((resp as? HTTPURLResponse)?.statusCode ?? 0,
                                 String(decoding: data, as: UTF8.self))
        }
        return try JSONDecoder().decode(PingResult.self, from: data)
    }

    func sync(_ records: [HealthRecord], device: String) async throws -> SyncResult {
        guard let base else { throw SyncError.badConfiguration }
        guard !token.isEmpty else { throw SyncError.badConfiguration }
        var req = URLRequest(url: base.appendingPathComponent("health/sync"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONEncoder().encode(SyncPayload(device: device, records: records))
        let (data, resp) = try await send(req)
        guard let http = resp as? HTTPURLResponse else { throw SyncError.http(0, "") }
        guard http.statusCode == 200 else {
            throw SyncError.http(http.statusCode, String(decoding: data, as: UTF8.self))
        }
        return try JSONDecoder().decode(SyncResult.self, from: data)
    }

    private func send(_ req: URLRequest) async throws -> (Data, URLResponse) {
        do {
            return try await session.data(for: req)
        } catch {
            throw SyncError.transport(error.localizedDescription)
        }
    }
}
