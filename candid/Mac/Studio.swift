import Foundation

struct Problem: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

// Use trusted local binaries and literal arguments, including when running from Finder.
@discardableResult
func run(_ tool: String, _ args: [String]) throws -> Data {
    let fm = FileManager.default
    let candidates = tool == "Blender" ? [blenderPath] : ["/opt/homebrew/bin/", "/usr/local/bin/", "/usr/bin/"].map { $0 + tool }
    guard let path = candidates.first(where: fm.isExecutableFile) else {
        throw Problem("Missing \(tool). Install FFmpeg with Homebrew and try again.")
    }
    let process = Process(), pipe = Pipe()
    let log = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    guard fm.createFile(atPath: log.path, contents: nil) else { throw Problem("Cannot create diagnostic log.") }
    defer { try? fm.removeItem(at: log) }
    let file = try FileHandle(forWritingTo: log)
    defer { try? file.close() }
    process.executableURL = URL(fileURLWithPath: path)
    process.arguments = args
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = pipe
    process.standardError = file
    try process.run()
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else {
        let details = (try? String(contentsOf: log, encoding: .utf8)) ?? ""
        throw Problem("\(tool) failed. \(details.suffix(600))")
    }
    return data
}

struct Source: Codable, Equatable {
    let url: URL
    let width, height, channels, rate, scale: Int
    let timecode: Double
    let still: Bool
    var fps: Double { Double(rate) / Double(scale) }
    var title: String { url.deletingPathExtension().lastPathComponent }

    static let images = ["png","jpg","jpeg","tif","tiff"]
    static let extensions = images + ["mov","mp4","m4v"]

    static func origin(_ text: String?, fps: Double) throws -> Double {
        guard let text else { return 0 }
        let fields = text.split(whereSeparator: { $0 == ":" || $0 == ";" }).compactMap { Int($0) }
        guard fields.count == 4 else { throw Problem("Unrecognized source timecode \(text).") }
        let minutes = fields[0] * 60 + fields[1]
        let nominal = Int(fps.rounded())
        let dropped = text.contains(";") ? (minutes - minutes / 10) * (nominal / 15) : 0
        return Double((minutes * 60 + fields[2]) * nominal + fields[3] - dropped) / fps
    }
}

// The internal studio uses a 30 fps edit clock, with an exclusive out point.
struct Shot: Identifiable, Codable, Equatable {
    var id = UUID()
    let source: Source
    let length: Int
    var start, end: Int
    var note = ""
    var fill = true
    var duration: Int { end - start }

    static func load(_ file: URL) throws -> Shot {
        let ext = file.pathExtension.lowercased()
        guard Source.extensions.contains(ext) else { throw Problem("Unsupported file \(file.lastPathComponent).") }
        let still = Source.images.contains(ext)
        let fields = "stream=codec_type,width,height,r_frame_rate,duration,channels:stream_tags=timecode:stream_side_data=rotation:format=duration:format_tags=timecode"
        let data = try run("ffprobe", ["-v","error","-show_entries",fields,"-of","json",file.path])
        typealias Map = [String: Any]
        let info = try JSONSerialization.jsonObject(with: data) as? Map
        let format = info?["format"] as? Map
        let streams = info?["streams"] as? [Map] ?? []
        guard let video = streams.first(where: { $0["codec_type"] as? String == "video" }),
              var width = video["width"] as? Int, var height = video["height"] as? Int,
              width > 0 && height > 0 else { throw Problem("No video in \(file.lastPathComponent).") }
        let rotation = (video["side_data_list"] as? [Map])?.compactMap { $0["rotation"] as? Int }.first ?? 0
        if abs(rotation) % 180 == 90 { swap(&width, &height) }
        let channels = streams.first(where: { $0["codec_type"] as? String == "audio" })?["channels"] as? Int ?? 0
        let parts = (video["r_frame_rate"] as? String ?? "").split(separator: "/").compactMap { Int($0) }
        let known = !still && parts.count == 2 && parts.allSatisfy { $0 > 0 }
        let rate = known ? parts[0] : 30, scale = known ? parts[1] : 1
        let code = (video["tags"] as? Map)?["timecode"] as? String ?? (format?["tags"] as? Map)?["timecode"] as? String
        let seconds = still ? 3 : Double(video["duration"] as? String ?? format?["duration"] as? String ?? "") ?? 0
        guard seconds.isFinite, seconds >= 1.0 / 30, seconds <= 86400 else {
            throw Problem("No usable duration for \(file.lastPathComponent).")
        }
        let length = Int((seconds * 30 + 0.0001).rounded(.down))
        let source = Source(url: file, width: width, height: height, channels: channels, rate: rate, scale: scale,
                            timecode: try Source.origin(code, fps: Double(rate) / Double(scale)), still: still)
        return Shot(source: source, length: length, start: 0, end: length)
    }
}
