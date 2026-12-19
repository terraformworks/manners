import Foundation

enum Importer {
    static func files(_ urls: [URL]) -> [URL] {
        let fm = FileManager.default
        var seen = Set<URL>()
        let expanded: [URL] = urls.flatMap { url in
            guard (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true else { return [url] }
            return (try? fm.contentsOfDirectory(at: url, includingPropertiesForKeys: nil,
                                                 options: [.skipsHiddenFiles])) ?? []
        }
        return expanded.filter {
            Source.extensions.contains($0.pathExtension.lowercased()) &&
            (try? $0.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true &&
            seen.insert($0.standardizedFileURL).inserted
        }.sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
    }
}

func seconds(_ frames: Int) -> String { String(Double(frames) / 30) }
typealias ProgressNote = (String) -> Void

extension Cut {
    // Share the target across the current selects, giving unused time back to longer takes.
    func shortened(to target: Int, progress: ProgressNote = { _ in }) throws -> Cut {
        guard duration > target else { return self }
        guard !shots.isEmpty, target >= shots.count * 6 else {
            throw Problem("That leaves less than six frames per shot. Remove shots or choose a longer target.")
        }
        var frames = target, remaining = shots.count, result = self
        for index in shots.indices.sorted(by: { shots[$0].duration < shots[$1].duration }) {
            try Task.checkCancellation()
            let shot = shots[index], budget = min(frames / remaining, shot.duration)
            if shot.duration > budget {
                progress("Selecting \(shot.source.title)")
                let start = try shot.bestStart(budget)
                result.shots[index].start = start
                result.shots[index].end = start + budget
            }
            remaining -= 1
            frames -= budget
        }
        return result
    }
}

extension Shot {
    // Compare contiguous windows at two samples per second. Prefer visible detail and
    // moderate motion, with little reward for a single flash or hard transition.
    func bestStart(_ budget: Int) throws -> Int {
        if source.still { return start }
        let pixels = 48 * 27
        let data = try run("ffmpeg", ["-v","error","-ss",seconds(start),"-t",seconds(duration),
            "-i",source.url.path,"-an","-vf","fps=2,scale=48:27:flags=area,format=gray","-f","rawvideo","-"])
        let window = max(1, budget / 15)
        var scores = [Double](), previous = [UInt8]()
        for index in 0..<(data.count / pixels) {
            let sample = Array(data[index*pixels..<(index+1)*pixels])
            var sum = 0, squares = 0, change = 0
            for (i,p) in sample.enumerated() {
                let value = Int(p)
                sum += value
                squares += value * value
                if !previous.isEmpty { change += abs(value - Int(previous[i])) }
            }
            let mean = Double(sum) / Double(pixels)
            let contrast = sqrt(max(0, Double(squares) / Double(pixels) - mean * mean))
            let motion = min(12, Double(change) / Double(pixels))
            scores.append(mean < 10 || mean > 245 ? -50 : min(60,contrast) + motion)
            previous = sample
        }
        var score = 0.0, best = -Double.infinity, offset = 0
        for (i,value) in scores.enumerated() {
            score += value
            if i >= window { score -= scores[i-window] }
            if i+1 >= window && score > best {
                best = score
                offset = (i+1-window) * 15
            }
        }
        return min(start + offset, end - budget)
    }
}
