import AppKit
import SwiftUI

struct NotchMetrics: Equatable {
    let hasNotch: Bool
    let notchWidth: CGFloat
    let notchHeight: CGFloat
    let topOffset: CGFloat
    let screenFrame: CGRect

    static func measure(for screen: NSScreen) -> NotchMetrics {
        let safeTop = screen.safeAreaInsets.top
        if safeTop > 0,
           let left = screen.auxiliaryTopLeftArea,
           let right = screen.auxiliaryTopRightArea {
            let width = max(160, screen.frame.width - left.width - right.width)
            return NotchMetrics(
                hasNotch: true,
                notchWidth: width,
                notchHeight: max(30, safeTop),
                topOffset: 0,
                screenFrame: screen.frame
            )
        }
        let menuBarHeight = max(0, screen.frame.maxY - screen.visibleFrame.maxY)
        // Dock cleanly below the system menu bar on external / non-notch displays so menu items are never covered
        let nonNotchTopOffset: CGFloat = menuBarHeight > 1 ? (menuBarHeight + 6) : 8
        return NotchMetrics(
            hasNotch: false,
            notchWidth: 0,
            notchHeight: 0,
            topOffset: nonNotchTopOffset,
            screenFrame: screen.frame
        )
    }

    func panelFrame(for contentSize: CGSize) -> CGRect {
        let x = screenFrame.midX - contentSize.width / 2
        let y = screenFrame.maxY - topOffset - contentSize.height
        return CGRect(x: round(x), y: round(y), width: ceil(contentSize.width), height: ceil(contentSize.height))
    }
}

/// Authentic MacBook notch silhouette with concave top ears when docked to hardware,
/// gracefully becoming a smooth superellipse capsule on non-notch/external displays.
struct NotchShape: Shape {
    var topCornerRadius: CGFloat
    var bottomCornerRadius: CGFloat
    var hasNotch: Bool

    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(topCornerRadius, bottomCornerRadius) }
        set {
            topCornerRadius = newValue.first
            bottomCornerRadius = newValue.second
        }
    }

    func path(in rect: CGRect) -> Path {
        if !hasNotch {
            return RoundedRectangle(cornerRadius: bottomCornerRadius, style: .continuous).path(in: rect)
        }
        let tr = min(topCornerRadius, rect.height / 2, rect.width / 4)
        let br = min(bottomCornerRadius, rect.height / 2, rect.width / 4)
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY))
        // Left concave ear
        p.addQuadCurve(
            to: CGPoint(x: rect.minX + tr, y: rect.minY + tr),
            control: CGPoint(x: rect.minX + tr, y: rect.minY)
        )
        p.addLine(to: CGPoint(x: rect.minX + tr, y: rect.maxY - br))
        // Bottom-left rounded corner
        p.addQuadCurve(
            to: CGPoint(x: rect.minX + tr + br, y: rect.maxY),
            control: CGPoint(x: rect.minX + tr, y: rect.maxY)
        )
        p.addLine(to: CGPoint(x: rect.maxX - tr - br, y: rect.maxY))
        // Bottom-right rounded corner
        p.addQuadCurve(
            to: CGPoint(x: rect.maxX - tr, y: rect.maxY - br),
            control: CGPoint(x: rect.maxX - tr, y: rect.maxY)
        )
        p.addLine(to: CGPoint(x: rect.maxX - tr, y: rect.minY + tr))
        // Right concave ear
        p.addQuadCurve(
            to: CGPoint(x: rect.maxX, y: rect.minY),
            control: CGPoint(x: rect.maxX - tr, y: rect.minY)
        )
        p.closeSubpath()
        return p
    }
}

/// Open-top specular rim stroke for notched displays so `y = 0` melts seamlessly into
/// the physical black camera bezel without drawing a 1px horizontal seam line at the top edge.
struct NotchRimShape: Shape {
    var topCornerRadius: CGFloat
    var bottomCornerRadius: CGFloat
    var hasNotch: Bool

    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(topCornerRadius, bottomCornerRadius) }
        set {
            topCornerRadius = newValue.first
            bottomCornerRadius = newValue.second
        }
    }

    func path(in rect: CGRect) -> Path {
        if !hasNotch {
            return RoundedRectangle(cornerRadius: bottomCornerRadius, style: .continuous).path(in: rect)
        }
        let tr = min(topCornerRadius, rect.height / 2, rect.width / 4)
        let br = min(bottomCornerRadius, rect.height / 2, rect.width / 4)
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY))
        p.addQuadCurve(
            to: CGPoint(x: rect.minX + tr, y: rect.minY + tr),
            control: CGPoint(x: rect.minX + tr, y: rect.minY)
        )
        p.addLine(to: CGPoint(x: rect.minX + tr, y: rect.maxY - br))
        p.addQuadCurve(
            to: CGPoint(x: rect.minX + tr + br, y: rect.maxY),
            control: CGPoint(x: rect.minX + tr, y: rect.maxY)
        )
        p.addLine(to: CGPoint(x: rect.maxX - tr - br, y: rect.maxY))
        p.addQuadCurve(
            to: CGPoint(x: rect.maxX - tr, y: rect.maxY - br),
            control: CGPoint(x: rect.maxX - tr, y: rect.maxY)
        )
        p.addLine(to: CGPoint(x: rect.maxX - tr, y: rect.minY + tr))
        p.addQuadCurve(
            to: CGPoint(x: rect.maxX, y: rect.minY),
            control: CGPoint(x: rect.maxX - tr, y: rect.minY)
        )
        return p
    }
}
