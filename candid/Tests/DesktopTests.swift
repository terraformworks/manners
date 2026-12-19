import AppKit
import SwiftUI

@main struct DesktopTests {
    @MainActor static func main() throws {
        let args = CommandLine.arguments
        let file = URL(fileURLWithPath: args[1])
        let cut = try Cut.read(file)
        let draft = file.deletingLastPathComponent().appendingPathComponent("Draft.json")
        let sample = Desk(draft:draft,sample:file)
        precondition(sample.cut.shots.isEmpty && sample.sampleURL==file)
        sample.openExample()
        precondition(sample.cut==cut)
        sample.remove()
        let resumed = Desk(draft:draft,sample:file)
        precondition(resumed.cut.shots.count == cut.shots.count-1)
        let original = try Cut.read(file)
        precondition(original==cut)
        print("PASS  Sample project leaves original and draft independent")
        let desk = Desk(draft: draft)
        desk.replace(cut)
        desk.select(1)
        desk.trim(start: 12, end: 24)
        desk.duplicate()
        precondition(desk.cut.shots.count == cut.shots.count + 1)
        desk.move(-1)
        desk.remove()
        precondition(desk.cut.shots[1].duration == 12)
        for _ in 0..<4 { desk.undo() }
        precondition(desk.cut == cut)
        let restored = try Cut.read(draft)
        precondition(restored == cut)
        desk.playSequence()
        precondition(desk.playing && desk.index == 0 && desk.position == cut.shots[0].start)
        desk.ended()
        precondition(desk.index == 1 && desk.playing)
        desk.select(0)
        precondition(!desk.playing && !desk.continuous)
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        desk.select(0)
        let view = NSHostingView(rootView: StudioView(desk:desk))
        view.frame = NSRect(x:0,y:0,width:1160,height:742)
        let window = NSWindow(contentRect:view.frame,styleMask:[.borderless],backing:.buffered,defer:false)
        window.contentView = view
        window.appearance = NSAppearance(named:.darkAqua)
        view.layoutSubtreeIfNeeded()
        precondition(view.fittingSize.width <= 1160)
        if args.count > 2 && !args[2].isEmpty {
            RunLoop.current.run(until:Date().addingTimeInterval(1.0))
            let rep = view.bitmapImageRepForCachingDisplay(in:view.bounds)!
            view.cacheDisplay(in:view.bounds,to:rep)
            try rep.representation(using:.png,properties:[:])!.write(to:URL(fileURLWithPath:args[2]))
        }
        if cut.canvas == .reel {
            RunLoop.current.run(until:Date().addingTimeInterval(0.6))
            let rep = view.bitmapImageRepForCachingDisplay(in:view.bounds)!
            view.cacheDisplay(in:view.bounds,to:rep)
            // At this size x=560 sits just outside the vertical canvas.
            let rgb = rep.colorAt(x:rep.pixelsWide*560/1160,y:rep.pixelsHigh*260/742)!.usingColorSpace(.sRGB)!
            precondition(abs(rgb.redComponent-rgb.blueComponent)<0.02,"Reel preview spills outside the canvas")
        }
        if cut.shots.allSatisfy({ $0.source.channels == 0 }) {
            desk.playSequence()
            RunLoop.current.run(until:Date().addingTimeInterval(2.8))
            precondition(desk.index==1 && desk.position>0,"Play all should advance into the second shot")
            desk.playing=false
            print("PASS  Movie playback and shot advance")
        }
        print("PASS  Mac window, trim, duplicate, reorder, remove, undo and restore")
    }
}
