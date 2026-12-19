import Foundation

enum Batch {
    static func execute(_ args: [String]) throws {
        let help = """
        Candid assemble folder output.json [--seconds 15] [--reel | --square]
        Candid export input.json existing-directory [--timeline]
        """
        guard args.count >= 3 else { throw Problem(help) }
        let input = URL(fileURLWithPath: args[1]), output = URL(fileURLWithPath: args[2])
        var options = args.dropFirst(3)
        switch args[0] {
        case "assemble":
            guard !FileManager.default.fileExists(atPath: output.path) else { throw Problem("Choose a new cut filename.") }
            var cut = Cut(name: output.deletingPathExtension().lastPathComponent)
            var seconds: Int?
            while let flag = options.popFirst() {
                switch flag {
                case "--seconds":
                    guard let raw = options.popFirst(), let n = Int(raw), (1...86400).contains(n) else { throw Problem(help) }
                    seconds = n
                case "--reel": cut.canvas = .reel
                case "--square": cut.canvas = .square
                default: throw Problem(help)
                }
            }
            cut.shots = try Importer.files([input]).map(Shot.load)
            guard !cut.shots.isEmpty else { throw Problem("No supported clips or stills.") }
            if let seconds { cut = try cut.shortened(to: seconds * 30) }
            try cut.save(output, replace: false)
            print(output.path)
        case "export":
            guard options.isEmpty || Array(options) == ["--timeline"] else { throw Problem(help) }
            let cut = try Cut.read(input)
            print(try cut.export(to: output, render: options.isEmpty).path)
        default: throw Problem(help)
        }
    }
}

@main
struct Entry {
    @MainActor static func main() {
        let args = Array(CommandLine.arguments.dropFirst())
        if let first = args.first, !first.hasPrefix("-") || first == "--help" {
            do { try Batch.execute(args) }
            catch { FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8)); exit(1) }
        } else {
            launch()
        }
    }
}
