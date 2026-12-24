import AppKit
import Foundation

// Renders ForgeFlow's original Dual-Blade "FF" brand mark (Forge + Flow interlocking
// geometric blades on an exact 24×24 SVG grid, slope dx/dy = -0.25) across every required
// Apple iconset resolution, then compiles it to AppIcon.icns.
//
// Single Source of Truth (matches MenuBarController.swift, ProjectSidebar.vue, AuthLoginScreen.vue, index.html):
//   Upper Blade (Forge): M 6.7 4 L 19.3 4 L 18.3 8 L 9.7 8 L 8.7 12 L 4.7 12 Z
//   Lower Blade (Flow):  M 10.9 10 L 18.1 10 L 17.1 14 L 13.5 14 L 12.0 20 L 8.4 20 Z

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

let upperBladeSVG: [(CGFloat, CGFloat)] = [
    (6.7, 4.0), (19.3, 4.0), (18.3, 8.0), (9.7, 8.0), (8.7, 12.0), (4.7, 12.0),
]
let lowerBladeSVG: [(CGFloat, CGFloat)] = [
    (10.9, 10.0), (18.1, 10.0), (17.1, 14.0), (13.5, 14.0), (12.0, 20.0), (8.4, 20.0),
]

func svgPoly(_ pts: [(CGFloat, CGFloat)], in rect: CGRect) -> NSBezierPath {
    let p = NSBezierPath()
    for (i, (x, y)) in pts.enumerated() {
        let gp = CGPoint(
            x: rect.minX + (x / 24.0) * rect.width,
            y: rect.minY + ((24.0 - y) / 24.0) * rect.height
        )
        if i == 0 { p.move(to: gp) } else { p.line(to: gp) }
    }
    p.close()
    return p
}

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
        NSColor(red: 0.026, green: 0.029, blue: 0.040, alpha: 1.0),
    ])!
    bgGrad.draw(in: tileRect, angle: -90)

    // Subtle dual-tone ambient glow (warm amber top-left, cool cyan bottom-right)
    let warmCenter = CGPoint(x: tileRect.minX + tileRect.width * 0.36, y: tileRect.minY + tileRect.height * 0.62)
    NSGradient(colors: [
        NSColor(red: 1.00, green: 0.60, blue: 0.22, alpha: 0.24),
        NSColor(red: 1.00, green: 0.46, blue: 0.18, alpha: 0.0),
    ])!.draw(fromCenter: warmCenter, radius: 0, toCenter: warmCenter, radius: tileRect.width * 0.48, options: [])

    let coolCenter = CGPoint(x: tileRect.minX + tileRect.width * 0.60, y: tileRect.minY + tileRect.height * 0.34)
    NSGradient(colors: [
        NSColor(red: 0.26, green: 0.86, blue: 0.84, alpha: 0.20),
        NSColor(red: 0.18, green: 0.62, blue: 0.86, alpha: 0.0),
    ])!.draw(fromCenter: coolCenter, radius: 0, toCenter: coolCenter, radius: tileRect.width * 0.46, options: [])

    let markRect = tileRect.insetBy(dx: tileRect.width * 0.115, dy: tileRect.height * 0.115)

    // Upper Blade: Forge (warm amber -> molten orange)
    let upperPath = svgPoly(upperBladeSVG, in: markRect)
    cg.saveGState()
    if size >= 64 {
        cg.setShadow(
            offset: CGSize(width: 0, height: -s * 0.008),
            blur: s * 0.04,
            color: NSColor(red: 1.0, green: 0.58, blue: 0.20, alpha: 0.42).cgColor
        )
    }
    NSGradient(colors: [
        NSColor(red: 1.00, green: 0.84, blue: 0.46, alpha: 1.0),
        NSColor(red: 0.99, green: 0.58, blue: 0.22, alpha: 1.0),
        NSColor(red: 0.94, green: 0.42, blue: 0.18, alpha: 1.0),
    ])!.draw(in: upperPath, angle: -42)
    cg.restoreGState()

    // Lower Blade: Flow (luminous cyan -> crisp sky teal)
    let lowerPath = svgPoly(lowerBladeSVG, in: markRect)
    cg.saveGState()
    if size >= 64 {
        cg.setShadow(
            offset: CGSize(width: 0, height: -s * 0.008),
            blur: s * 0.04,
            color: NSColor(red: 0.24, green: 0.84, blue: 0.84, alpha: 0.36).cgColor
        )
    }
    NSGradient(colors: [
        NSColor(red: 0.46, green: 0.94, blue: 0.88, alpha: 1.0),
        NSColor(red: 0.24, green: 0.80, blue: 0.86, alpha: 1.0),
        NSColor(red: 0.16, green: 0.62, blue: 0.84, alpha: 1.0),
    ])!.draw(in: lowerPath, angle: -42)
    cg.restoreGState()

    // Specular 1px glass inner rim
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
