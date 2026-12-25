// Private signed-App probe. Return the WindowServer timestamp of each first
// matching marker. Never return a screenshot or sample other windows.
import ScreenCaptureKit
import CoreGraphics
import Foundation

private struct Target: Decodable {
    let pid: Int32
    let window: CGWindowID
    let display: CGDirectDisplayID
    let x, y, width, height: Double
    let patterns: [String]
}

private let timebase: Double = {
    var scale = mach_timebase_info_data_t()
    mach_timebase_info(&scale)
    return Double(scale.numer) / Double(scale.denom) / 1_000_000
}()

private func fail(_ reason: String) -> Never {
    FileHandle.standardError.write(Data((reason + "\n").utf8))
    exit(1)
}

private final class Markers: NSObject, SCStreamOutput, SCStreamDelegate {
    let codes: Set<Int>
    let count: Int
    var frames = 0
    var previous: Double?
    var skipped = 0
    var seen = [String: [String: Double]]()
    let complete = DispatchSemaphore(value: 0)
    init(_ patterns: [String]) {
        count = patterns[0].count
        codes = Set(patterns.compactMap { Int($0, radix: 2) })
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fail("ScreenCaptureKit stopped: \((error as NSError).code)")
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let data = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]], let info = data.first,
              let status = info[.status] as? Int, status == SCFrameStatus.complete.rawValue,
              let ticks = info[.displayTime] as? UInt64, ticks > 0,
              let image = sample.imageBuffer,
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { skipped += 1; return }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(image) else { return }
        let now = Double(ticks) * timebase
        guard now > (previous ?? 0) else { skipped += 1; return }
        let stride = CVPixelBufferGetBytesPerRow(image)
        let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
        // Two identical rows across all two-cell bars, using the same
        // thresholds and original marker bits as Electron's pixel probe.
        func row(_ y: Int) -> Int? {
            let line = base.advanced(by: y * stride).assumingMemoryBound(to: UInt8.self)
            var code = 0
            for i in 0..<count {
                let x = (2 * i + 1) * width / (2 * count) * 4
                let b = line[x], g = line[x + 1], r = line[x + 2]
                code <<= 1
                if min(b, g, r) >= 190 { code |= 1 }
                else if max(b, g, r) > 60 { return nil }
            }
            return code
        }
        for y in 0..<max(0, height - 2) {
            if let code = row(y), codes.contains(code), seen[String(code)] == nil, row(y + 2) == code {
                var result = ["display": now]
                if let previous { result["previous"] = previous }
                seen[String(code)] = result
                if seen.count == codes.count { complete.signal() }
            }
        }
        previous = now
        frames += 1
        if frames == 1 { print("ready") }
    }
}

@main struct WindowServerProbe {
    static func main() async throws {
        setbuf(stdout, nil)
        guard CGPreflightScreenCaptureAccess() else { fail("Screen Recording permission unavailable") }
        let target = try JSONDecoder().decode(Target.self, from: Data(CommandLine.arguments[1].utf8))
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let rect = CGRect(x: target.x, y: target.y, width: target.width, height: target.height)
        guard let window = content.windows.first(where: {
            $0.windowID == target.window && $0.owningApplication?.processID == target.pid
        }), let display = content.displays.first(where: { $0.displayID == target.display }),
              display.frame.contains(rect), window.frame.contains(rect), !rect.isEmpty,
              !target.patterns.isEmpty else { fail("Private window and marker area not on the specified display") }
        let filter = SCContentFilter(display: display, including: [window])
        let config = SCStreamConfiguration()
        config.sourceRect = rect.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
        config.width = Int(ceil(rect.width))
        config.height = Int(ceil(rect.height))
        config.showsCursor = false
        config.minimumFrameInterval = .zero
        config.pixelFormat = kCVPixelFormatType_32BGRA
        let queue = DispatchQueue(label: "agentmux.private.markers")
        let markers = Markers(target.patterns)
        let stream = SCStream(filter: filter, configuration: config, delegate: markers)
        try stream.addStreamOutput(markers, type: .screen, sampleHandlerQueue: queue)
        try await stream.startCapture()
        while let command = readLine() {
            if command == "clock" { print(Double(mach_absolute_time()) * timebase) }
            else if command == "finish" {
                // An Electron callback can precede the last displayed frame.
                // Drain outside the key burst, never change dispatch cadence.
                _ = markers.complete.wait(timeout: .now() + .milliseconds(250))
                try await stream.stopCapture()
                try queue.sync {
                    let result: [String: Any] = ["frames": markers.frames, "skipped": markers.skipped, "seen": markers.seen]
                    print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
                }
            } else if command == "close" { return }
        }
        try? await stream.stopCapture()
    }
}
