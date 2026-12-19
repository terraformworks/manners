import AppKit

let output = URL(fileURLWithPath:CommandLine.arguments[1])
for side in [16,32,128,256,512] {
    for scale in [1,2] {
        let size = side*scale
        let rep = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:size,pixelsHigh:size,bitsPerSample:8,
            samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep:rep)!
        let factor = CGFloat(size)/1024
        NSGraphicsContext.current!.cgContext.scaleBy(x:factor,y:factor)
        let tile = NSBezierPath(roundedRect:NSRect(x:92,y:92,width:840,height:840),xRadius:196,yRadius:196)
        NSGradient(starting:NSColor(white:0.21,alpha:1),ending:NSColor(white:0.06,alpha:1))!.draw(in:tile,angle:-90)
        let circle = NSBezierPath(ovalIn:NSRect(x:238,y:238,width:548,height:548))
        NSColor(srgbRed:1,green:0.41,blue:0.23,alpha:1).setFill()
        circle.fill()
        circle.addClip()
        NSColor(white:0.12,alpha:1).setFill()
        NSBezierPath(ovalIn:NSRect(x:288,y:288,width:448,height:448)).fill()
        NSColor(srgbRed:1,green:0.41,blue:0.23,alpha:1).setFill()
        NSBezierPath(rect:NSRect(x:512,y:210,width:300,height:610)).fill()
        NSGraphicsContext.restoreGraphicsState()
        let suffix = scale == 2 ? "@2x" : ""
        try rep.representation(using:.png,properties:[:])!.write(to:output.appendingPathComponent("icon_\(side)x\(side)\(suffix).png"))
    }
}
