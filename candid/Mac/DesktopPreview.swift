import SwiftUI
import AVFoundation

struct FrameImage: View {
    let shot: Shot
    let frame: Int
    var large = false
    @State private var image: NSImage?
    @State private var failed = false

    var body: some View {
        ZStack {
            Color.black
            if let image {
                Image(nsImage:image).resizable().aspectRatio(contentMode: shot.fill || !large ? .fill : .fit)
            } else if failed {
                Image(systemName:"exclamationmark.triangle")
            }
        }.task(id: "\(shot.source.url.path)|\(frame)") {
            failed = false
            let url = shot.source.url
            if shot.source.still {
                image = NSImage(contentsOf:url)
            } else {
                let generator = AVAssetImageGenerator(asset:AVURLAsset(url:url))
                generator.appliesPreferredTrackTransform = true
                let side: CGFloat = large ? 2000 : 200
                generator.maximumSize = CGSize(width:side,height:side)
                generator.requestedTimeToleranceBefore = CMTime(value:1,timescale:15)
                generator.requestedTimeToleranceAfter = .zero
                let result = try? await generator.image(at: CMTime(value:CMTimeValue(frame),timescale:30))
                if Task.isCancelled { return }
                image = result.map { NSImage(cgImage:$0.image,size:.zero) }
            }
            failed = image == nil
        }
    }
}

struct MovieSurface: NSViewRepresentable {
    let shot: Shot
    let desk: Desk
    let revision: Int
    let playing: Bool

    class Surface: NSView {
        let player = AVPlayer()
        let picture = AVPlayerLayer()
        var tick: Any?
        var ended: NSObjectProtocol?
        var revision = -1
        var active = false

        init(_ desk: Desk, _ shot: Shot) {
            super.init(frame:.zero)
            picture.player = player
            wantsLayer = true
            layer = picture
            player.replaceCurrentItem(with: AVPlayerItem(url:shot.source.url))
            ended = NotificationCenter.default.addObserver(forName:.AVPlayerItemDidPlayToEndTime,
                object:player.currentItem,queue:.main) { [weak self, weak desk] _ in
                MainActor.assumeIsolated {
                    guard let self, let desk, self.active, desk.shot?.id == shot.id else { return }
                    self.stop()
                    desk.ended()
                }
            }
            tick = player.addPeriodicTimeObserver(forInterval:CMTime(value:1,timescale:30),queue:.main) {
                [weak self, weak desk] time in
                MainActor.assumeIsolated {
                    guard let self, let desk, self.active, desk.playing,
                          desk.shot?.id == shot.id, time.seconds.isFinite, let current = desk.shot else { return }
                    let value = Int((time.seconds * 30).rounded())
                    if value >= current.end || self.player.currentItem?.status == .failed {
                        self.stop()
                        desk.ended()
                    } else {
                        desk.position = max(0,value)
                    }
                }
            }
        }
        required init?(coder:NSCoder) { fatalError() }
        func stop() { active = false; player.pause() }
    }

    func makeNSView(context:Context) -> Surface { Surface(desk,shot) }
    func updateNSView(_ view:Surface, context:Context) {
        view.picture.videoGravity = shot.fill ? .resizeAspectFill : .resizeAspect
        if view.revision != revision {
            view.revision = revision
            view.player.currentItem?.forwardPlaybackEndTime = CMTime(value:CMTimeValue(shot.end),timescale:30)
            view.player.seek(to:CMTime(value:CMTimeValue(desk.position),timescale:30), toleranceBefore:.zero, toleranceAfter:.zero)
        }
        if playing && !view.active {
            view.active = true
            view.player.play()
        } else if !playing && view.active { view.stop() }
    }
    static func dismantleNSView(_ v: Surface, coordinator: ()) {
        v.stop()
        if let ended = v.ended { NotificationCenter.default.removeObserver(ended) }
        if let tick = v.tick { v.player.removeTimeObserver(tick) }
        v.player.replaceCurrentItem(with:nil)
    }
}

struct RangeBar: View {
    @ObservedObject var desk: Desk
    let shot: Shot
    var body: some View {
        GeometryReader { geo in
            let width = geo.size.width, unit = width / CGFloat(shot.length)
            ZStack(alignment:.leading) {
                Rectangle().fill(Color.white.opacity(0.12))
                Rectangle().fill(accent.opacity(0.22)).frame(width:CGFloat(shot.duration)*unit)
                    .offset(x:CGFloat(shot.start)*unit)
                CanvasTicks()
                ForEach([shot.start,shot.end],id:\.self) { edge in
                    Rectangle().fill(accent).frame(width:2).offset(x:min(width-2,CGFloat(edge)*unit))
                }
                Rectangle().fill(Color.white).frame(width:2).offset(x:min(width-2,CGFloat(desk.position)*unit))
            }
            .clipShape(RoundedRectangle(cornerRadius:4)).contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance:0).onChanged { value in
                desk.seek(Int(value.location.x / max(0.0001,unit)))
            })
        }
        .frame(height:28)
        .accessibilityLabel("Scrub through source clip")
    }
}

private struct CanvasTicks: View {
    var body: some View {
        SwiftUI.Canvas { ctx,size in
            for i in 1..<80 {
                let h: CGFloat = i % 5 == 0 ? 10 : 4
                ctx.fill(Path(CGRect(x:size.width*CGFloat(i)/80,y:size.height-h,width:1,height:h)),
                         with:.color(.white.opacity(0.35)))
            }
        }
    }
}
