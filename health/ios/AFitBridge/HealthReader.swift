import Foundation
import HealthKit

/// One measurement exactly as HealthKit reported it. A type with no sample is simply absent
/// from the array — never a zero, never a guess. `value` is in the unit below it, and the
/// Mac store converts it to the canonical unit and rejects anything impossible.
struct HealthRecord: Codable, Identifiable, Hashable {
    let id: String           // the HealthKit sample UUID, so a re-send is recognised
    let type: String         // HKQuantityTypeIdentifier*, e.g. HKQuantityTypeIdentifierBodyMass
    let value: Double
    let unit: String
    let start: String        // ISO 8601 with offset
    let end: String
    let source: String       // the app that wrote it, e.g. "AFit Health"
    let device: String?
}

struct HealthType {
    let identifier: HKQuantityTypeIdentifier
    let unit: HKUnit
    let label: String
}

enum HealthCatalog {
    /// The four that matter for the scale, in the order the mirror shows them.
    static let priority: [HealthType] = [
        HealthType(identifier: .bodyMass, unit: .gramUnit(with: .kilo), label: "Weight"),
        HealthType(identifier: .bodyFatPercentage, unit: .percent(), label: "Body fat"),
        HealthType(identifier: .leanBodyMass, unit: .gramUnit(with: .kilo), label: "Lean mass"),
        HealthType(identifier: .bodyMassIndex, unit: .count(), label: "BMI"),
    ]

    /// Other types a scale or the phone may have written. Read too, so the mirror can show
    /// them if they turn up; each one that is empty simply stays empty.
    static let extras: [HealthType] = [
        HealthType(identifier: .height, unit: .meterUnit(with: .centi), label: "Height"),
        HealthType(identifier: .waistCircumference, unit: .meterUnit(with: .centi), label: "Waist"),
        HealthType(identifier: .bodyTemperature, unit: .degreeCelsius(), label: "Temperature"),
        HealthType(identifier: .heartRate, unit: HKUnit.count().unitDivided(by: .minute()), label: "Heart rate"),
        HealthType(identifier: .restingHeartRate, unit: HKUnit.count().unitDivided(by: .minute()), label: "Resting HR"),
        HealthType(identifier: .stepCount, unit: .count(), label: "Steps"),
        HealthType(identifier: .vo2Max,
                   unit: HKUnit.literUnit(with: .milli)
                       .unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .minute())),
                   label: "VO2 max"),
    ]

    static var all: [HealthType] { priority + extras }
}

enum HealthReaderError: LocalizedError {
    case unavailable
    var errorDescription: String? {
        switch self {
        case .unavailable: return "This device has no Health data store."
        }
    }
}

/// HealthKit reads. Every function returns [] both when the user said no and when there is
/// simply nothing there — HealthKit will not tell a reader which, so the app never claims
/// "denied"; it says "no data".
enum HealthReader {
    static var available: Bool { HKHealthStore.isHealthDataAvailable() }

    private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    static func requestAccess(store: HKHealthStore) async throws {
        guard available else { throw HealthReaderError.unavailable }
        let read = Set(HealthCatalog.all.compactMap {
            HKObjectType.quantityType(forIdentifier: $0.identifier)
        })
        try await store.requestAuthorization(toShare: [], read: read)
    }

    /// The newest sample of every type that has one.
    static func latest(store: HKHealthStore) async -> [HealthRecord] {
        var out: [HealthRecord] = []
        for t in HealthCatalog.all {
            let samples = await query(store: store, type: t, predicate: nil,
                                      limit: 1, ascending: false)
            if let rec = samples.compactMap({ record(from: $0, type: t) }).first {
                out.append(rec)
            }
        }
        return out
    }

    /// Everything newer than `date` (used to send only what the Mac has not seen).
    static func since(store: HKHealthStore, _ date: Date, limit: Int = 200) async -> [HealthRecord] {
        var out: [HealthRecord] = []
        let predicate = HKQuery.predicateForSamples(withStart: date, end: nil, options: .strictStartDate)
        for t in HealthCatalog.all {
            let samples = await query(store: store, type: t, predicate: predicate,
                                      limit: limit, ascending: true)
            out.append(contentsOf: samples.compactMap { record(from: $0, type: t) })
        }
        return out.sorted { $0.start < $1.start }
    }

    /// Full history of one type, newest first — for a first sync of a scale nobody has
    /// touched in a while.
    static func history(store: HKHealthStore, type: HealthType, limit: Int = 200) async -> [HealthRecord] {
        let samples = await query(store: store, type: type, predicate: nil,
                                  limit: limit, ascending: false)
        return samples.compactMap { record(from: $0, type: type) }
    }

    private static func query(store: HKHealthStore, type: HealthType, predicate: NSPredicate?,
                              limit: Int, ascending: Bool) async -> [HKSample] {
        guard let quantityType = HKObjectType.quantityType(forIdentifier: type.identifier)
        else { return [] }
        return await withCheckedContinuation { (cont: CheckedContinuation<[HKSample], Never>) in
            let sort = [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: ascending)]
            let q = HKSampleQuery(sampleType: quantityType, predicate: predicate,
                                  limit: limit, sortDescriptors: sort) { _, samples, _ in
                cont.resume(returning: samples ?? [])
            }
            store.execute(q)
        }
    }

    private static func record(from sample: HKSample, type: HealthType) -> HealthRecord? {
        guard let q = sample as? HKQuantitySample else { return nil }
        let v = q.quantity.doubleValue(for: type.unit)
        guard v.isFinite else { return nil }
        return HealthRecord(id: q.uuid.uuidString,
                            type: type.identifier.rawValue,
                            value: v,
                            unit: type.unit.unitString,
                            start: iso.string(from: q.startDate),
                            end: iso.string(from: q.endDate),
                            source: q.sourceRevision.source.name,
                            device: q.device?.name)
    }
}
