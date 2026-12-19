import Foundation

@main struct StudioTests {
    static func main() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("Candid Tests \(UUID())")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let source = root.appendingPathComponent("Take 01 & 02.mov")
        try run("ffmpeg", ["-v","error","-f","lavfi","-i","testsrc2=size=320x180:rate=30:duration=3",
                           "-f","lavfi","-i","sine=frequency=440:duration=3","-c:v","libx264","-c:a","aac",
                           "-timecode","01:00:00:00", source.path])
        let clip = try Shot.load(source)
        precondition(clip.length == 90 && clip.start == 0 && clip.end == 90)
        precondition(clip.source.timecode == 3600 && clip.source.width == 320 && clip.source.channels == 1)
        print("PASS  Read movie, duration, sound and source timecode")

        let image = root.appendingPathComponent("Logo #3.png")
        try run("ffmpeg", ["-v","error","-i",source.path,"-frames:v","1",image.path])
        var shot = clip
        shot.start = 12; shot.end = 60; shot.note = "VFX <replace> & hold"
        let art = try Shot.load(image)
        var cut = Cut(name: "Light & Sound", canvas: .reel, shots: [shot,art])
        let project = root.appendingPathComponent("Cut.json")
        try cut.save(project)
        let reopened = try Cut.read(project)
        precondition(cut == reopened)
        let xml = try XMLDocument(xmlString: cut.xml())
        func attr(_ path: String) throws -> String? { try xml.nodes(forXPath: path).first?.stringValue }
        let first = "//spine/asset-clip[1]"
        let last = "//spine/asset-clip[2]"
        let checks = try [attr("//project/@name"),attr("//sequence/@duration"),attr(first + "/@start"),
                          attr(first + "/marker/@value"),attr(last + "/@offset"),attr("//format[1]/@width"),
                          attr("//asset[2]/media-rep/@src")]
        precondition(checks == [cut.name,"138/30s","108012/30s",shot.note,"48/30s","1080",image.absoluteString])
        let dtd = "/Applications/Final Cut Pro Creator Studio.app/Contents/Frameworks/Interchange.framework/Versions/A/Resources/FCPXMLv1_13.dtd"
        if FileManager.default.fileExists(atPath: dtd) {
            let output = root.appendingPathComponent("timeline.fcpxml")
            try cut.xml().write(to: output, atomically: true, encoding: .utf8)
            try run("xmllint", ["--dtdvalid", URL(fileURLWithPath: dtd).absoluteString, "--noout", output.path])
            print("PASS  Final Cut Pro 1.13 DTD")
        }
        print("PASS  Reopen a cut, reference originals, preserve source trims, notes and offsets")

        let slates = root.appendingPathComponent("B.mov")
        try run("ffmpeg", ["-v","error","-f","lavfi","-i","color=black:s=320x180:r=30:d=2",
                           "-f","lavfi","-i","testsrc2=size=320x180:rate=30:duration=2",
                           "-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0","-c:v","libx264",slates.path])
        let files = Importer.files([root,slates])
        precondition(files.map(\.lastPathComponent) == ["B.mov","Logo #3.png","Take 01 & 02.mov"])
        let moving = try Shot.load(slates)
        let rough = try Cut(name:"Spot", shots:[moving,art]).shortened(to: 120)
        precondition(rough.duration == 120 && rough.shots[0].start == 60 && rough.shots[1].start == 0)
        cut = try cut.shortened(to: 108)
        precondition(cut.duration == 108 && cut.shots[0] == shot && cut.shots[1].end == 60)
        print("PASS  Import once in natural order, avoid black leader and preserve short selects")

        cut.shots[0].fill = false
        let delivery = try cut.export(to: root, render: true)
        let review = try Shot.load(delivery.appendingPathComponent("Review.mp4"))
        let web = try Shot.load(delivery.appendingPathComponent("Web.mp4"))
        precondition(review.length == cut.duration && review.source.channels == 2)
        precondition(review.source.height == 1920 && review.source.width == 1080)
        precondition(web.source.channels == 0 && web.source.height == 1280 && web.length == cut.duration)
        let board = try String(contentsOf: delivery.appendingPathComponent("Shots.html"), encoding: .utf8)
        precondition(board.contains("VFX &lt;replace&gt; &amp; hold") && board.contains("frames/002.jpg"))
        let next = try cut.export(to: root, render: false)
        precondition(next != delivery && FileManager.default.fileExists(atPath: delivery.appendingPathComponent("Review.mp4").path))
        let exported = try Cut.read(next.appendingPathComponent("Cut.json"))
        precondition(exported == cut)
        print("PASS  Versioned exports, mixed sources, full-size review, silent web cut and stills")

        let blender = "/Applications/Blender.app/Contents/MacOS/Blender"
        let installed = FileManager.default.isExecutableFile(atPath: blender)
        let kit = try shot.vfx(to: root, blender: installed)
        let plate = try Shot.load(kit.appendingPathComponent("Plate.mov"))
        precondition(plate.length == 72 && plate.source.width == 320 && plate.source.channels == 0)
        if installed {
            try run("Blender", ["--background","--factory-startup","--disable-autoexec",kit.appendingPathComponent("Scene.blend").path,
                "--python-exit-code","1","--python-expr",
                "import bpy, os; s=bpy.context.scene; assert (s.frame_start,s.frame_end,s.render.resolution_x)==(1,72,320); assert s.render.film_transparent; assert os.path.isfile(bpy.path.abspath(s.camera.data.background_images[0].image.filepath))"])
            print("PASS  Reopened Blender scene with the linked plate")
        }
        print("PASS  Source resolution plate with handles")
    }
}
