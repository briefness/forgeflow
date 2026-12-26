import SwiftUI

/// Crafted vector companion living inside the ForgeFlow Dynamic Island.
/// Expressive, restrained, and strictly GPU-composited (`offset`/`scale`/`opacity` only);
/// automatically settles into crisp static poses when Reduce Motion is enabled.
struct ForgeSparkMascot: View {
    let mood: MascotMood
    var size: CGFloat = 24
    var isActive: Bool = true
    var eventPulseToken: UInt64 = 0

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false
    @State private var celebrateBurst = false
    @State private var eventStrike = false
    @State private var reactionTask: Task<Void, Never>?

    private var shouldAnimate: Bool { isActive && !reduceMotion }

    var body: some View {
        ZStack {
            // Layered concentric GPU solid aura (constant ShapeStyle fill + view-level opacity avoids _ShapeStyle_Pack CPU animation)
            if mood != .sleeping {
                Circle()
                    .fill(mood.accentColor)
                    .frame(width: size * 1.38, height: size * 1.38)
                    .opacity((eventStrike || pulse) ? 0.19 : 0.10)
                Circle()
                    .fill(mood.accentColor)
                    .frame(width: size * 1.12, height: size * 1.12)
                    .opacity((eventStrike || pulse) ? 0.16 : 0.08)
            }

            // One-shot celebratory micro starburst (plays once, then rests at 0% CPU)
            if mood == .celebrating && celebrateBurst && !reduceMotion {
                ForEach(0..<4, id: \.self) { idx in
                    let angle = Double(idx) * 90.0 + 45.0
                    RoundedRectangle(cornerRadius: 1, style: .continuous)
                        .fill(mood.accentColor.opacity(0.88))
                        .frame(width: max(2, size * 0.11), height: max(2, size * 0.22))
                        .offset(y: -size * 0.62)
                        .rotationEffect(.degrees(angle))
                }
            }

            // Obsidian-glass squircle body using pure GPU solid CAShapeLayers
            ZStack {
                RoundedRectangle(cornerRadius: size * 0.34, style: .continuous)
                    .fill(Color(red: 0.11, green: 0.12, blue: 0.16))
                    .overlay(
                        RoundedRectangle(cornerRadius: size * 0.34, style: .continuous)
                            .stroke(mood.accentColor, lineWidth: max(0.85, size * 0.045))
                            .opacity(mood == .sleeping ? 0.22 : (eventStrike ? 0.88 : 0.58))
                    )

                // Top specular glass highlight
                Capsule()
                    .fill(Color.white.opacity(0.12))
                    .frame(width: size * 0.56, height: max(1, size * 0.05))
                    .offset(y: -size * 0.34)

                // Visor recess
                RoundedRectangle(cornerRadius: size * 0.22, style: .continuous)
                    .fill(Color.black.opacity(0.74))
                    .frame(width: size * 0.76, height: size * 0.44)
                    .offset(y: -size * 0.01)

                // Event-driven scanning cyan light bar during S5 inspection
                if mood == .inspecting {
                    RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                        .fill(mood.accentColor)
                        .frame(width: size * 0.18, height: size * 0.36)
                        .opacity(eventStrike ? 0.62 : 0.26)
                        .offset(x: eventStrike ? size * 0.18 : -size * 0.18)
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
        .onDisappear { cancelAnimations() }
        .onChange(of: mood) { _, _ in syncAnimations() }
        .onChange(of: isActive) { _, _ in syncAnimations() }
        .onChange(of: eventPulseToken) { _, _ in triggerEventReaction() }
    }

    @ViewBuilder
    private var eyesView: some View {
        let eyeW = max(2.4, size * 0.14)
        let eyeH: CGFloat = {
            switch mood {
            case .sleeping: return max(1.5, size * 0.06)
            case .paused: return max(2.2, size * 0.13)
            case .waitingGate: return max(3.2, size * 0.195)
            case .forging: return max(2.5, size * 0.145)
            case .alert: return max(2.6, size * 0.15)
            default: return max(2.7, size * 0.16)
            }
        }()
        let squintY: CGFloat = (eventStrike && !reduceMotion && mood != .sleeping && mood != .celebrating) ? 0.52 : 1.0

        HStack(spacing: size * 0.19) {
            singleEye(isLeft: true, w: eyeW, h: eyeH)
            singleEye(isLeft: false, w: eyeW, h: eyeH)
        }
        .scaleEffect(x: 1.0, y: squintY)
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
        case .forging:
            // Focused craftsperson eyes angled inward with determination
            Capsule()
                .fill(mood.accentColor)
                .frame(width: w * 1.12, height: h)
                .rotationEffect(.degrees(isLeft ? 10 : -10))
        case .alert:
            Capsule()
                .fill(mood.accentColor)
                .frame(width: w * 1.05, height: h)
                .rotationEffect(.degrees(isLeft ? 16 : -16))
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
            // Event-driven forge spark burst whenever a real file/check lands, plus subtle glowing ember
            let dot = max(2.6, size * 0.145)
            Circle()
                .fill(Color(red: 1.0, green: 0.86, blue: 0.44))
                .frame(width: dot, height: dot)
                .scaleEffect(eventStrike ? 1.28 : 0.72)
                .opacity(eventStrike ? 1.0 : (pulse ? 0.78 : 0.32))
                .offset(x: size * 0.42, y: eventStrike ? -size * 0.52 : -size * 0.34)
            Circle()
                .fill(Color(red: 1.0, green: 0.64, blue: 0.24))
                .frame(width: max(2.2, size * 0.11), height: max(2.2, size * 0.11))
                .scaleEffect(eventStrike ? 1.0 : 0.45)
                .opacity((eventStrike && !reduceMotion) ? 0.95 : 0.0)
                .offset(x: -size * 0.42, y: -size * 0.44)
        case .thinking:
            Text("✦")
                .font(.system(size: max(6, size * 0.32), weight: .semibold))
                .foregroundColor(Color(red: 1.0, green: 0.82, blue: 0.38))
                .offset(x: size * 0.44, y: -size * 0.38 + (eventStrike ? -1.6 : 0))
                .rotationEffect(.degrees(eventStrike ? 18 : 0))
        case .sleeping:
            if size >= 24 {
                Text("z")
                    .font(.system(size: max(6, size * 0.26), weight: .bold, design: .rounded))
                    .foregroundColor(Color.white.opacity(0.32))
                    .offset(x: size * 0.44, y: -size * 0.36)
            }
        case .paused:
            // Subtle warm amber pause badge (awake & resumable)
            HStack(spacing: max(1, size * 0.04)) {
                Capsule().fill(mood.accentColor).frame(width: max(1.6, size * 0.065), height: max(4, size * 0.18))
                Capsule().fill(mood.accentColor).frame(width: max(1.6, size * 0.065), height: max(4, size * 0.18))
            }
            .opacity(0.88)
            .offset(x: size * 0.44, y: -size * 0.36)
        case .waitingGate:
            Circle()
                .fill(mood.accentColor)
                .frame(width: max(4, size * 0.18), height: max(4, size * 0.18))
                .scaleEffect(pulse ? 1.24 : 1.0)
                .offset(x: size * 0.44, y: -size * 0.38)
        default:
            EmptyView()
        }
    }

    private var bodyOffsetY: CGFloat {
        if eventStrike && !reduceMotion { return -1.6 }
        if pulse && !reduceMotion { return -1.2 }
        return 0
    }

    private var bodyScaleX: CGFloat {
        (eventStrike && !reduceMotion) ? 1.05 : 1.0
    }

    private var bodyScaleY: CGFloat {
        (eventStrike && !reduceMotion) ? 0.95 : 1.0
    }

    private func cancelAnimations() {
        reactionTask?.cancel()
        reactionTask = nil
        var tx = Transaction(animation: nil)
        tx.disablesAnimations = true
        withTransaction(tx) {
            pulse = false
            eventStrike = false
            celebrateBurst = false
        }
    }

    private func triggerEventReaction() {
        guard shouldAnimate, mood == .forging || mood == .thinking || mood == .inspecting else { return }
        reactionTask?.cancel()
        withAnimation(.easeOut(duration: 0.10)) {
            eventStrike = true
        }
        reactionTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 150_000_000)
            guard !Task.isCancelled else { return }
            withAnimation(.easeOut(duration: 0.12)) {
                eventStrike = false
            }
        }
    }

    private func syncAnimations() {
        cancelAnimations()
        guard shouldAnimate, mood != .sleeping, mood != .paused else { return }

        // Discrete one-shot entrance chime on state transitions (zero permanent 120fps repeatForever loop)
        if mood == .waitingGate || mood == .alert {
            withAnimation(.easeOut(duration: 0.22)) {
                pulse = true
            }
            reactionTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: 320_000_000)
                guard !Task.isCancelled else { return }
                withAnimation(.easeOut(duration: 0.24)) {
                    pulse = false
                }
            }
        } else if mood == .celebrating {
            withAnimation(.easeOut(duration: 0.24)) {
                celebrateBurst = true
                pulse = true
            }
            reactionTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: 1_200_000_000)
                guard !Task.isCancelled else { return }
                withAnimation(.easeOut(duration: 0.26)) {
                    celebrateBurst = false
                    pulse = false
                }
            }
        }
    }
}
