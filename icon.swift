import AppKit
let args = CommandLine.arguments
let size = 1024
let bitmap=NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:size,pixelsHigh:size,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep:bitmap)
let tile = NSBezierPath(roundedRect:NSRect(x:92,y:92,width:840,height:840),xRadius:192,yRadius:192)
NSGradient(starting:NSColor(srgbRed:0.20,green:0.51,blue:0.97,alpha:1),ending:NSColor(srgbRed:0.03,green:0.21,blue:0.61,alpha:1))!.draw(in:tile,angle:-75)
let prompt = NSBezierPath()
prompt.lineWidth=76
prompt.lineCapStyle = .round
prompt.lineJoinStyle = .round
prompt.move(to:NSPoint(x:300,y:661))
prompt.line(to:NSPoint(x:466,y:510))
prompt.line(to:NSPoint(x:300,y:359))
prompt.move(to:NSPoint(x:548,y:360))
prompt.line(to:NSPoint(x:734,y:360))
NSColor.white.setStroke()
prompt.stroke()
try bitmap.representation(using:.png,properties:[:])!.write(to:URL(fileURLWithPath:args[1]))
