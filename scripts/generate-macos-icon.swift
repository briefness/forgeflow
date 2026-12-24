import AppKit
import Foundation

// Renders a crisp obsidian-glass macOS AppIcon with a luminous forge-amber lightning spark
// across every required Apple iconset resolution, then compiles it to AppIcon.icns.

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: swift generate-macos-icon.swift <output-icns-path>\n", stderr)
    exit(1)
}

let outputIcnsPath = CommandLine.arguments[1]
let fm = FileManager.default
let tempDir = fm.temporaryDirectory.appendingPathComponent("ff-icon-\(UUID().uuidString)", isDirectory: true)
let iconsetDir = tempDir.appendingPathComponent("AppIcon.iconset", isDirectory: true)
try fm.createDirectory(at: iconsetDir, withIntermediateDirectories: true)
defer { try? fm.removeItem(at: tempDir) }

func renderIcon(size: Int) -> Data? {
    let s = CGFloat(size)
    let rep = NSBitmapImageRep(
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
    )
    guard let rep else { return nil }
    rep.size = NSSize(width: s, height: s)

    NSGraphicsContext.saveGraphicsState()
    guard let ctx = NSGraphicsContext(bitmapImageRep: rep) else {
        NSGraphicsContext.restoreGraphicsState()
        return nil
    }
    NSGraphicsContext.current = ctx
    let cg = ctx.cgContext
    cg.clear(CGRect(x: 0, y: 0, width: s, height: s))

    // macOS standard icon safe padding (~10% inset)
    let inset = s * 0.098
    let tileRect = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let radius = tileRect.width * 0.225
    let tilePath = NSBezierPath(roundedRect: tileRect, xRadius: radius, yRadius: radius)

    // Soft outer drop shadow on large sizes
    cg.saveGState()
    if size >= 64 {
        cg.setShadow(
            offset: CGSize(width: 0, height: -s * 0.022),
            blur: s * 0.045,
            color: NSColor(white: 0, alpha: 0.42).cgColor
        )
    }
    NSColor(red: 0.05, green: 0.055, blue: 0.075, alpha: 1.0).setFill()
    tilePath.fill()
    cg.restoreGState()

    // Clip to obsidian squircle
    cg.saveGState()
    tilePath.addClip()

    // Deep obsidian vertical gradient
    let bgGrad = NSGradient(colors: [
        NSColor(red: 0.145, green: 0.155, blue: 0.205, alpha: 1.0),
        NSColor(red: 0.055, green: 0.060, blue: 0.082, alpha: 1.0),
        NSColor(red: 0.028, green: 0.030, blue: 0.042, alpha: 1.0),
    ])!
    bgGrad.draw(in: tileRect, angle: -90)

    // Warm forge radial glow behind the spark
    let glowCenter = CGPoint(x: s * 0.5, y: s * 0.48)
    let glowGrad = NSGradient(colors: [
        NSColor(red: 1.00, green: 0.68, blue: 0.24, alpha: 0.34),
        NSColor(red: 1.00, green: 0.46, blue: 0.18, alpha: 0.10),
        NSColor(red: 0.0, green: 0.0, blue: 0.0, alpha: 0.0),
    ])!
    glowGrad.draw(
        fromCenter: glowCenter, radius: 0,
        toCenter: glowCenter, radius: tileRect.width * 0.46,
        options: []
    )

    // Crisp ForgeFlow lightning spark mark
    let bolt = NSBezierPath()
    func pt(_ nx: CGFloat, _ ny: CGFloat) -> CGPoint {
        CGPoint(x: tileRect.minX + tileRect.width * nx, y: tileRect.minY + tileRect.height * ny)
    }
    bolt.move(to: pt(0.56, 0.80))
    bolt.line(to: pt(0.28, 0.46))
    bolt.line(to: pt(0.49, 0.46))
    bolt.line(to: pt(0.43, 0.20))
    bolt.line(to: pt(0.72, 0.55))
    bolt.line(to: pt(0.51, 0.55))
    bolt.close()

    cg.saveGState()
    if size >= 64 {
        cg.setShadow(
            offset: CGSize(width: 0, height: -s * 0.01),
            blur: s * 0.05,
            color: NSColor(red: 1.0, green: 0.66, blue: 0.20, alpha: 0.55).cgColor
        )
    }
    let boltGrad = NSGradient(colors: [
        NSColor(red: 1.00, green: 0.88, blue: 0.54, alpha: 1.0),
        NSColor(red: 1.00, green: 0.64, blue: 0.22, alpha: 1.0),
        NSColor(red: 0.96, green: 0.44, blue: 0.18, alpha: 1.0),
    ])!
    boltGrad.draw(in: bolt, angle: -80)
    cg.restoreGState()

    // Inner tiny cyan satellite spark (top right) for ForgeFlow identity
    let starSize = tileRect.width * 0.085
    let starCenter = pt(0.71, 0.72)
    let star = NSBezierPath()
    star.move(to: CGPoint(x: starCenter.x, y: starCenter.y + starSize))
    star.curve(to: CGPoint(x: starCenter.x + starSize, y: starCenter.y),
               controlPoint1: CGPoint(x: starCenter.x + starSize * 0.15, y: starCenter.y + starSize * 0.15),
               controlPoint2: CGPoint(x: starCenter.x + starSize * 0.15, y: starCenter.y + starSize * 0.15))
    star.curve(to: CGPoint(x: starCenter.x, y: starCenter.y - starSize),
               controlPoint1: CGPoint(x: starCenter.x + starSize * 0.15, y: starCenter.y - starSize * 0.15),
               controlPoint2: CGPoint(x: starCenter.x + starSize * 0.15, y: starCenter.y - starSize * 0.15))
    star.curve(to: CGPoint(x: starCenter.x - starSize, y: starCenter.y),
               controlPoint1: CGPoint(x: starCenter.x - starSize * 0.15, y: starCenter.y - starSize * 0.15),
               controlPoint2: CGPoint(x: starCenter.x - starSize * 0.15, y: starCenter.y - starSize * 0.15))
    star.curve(to: CGPoint(x: starCenter.x, y: starCenter.y + starSize),
               controlPoint1: CGPoint(x: starCenter.x - starSize * 0.15, y: starCenter.y + starSize * 0.15),
               controlPoint2: CGPoint(x: starCenter.x - starSize * 0.15, y: starCenter.y + starSize * 0.15))
    star.close()
    NSColor(red: 0.34, green: 0.88, blue: 0.84, alpha: 0.92).setFill()
    star.fill()

    // Top specular glass rim inside squircle
    let rimPath = NSBezierPath(roundedRect: tileRect.insetBy(dx: max(0.75, s * 0.008), dy: max(0.75, s * 0.008)), xRadius: radius, yRadius: radius)
    rimPath.lineWidth = max(1.0, s * 0.012)
    NSColor(white: 1.0, alpha: 0.16).setStroke()
    rimPath.stroke()

    cg.restoreGState()
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])
}

let specs: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]

for (filename, px) in specs {
    guard let png = renderIcon(size: px) else {
        fputs("Failed to render \(filename)\n", stderr)
        exit(1)
    }
    try png.write(to: iconsetDir.appendingPathComponent(filename))
}

let outURL = URL(fileURLWithPath: outputIcnsPath)
try fm.createDirectory(at: outURL.deletingLastPathComponent(), withIntermediateDirectories: true)

let iconutil = Process()
iconutil.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
iconutil.arguments = ["-c", "icns", iconsetDir.path, "-o", outURL.path]
try iconutil.run()
iconutil.waitUntilExit()
guard iconutil.terminationStatus == 0 else {
    fputs("iconutil failed with status \(iconutil.terminationStatus)\n", stderr)
    exit(iconutil.terminationStatus)
}
print("[forgeflow-mac] Generated AppIcon.icns -> \(outURL.path)")
