import Foundation

enum Canvas: String, Codable, CaseIterable {
    case launch = "Launch 16:9", reel = "Reel 9:16", square = "Square 1:1"
    var width: Int { self == .launch ? 1920 : 1080 }
    var height: Int { self == .reel ? 1920 : 1080 }
}

struct Cut: Codable, Equatable {
    var name = "Untitled"
    var canvas: Canvas = .launch
    var shots: [Shot] = []
    var duration: Int { shots.reduce(0) { $0 + $1.duration } }

    func save(_ file: URL, replace: Bool = true) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        try encoder.encode(self).write(to: file, options: replace ? .atomic : .withoutOverwriting)
    }

    static func read(_ file: URL) throws -> Cut {
        let cut = try JSONDecoder().decode(Cut.self, from: Data(contentsOf: file))
        guard Set(cut.shots.map(\.id)).count == cut.shots.count,
              cut.shots.allSatisfy({ shot in
                  let s = shot.source
                  return s.url.isFileURL && s.width > 0 && s.height > 0 && s.scale > 0 && s.rate > 0 &&
                      s.fps < 1e6 && abs(s.timecode) < 1e7 && shot.length <= 86400 * 30 &&
                      shot.start >= 0 && shot.end > shot.start && shot.end <= shot.length
              }) else { throw Problem("Invalid Candid cut. Check the source paths, IDs and frame ranges.") }
        return cut
    }

    func xml() -> String {
        func time(_ frames: Int) -> String { "\(frames)/30s" }
        func escape(_ s: String) -> String {
            s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;")
                .replacingOccurrences(of: "<", with: "&lt;").replacingOccurrences(of: ">", with: "&gt;")
        }
        var resources = """
          <format id="projectFormat" width="\(canvas.width)" height="\(canvas.height)" frameDuration="1/30s" colorSpace="1-1-1 (Rec. 709)"/>
        """
        var spine = "", offset = 0, ids: [URL: Int] = [:]
        for shot in shots {
            let s = shot.source
            let id = ids[s.url] ?? ids.count + 1
            let title = escape(s.title)
            // Source timecode uses the media's time base. Storyline offsets use project frames.
            let origin = Int((s.timecode * s.fps).rounded())
            func srcTime(_ frames: Int) -> String {
                let ticks = origin * s.scale + Int((Double(frames) * Double(s.rate) / 30).rounded())
                return "\(ticks)/\(s.rate)s"
            }
            if ids[s.url] == nil {
                ids[s.url] = id
                let sound = s.channels > 0 ? " hasAudio=\"1\" audioChannels=\"\(s.channels)\"" : ""
                let span = s.still ? "0s" : time(shot.length)
                resources += """

                  <format id="f\(id)" width="\(s.width)" height="\(s.height)" frameDuration="\(s.scale)/\(s.rate)s"/>
                  <asset id="a\(id)" name="\(title)" start="\(srcTime(0))" duration="\(span)" format="f\(id)" hasVideo="1"\(sound)>
                    <media-rep kind="original-media" src="\(escape(s.url.absoluteString))"/>
                  </asset>
                """
            }
            let start = srcTime(shot.start)
            let marker = shot.note.isEmpty ? "" : "<marker start=\"\(start)\" duration=\"1/30s\" value=\"\(escape(shot.note))\" completed=\"0\"/>"
            spine += """

                    <asset-clip ref="a\(id)" name="\(title)" offset="\(time(offset))" start="\(start)" duration="\(time(shot.duration))">
                      <adjust-conform type="\(shot.fill ? "fill" : "fit")"/>\(marker)
                    </asset-clip>
            """
            offset += shot.duration
        }
        return """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE fcpxml>
        <fcpxml version="1.13">
        <resources>
        \(resources)
        </resources>
        <project name="\(escape(name))">
          <sequence format="projectFormat" duration="\(time(duration))" tcStart="0s" tcFormat="NDF" audioLayout="stereo" audioRate="48k">
            <spine>\(spine)
            </spine>
          </sequence>
        </project>
        </fcpxml>
        """
    }
}
