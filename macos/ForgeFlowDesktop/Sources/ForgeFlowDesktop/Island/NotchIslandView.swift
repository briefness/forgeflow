import SwiftUI

struct NotchIslandView: View {
    @ObservedObject var store: ForgeFlowStore
    @ObservedObject var controller: NotchPanelController
    @ObservedObject var updater: EngineUpdateManager
    @ObservedObject private var l10n = DesktopL10n.shared

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var rejectNote = ""
    @State private var showRejectInput = false
    @State private var confirmCancelArmed = false
    @State private var armedRejectOptionId: String?
    @State private var quickReq = ""
    @State private var quickTerminal: QuickTerminalKind = .web
    @State private var deepTab: IslandDeepTab = .overview
    @FocusState private var rejectFocused: Bool
    @FocusState private var quickFocused: Bool

    private var item: ActiveIslandItem? { store.primaryItem }
    private var mood: MascotMood { store.currentMood }
    private var metrics: NotchMetrics { controller.metrics }
    private var mode: IslandPresentationMode { controller.mode }
    private var canAnimateContinuously: Bool { !reduceMotion && !controller.isPowerSavingPaused }

    private var currentThumbnail: NSImage? {
        guard let item else { return nil }
        return store.thumbnailsByRunId[item.id]
    }

    private var notchTopSafeHeight: CGFloat {
        metrics.hasNotch ? max(32, metrics.notchHeight) : 0
    }

    private var compactWidth: CGFloat {
        metrics.hasNotch ? (metrics.notchWidth + 272) : 320
    }

    private var expandedWidth: CGFloat {
        metrics.hasNotch ? max(504, metrics.notchWidth + 292) : 472
    }

    private var deepExpandedWidth: CGFloat {
        metrics.hasNotch ? max(564, metrics.notchWidth + 296) : 536
    }

    /// Accounts for NotchShape's concave top-ear horizontal inset (`shapeTopRadius`) on notched MacBooks
    /// so inner cards keep a true 16pt breathing margin from the vertical glass walls.
    private var bodyHorizontalPadding: CGFloat {
        metrics.hasNotch ? (shapeTopRadius + 16) : 18
    }

    private var hasUpdateBanner: Bool {
        switch updater.state {
        case .readyToApply, .shellUpdateRequired, .engineUpdateAvailableNoKey:
            return true
        default:
            return false
        }
    }

    private var targetSize: CGSize {
        let notchPad = notchTopSafeHeight
        switch mode {
        case .dormant:
            return metrics.hasNotch ? CGSize(width: metrics.notchWidth, height: metrics.notchHeight) : CGSize(width: 0, height: 0)
        case .compact:
            if metrics.hasNotch {
                return CGSize(width: compactWidth, height: max(36, metrics.notchHeight))
            }
            return CGSize(width: compactWidth, height: 36)
        case .expanded:
            let hasThumb = currentThumbnail != nil
            let bannerPad: CGFloat = hasUpdateBanner ? 42 : 0
            let multiProjectPad: CGFloat = store.activeItems.count > 1 ? 32 : 0
            let feedbackPad: CGFloat = (store.lastActionFeedback?.isEmpty == false) ? 18 : 0
            let baseH: CGFloat = {
                guard let item else { return 230 }
                if item.isWaitingGate {
                    let escCount = min(3, item.effectiveEscalationOptions.count)
                    if escCount > 0 {
                        return 228 + CGFloat(escCount) * 33
                    }
                    let extra: CGFloat = (hasThumb ? 96 : 0) + (showRejectInput ? 40 : 0)
                    return 264 + extra
                }
                if item.isCompleted { return hasThumb ? 258 : 244 }
                if item.isInterrupted { return 244 }
                if item.isFailed { return 244 }
                return 258
            }()
            return CGSize(width: expandedWidth, height: baseH + notchPad + bannerPad + multiProjectPad + feedbackPad)
        case .deepExpanded:
            let multiProjectPad: CGFloat = store.activeItems.count > 1 ? 26 : 0
            return CGSize(width: deepExpandedWidth, height: 476 + notchPad + multiProjectPad)
        case .quickCapture:
            return CGSize(width: expandedWidth, height: 222 + notchPad)
        }
    }

    private var shapeTopRadius: CGFloat {
        guard metrics.hasNotch else { return 0 }
        return mode == .compact ? 11 : 16
    }

    private var shapeBottomRadius: CGFloat {
        switch mode {
        case .dormant: return 10
        case .compact: return 18
        case .expanded, .quickCapture: return 24
        case .deepExpanded: return 26
        }
    }

    private var borderGlowColor: Color {
        if controller.alertTone != .none { return controller.alertTone.color }
        if let item, item.isWaitingGate { return Color(red: 1.0, green: 0.74, blue: 0.24) }
        if let item, item.isFailed { return Color(red: 1.0, green: 0.40, blue: 0.44) }
        return Color.white.opacity(0.18)
    }

    var body: some View {
        let _ = l10n.locale
        ZStack(alignment: .top) {
            if mode != .dormant {
                islandShell
                    .frame(width: targetSize.width, height: targetSize.height)
                    .animation(
                        reduceMotion ? .easeOut(duration: 0.12) : .timingCurve(0.22, 1.0, 0.36, 1.0, duration: 0.22),
                        value: targetSize
                    )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .onAppear {
            controller.updateReportedIslandSize(targetSize)
        }
        .onChange(of: targetSize) { _, newSize in controller.updateReportedIslandSize(newSize) }
        .onChange(of: rejectFocused) { _, focused in controller.setInputFocused(focused) }
        .onChange(of: quickFocused) { _, focused in controller.setInputFocused(focused) }
        .onChange(of: item?.id) { _, _ in
            armedRejectOptionId = nil
            confirmCancelArmed = false
        }
        .onChange(of: mode) { _, newMode in
            if newMode == .quickCapture {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { quickFocused = true }
            } else {
                if newMode == .deepExpanded {
                    if let pref = controller.preferredDeepTab {
                        deepTab = pref
                        controller.preferredDeepTab = nil
                    } else if let item {
                        deepTab = item.isWaitingGate ? .gateDetail : (item.isRunning || item.isFailed) ? .logs : .overview
                    }
                }
                showRejectInput = false
                confirmCancelArmed = false
                armedRejectOptionId = nil
                rejectFocused = false
                quickFocused = false
            }
        }
    }

    private var islandShell: some View {
        let shape = NotchShape(
            topCornerRadius: shapeTopRadius,
            bottomCornerRadius: shapeBottomRadius,
            hasNotch: metrics.hasNotch
        )
        let rimShape = NotchRimShape(
            topCornerRadius: shapeTopRadius,
            bottomCornerRadius: shapeBottomRadius,
            hasNotch: metrics.hasNotch
        )
        return ZStack {
            // Obsidian glass surface — shadow is attached strictly to the static background shape
            // so internal mascot/progress animations never trigger per-frame RBPathCopyCGPath shadow rebuilds
            shape
                .fill(Color(red: 0.025, green: 0.027, blue: 0.035))
                .shadow(
                    color: (controller.alertTone != .none ? controller.alertTone.color : Color.black).opacity(mode == .compact ? 0.42 : 0.58),
                    radius: mode == .compact ? 10 : 24,
                    y: mode == .compact ? 4 : 10
                )

            // Open-top specular inner rim light (pure GPU CAShapeLayer solid stroke, zero CPU PaintShapeLayer)
            rimShape
                .stroke(
                    borderGlowColor.opacity(controller.alertTone != .none ? 0.72 : (metrics.hasNotch ? 0.15 : 0.28)),
                    lineWidth: controller.alertTone != .none ? 1.25 : 0.9
                )

            // Subtle ambient top light tint matching current mood (pure GPU CAGradientLayer, no custom clipShape)
            if mode != .compact && mood != .sleeping {
                VStack(spacing: 0) {
                    LinearGradient(
                        colors: [mood.accentColor.opacity(0.09), .clear],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 48)
                    .padding(.horizontal, shapeTopRadius)
                    Spacer(minLength: 0)
                }
                .allowsHitTesting(false)
            }

            contentForMode
        }
        .contentShape(shape)
        .onTapGesture {
            if mode == .compact {
                controller.expand()
            }
        }
    }

    @ViewBuilder
    private var contentForMode: some View {
        switch mode {
        case .dormant:
            EmptyView()
        case .compact:
            compactView
        case .expanded:
            expandedView
        case .deepExpanded:
            deepExpandedView
        case .quickCapture:
            quickCaptureView
        }
    }

    // MARK: - 1. Compact View (Wings flanking hardware notch)

    private var compactView: some View {
        HStack(spacing: 0) {
            // Left wing: expressive mascot (event-driven forge sparks) + stage badge
            HStack(spacing: 6) {
                ForgeSparkMascot(
                    mood: mood,
                    size: 17.5,
                    isActive: mode == .compact && canAnimateContinuously && controller.alertTone != .none,
                    eventPulseToken: store.mascotPulseToken
                )
                if let item {
                    Text(
                        item.isWaitingGate
                            ? DesktopL10n.t("待拍板", "Review")
                            : item.isCompleted
                                ? DesktopL10n.t("已完成", "Done")
                                : item.isInterrupted
                                    ? DesktopL10n.t("可续跑", "Resume")
                                    : item.isFailed
                                        ? DesktopL10n.t("需处理", "Alert")
                                        : "\(item.currentStageInfo.shortCode) \(item.currentStageInfo.shortLabel)"
                    )
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundColor(
                            item.isWaitingGate || item.isInterrupted
                                ? Color(red: 1.0, green: 0.78, blue: 0.34)
                                : Color.white.opacity(0.92)
                        )
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                } else {
                    Text("ForgeFlow")
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundColor(Color.white.opacity(0.75))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, metrics.hasNotch ? 22 : 14)

            if metrics.hasNotch {
                // Strictly clear the physical camera notch with 4pt breathing room per side
                Spacer()
                    .frame(width: metrics.notchWidth + 8)
            }

            // Right wing: 6-segment deterministic stage ring (with 1Hz live heartbeat core) + active execution elapsed
            HStack(spacing: 5.5) {
                if let item {
                    let count = store.activeItems.count
                    if count > 1 {
                        Text("\(count)")
                            .font(.system(size: 9, weight: .bold).monospacedDigit())
                            .foregroundColor(.black)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1)
                            .background(Capsule().fill(Color.white.opacity(0.86)))
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    miniStageRing(for: item, heartbeatOn: store.isLiveHeartbeatOn)
                    Text(store.elapsedText(for: item))
                        .font(.system(size: 10, weight: .medium, design: .monospaced).monospacedDigit())
                        .foregroundColor(Color.white.opacity(0.72))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                } else {
                    Circle()
                        .fill(Color.white.opacity(0.28))
                        .frame(width: 6, height: 6)
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.trailing, metrics.hasNotch ? 22 : 14)
        }
        .padding(.top, metrics.hasNotch ? 2 : 0)
    }

    /// 6-segment deterministic stage ring (`S1..S6`) with a 1Hz live heartbeat core driven by the existing 1s clock tick (0% continuous spinner CPU).
    private func miniStageRing(for item: ActiveIslandItem, heartbeatOn: Bool) -> some View {
        let activeIdx = item.currentStageInfo.index
        return ZStack {
            ForEach(0..<6, id: \.self) { idx in
                let segStart = Double(idx) / 6.0 + 0.018
                let segEnd = Double(idx + 1) / 6.0 - 0.018
                let stInfo = IslandStageInfo.allCases[idx]
                let isDone = item.isCompleted || item.stages.contains(where: { $0.stageId == stInfo.rawValue && $0.status == "completed" })
                let isCurrent = !isDone && idx == activeIdx && (item.isRunning || item.isWaitingGate || item.isInterrupted)
                let segColor: Color = isDone
                    ? Color(red: 0.28, green: 0.86, blue: 0.56)
                    : isCurrent
                        ? mood.accentColor
                        : Color.white
                let segOpacity: Double = isDone
                    ? 0.92
                    : isCurrent
                        ? (item.isRunning ? (heartbeatOn ? 1.0 : 0.38) : 0.88)
                        : 0.16
                Circle()
                    .trim(from: segStart, to: segEnd)
                    .stroke(segColor, style: StrokeStyle(lineWidth: 2.0, lineCap: .round))
                    .opacity(segOpacity)
                    .rotationEffect(.degrees(-90))
            }
            if item.isRunning {
                Circle()
                    .fill(mood.accentColor)
                    .frame(width: 3.6, height: 3.6)
                    .opacity(heartbeatOn ? 1.0 : 0.24)
            } else if item.isWaitingGate || item.isInterrupted {
                Circle()
                    .fill(mood.accentColor)
                    .frame(width: 3.4, height: 3.4)
            }
        }
        .frame(width: 13.5, height: 13.5)
    }

    // MARK: - Top Flank Bar (Strict hardware notch clearance)

    private func notchFlankBar<RightContent: View>(@ViewBuilder right: () -> RightContent) -> some View {
        HStack(spacing: 0) {
            // Left ear flanking camera cutout
            HStack(spacing: 5) {
                Circle()
                    .fill(mood.accentColor)
                    .frame(width: 5.5, height: 5.5)
                Text("ForgeFlow")
                    .font(.system(size: 10.5, weight: .semibold, design: .rounded))
                    .foregroundColor(Color.white.opacity(0.58))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.leading, 24)

            // Center empty black void dedicated to the physical camera notch
            Spacer()
                .frame(width: metrics.notchWidth + 12)

            // Right ear flanking camera cutout
            HStack(spacing: 5) {
                right()
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.trailing, 24)
        }
        .frame(height: notchTopSafeHeight)
    }

    private func notchFlankActionButtons(isDeep: Bool) -> some View {
        Group {
            headerIconButton(systemName: "plus", help: DesktopL10n.t("新建任务 (⌥⇧F)", "New Task (⌥⇧F)"), size: 22, hitSize: 27) {
                controller.openQuickCapture()
            }
            if item != nil {
                headerIconButton(
                    systemName: isDeep ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                    help: isDeep ? DesktopL10n.t("返回简版", "Compact Card") : DesktopL10n.t("展开更多信息", "Expand Details"),
                    size: 22,
                    hitSize: 27
                ) {
                    if isDeep { controller.collapseToExpanded() }
                    else { controller.expandDeep() }
                }
            }
            headerIconButton(systemName: "macwindow", help: DesktopL10n.t("打开主窗口", "Open Workspace"), size: 22, hitSize: 27) {
                controller.openMainWindow(projectId: item?.project.id, runId: item?.id, tab: item?.isWaitingGate == true ? "gate" : nil)
            }
            headerIconButton(systemName: "chevron.up", help: DesktopL10n.t("收起灵动岛 (Esc)", "Collapse (Esc)"), size: 22, hitSize: 27) {
                controller.collapse()
            }
        }
    }

    // MARK: - 2. Expanded Interactive View

    private var expandedView: some View {
        VStack(alignment: .leading, spacing: 0) {
            if metrics.hasNotch {
                notchFlankBar {
                    notchFlankActionButtons(isDeep: false)
                }
            }

            VStack(alignment: .leading, spacing: 11) {
                headerBar(isDeep: false)

                if hasUpdateBanner {
                    updateBanner
                }

                if let item {
                    stageRail(for: item)
                    if item.isWaitingGate, let gate = item.pendingGate {
                        gateCard(item: item, gate: gate)
                    } else if item.isCompleted {
                        completedCard(item: item)
                    } else if item.isInterrupted {
                        interruptedCard(item: item)
                    } else if item.isFailed {
                        failedCard(item: item)
                    } else {
                        runningCard(item: item)
                    }
                } else {
                    idleGreetingCard
                }

                if let fb = store.lastActionFeedback, !fb.isEmpty {
                    HStack(spacing: 6) {
                        Circle().fill(Color(red: 0.30, green: 0.86, blue: 0.58)).frame(width: 5, height: 5)
                        Text(fb)
                            .font(.system(size: 10.5))
                            .foregroundColor(Color.white.opacity(0.68))
                            .lineLimit(1)
                        Spacer()
                    }
                    .padding(.top, -4)
                }
            }
            .padding(.horizontal, bodyHorizontalPadding)
            .padding(.top, metrics.hasNotch ? 8 : 12)
            .padding(.bottom, 14)
        }
    }

    // MARK: - 3. Deep Expanded View (More Info: Metrics, Full Logs, Gate Details)

    private var deepExpandedView: some View {
        VStack(alignment: .leading, spacing: 0) {
            if metrics.hasNotch {
                notchFlankBar {
                    notchFlankActionButtons(isDeep: true)
                }
            }

            VStack(alignment: .leading, spacing: 11) {
                headerBar(isDeep: true)

                if let item {
                    // Segmented tab bar
                    HStack(spacing: 4) {
                        ForEach(IslandDeepTab.allCases) { tab in
                            Button {
                                deepTab = tab
                            } label: {
                                Text(tab.label)
                                    .font(.system(size: 11.5, weight: deepTab == tab ? .semibold : .medium))
                                    .foregroundColor(deepTab == tab ? .black : Color.white.opacity(0.72))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 5)
                                    .background(
                                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                                            .fill(deepTab == tab ? Color.white.opacity(0.92) : Color.clear)
                                    )
                            }
                            .buttonStyle(IslandPressButtonStyle(reduceMotion: reduceMotion))
                        }
                    }
                    .padding(3)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.white.opacity(0.07)))

                    switch deepTab {
                    case .overview:
                        deepOverviewTab(item: item)
                    case .logs:
                        deepLogsTab(item: item)
                    case .gateDetail:
                        deepGateDetailTab(item: item)
                    }

                    // Persistent footer bar
                    HStack(spacing: 8) {
                        islandButton(label: DesktopL10n.t("主窗口", "Workspace"), icon: "macwindow", style: .subtle) {
                            controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: item.isWaitingGate ? "gate" : "files")
                        }
                        if item.isAppReadyForPreview {
                            islandButton(label: DesktopL10n.t("实时预览", "Live Preview"), icon: "arrow.up.right.square", style: .primary(mood.accentColor)) {
                                store.openLivePreview(projectId: item.project.id, runId: item.id)
                                controller.collapse()
                            }
                        } else if item.hasDesignPrototype {
                            islandButton(label: DesktopL10n.t("看设计稿", "Prototype"), icon: "paintbrush", style: .primary(mood.accentColor)) {
                                store.openDesignPrototype(projectId: item.project.id, runId: item.id)
                                controller.collapse()
                            }
                        }
                        if let wsPath = item.project.workspacePath {
                            islandButton(label: "Finder", icon: "folder", style: .subtle) {
                                store.revealInFinder(path: wsPath)
                            }
                        }
                        Spacer()
                        islandButton(label: DesktopL10n.t("收起详情", "Collapse"), icon: "arrow.down.right.and.arrow.up.left", style: .ghost) {
                            controller.collapseToExpanded()
                        }
                    }
                } else {
                    idleGreetingCard
                    Spacer()
                }
            }
            .padding(.horizontal, metrics.hasNotch ? (shapeTopRadius + 18) : 20)
            .padding(.top, metrics.hasNotch ? 8 : 12)
            .padding(.bottom, 16)
        }
    }

    // MARK: - 4. Quick Capture View (One-Line Forge from Anywhere)

    private var quickCaptureView: some View {
        VStack(alignment: .leading, spacing: 0) {
            if metrics.hasNotch {
                notchFlankBar {
                    Button { controller.collapse() } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(Color.white.opacity(0.70))
                            .frame(width: 21, height: 21)
                            .background(Circle().fill(Color.white.opacity(0.10)))
                    }
                    .buttonStyle(.plain)
                    .help(DesktopL10n.t("关闭 (Esc)", "Close (Esc)"))
                }
            }

            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    ForgeSparkMascot(mood: .thinking, size: 28, isActive: canAnimateContinuously)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(DesktopL10n.t("一句话新建锻造任务", "Quick Forge a New Project"))
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundColor(.white)
                        Text(DesktopL10n.t("回车即刻在后台启动全自动 6 阶段流水线", "Press Return to start the autonomous 6-stage pipeline"))
                            .font(.system(size: 10.5))
                            .foregroundColor(Color.white.opacity(0.55))
                    }
                    Spacer()
                    if !metrics.hasNotch {
                        Button { controller.collapse() } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundColor(Color.white.opacity(0.6))
                                .frame(width: 26, height: 26)
                                .background(Circle().fill(Color.white.opacity(0.08)))
                        }
                        .buttonStyle(IslandPressButtonStyle(reduceMotion: reduceMotion))
                    }
                }

                TextField(DesktopL10n.t("例如：做一个支持多币种记账的极简应用…", "e.g., A minimal multi-currency expense tracker…"), text: $quickReq)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12.5))
                    .foregroundColor(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .fill(Color.white.opacity(0.08))
                            .overlay(
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .stroke(Color.white.opacity(quickFocused ? 0.34 : 0.12), lineWidth: 1)
                            )
                    )
                    .focused($quickFocused)
                    .onSubmit { submitQuickCreate() }

                HStack(spacing: 6) {
                    ForEach(QuickTerminalKind.allCases) { kind in
                        Button {
                            quickTerminal = kind
                        } label: {
                            Text(kind.label)
                                .font(.system(size: 10.5, weight: quickTerminal == kind ? .semibold : .medium))
                                .foregroundColor(quickTerminal == kind ? .black : Color.white.opacity(0.74))
                                .padding(.horizontal, 9)
                                .padding(.vertical, 4.5)
                                .background(
                                    Capsule().fill(quickTerminal == kind ? Color.white.opacity(0.92) : Color.white.opacity(0.07))
                                )
                        }
                        .buttonStyle(IslandPressButtonStyle(reduceMotion: reduceMotion))
                    }
                    Spacer()
                    islandButton(
                        label: store.actionBusy ? DesktopL10n.t("创建中…", "Creating…") : DesktopL10n.t("立即锻造", "Forge Now"),
                        icon: "sparkles",
                        style: .primary(Color(red: 1.0, green: 0.72, blue: 0.28))
                    ) {
                        submitQuickCreate()
                    }
                    .disabled(store.actionBusy || quickReq.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .padding(.horizontal, bodyHorizontalPadding)
            .padding(.top, metrics.hasNotch ? 8 : 12)
            .padding(.bottom, 14)
        }
    }

    // MARK: - Subviews

    private func headerBar(isDeep: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if store.activeItems.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 5) {
                        ForEach(store.activeItems) { entry in
                            let selected = entry.id == item?.id
                            Button {
                                store.selectedRunId = entry.id
                            } label: {
                                HStack(spacing: 5) {
                                    Circle()
                                        .fill(entry.mood.accentColor)
                                        .frame(width: 5.5, height: 5.5)
                                    Text(entry.project.name)
                                        .font(.system(size: 10, weight: selected ? .semibold : .medium))
                                        .lineLimit(1)
                                }
                                .foregroundColor(selected ? .white : Color.white.opacity(0.58))
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3.5)
                                .background(
                                    Capsule().fill(selected ? Color.white.opacity(0.14) : Color.white.opacity(0.05))
                                )
                            }
                            .buttonStyle(IslandPressButtonStyle(reduceMotion: reduceMotion))
                        }
                    }
                }
            }

            HStack(spacing: 10) {
                ForgeSparkMascot(
                    mood: mood,
                    size: 30,
                    isActive: canAnimateContinuously,
                    eventPulseToken: store.mascotPulseToken
                )

                VStack(alignment: .leading, spacing: 2) {
                    Text(item?.project.name ?? DesktopL10n.t("ForgeFlow 灵动岛", "ForgeFlow Island"))
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundColor(.white)
                        .lineLimit(1)
                    HStack(spacing: 6) {
                        Text(mood.caption)
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundColor(mood.accentColor)
                        if let item {
                            Text("·")
                                .foregroundColor(Color.white.opacity(0.32))
                            let costSuffix: String = {
                                guard let cost = item.run.estimatedCostUsd, cost > 0 else { return "" }
                                return cost < 0.01 ? String(format: " · $%.3f", cost) : String(format: " · $%.2f", cost)
                            }()
                            Text("v\(item.run.iterationNo ?? 1) · \(store.elapsedText(for: item))\(costSuffix)")
                                .font(.system(size: 10.5, design: .monospaced).monospacedDigit())
                                .foregroundColor(Color.white.opacity(0.58))
                        }
                    }
                }

                Spacer()

                if !metrics.hasNotch {
                    HStack(spacing: 5) {
                        headerIconButton(systemName: "plus", help: DesktopL10n.t("新建任务 (⌥⇧F)", "New Task (⌥⇧F)")) {
                            controller.openQuickCapture()
                        }
                        if item != nil {
                            headerIconButton(
                                systemName: isDeep ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                                help: isDeep ? DesktopL10n.t("返回简版", "Compact Card") : DesktopL10n.t("展开更多信息", "Expand Details")
                            ) {
                                if isDeep { controller.collapseToExpanded() }
                                else { controller.expandDeep() }
                            }
                        }
                        headerIconButton(systemName: "macwindow", help: DesktopL10n.t("打开主窗口", "Open Workspace")) {
                            controller.openMainWindow(projectId: item?.project.id, runId: item?.id, tab: item?.isWaitingGate == true ? "gate" : nil)
                        }
                        headerIconButton(systemName: "chevron.up", help: DesktopL10n.t("收起灵动岛 (Esc)", "Collapse (Esc)")) {
                            controller.collapse()
                        }
                    }
                }
            }
        }
    }

    private func headerIconButton(systemName: String, help: String, size: CGFloat = 24, hitSize: CGFloat = 28, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: size < 23 ? 9.5 : 10.5, weight: .semibold))
                .foregroundColor(Color.white.opacity(0.78))
                .frame(width: size, height: size)
                .background(RoundedRectangle(cornerRadius: size < 23 ? 6 : 7, style: .continuous).fill(Color.white.opacity(0.09)))
                .frame(width: max(size, hitSize), height: max(size, hitSize))
                .contentShape(Rectangle())
        }
        .buttonStyle(IslandPressButtonStyle(reduceMotion: reduceMotion))
        .help(help)
    }

    @ViewBuilder
    private var updateBanner: some View {
        switch updater.state {
        case .readyToApply(let version, _):
            HStack(spacing: 8) {
                Circle()
                    .fill(Color(red: 0.28, green: 0.86, blue: 0.56))
                    .frame(width: 6, height: 6)
                Text(DesktopL10n.t("新引擎 v\(version) 已验签就绪", "Engine v\(version) verified & ready"))
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(Color(red: 0.62, green: 0.96, blue: 0.78))
                    .lineLimit(1)
                Spacer()
                if store.runningCount > 0 {
                    Text(DesktopL10n.t("等待任务完成", "Waiting for run"))
                        .font(.system(size: 10, weight: .medium))
                        .foregroundColor(Color.white.opacity(0.60))
                } else {
                    islandButton(label: DesktopL10n.t("立即热更", "Update"), icon: "arrow.triangle.2.circlepath", style: .primary(Color(red: 0.28, green: 0.86, blue: 0.56))) {
                        Task { await updater.onApplyRequested?(version) }
                    }
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color(red: 0.16, green: 0.42, blue: 0.28).opacity(0.32)))
        case .shellUpdateRequired(let version, let url, _):
            HStack(spacing: 8) {
                Circle()
                    .fill(Color(red: 1.0, green: 0.74, blue: 0.24))
                    .frame(width: 6, height: 6)
                Text(DesktopL10n.t("桌面壳新版 v\(version) 可用", "Desktop app v\(version) available"))
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(Color(red: 1.0, green: 0.86, blue: 0.54))
                    .lineLimit(1)
                Spacer()
                islandButton(label: DesktopL10n.t("去下载", "Download"), icon: "arrow.up.right.square", style: .subtle) {
                    NSWorkspace.shared.open(url)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color(red: 0.45, green: 0.30, blue: 0.08).opacity(0.36)))
        case .engineUpdateAvailableNoKey(let version, let url, _):
            HStack(spacing: 8) {
                Circle()
                    .fill(Color(red: 0.55, green: 0.74, blue: 1.0))
                    .frame(width: 6, height: 6)
                Text(DesktopL10n.t("发现新版 v\(version)", "New version v\(version)"))
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundColor(Color(red: 0.74, green: 0.86, blue: 1.0))
                    .lineLimit(1)
                Spacer()
                islandButton(label: DesktopL10n.t("查看发布", "Release"), icon: "arrow.up.right.square", style: .subtle) {
                    NSWorkspace.shared.open(url)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color(red: 0.14, green: 0.26, blue: 0.48).opacity(0.36)))
        default:
            EmptyView()
        }
    }

    private func stageRail(for item: ActiveIslandItem) -> some View {
        let heartbeatOn = store.isLiveHeartbeatOn
        return HStack(spacing: 5) {
            ForEach(IslandStageInfo.allCases) { st in
                let stRec = item.stages.first(where: { $0.stageId == st.rawValue })
                let isDone = stRec?.status == "completed" || item.isCompleted
                let isActive = st.rawValue == item.run.currentStage && (item.isRunning || item.isWaitingGate || item.isInterrupted)
                let isLiveRunning = isActive && item.isRunning
                let activeColor = item.isInterrupted ? Color(red: 0.96, green: 0.68, blue: 0.28) : st.accent
                VStack(spacing: 3) {
                    RoundedRectangle(cornerRadius: 2.25, style: .continuous)
                        .fill(
                            isDone
                                ? Color(red: 0.28, green: 0.84, blue: 0.55)
                                : isActive
                                    ? activeColor
                                    : Color.white
                        )
                        .opacity(
                            isDone
                                ? 1.0
                                : isLiveRunning
                                    ? (heartbeatOn ? 1.0 : 0.48)
                                    : isActive
                                        ? 0.90
                                        : 0.14
                        )
                        .frame(height: isLiveRunning ? 4.5 : 3.5)

                    Text(st.shortCode)
                        .font(.system(size: 9, weight: isActive ? .bold : .medium, design: .monospaced))
                        .foregroundColor(isLiveRunning ? st.accent : isActive ? .white : isDone ? Color.white.opacity(0.66) : Color.white.opacity(0.32))
                }
                .frame(maxWidth: .infinity)
            }
        }
    }

    private func gateCard(item: ActiveIslandItem, gate: GateDTO) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            VStack(alignment: .leading, spacing: 3) {
                Text(gate.title)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(Color(red: 1.0, green: 0.84, blue: 0.48))
                    .lineLimit(1)
                Text(item.gateDigest?.displaySummary ?? gate.description)
                    .font(.system(size: 11))
                    .foregroundColor(Color.white.opacity(0.70))
                    .lineLimit(2)
            }

            let opts = item.effectiveEscalationOptions
            if !opts.isEmpty {
                VStack(spacing: 5) {
                    ForEach(opts.prefix(3)) { opt in
                        let isReject = opt.action == "reject"
                        let isArmed = isReject && armedRejectOptionId == opt.id
                        Button {
                            if isReject && !isArmed {
                                armedRejectOptionId = opt.id
                                Task { @MainActor in
                                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                                    if armedRejectOptionId == opt.id { armedRejectOptionId = nil }
                                }
                                return
                            }
                            armedRejectOptionId = nil
                            Task {
                                let ok = await store.resolveGate(gateId: gate.id, runId: item.id, action: opt.action, note: opt.note)
                                if ok { controller.collapseSoonAfterAction() }
                            }
                        } label: {
                            HStack(spacing: 8) {
                                Text(
                                    isArmed
                                        ? DesktopL10n.t("确认", "Confirm")
                                        : (opt.recommended == true ? DesktopL10n.t("推荐", "Best") : DesktopL10n.t("选项", "Opt"))
                                )
                                    .font(.system(size: 9.5, weight: .bold))
                                    .foregroundColor(isArmed ? .white : (opt.recommended == true ? .black : Color.white.opacity(0.72)))
                                    .padding(.horizontal, 5.5)
                                    .padding(.vertical, 2)
                                    .background(
                                        Capsule().fill(
                                            isArmed
                                                ? Color(red: 1.0, green: 0.34, blue: 0.38)
                                                : (opt.recommended == true ? Color(red: 1.0, green: 0.78, blue: 0.28) : Color.white.opacity(0.12))
                                        )
                                    )
                                Text(isArmed ? DesktopL10n.t("再次点击确认终止流水线", "Click again to stop pipeline") : opt.localizedLabel)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundColor(isArmed ? Color(red: 1.0, green: 0.76, blue: 0.78) : .white)
                                    .lineLimit(1)
                                Spacer()
                                Image(systemName: isArmed ? "exclamationmark.triangle.fill" : "arrow.right")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundColor(isArmed ? Color(red: 1.0, green: 0.48, blue: 0.52) : Color.white.opacity(0.45))
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(
                                RoundedRectangle(cornerRadius: 8.5, style: .continuous)
                                    .fill(isArmed ? Color(red: 0.55, green: 0.14, blue: 0.18).opacity(0.42) : Color.white.opacity(opt.recommended == true ? 0.12 : 0.06))
                            )
                        }
                        .buttonStyle(IslandPressButtonStyle(reduceMotion: reduceMotion))
                        .disabled(store.actionBusy)
                    }
                }
                HStack {
                    Spacer()
                    islandButton(label: DesktopL10n.t("在工作台查看详情", "Inspect in Workspace"), icon: "macwindow", style: .ghost) {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "gate")
                    }
                }
                .padding(.top, -3)
            } else {
                if let thumb = store.thumbnailsByRunId[item.id] {
                    thumbnailPreviewButton(image: thumb, height: 92, label: DesktopL10n.t("设计稿预览 · 点击看大图", "Prototype · Click to enlarge")) {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "gate")
                    }
                }
                if showRejectInput {
                    HStack(spacing: 6) {
                        TextField(DesktopL10n.t("一句话说明修改方向，回车打回…", "One-line revision note, press Return…"), text: $rejectNote)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11.5))
                            .foregroundColor(.white)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 6)
                            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.09)))
                            .focused($rejectFocused)
                            .onSubmit { submitReject(item: item, gate: gate) }
                        islandButton(label: DesktopL10n.t("发送", "Send"), icon: "paperplane.fill", style: .primary(Color(red: 1.0, green: 0.56, blue: 0.34))) {
                            submitReject(item: item, gate: gate)
                        }
                    }
                }

                HStack(spacing: 7) {
                    islandButton(label: store.actionBusy ? DesktopL10n.t("处理中…", "Working…") : DesktopL10n.t("批准放行", "Approve"), icon: "checkmark", style: .primary(Color(red: 0.28, green: 0.86, blue: 0.56))) {
                        Task {
                            let ok = await store.resolveGate(gateId: gate.id, runId: item.id, action: "approve")
                            if ok { controller.collapseSoonAfterAction() }
                        }
                    }
                    .disabled(store.actionBusy)

                    islandButton(label: showRejectInput ? DesktopL10n.t("收起输入", "Hide") : DesktopL10n.t("打回修改", "Revise"), icon: "arrow.uturn.backward", style: .subtle) {
                        showRejectInput.toggle()
                        if showRejectInput {
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { rejectFocused = true }
                        }
                    }

                    Spacer()

                    islandButton(label: item.hasDesignPrototype ? DesktopL10n.t("看设计稿", "Design") : DesktopL10n.t("展开详情", "Details"), icon: "eye", style: .ghost) {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "gate")
                    }
                }
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private func runningCard(item: ActiveIslandItem) -> some View {
        let heartbeatOn = store.isLiveHeartbeatOn
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Circle()
                    .fill(item.currentStageInfo.accent)
                    .frame(width: 6, height: 6)
                    .opacity(heartbeatOn ? 1.0 : 0.34)
                Text("\(item.currentStageInfo.shortCode) · \(item.currentStageInfo.activeVerb)")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button {
                    controller.expandDeep(tab: .logs)
                } label: {
                    Text(DesktopL10n.t("全部日志 ↗", "Logs ↗"))
                        .font(.system(size: 10, weight: .medium))
                        .foregroundColor(Color.white.opacity(0.72))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2.5)
                        .background(Capsule().fill(Color.white.opacity(0.07)))
                }
                .buttonStyle(IslandPressButtonStyle(reduceMotion: reduceMotion))
            }

            let recent = Array(item.logs.suffix(2))
            if recent.isEmpty {
                Text(DesktopL10n.t("正在同步引擎实时进度…", "Syncing live engine progress…"))
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundColor(Color.white.opacity(0.45))
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(recent) { log in
                        HStack(spacing: 6) {
                            Circle()
                                .fill(log.tone.color.opacity(0.85))
                                .frame(width: 4.5, height: 4.5)
                            Text(log.text)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(log.tone.color)
                                .lineLimit(1)
                        }
                    }
                }
            }

            HStack(spacing: 7) {
                islandButton(label: DesktopL10n.t("展开详情", "Details"), icon: "list.bullet.rectangle", style: .subtle) {
                    controller.expandDeep(tab: .overview)
                }
                if item.isAppReadyForPreview {
                    islandButton(label: DesktopL10n.t("实时预览", "Preview"), icon: "play.circle", style: .subtle) {
                        store.openLivePreview(projectId: item.project.id, runId: item.id)
                        controller.collapse()
                    }
                } else if item.hasDesignPrototype {
                    islandButton(label: DesktopL10n.t("看设计稿", "Prototype"), icon: "paintbrush", style: .subtle) {
                        store.openDesignPrototype(projectId: item.project.id, runId: item.id)
                        controller.collapse()
                    }
                } else {
                    islandButton(label: DesktopL10n.t("主工作台", "Workspace"), icon: "macwindow", style: .subtle) {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "logs")
                    }
                }
                Spacer()
                islandButton(
                    label: confirmCancelArmed ? DesktopL10n.t("确认中止?", "Confirm?") : DesktopL10n.t("中止", "Stop"),
                    icon: confirmCancelArmed ? "exclamationmark.triangle" : "stop.circle",
                    style: confirmCancelArmed ? .primary(Color(red: 1.0, green: 0.36, blue: 0.40)) : .ghost
                ) {
                    if confirmCancelArmed {
                        confirmCancelArmed = false
                        Task { await store.cancelRun(runId: item.id) }
                    } else {
                        confirmCancelArmed = true
                        Task { @MainActor in
                            try? await Task.sleep(nanoseconds: 3_000_000_000)
                            confirmCancelArmed = false
                        }
                    }
                }
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private func completedCard(item: ActiveIslandItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                if let thumb = store.thumbnailsByRunId[item.id] {
                    thumbnailPreviewButton(image: thumb, height: 68, label: DesktopL10n.t("大图", "Open")) {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "quality")
                    }
                    .frame(width: 112)
                }
                HStack(spacing: 6) {
                    metricChip(label: DesktopL10n.t("运行时", "Runtime"), value: "\(item.verification?.overallScore ?? 100)", accent: Color(red: 0.28, green: 0.86, blue: 0.56))
                    metricChip(label: DesktopL10n.t("质量", "Quality"), value: "\(item.quality?.overallScore ?? 100)", accent: Color(red: 0.44, green: 0.72, blue: 1.0))
                    metricChip(label: DesktopL10n.t("AC 覆盖", "AC Cov."), value: "\(item.quality?.acCoveragePercent ?? 100)%", accent: Color(red: 0.76, green: 0.62, blue: 1.0))
                }
            }

            HStack(spacing: 7) {
                islandButton(label: DesktopL10n.t("打开预览", "Open Preview"), icon: "arrow.up.right.square", style: .primary(Color(red: 0.28, green: 0.86, blue: 0.56))) {
                    store.openLivePreview(projectId: item.project.id, runId: item.id)
                    controller.collapse()
                }
                if let wsPath = item.project.workspacePath {
                    islandButton(label: "Finder", icon: "folder", style: .subtle) {
                        store.revealInFinder(path: wsPath)
                    }
                }
                Spacer()
                islandButton(label: DesktopL10n.t("知道了", "Dismiss"), icon: "checkmark.circle", style: .ghost) {
                    store.dismissFinishedItem(runId: item.id)
                    controller.collapse()
                }
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private func interruptedCard(item: ActiveIslandItem) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 6) {
                Circle()
                    .fill(Color(red: 0.96, green: 0.68, blue: 0.28))
                    .frame(width: 6, height: 6)
                Text(DesktopL10n.t("流水线在 \(item.currentStageInfo.shortCode) 中断，可从断点一键续跑", "Pipeline paused at \(item.currentStageInfo.shortCode) — ready to resume"))
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundColor(Color(red: 1.0, green: 0.84, blue: 0.52))
                    .lineLimit(1)
            }
            Text(DesktopL10n.t(
                "服务重启或手动暂停保留了已完成阶段快照，续跑将从 \(item.currentStageInfo.shortCode) \(item.currentStageInfo.shortLabel) 继续。",
                "Completed stage snapshots are preserved. Resuming continues from \(item.currentStageInfo.shortCode) \(item.currentStageInfo.shortLabel)."
            ))
                .font(.system(size: 10.5))
                .foregroundColor(Color.white.opacity(0.66))
                .lineLimit(2)
            HStack(spacing: 7) {
                islandButton(
                    label: store.actionBusy ? DesktopL10n.t("恢复中…", "Resuming…") : DesktopL10n.t("断点续跑", "Resume"),
                    icon: "play.fill",
                    style: .primary(Color(red: 0.98, green: 0.70, blue: 0.28))
                ) {
                    Task { await store.resumeRun(runId: item.id) }
                }
                .disabled(store.actionBusy)
                islandButton(label: DesktopL10n.t("打开主窗口", "Open Workspace"), icon: "macwindow", style: .subtle) {
                    controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "logs")
                }
                Spacer()
                islandButton(label: DesktopL10n.t("收起", "Dismiss"), icon: "chevron.up", style: .ghost) {
                    store.dismissFinishedItem(runId: item.id)
                    controller.collapse()
                }
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private func failedCard(item: ActiveIslandItem) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(item.run.errorMessage ?? DesktopL10n.t("流水线执行遇到异常，请查看主窗口日志。", "Pipeline encountered an error. Check logs in the workspace."))
                .font(.system(size: 11))
                .foregroundColor(Color(red: 1.0, green: 0.68, blue: 0.70))
                .lineLimit(2)
            HStack(spacing: 7) {
                islandButton(label: DesktopL10n.t("查看排查详情", "Inspect Logs"), icon: "exclamationmark.triangle", style: .primary(Color(red: 1.0, green: 0.38, blue: 0.42))) {
                    controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "logs")
                }
                Spacer()
                islandButton(label: DesktopL10n.t("忽略", "Dismiss"), icon: "xmark", style: .ghost) {
                    store.dismissFinishedItem(runId: item.id)
                    controller.collapse()
                }
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private var idleGreetingCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(DesktopL10n.t("当前没有运行中的流水线", "No active pipelines"))
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(.white)
                    Text(DesktopL10n.t("按 ⌥⇧F 或点下方按钮，随时召唤 ForgeSpark 启动新项目", "Press ⌥⇧F or click below to launch a new project with ForgeSpark"))
                        .font(.system(size: 10.5))
                        .foregroundColor(Color.white.opacity(0.56))
                }
                Spacer()
            }
            HStack(spacing: 7) {
                islandButton(label: DesktopL10n.t("一句话新建项目", "Quick Forge"), icon: "sparkles", style: .primary(Color(red: 1.0, green: 0.72, blue: 0.28))) {
                    controller.openQuickCapture()
                }
                islandButton(label: DesktopL10n.t("打开主工作台", "Open Workspace"), icon: "macwindow", style: .subtle) {
                    controller.openMainWindow(projectId: nil, runId: nil, tab: nil)
                }
                Spacer()
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    // MARK: - Deep Tab Subviews

    private func deepOverviewTab(item: ActiveIslandItem) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                // 4D Verification Scorecard
                let dims = item.verification?.dimensions
                HStack(spacing: 6) {
                    metricChip(label: DesktopL10n.t("UI 契约", "UI"), value: dims?.uiContract?.score.map(String.init) ?? "—", accent: Color(red: 0.44, green: 0.72, blue: 1.0))
                    metricChip(label: DesktopL10n.t("安全 DAST", "DAST"), value: dims?.securityDast?.score.map(String.init) ?? "—", accent: Color(red: 0.28, green: 0.86, blue: 0.56))
                    metricChip(label: DesktopL10n.t("弱网韧性", "Resilience"), value: dims?.networkResilience?.score.map(String.init) ?? "—", accent: Color(red: 0.26, green: 0.86, blue: 0.82))
                    metricChip(label: DesktopL10n.t("性能基线", "Perf"), value: dims?.performanceBaseline?.score.map(String.init) ?? "—", accent: Color(red: 0.99, green: 0.72, blue: 0.30))
                }

                // All 6 stage cards
                VStack(spacing: 5) {
                    ForEach(IslandStageInfo.allCases) { st in
                        let rec = item.stages.first(where: { $0.stageId == st.rawValue })
                        let stStatus = rec?.status ?? (item.isCompleted ? "completed" : "pending")
                        HStack(spacing: 8) {
                            Circle()
                                .fill(stStatus == "completed" ? Color(red: 0.28, green: 0.86, blue: 0.56) : stStatus == "running" ? st.accent : stStatus == "waiting_gate" ? Color(red: 1.0, green: 0.74, blue: 0.24) : stStatus == "failed" ? Color(red: 1.0, green: 0.38, blue: 0.42) : Color.white.opacity(0.18))
                                .frame(width: 7, height: 7)
                            Text("\(st.shortCode) \(st.shortLabel)")
                                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                .foregroundColor(.white)
                                .frame(width: 58, alignment: .leading)
                            Text(rec?.summary ?? st.activeVerb)
                                .font(.system(size: 10.5))
                                .foregroundColor(Color.white.opacity(rec?.summary != nil ? 0.74 : 0.42))
                                .lineLimit(1)
                            Spacer()
                            Text(stageBadgeText(stStatus))
                                .font(.system(size: 9.5, weight: .medium))
                                .foregroundColor(Color.white.opacity(0.55))
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6.5)
                        .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.white.opacity(0.05)))
                    }
                }

                // AC coverage strip
                if let acIds = item.quality?.specAcIds, !acIds.isEmpty {
                    let covered = Set(item.quality?.coveredAcIds ?? [])
                    VStack(alignment: .leading, spacing: 5) {
                        Text(DesktopL10n.t("验收标准覆盖 (\(covered.count)/\(acIds.count))", "Acceptance Criteria (\(covered.count)/\(acIds.count))"))
                            .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                            .foregroundColor(Color.white.opacity(0.66))
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 54), spacing: 5)], spacing: 5) {
                            ForEach(acIds.prefix(18), id: \.self) { ac in
                                let ok = covered.contains(ac)
                                Text(ok ? "✓ \(ac)" : ac)
                                    .font(.system(size: 9.5, weight: .medium, design: .monospaced))
                                    .foregroundColor(ok ? Color(red: 0.34, green: 0.90, blue: 0.62) : Color.white.opacity(0.45))
                                    .padding(.vertical, 3)
                                    .frame(maxWidth: .infinity)
                                    .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(ok ? Color(red: 0.28, green: 0.86, blue: 0.56).opacity(0.12) : Color.white.opacity(0.05)))
                            }
                        }
                    }
                }
            }
            .padding(.vertical, 2)
        }
        .frame(maxHeight: .infinity)
    }

    private func deepLogsTab(item: ActiveIslandItem) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 4) {
                if item.logs.isEmpty {
                    Text(DesktopL10n.t("暂无实时日志流，流水线运行后将自动汇总关键里程碑。", "No live logs yet. Key milestones appear here while running."))
                        .font(.system(size: 11))
                        .foregroundColor(Color.white.opacity(0.48))
                        .padding(10)
                } else {
                    ForEach(item.logs.reversed()) { log in
                        HStack(alignment: .top, spacing: 7) {
                            Text(log.stageCode)
                                .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                .foregroundColor(Color.white.opacity(0.40))
                                .frame(width: 24, alignment: .leading)
                            Text(log.text)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(log.tone.color)
                                .textSelection(.enabled)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Color.white.opacity(0.03)))
                    }
                }
            }
        }
        .frame(maxHeight: .infinity)
    }

    private func deepGateDetailTab(item: ActiveIslandItem) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 9) {
                if let gate = item.pendingGate {
                    gateCard(item: item, gate: gate)
                } else if let thumb = store.thumbnailsByRunId[item.id] {
                    thumbnailPreviewButton(image: thumb, height: 150, label: DesktopL10n.t("实机验收截图 · 点击在主窗口查看", "Verification screenshot · Open in workspace")) {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "quality")
                    }
                }
                if let digest = item.gateDigest {
                    let highlights = digest.displayHighlights
                    if !highlights.isEmpty {
                        detailBulletSection(title: DesktopL10n.t("亮点摘要", "Highlights"), items: highlights, color: Color(red: 0.34, green: 0.90, blue: 0.62))
                    }
                    let risks = digest.displayRisks
                    if !risks.isEmpty {
                        detailBulletSection(title: DesktopL10n.t("需关注风险", "Risks"), items: risks, color: Color(red: 1.0, green: 0.74, blue: 0.28))
                    }
                    let dels = digest.displayDeliverables
                    if !dels.isEmpty {
                        detailBulletSection(title: DesktopL10n.t("核心交付物", "Deliverables"), items: Array(dels.prefix(10)), color: Color.white.opacity(0.72))
                    }
                } else if item.pendingGate == nil {
                    Text(DesktopL10n.t("当前无待审批卡点，可切回「概览」或「日志」查看最新进度。", "No pending gate. Switch to Overview or Logs for progress."))
                        .font(.system(size: 11))
                        .foregroundColor(Color.white.opacity(0.5))
                        .padding(10)
                }
            }
        }
        .frame(maxHeight: .infinity)
    }

    private func thumbnailPreviewButton(image: NSImage, height: CGFloat, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            ZStack(alignment: .bottomTrailing) {
                Image(nsImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
                    .frame(maxWidth: .infinity)
                    .frame(height: height)
                    .clipped()
                Text("↗ \(label)")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 6.5)
                    .padding(.vertical, 3)
                    .background(Capsule().fill(Color.black.opacity(0.68)))
                    .padding(5)
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(Color.white.opacity(0.12), lineWidth: 1)
            )
        }
        .buttonStyle(IslandPressButtonStyle(reduceMotion: reduceMotion))
    }

    private func detailBulletSection(title: String, items: [String], color: Color) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundColor(color)
            ForEach(items, id: \.self) { line in
                Text("• \(line)")
                    .font(.system(size: 10.5))
                    .foregroundColor(Color.white.opacity(0.76))
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 11, style: .continuous).fill(Color.white.opacity(0.05)))
    }

    private func metricChip(label: String, value: String, accent: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.system(size: 9.5))
                .foregroundColor(Color.white.opacity(0.52))
            Text(value)
                .font(.system(size: 14, weight: .bold, design: .rounded).monospacedDigit())
                .foregroundColor(accent)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(Color.white.opacity(0.06)))
    }

    private enum IslandButtonStyle {
        case primary(Color)
        case subtle
        case ghost
    }

    private func islandButton(label: String, icon: String, style: IslandButtonStyle, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 4.5) {
                Image(systemName: icon)
                    .font(.system(size: 10, weight: .semibold))
                Text(label)
                    .font(.system(size: 11, weight: .semibold))
                    .lineLimit(1)
            }
            .foregroundColor(buttonFg(style))
            .padding(.horizontal, 10)
            .padding(.vertical, 5.5)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(buttonBg(style)))
        }
        .buttonStyle(IslandPressButtonStyle(reduceMotion: reduceMotion))
    }

    private func buttonFg(_ style: IslandButtonStyle) -> Color {
        switch style {
        case .primary: return .black
        case .subtle: return Color.white.opacity(0.90)
        case .ghost: return Color.white.opacity(0.62)
        }
    }

    private func buttonBg(_ style: IslandButtonStyle) -> Color {
        switch style {
        case .primary(let c): return c
        case .subtle: return Color.white.opacity(0.11)
        case .ghost: return Color.clear
        }
    }

    private func stageBadgeText(_ raw: String) -> String {
        switch raw {
        case "completed": return DesktopL10n.t("完成", "Done")
        case "running": return DesktopL10n.t("进行中", "Running")
        case "waiting_gate": return DesktopL10n.t("待审批", "Review")
        case "failed": return DesktopL10n.t("异常", "Failed")
        case "blocked": return DesktopL10n.t("已暂停", "Paused")
        default: return DesktopL10n.t("待开始", "Pending")
        }
    }

    private func submitReject(item: ActiveIslandItem, gate: GateDTO) {
        let note = rejectNote.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !note.isEmpty else { return }
        Task {
            let ok = await store.resolveGate(gateId: gate.id, runId: item.id, action: "changes_requested", note: note)
            if ok {
                rejectNote = ""
                showRejectInput = false
                controller.collapseSoonAfterAction()
            }
        }
    }

    private func submitQuickCreate() {
        let req = quickReq.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !req.isEmpty else { return }
        Task {
            let ok = await store.quickCreateProject(requirement: req, terminal: quickTerminal)
            if ok {
                quickReq = ""
                controller.collapseToExpanded()
            }
        }
    }
}

private struct IslandPressButtonStyle: ButtonStyle {
    let reduceMotion: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.96 : 1.0)
            .opacity(configuration.isPressed ? 0.86 : 1.0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: configuration.isPressed)
    }
}
