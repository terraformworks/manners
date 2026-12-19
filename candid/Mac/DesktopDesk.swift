import AppKit
import SwiftUI
import UniformTypeIdentifiers

@MainActor
final class Desk: ObservableObject {
    @Published var cut = Cut() {
        didSet {
            do { try cut.save(draft) }
            catch { errorText = "Draft not saved. \(error.localizedDescription)" }
        }
    }
    @Published private(set) var index = 0
    @Published var position = 0
    @Published var errorText: String?
    @Published var status = ""
    @Published var lastFolder: URL?
    @Published var continuous = false
    @Published var playing = false {
        didSet { if !playing { continuous = false } }
    }
    @Published var busy = false
    @Published var revision = 0
    private var history: [(Cut,Int)] = []
    private var work: Task<Void,Never>?
    private let draft: URL
    var shot: Shot? { cut.shots.indices.contains(index) ? cut.shots[index] : nil }
    var canUndo: Bool { !history.isEmpty }

    let sampleURL: URL?
    func openExample() {
        guard let sampleURL, cut.shots.isEmpty else { return }
        do { replace(try Cut.read(sampleURL)) }
        catch { errorText = error.localizedDescription }
    }
    init(draft: URL, sample: URL? = nil) {
        sampleURL = sample.flatMap { FileManager.default.isReadableFile(atPath:$0.path) ? $0 : nil }
        self.draft = draft
        if FileManager.default.fileExists(atPath: draft.path) {
            do { cut = try Cut.read(draft); position = cut.shots.first?.start ?? 0 }
            catch { errorText = "Couldn't restore draft. \(error.localizedDescription)" }
        }
    }

    func select(_ number: Int) {
        playing = false
        index = min(max(0,number),max(0,cut.shots.count-1))
        position = shot?.start ?? 0
        revision += 1
    }

    func replace(_ new: Cut, select number: Int = 0) {
        history.append((cut,index))
        if history.count > 30 { history.removeFirst() }
        cut = new
        select(number)
    }
    func undo() {
        guard let (previous,number) = history.popLast() else { return }
        cut = previous
        select(number)
    }
    func change(_ fn: (inout Shot) -> Void) {
        guard shot != nil else { return }
        var next = cut
        fn(&next.shots[index])
        replace(next,select:index)
    }
    func trim(start: Int,end: Int) {
        guard let s = shot, start >= 0, end <= s.length, start < end else { return }
        change { $0.start = start; $0.end = end }
    }
    func duplicate() {
        guard var s = shot else { return }
        s.id = UUID()
        var next = cut
        next.shots.insert(s,at:index+1)
        replace(next,select:index+1)
    }
    func remove() {
        guard shot != nil else { return }
        var next = cut
        next.shots.remove(at:index)
        replace(next,select:index)
    }
    func move(_ by: Int) {
        guard cut.shots.indices.contains(index+by) else { return }
        var next = cut
        next.shots.swapAt(index,index+by)
        replace(next,select:index+by)
    }
    func playSequence() {
        if continuous { playing = false; return }
        select(0)
        continuous = true
        playing = true
    }
    func ended() {
        guard playing else { return }
        if continuous && cut.shots.indices.contains(index+1) {
            select(index+1)
            continuous = true
            playing = true
        } else {
            seek((shot?.end ?? 1)-1)
        }
    }
    func seek(_ frame: Int) {
        playing = false
        position = max(0,min(frame,(shot?.length ?? 1)-1))
        revision += 1
    }

    func job<T>(_ title: String, _ operation: @escaping (@escaping ProgressNote) throws -> T,
                completion: @escaping (T) -> Void) {
        guard !busy else { return }
        busy = true
        playing = false
        status = title
        let progress: ProgressNote = { [weak self] text in
            DispatchQueue.main.async { if self?.busy == true { self?.status = text } }
        }
        let task = Task.detached(priority: .userInitiated) { try operation(progress) }
        work = Task {
            defer { busy = false; work = nil }
            do {
                let result = try await withTaskCancellationHandler {
                    try await task.value
                } onCancel: { task.cancel() }
                status = ""
                completion(result)
            } catch is CancellationError { status = "Cancelled" }
            catch { status = ""; errorText = error.localizedDescription }
        }
    }
    func cancel() { work?.cancel(); status = "Stopping after this step…" }

    func add(_ urls: [URL]) {
        let first = cut.shots.count
        job("Reading media") { progress in
            let files = Importer.files(urls)
            guard !files.isEmpty else { throw Problem("Choose MOV, MP4, M4V, PNG, JPEG or TIFF files, or a folder containing them.") }
            var shots = [Shot](), failed = [String]()
            for file in files {
                try Task.checkCancellation()
                progress("Reading \(file.lastPathComponent)")
                do { shots.append(try Shot.load(file)) }
                catch { failed.append("\(file.lastPathComponent) · \(error.localizedDescription)") }
            }
            return (shots,failed)
        } completion: { shots,failed in
            if !shots.isEmpty {
                var next = self.cut
                if next.name == "Untitled" { next.name = shots[0].source.url.deletingLastPathComponent().lastPathComponent }
                next.shots += shots
                self.replace(next,select:first)
            }
            if !failed.isEmpty { self.errorText = "Skipped \(failed.count) files.\n" + failed.prefix(4).joined(separator:"\n") }
        }
    }

    func quick(_ seconds: Int) {
        let snapshot = cut
        job("Finding selects") { progress in
            try snapshot.shortened(to: seconds*30,progress:progress)
        } completion: { result in
            self.replace(result)
            self.status = "Shortened to \(clock(result.duration)) · Undo to restore"
        }
    }

    func newProject() {
        guard safeToReplace() else { return }
        replace(Cut())
    }
    private func safeToReplace() -> Bool {
        guard !cut.shots.isEmpty else { return true }
        let alert = NSAlert()
        alert.messageText = "Keep a copy of \(cut.name)?"
        alert.informativeText = "There’s one autosaved desk. Save a cut file to return to this project."
        alert.addButton(withTitle:"Save copy")
        alert.addButton(withTitle:"Cancel")
        alert.addButton(withTitle:"Discard draft")
        switch alert.runModal() {
        case .alertFirstButtonReturn: return saveCopy()
        case .alertSecondButtonReturn: return false
        default: return true
        }
    }
    func chooseMedia() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.prompt = "Add to cut"
        if panel.runModal() == .OK { add(panel.urls) }
    }
    func openCut() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.json]
        if panel.runModal() == .OK, let url = panel.url {
            do {
                let next = try Cut.read(url)
                if safeToReplace() { replace(next) }
            } catch { errorText = error.localizedDescription }
        }
    }
    @discardableResult
    func saveCopy() -> Bool {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.json]
        panel.nameFieldStringValue = cut.name + ".json"
        guard panel.runModal() == .OK, let file = panel.url else { return false }
        do { try cut.save(file); status = "Saved \(file.lastPathComponent)"; return true }
        catch { errorText = error.localizedDescription; return false }
    }

    func destination() -> URL? {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.prompt = "Export here"
        panel.message = "Candid creates a new version folder. Original media stays in place."
        return panel.runModal() == .OK ? panel.url : nil
    }

    func export(render: Bool, finalCut: Bool = false) {
        guard let folder = destination() else { return }
        let snapshot = cut
        job("Preparing \(cut.name)") { progress in
            try snapshot.export(to:folder,render:render,progress:progress)
        } completion: { url in
            self.reveal(url, open:finalCut ? "Timeline.fcpxml" : nil)
        }
    }

    func plate(blender: Bool) {
        guard let s = shot, let folder = destination() else { return }
        job(blender ? "Preparing Blender scene" : "Making ProRes plate") { _ in
            try s.vfx(to:folder,blender:blender)
        } completion: { url in self.reveal(url,open:blender ? "Scene.blend" : nil) }
    }

    func still() {
        guard let s = shot else { return }
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.png]
        panel.nameFieldStringValue = "\(s.source.title)-\(position).png"
        guard panel.runModal() == .OK, let file = panel.url else { return }
        let frame = position
        job("Saving frame") { _ in
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).png")
            defer { try? FileManager.default.removeItem(at:tmp) }
            try s.frame(to:tmp,at:frame)
            try Data(contentsOf:tmp).write(to:file,options:.atomic)
        } completion: { _ in NSWorkspace.shared.activateFileViewerSelecting([file]) }
    }

    private func reveal(_ folder: URL, open file: String?) {
        lastFolder = folder
        status = "Exported \(folder.lastPathComponent)"
        if let file, NSWorkspace.shared.open(folder.appendingPathComponent(file)) { return }
        NSWorkspace.shared.open(folder)
    }
}
