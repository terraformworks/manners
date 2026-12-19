import Foundation

let blenderPath = "/Applications/Blender.app/Contents/MacOS/Blender"

extension Shot {
    func vfx(to folder: URL, blender: Bool) throws -> URL {
        let first = max(0,start - 12), last = min(length,end + 12)
        guard !source.still else { throw Problem("Choose a movie for a VFX plate.") }
        return try deliver(source.title + " FX", to: folder) { dest in
            let plate = dest.appendingPathComponent("Plate.mov")
            try run("ffmpeg", ["-v","error","-ss",seconds(first),"-i",source.url.path,"-an",
                "-vf","fps=30,pad=ceil(iw/2)*2:ceil(ih/2)*2","-frames:v",String(last-first),
                "-map_metadata","-1","-c:v","prores_ks","-profile:v","3","-threads","4","-pix_fmt","yuv422p10le",plate.path])
            let output = try Shot.load(plate)
            guard output.length == last-first else { throw Problem("Source ended before the last plate frame.") }
            let brief = """
            \(source.title)
            \(note)

            \(source.url.lastPathComponent) · source-relative \(clock(start)) to \(clock(end)) (out exclusive)
            Plate.mov · ProRes 422 HQ · silent · 30 fps
            Use frames \(start-first+1) through \(end-first) inclusive. Handles \(start-first) before, \(last-end) after.
            """
            try brief.write(to: dest.appendingPathComponent("Shot.txt"), atomically: true, encoding: .utf8)
            if blender {
                try Task.checkCancellation()
                try run("Blender", ["--background","--factory-startup","--disable-autoexec",
                    "--python-exit-code","1","--python-expr",sceneScript,"--",dest.path,
                    String(output.source.width),String(output.source.height),String(last-first),
                    String(start-first+1),String(end-first)])
            }
        }
    }
}

// Keep file names out of executable Python. Use a fresh process and a relative
// camera background so the finished shot folder can be moved intact.
private let sceneScript = """
import bpy, sys, os
args = sys.argv[sys.argv.index('--')+1:]
folder = args[0]
w, h, frames, first, last = map(int, args[1:])
scene = bpy.context.scene
for obj in list(scene.objects):
    if obj.type == 'MESH':
        bpy.data.objects.remove(obj, do_unlink=True)
scene.render.resolution_x = w
scene.render.resolution_y = h
scene.render.resolution_percentage = 100
scene.render.fps = 30
scene.render.fps_base = 1
scene.frame_start, scene.frame_end = 1, frames
scene.timeline_markers.new('IN', frame=first)
scene.timeline_markers.new('LAST', frame=last)
scene.render.film_transparent = True
scene.render.image_settings.file_format = 'PNG'
scene.render.image_settings.color_mode = 'RGBA'
scene.render.filepath = '//overlay/frame_'
camera = scene.camera.data
camera.show_background_images = True
plate = camera.background_images.new()
plate.image = bpy.data.images.load(os.path.join(folder,'Plate.mov'))
plate.image.source = 'MOVIE'
plate.image.filepath = '//Plate.mov'
plate.image_user.frame_duration = frames
plate.image_user.use_auto_refresh = True
plate.alpha = 1
for area in bpy.context.screen.areas:
    if area.type == 'VIEW_3D':
        area.spaces.active.region_3d.view_perspective = 'CAMERA'
scene.frame_set(first)
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(folder,'Scene.blend'), relative_remap=False)
"""
