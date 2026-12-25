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
    private var remaining: Set<Int>
    private var offsets: [Int] = []
    private var columns = 0
    let count: Int
    var frames = 0
    private var previous: (display: Double, callback: Double, work: Double, skipped: Int, idle: Int)?
    var idle = 0
    var maxWorkMs = 0.0
    var skipped = 0
    var seen = [Int: [String: Double]]()
    let complete = DispatchSemaphore(value: 0)
    init(_ patterns: [String]) {
        count = patterns[0].count
        remaining = Set(patterns.compactMap { Int($0, radix: 2) })
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fail("ScreenCaptureKit stopped: \((error as NSError).code)")
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        let callback = Double(mach_absolute_time()) * timebase
        guard type == .screen, sample.isValid,
              let data = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]], let info = data.first,
              let status = info[.status] as? Int else { skipped += 1; return }
        if status == SCFrameStatus.idle.rawValue { idle += 1 }
        guard status == SCFrameStatus.complete.rawValue,
              let ticks = info[.displayTime] as? UInt64, ticks > 0,
              let image = sample.imageBuffer,
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { skipped += 1; return }
        let now = Double(ticks) * timebase
        guard let base = CVPixelBufferGetBaseAddress(image), now > (previous?.display ?? 0) else {
            CVPixelBufferUnlockBaseAddress(image, .readOnly)
            skipped += 1
            return
        }
        scan(image, base, now, callback)
        CVPixelBufferUnlockBaseAddress(image, .readOnly)
        let work = Double(mach_absolute_time()) * timebase - callback
        maxWorkMs = max(maxWorkMs, work)
        previous = (now, callback, work, skipped, idle)
        frames += 1
        if frames == 1 { print("ready") }
    }

    private func scan(_ image: CVPixelBuffer, _ base: UnsafeMutableRawPointer, _ now: Double, _ callback: Double) {
        guard !remaining.isEmpty else { return }
        let stride = CVPixelBufferGetBytesPerRow(image)
        let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
        // Derive sampling points once for each actual buffer size.
        if columns != width {
            offsets = (0..<count).map { (2 * $0 + 1) * width / (2 * count) * 4 }
            columns = width
        }
        // Two identical rows across all two-cell bars, using the same
        // thresholds and original marker bits as Electron's pixel probe.
        func row(_ y: Int) -> Int? {
            let line = base.advanced(by: y * stride).assumingMemoryBound(to: UInt8.self)
            var code = 0
            for x in offsets {
                let b = line[x], g = line[x + 1], r = line[x + 2]
                code <<= 1
                if min(b, g, r) >= 190 { code |= 1 }
                else if max(b, g, r) > 60 { return nil }
            }
            return code
        }
        for y in 0..<max(0, height - 2) {
            guard let code = row(y), remaining.contains(code), row(y + 2) == code else { continue }
            // Keep native timing for each first match only. Idle notifications
            // are evidence about the stream, never substitute display frames.
            var hit = ["display": now, "callbackMinusDisplayMs": callback - now]
            if let previous {
                hit["previous"] = previous.display
                hit["callbackGapMs"] = callback - previous.callback
                hit["previousWorkMs"] = previous.work
                let unchanged = idle - previous.idle
                hit["idle"] = Double(unchanged)
                hit["otherSkipped"] = Double(skipped - previous.skipped - unchanged)
            }
            seen[code] = hit
            remaining.remove(code)
            if remaining.isEmpty { complete.signal(); break }
        }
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
        let queue = DispatchQueue(label: "agentmux.private.markers", qos: .userInteractive,
                                  autoreleaseFrequency: .workItem)
        let markers = Markers(target.patterns)
        let stream = SCStream(filter: filter, configuration: config, delegate: markers)
        try stream.addStreamOutput(markers, type: .screen, sampleHandlerQueue: queue)
        try await stream.startCapture()
        while let command = readLine() {
            if command == "clock" { print(Double(mach_absolute_time()) * timebase) }
            else if command == "finish" {
                // An Electron callback can precede the last displayed frame.
                // Drain outside the key burst, never change dispatch cadence.
                let complete = markers.complete, deadline = DispatchTime.now() + .milliseconds(250)
                await withCheckedContinuation { done in
                    DispatchQueue.global().async {
                        _ = complete.wait(timeout: deadline)
                        done.resume()
                    }
                }
                try await stream.stopCapture()
                try queue.sync {
                    let seen = Dictionary(uniqueKeysWithValues: markers.seen.map { (String($0.key), $0.value) })
                    let result: [String: Any] = ["frames": markers.frames, "skipped": markers.skipped, "seen": seen,
                                                "idle": markers.idle, "maxWorkMs": markers.maxWorkMs]
                    print(String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self))
                }
            } else if command == "close" { return }
        }
        try? await stream.stopCapture()
    }
}
