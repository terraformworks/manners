import SwiftUI

@MainActor
func launch() { CandidApp.main() }

struct CandidApp: App {
    @StateObject private var desk: Desk
    init() {
        let fm = FileManager.default
        let support = fm.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0].appendingPathComponent("works.terraform.candid.studio")
        try? fm.createDirectory(at:support,withIntermediateDirectories:true)
        let sample = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("Candid sample/Example.json")
        _desk = StateObject(wrappedValue:Desk(draft:support.appendingPathComponent("Draft.json"),sample:sample))
    }
    var body: some Scene {
        Window("Candid",id:"studio") {
            StudioView(desk:desk)
                .onAppear { NSApp.activate(ignoringOtherApps:true) }
                .onDisappear { desk.playing = false }
        }
        .defaultSize(width:1160,height:742)
        .windowResizability(.contentMinSize)
        .commands {
            CommandGroup(replacing:.newItem) {
                Button("New Cut") { desk.newProject() }.keyboardShortcut("n").disabled(desk.busy)
                Button("Open Cut…") { desk.openCut() }.keyboardShortcut("o").disabled(desk.busy)
                Button("Add Media…") { desk.chooseMedia() }.keyboardShortcut("i").disabled(desk.busy)
                Button("Save a Copy…") { desk.saveCopy() }.keyboardShortcut("s").disabled(desk.busy)
                Button("Export Package…") { desk.export(render:true) }.keyboardShortcut("e").disabled(desk.busy || desk.shot == nil)
            }
            CommandMenu("Sequence") {
                Button("Undo Cut Edit") { desk.undo() }.keyboardShortcut("z",modifiers:[.command,.option])
                    .disabled(!desk.canUndo || desk.busy)
                Button("Play All") { desk.playSequence() }.keyboardShortcut(.return,modifiers:[.command])
                    .disabled(desk.busy || desk.shot == nil)
            }
        }
    }
}
