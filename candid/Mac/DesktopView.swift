import SwiftUI
import UniformTypeIdentifiers

let accent = Color(red:1,green:0.41,blue:0.23)
private let surface = Color(white:0.105)
private let line = Color.white.opacity(0.10)
private let secondary = Color(white:0.68)

private struct Tool: View {
    let text: String
    let icon: String
    var primary = false
    let action: () -> Void
    @State private var hover = false
    init(_ title:String,_ icon:String, primary:Bool = false, action:@escaping () -> Void) {
        self.text = title; self.icon = icon; self.primary = primary; self.action = action
    }
    var body: some View {
        Button(action:action) {
            HStack(spacing:6) {
                Image(systemName:icon)
                if !text.isEmpty { Text(text) }
            }.font(.system(size:12,weight:.medium))
                .foregroundStyle(primary ? Color.black : Color.white)
                .padding(.horizontal,text.isEmpty ? 8 : 11).frame(height:30)
                .background(primary ? accent : Color.white.opacity(hover ? 0.14 : 0.065),in:RoundedRectangle(cornerRadius:7))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).onHover { hover = $0 }
    }
}

struct StudioView: View {
    @ObservedObject var desk: Desk
    @State private var drop = false

    var body: some View {
        VStack(spacing:0) {
            VStack(spacing:0) {
                header
                Divider()
                if let shot = desk.shot {
                    HStack(spacing:0) {
                        list.frame(width:302)
                        Divider()
                        monitor(shot)
                    }
                } else { welcome }
            }.disabled(desk.busy)
            Divider()
            footer
        }
        .background(surface)
        .foregroundStyle(Color.white)
        .tint(accent)
        .preferredColorScheme(.dark)
        .frame(minWidth:974,minHeight:610)
        .overlay { if drop { RoundedRectangle(cornerRadius:10).stroke(accent,lineWidth:3) } }
        .dropDestination(for: URL.self) { urls,_ in
            guard !desk.busy else { return false }
            desk.add(urls.filter(\.isFileURL)); return true
        } isTargeted: { drop = $0 }
        .alert("Candid",isPresented:Binding(get:{desk.errorText != nil},set:{ if !$0 { desk.errorText = nil } })) {
            Button("OK") { desk.errorText = nil }
        } message: { Text(desk.errorText ?? "") }
    }

    private var header: some View {
        HStack(spacing:12) {
            HStack(spacing:6) {
                Image(systemName:"circle.righthalf.filled.inverse").foregroundStyle(accent)
                Text("Candid").tracking(-0.8)
            }.font(.system(size:20,weight:.semibold))
            Divider().frame(height:20)
            TextField("Project",text:$desk.cut.name).font(.system(size:14,weight:.medium))
                .textFieldStyle(.plain).help("Rename this production")
            Menu {
                Button("New cut") { desk.newProject() }
                Button("Open cut…") { desk.openCut() }
                Button("Save a copy…") { desk.saveCopy() }
            } label: { Image(systemName:"folder") }.menuStyle(.borderlessButton).fixedSize()
            Divider().frame(height:20)
            Picker("Format",selection:$desk.cut.canvas) {
                ForEach(Canvas.allCases,id:\.self) { Text($0.rawValue).tag($0) }
            }.labelsHidden().frame(width:124)
            Menu {
                Button("Open timeline in Final Cut…") { desk.export(render:false,finalCut:true) }
                Button("Save timeline and cut only…") { desk.export(render:false) }
                Divider()
                Button("Export full package…") { desk.export(render:true) }
            } label: {
                HStack(spacing:6) {
                    Image(systemName:"square.and.arrow.up")
                    Text("Export").fontWeight(.semibold)
                    Image(systemName:"chevron.down").font(.caption2)
                }.frame(width:102,height:32).foregroundStyle(.black).background(accent,in:RoundedRectangle(cornerRadius:7))
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().disabled(desk.shot == nil)
        }.padding(.horizontal,20).frame(height:62)
    }

    private var welcome: some View {
        VStack(spacing:18) {
            Image(systemName:"rectangle.stack.badge.plus").font(.system(size:40,weight:.light)).foregroundStyle(accent)
            Text("Drop your footage here").font(.system(size:30,weight:.medium)).tracking(-1)
            Text("Add movies, artwork or a folder. Candid keeps the originals in place.")
                .foregroundStyle(secondary)
            HStack {
                Tool("Add media","plus",primary:true) { desk.chooseMedia() }
                Tool("Open cut","folder") { desk.openCut() }
                if desk.sampleURL != nil {
                    Tool("Try sample","film") { desk.openExample() }
                }
            }
            Text("MOV   MP4   M4V   PNG   JPEG   TIFF").font(.system(size:10,design:.monospaced)).foregroundStyle(secondary)
        }.frame(maxWidth:.infinity,maxHeight:.infinity).background(Color(white:0.065))
    }

    private var list: some View {
        VStack(spacing:0) {
            HStack {
                Text("Sequence").font(.system(size:15,weight:.semibold))
                Spacer()
                Tool(desk.continuous ? "Stop" : "Play all",desk.continuous ? "stop.fill" : "play.fill") {
                    desk.playSequence()
                }
                Tool("Add","plus") { desk.chooseMedia() }
            }.padding(.horizontal,16).frame(height:56)
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing:4) {
                        ForEach(Array(desk.cut.shots.enumerated()),id:\.element.id) { i,s in
                            Button { desk.select(i) } label: {
                                HStack(spacing:10) {
                                    Text(String(format:"%02d",i+1)).font(.system(size:11,design:.monospaced))
                                        .foregroundStyle(i == desk.index ? accent : secondary)
                                    Color.black.frame(width:76,height:48)
                                        .overlay { FrameImage(shot:s,frame:s.start + s.duration/2) }
                                        .clipShape(RoundedRectangle(cornerRadius:4))
                                    VStack(alignment:.leading,spacing:6) {
                                        Text(s.source.title).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                                        HStack(spacing:6) {
                                            Text(clock(s.duration)).monospacedDigit()
                                            if !s.note.isEmpty { Image(systemName:"bookmark.fill").foregroundStyle(accent) }
                                            if s.source.still { Image(systemName:"photo") }
                                        }.foregroundStyle(secondary).font(.system(size:11))
                                    }
                                    Spacer(minLength:0)
                                }.padding(9).frame(maxWidth:.infinity)
                                    .background(i == desk.index ? Color.white.opacity(0.09) : Color.clear,in:RoundedRectangle(cornerRadius:7))
                                    .contentShape(Rectangle())
                            }.buttonStyle(.plain).id(i)
                        }
                    }.padding(.horizontal,8)
                }.onChange(of:desk.index) { _,value in proxy.scrollTo(value) }
            }
            HStack(spacing:6) {
                Tool("","arrow.up") { desk.move(-1) }.help("Move earlier").disabled(desk.index == 0)
                Tool("","arrow.down") { desk.move(1) }.help("Move later").disabled(desk.index+1 == desk.cut.shots.count)
                Tool("","plus.square.on.square") { desk.duplicate() }.help("Duplicate select")
                Spacer()
                Tool("","trash") { desk.remove() }.help("Remove from cut")
            }.padding(14)
            Divider()
            HStack {
                VStack(alignment:.leading,spacing:4) {
                    Text(clock(desk.cut.duration)).font(.system(size:17,weight:.medium,design:.monospaced))
                    Text("\(desk.cut.shots.count) shots · 30 fps").font(.caption).foregroundStyle(secondary)
                }
                Spacer()
                Menu("Quick cut") {
                    ForEach([15,30,60],id:\.self) { goal in
                        Button("Shorten to \(goal)s") { desk.quick(goal) }.disabled(desk.cut.duration <= goal*30)
                    }
                    Divider()
                    Button("Reset all trims") {
                        var next = desk.cut
                        for i in next.shots.indices {
                            next.shots[i].start = 0
                            next.shots[i].end = next.shots[i].length
                        }
                        desk.replace(next,select:desk.index)
                    }
                }.fixedSize().help("Keep one high-contrast, moving section per shot")
            }.padding(16)
        }.background(Color(white:0.12))
    }

    private func monitor(_ s: Shot) -> some View {
        VStack(spacing:0) {
            HStack {
                Text(s.source.url.lastPathComponent).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                Text("\(s.source.width) × \(s.source.height)").font(.caption).foregroundStyle(secondary)
                Spacer()
                Picker("Framing",selection:Binding(get:{s.fill},set:{ value in desk.change { $0.fill = value } })) {
                    Text("Fit").tag(false)
                    Text("Fill").tag(true)
                }.labelsHidden().pickerStyle(.segmented).frame(width:108)
                Tool("","folder") { NSWorkspace.shared.activateFileViewerSelecting([s.source.url]) }.help("Reveal original")
            }.padding(.horizontal,20).frame(height:52)
            Rectangle().fill(.black)
                .task(id:desk.playing && s.source.still ? s.id : nil) {
                    guard s.source.still, desk.playing else { return }
                    do {
                        try await Task.sleep(for:.seconds(Double(s.duration)/30))
                        if desk.shot?.id == s.id { desk.ended() }
                    } catch {}
                }
                .aspectRatio(CGFloat(desk.cut.canvas.width)/CGFloat(desk.cut.canvas.height),contentMode:.fit)
                .overlay {
                    ZStack {
                        if !s.source.still {
                            MovieSurface(shot:s,desk:desk,revision:desk.revision,playing:desk.playing).id(s.id)
                        }
                        if !desk.playing || s.source.still {
                            FrameImage(shot:s,frame:desk.position,large:true).id(s.id).allowsHitTesting(false)
                        }
                    }
                }.clipped()
                .frame(maxWidth:.infinity,maxHeight:.infinity).background(Color(white:0.045))
            VStack(spacing:12) {
                RangeBar(desk:desk,shot:s)
                HStack(spacing:8) {
                    Tool("",desk.playing ? "pause.fill" : "play.fill",primary:true) {
                        if !desk.playing && (desk.position < s.start || desk.position >= s.end-1) { desk.seek(s.start) }
                        desk.playing.toggle()
                    }.keyboardShortcut(.space,modifiers:[]).disabled(s.source.still)
                    Text(clock(desk.position)).font(.system(size:14,weight:.medium,design:.monospaced))
                    Tool("","chevron.left") { desk.seek(desk.position-1) }.help("Previous frame")
                    Tool("","chevron.right") { desk.seek(desk.position+1) }.help("Next frame")
                    Spacer()
                    Tool("In  "+clock(s.start),"bracket.left") {
                        desk.trim(start:desk.position,end:s.end)
                    }.keyboardShortcut("i",modifiers:[]).disabled(desk.position >= s.end)
                    Tool("Out  "+clock(s.end),"bracket.right") {
                        desk.trim(start:s.start,end:desk.position+1)
                    }.keyboardShortcut("o",modifiers:[]).disabled(desk.position < s.start)
                    Tool("","arrow.counterclockwise") { desk.trim(start:0,end:s.length) }.help("Reset trim")
                }
            }.padding(16)
            Divider()
            HStack(spacing:10) {
                Image(systemName:"bookmark").foregroundStyle(accent)
                TextField("Add a Final Cut marker or VFX note…",text:Binding(get:{desk.shot?.note ?? ""},set:{ text in
                    if desk.shot != nil { desk.cut.shots[desk.index].note = text }
                })).textFieldStyle(.plain)
                Tool("Save frame","photo") { desk.still() }
                Menu("VFX") {
                    Button("Prepare scene in Blender…") { desk.plate(blender:true) }
                    Button("Export ProRes plate for Motion…") { desk.plate(blender:false) }
                }.fixedSize().disabled(s.source.still)
            }.padding(.horizontal,18).frame(height:58)
        }.background(Color(white:0.09))
    }

    private var footer: some View {
        HStack(spacing:10) {
            if desk.busy {
                ProgressView().controlSize(.small)
                Text(desk.status).lineLimit(1)
                Spacer()
                Button("Cancel") { desk.cancel() }
            } else {
                Button { desk.undo() } label: { Label("Undo cut edit",systemImage:"arrow.uturn.backward") }
                    .buttonStyle(.plain).disabled(!desk.canUndo)
                Divider().frame(height:12)
                Text(desk.status.isEmpty ? "Local draft · \(desk.cut.canvas.width) × \(desk.cut.canvas.height)" : desk.status).lineLimit(1)
                Spacer()
                if let folder = desk.lastFolder {
                    Button("Show export") { NSWorkspace.shared.open(folder) }
                }
                Button("Save copy…") { desk.saveCopy() }.disabled(desk.shot == nil)
            }
        }.font(.system(size:12)).foregroundStyle(secondary).padding(.horizontal,18).frame(height:40)
    }
}
