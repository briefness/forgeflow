import SwiftUI

/// Crafted vector companion living inside the ForgeFlow Dynamic Island.
/// Expressive, restrained, and strictly GPU-composited (`offset`/`scale`/`opacity` only);
/// automatically settles into crisp static poses when Reduce Motion is enabled.
struct ForgeSparkMascot: View {
    let mood: MascotMood
    var size: CGFloat = 24
    var isActive: Bool = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false
    @State private var blink = false
    @State private var sparkPhase = false
    @State private var celebrateBurst = false

    private var shouldAnimate: Bool { isActive && !reduceMotion }

    var body: some View {
        ZStack {
            // Soft mood halo behind the companion body
            if mood != .sleeping {
                Circle()
                    .fill(
                        RadialGradient(
                            colors: [mood.accentColor.opacity(pulse ? 0.36 : 0.16), .clear],
                            center: .center,
                            startRadius: size * 0.1,
                            endRadius: size * 0.72
                        )
                    )
                    .frame(width: size * 1.45, height: size * 1.45)
            }

            // One-shot celebratory micro starburst (plays once, then rests)
            if mood == .celebrating && celebrateBurst && !reduceMotion {
                ForEach(0..<4, id: \.self) { idx in
                    let angle = Double(idx) * 90.0 + 45.0
                    RoundedRectangle(cornerRadius: 1, style: .continuous)
                        .fill(mood.accentColor.opacity(celebrateBurst ? 0.9 : 0))
                        .frame(width: max(2, size * 0.11), height: max(2, size * 0.22))
                        .offset(y: -size * 0.62)
                        .rotationEffect(.degrees(angle))
                        .transition(.scale.combined(with: .opacity))
                }
            }

            // Cute obsidian-glass squircle body with specular top rim
            ZStack {
                RoundedRectangle(cornerRadius: size * 0.34, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [
                                Color(red: 0.16, green: 0.17, blue: 0.22),
                                Color(red: 0.08, green: 0.09, blue: 0.12),
                            ],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: size * 0.34, style: .continuous)
                            .stroke(
                                LinearGradient(
                                    colors: [
                                        mood.accentColor.opacity(mood == .sleeping ? 0.22 : 0.78),
                                        Color.white.opacity(0.08),
                                    ],
                                    startPoint: .top,
                                    endPoint: .bottom
                                ),
                                lineWidth: max(0.8, size * 0.045)
                            )
                    )

                // Visor recess
                RoundedRectangle(cornerRadius: size * 0.22, style: .continuous)
                    .fill(Color.black.opacity(0.72))
                    .frame(width: size * 0.76, height: size * 0.44)
                    .offset(y: -size * 0.01)

                // Scanning cyan light bar during S5 inspection
                if mood == .inspecting {
                    RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                        .fill(mood.accentColor.opacity(0.55))
                        .frame(width: size * 0.18, height: size * 0.36)
                        .offset(x: sparkPhase ? size * 0.22 : -size * 0.22)
                        .clipShape(RoundedRectangle(cornerRadius: size * 0.22, style: .continuous))
                }

                // Expressive eyes
                eyesView
                    .offset(y: -size * 0.01)

                // Tiny cheek warmth when waiting or celebrating
                if mood == .celebrating || mood == .waitingGate {
                    HStack(spacing: size * 0.42) {
                        Capsule().fill(Color(red: 1.0, green: 0.56, blue: 0.56).opacity(0.42))
                            .frame(width: size * 0.12, height: size * 0.06)
                        Capsule().fill(Color(red: 1.0, green: 0.56, blue: 0.56).opacity(0.42))
                            .frame(width: size * 0.12, height: size * 0.06)
                    }
                    .offset(y: size * 0.11)
                }
            }
            .frame(width: size, height: size * 0.9)
            .offset(y: bodyOffsetY)
            .scaleEffect(x: bodyScaleX, y: bodyScaleY)

            // Mood micro-ornaments
            moodOrnament
        }
        .frame(width: size * 1.25, height: size * 1.15)
        .onAppear { syncAnimations() }
        .onChange(of: mood) { _, _ in syncAnimations() }
        .onChange(of: isActive) { _, _ in syncAnimations() }
    }

    @ViewBuilder
    private var eyesView: some View {
        let eyeW = max(2.2, size * 0.13)
        let eyeH: CGFloat = {
            if blink && mood != .sleeping && mood != .celebrating { return max(1.2, size * 0.04) }
            switch mood {
            case .sleeping: return max(1.5, size * 0.06)
            case .paused: return max(2.2, size * 0.13)
            case .waitingGate: return max(3.0, size * 0.19)
            case .forging: return max(2.4, size * 0.14)
            case .alert: return max(2.6, size * 0.15)
            default: return max(2.6, size * 0.16)
            }
        }()

        HStack(spacing: size * 0.19) {
            singleEye(isLeft: true, w: eyeW, h: eyeH)
            singleEye(isLeft: false, w: eyeW, h: eyeH)
        }
    }

    @ViewBuilder
    private func singleEye(isLeft: Bool, w: CGFloat, h: CGFloat) -> some View {
        switch mood {
        case .sleeping:
            // Peaceful closed crescent
            Capsule()
                .fill(Color.white.opacity(0.55))
                .frame(width: w * 1.15, height: max(1.3, size * 0.055))
                .rotationEffect(.degrees(isLeft ? 8 : -8))
        case .celebrating:
            // Joyful ^ ^ eyes
            Image(systemName: "chevron.up")
                .font(.system(size: max(6, size * 0.25), weight: .heavy))
                .foregroundColor(mood.accentColor)
        case .alert:
            Capsule()
                .fill(mood.accentColor)
                .frame(width: w * 1.05, height: h)
                .rotationEffect(.degrees(isLeft ? 14 : -14))
        default:
            RoundedRectangle(cornerRadius: w * 0.5, style: .continuous)
                .fill(mood.accentColor)
                .frame(width: w, height: h)
        }
    }

    @ViewBuilder
    private var moodOrnament: some View {
        switch mood {
        case .forging:
            // Two subtle rising forge sparks
            Circle()
                .fill(Color(red: 1.0, green: 0.84, blue: 0.42).opacity(sparkPhase ? 0.0 : 0.9))
                .frame(width: max(2, size * 0.1), height: max(2, size * 0.1))
                .offset(x: size * 0.34, y: sparkPhase ? -size * 0.58 : -size * 0.26)
            Circle()
                .fill(Color(red: 1.0, green: 0.62, blue: 0.24).opacity(sparkPhase ? 0.85 : 0.0))
                .frame(width: max(1.6, size * 0.08), height: max(1.6, size * 0.08))
                .offset(x: -size * 0.36, y: sparkPhase ? -size * 0.42 : -size * 0.18)
        case .thinking:
            Text("✦")
                .font(.system(size: max(6, size * 0.32), weight: .semibold))
                .foregroundColor(Color(red: 1.0, green: 0.82, blue: 0.38))
                .offset(x: size * 0.44, y: -size * 0.38 + (pulse ? -1.5 : 1.5))
                .rotationEffect(.degrees(sparkPhase ? 20 : -12))
        case .sleeping:
            if size >= 24 {
                Text("z")
                    .font(.system(size: max(6, size * 0.26), weight: .bold, design: .rounded))
                    .foregroundColor(Color.white.opacity(pulse ? 0.52 : 0.24))
                    .offset(x: size * 0.44, y: -size * 0.34 + (pulse ? -2.5 : 0.5))
            }
        case .paused:
            // Subtle warm amber pause badge (awake & resumable)
            HStack(spacing: max(1, size * 0.04)) {
                Capsule().fill(mood.accentColor).frame(width: max(1.6, size * 0.065), height: max(4, size * 0.18))
                Capsule().fill(mood.accentColor).frame(width: max(1.6, size * 0.065), height: max(4, size * 0.18))
            }
            .opacity(pulse ? 0.95 : 0.55)
            .offset(x: size * 0.44, y: -size * 0.36)
        case .waitingGate:
            Circle()
                .fill(mood.accentColor)
                .frame(width: max(4, size * 0.18), height: max(4, size * 0.18))
                .scaleEffect(pulse ? 1.25 : 0.9)
                .offset(x: size * 0.44, y: -size * 0.38)
        default:
            EmptyView()
        }
    }

    private var bodyOffsetY: CGFloat {
        guard shouldAnimate else { return 0 }
        switch mood {
        case .forging: return pulse ? -1.4 : 1.0
        case .waitingGate: return pulse ? -2.2 : 0.2
        case .thinking: return pulse ? -1.0 : 0.6
        case .paused: return pulse ? -0.6 : 0.4
        case .sleeping: return pulse ? 0.8 : -0.4
        default: return 0
        }
    }

    private var bodyScaleX: CGFloat {
        (shouldAnimate && mood == .forging && pulse) ? 1.04 : 1.0
    }

    private var bodyScaleY: CGFloat {
        (shouldAnimate && mood == .forging && pulse) ? 0.95 : 1.0
    }

    private func syncAnimations() {
        pulse = false
        sparkPhase = false
        blink = false
        celebrateBurst = false

        guard shouldAnimate, mood != .sleeping, mood != .paused else { return }

        withAnimation(.easeInOut(duration: mood == .forging ? 0.55 : 1.35).repeatForever(autoreverses: true)) {
            pulse = true
        }
        if mood == .forging || mood == .inspecting || mood == .thinking {
            withAnimation(.easeInOut(duration: mood == .inspecting ? 1.15 : 0.88).repeatForever(autoreverses: true)) {
                sparkPhase = true
            }
        }
        if mood == .celebrating {
            withAnimation(.spring(response: 0.38, dampingFraction: 0.62)) {
                celebrateBurst = true
            }
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 1_600_000_000)
                withAnimation(.easeOut(duration: 0.3)) {
                    celebrateBurst = false
                }
            }
        }
    }
}
