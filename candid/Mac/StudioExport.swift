import Foundation

func clock(_ frame: Int) -> String {
    String(format: "%02d:%02d:%02d", frame / 1800, frame / 30 % 60, frame % 30)
}

private func html(_ text: String) -> String {
    text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        .replacingOccurrences(of: ">", with: "&gt;")
}

// Stage in the target directory. Only expose complete jobs and never reuse an older version.
func deliver(_ title: String, to folder: URL, write: (URL) throws -> Void) throws -> URL {
    let fm = FileManager.default
    let clean = String(title.prefix(60)).components(separatedBy: CharacterSet(charactersIn: ":/").union(.controlCharacters))
        .joined(separator: "-").trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ".")))
    let temp = folder.appendingPathComponent(".candid-\(UUID())")
    try fm.createDirectory(at: temp, withIntermediateDirectories: false)
    defer { try? fm.removeItem(at: temp) }
    try write(temp)
    try Task.checkCancellation()
    for i in 1...9999 {
        let dest = folder.appendingPathComponent((clean.isEmpty ? "Candid" : clean) + String(format: " v%03d", i))
        if !fm.fileExists(atPath: dest.path) {
            try fm.moveItem(at: temp, to: dest)
            return dest
        }
    }
    throw Problem("Choose another export folder.")
}

extension Shot {
    func frame(to destination: URL, at frame: Int, filter: String? = nil) throws {
        var args = ["-v","error"]
        if !source.still { args += ["-ss", seconds(frame)] }
        args += ["-i",source.url.path,"-frames:v","1","-update","1"]
        if let filter { args += ["-vf",filter] }
        try run("ffmpeg", args + ["-q:v","2",destination.path])
        guard FileManager.default.fileExists(atPath: destination.path) else {
            throw Problem("No frame at \(clock(frame)) in \(source.title).")
        }
    }

    func layout(_ canvas: Canvas) -> String {
        let w = canvas.width, h = canvas.height
        let mode = fill ? "increase" : "decrease"
        let adjust = fill ? "crop=\(w):\(h)" : "pad=\(w):\(h):(ow-iw)/2:(oh-ih)/2"
        return "scale=\(w):\(h):force_original_aspect_ratio=\(mode):force_divisible_by=2,\(adjust),setsar=1"
    }

    // Constant frame rate and uncompressed segment audio avoid AAC encoder delay at every join.
    func segment(to file: URL, canvas: Canvas) throws {
        var args = ["-v","error","-threads","4"]
        if !source.still { args += ["-ss",seconds(start),"-t",seconds(duration)] }
        args += ["-i",source.url.path]
        if source.channels == 0 {
            args += ["-f","lavfi","-i","anullsrc=r=48000:cl=stereo","-map","0:v:0","-map","1:a"]
        } else {
            args += ["-map","0:v:0","-map","0:a:0"]
        }
        let picture = "fps=30,\(layout(canvas)),format=yuv420p,tpad=stop_mode=clone:stop=-1,trim=end_frame=\(duration),setpts=PTS-STARTPTS"
        try run("ffmpeg", args + ["-vf",picture,"-af","aresample=48000,apad,atrim=end_sample=\(duration*1600),asetpts=PTS-STARTPTS",
            "-map_metadata","-1","-c:v","libx264","-preset","veryfast","-crf","18","-threads","4","-bf","0",
            "-c:a","pcm_s16le","-ar","48000","-ac","2",file.path])
    }
}

extension Cut {
    func export(to folder: URL, render: Bool, progress: ProgressNote = { _ in }) throws -> URL {
        guard !shots.isEmpty else { throw Problem("Add at least one shot.") }
        for shot in shots where !FileManager.default.isReadableFile(atPath: shot.source.url.path) {
            throw Problem("Missing source. Restore \(shot.source.url.path) and retry.")
        }
        return try deliver(name, to: folder) { dest in
            try save(dest.appendingPathComponent("Cut.json"))
            try xml().write(to: dest.appendingPathComponent("Timeline.fcpxml"), atomically: true, encoding: .utf8)
            if !render { return }
            let fm = FileManager.default
            let frames = dest.appendingPathComponent("frames")
            try fm.createDirectory(at: frames, withIntermediateDirectories: false)
            let segments = dest.appendingPathComponent("segments")
            try fm.createDirectory(at: segments, withIntermediateDirectories: false)
            var list = "", cards = "", head = 0
            for (i,shot) in shots.enumerated() {
                try Task.checkCancellation()
                let tag = String(format:"%03d", i+1)
                progress("Rendering \(i+1) of \(shots.count) · \(shot.source.title)")
                try shot.segment(to: segments.appendingPathComponent(tag + ".mov"), canvas: canvas)
                list += "file \(tag).mov\n"
                try shot.frame(to: frames.appendingPathComponent(tag + ".jpg"),
                               at: shot.start + shot.duration / 2, filter: shot.layout(canvas))
                cards += """
                <figure><img src="frames/\(tag).jpg" alt="">
                <figcaption><small>\(tag) &nbsp;·&nbsp; \(clock(head))</small><h2>\(html(shot.source.title))</h2>
                \(html(shot.note))<p>Source \(clock(shot.start)) – \(clock(shot.end))</p></figcaption></figure>
                """
                head += shot.duration
            }
            let sheet = """
            <!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
            <title>\(html(name))</title><style>
            body{margin:4vw;background:#151515;color:#f7f6f2;font:16px/1.4 system-ui}h1,h2{letter-spacing:-.04em;margin:.25em 0}
            main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:2em}
            figure{margin:0;overflow-wrap:anywhere}img{width:100%;max-height:50vh;object-fit:contain;background:black}
            small,p{color:#bbb;font-variant-numeric:tabular-nums}figcaption{padding:1em 0}h2{font-size:1.25em}
            </style><h1>\(html(name))</h1><p>\(html(canvas.rawValue)) · \(clock(duration)) · 30 fps</p><main>\(cards)</main></html>
            """
            try sheet.write(to: dest.appendingPathComponent("Shots.html"), atomically: true, encoding: .utf8)
            try Task.checkCancellation()
            progress("Mixing review audio")
            let playlist = segments.appendingPathComponent("clips.txt")
            try list.write(to: playlist, atomically: true, encoding: .utf8)
            let review = dest.appendingPathComponent("Review.mp4")
            try run("ffmpeg", ["-v","error","-f","concat","-i",playlist.path,"-c:v","copy",
                               "-c:a","aac","-b:a","192k","-movflags","+faststart",review.path])
            try fm.removeItem(at: segments)
            try Task.checkCancellation()
            progress("Encoding silent web video")
            let web = dest.appendingPathComponent("Web.mp4")
            try run("ffmpeg", ["-v","error","-i",review.path,"-an","-vf","scale=min(1280\\,iw):min(1280\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2",
                               "-c:v","libx264","-threads","4","-crf","24","-movflags","+faststart",web.path])
            for file in [review,web] {
                let output = try Shot.load(file)
                guard abs(output.length - duration) <= 1 else { throw Problem("Unexpected length for \(file.lastPathComponent).") }
            }
        }
    }
}
