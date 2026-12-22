// Rasterize one SVG into a square RGBA PNG at an exact pixel size.
//
// The tray icon generator writes SVGs whose width, height and viewBox already
// describe the requested crop, so AppKit's SVG image rep stays vector-crisp
// instead of being upscaled from a smaller bitmap.
//
// Usage: swift scripts/render-svg.swift <input.svg> <output.png> <pixels>

import AppKit
import Foundation

guard CommandLine.arguments.count == 4 else {
    fputs("usage: render-svg <input.svg> <output.png> <pixels>\n", stderr)
    exit(2)
}

let inputURL = URL(fileURLWithPath: CommandLine.arguments[1])
let outputURL = URL(fileURLWithPath: CommandLine.arguments[2])
guard let size = Int(CommandLine.arguments[3]), size > 0 else {
    fputs("the pixel size must be a positive whole number\n", stderr)
    exit(2)
}
guard let image = NSImage(contentsOf: inputURL) else {
    fputs("could not load \(inputURL.path)\n", stderr)
    exit(1)
}
guard let bitmap = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: size,
    pixelsHigh: size,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
) else {
    fputs("could not allocate a \(size)x\(size) bitmap\n", stderr)
    exit(1)
}

NSGraphicsContext.saveGraphicsState()
guard let context = NSGraphicsContext(bitmapImageRep: bitmap) else {
    fputs("could not create the drawing context\n", stderr)
    exit(1)
}
NSGraphicsContext.current = context
context.imageInterpolation = .high
NSColor.clear.setFill()
NSRect(x: 0, y: 0, width: size, height: size).fill()
image.draw(
    in: NSRect(x: 0, y: 0, width: size, height: size),
    from: NSRect(origin: .zero, size: image.size),
    operation: .sourceOver,
    fraction: 1,
    respectFlipped: false,
    hints: [.interpolation: NSImageInterpolation.high]
)
context.flushGraphics()
NSGraphicsContext.restoreGraphicsState()

guard let data = bitmap.representation(using: .png, properties: [:]) else {
    fputs("could not encode \(outputURL.path)\n", stderr)
    exit(1)
}
try data.write(to: outputURL)
