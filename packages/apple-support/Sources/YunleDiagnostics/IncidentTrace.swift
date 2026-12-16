import Foundation

/// Never retain the MetricKit payload, image names, memory addresses or third-party frames.
struct IncidentTrace: Sendable {
    let image: UUID
    let offsets: [Int]

    static func extract(_ data: Data, executable: String, crash: Bool) -> Self? {
        typealias Object = [String: Any]
        guard !executable.isEmpty, data.count <= 2_097_152,
              let root = try? JSONSerialization.jsonObject(with: data) as? Object,
              let stacks = (root["callStackTree"] as? Object ?? root)["callStacks"] as? [Object] else { return nil }
        let attributed = stacks.first { $0["threadAttributed"] as? Bool == true }
        guard let stack = attributed ?? (!crash || stacks.count == 1 ? stacks.first : nil),
              let roots = stack["callStackRootFrames"] as? [Object] else { return nil }
        func hottest(_ frames: [Object]) -> Object? {
            frames.max { ($0["sampleCount"] as? Int ?? 0) < ($1["sampleCount"] as? Int ?? 0) }
        }
        var current = hottest(roots)
        var image: UUID?
        var offsets: [Int] = []
        for _ in 0..<128 {
            guard let frame = current else { break }
            current = hottest(frame["subFrames"] as? [Object] ?? [])
            guard frame["binaryName"] as? String == executable,
                  let value = frame["binaryUUID"] as? String, let uuid = UUID(uuidString: value),
                  image == nil || image == uuid,
                  let offset = frame["offsetIntoBinaryTextSegment"] as? Int,
                  (1..<0x10000000).contains(offset) else { continue }
            image = uuid
            offsets.append(offset)
            if offsets.count == 3 { break }
        }
        guard let image else { return nil }
        return IncidentTrace(image: image, offsets: offsets)
    }
}
