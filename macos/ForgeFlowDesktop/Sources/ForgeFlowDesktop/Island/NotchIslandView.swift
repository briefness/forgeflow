import SwiftUI

struct NotchIslandView: View {
    @ObservedObject var store: ForgeFlowStore
    @ObservedObject var controller: NotchPanelController

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var rejectNote = ""
    @State private var showRejectInput = false
    @State private var confirmCancelArmed = false
    @State private var quickReq = ""
    @State private var quickProfile = "web-fullstack"
    @State private var deepTab: IslandDeepTab = .overview
    @State private var ringSpin = false
    @FocusState private var rejectFocused: Bool
    @FocusState private var quickFocused: Bool

    private var item: ActiveIslandItem? { store.primaryItem }
    private var mood: MascotMood { store.currentMood }
    private var metrics: NotchMetrics { controller.metrics }
    private var mode: IslandPresentationMode { controller.mode }

    private var currentThumbnail: NSImage? {
        guard let item else { return nil }
        return store.thumbnailsByRunId[item.id]
    }

    private var notchTopSafeHeight: CGFloat {
        metrics.hasNotch ? max(32, metrics.notchHeight) : 0
    }

    private var compactWidth: CGFloat {
        metrics.hasNotch ? (metrics.notchWidth + 244) : 296
    }

    private var expandedWidth: CGFloat {
        metrics.hasNotch ? max(472, metrics.notchWidth + 260) : 472
    }

    private var deepExpandedWidth: CGFloat {
        metrics.hasNotch ? max(536, metrics.notchWidth + 260) : 536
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
            let baseH: CGFloat = {
                guard let item else { return 230 }
                if item.isWaitingGate {
                    if !item.effectiveEscalationOptions.isEmpty { return 302 }
                    let extra: CGFloat = (hasThumb ? 96 : 0) + (showRejectInput ? 40 : 0)
                    return 264 + extra
                }
                if item.isCompleted { return hasThumb ? 258 : 244 }
                if item.isInterrupted { return 244 }
                if item.isFailed { return 244 }
                return 258
            }()
            return CGSize(width: expandedWidth, height: baseH + notchPad)
        case .deepExpanded:
            return CGSize(width: deepExpandedWidth, height: 476 + notchPad)
        case .quickCapture:
            return CGSize(width: expandedWidth, height: 220 + notchPad)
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
        case .expanded, .quickCapture: return 26
        case .deepExpanded: return 28
        }
    }

    private var borderGlowColor: Color {
        if controller.alertTone != .none { return controller.alertTone.color }
        if let item, item.isWaitingGate { return Color(red: 1.0, green: 0.74, blue: 0.24) }
        if let item, item.isFailed { return Color(red: 1.0, green: 0.40, blue: 0.44) }
        return Color.white.opacity(0.18)
    }

    var body: some View {
        ZStack(alignment: .top) {
            if mode != .dormant {
                islandShell
                    .frame(width: targetSize.width, height: targetSize.height)
                    .animation(
                        reduceMotion ? .easeOut(duration: 0.14) : .spring(response: 0.34, dampingFraction: 0.78),
                        value: mode
                    )
                    .animation(
                        reduceMotion ? .easeOut(duration: 0.14) : .spring(response: 0.30, dampingFraction: 0.80),
                        value: showRejectInput
                    )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .onAppear { controller.updateReportedIslandSize(targetSize) }
        .onChange(of: targetSize) { _, newSize in controller.updateReportedIslandSize(newSize) }
        .onChange(of: rejectFocused) { _, focused in controller.setInputFocused(focused) }
        .onChange(of: quickFocused) { _, focused in controller.setInputFocused(focused) }
        .onChange(of: mode) { _, newMode in
            if newMode == .quickCapture {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { quickFocused = true }
            } else {
                showRejectInput = false
                confirmCancelArmed = false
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
        return ZStack {
            // Obsidian glass surface
            shape
                .fill(Color(red: 0.025, green: 0.027, blue: 0.035))

            // Specular inner rim light (subtle 1px glass edge)
            shape
                .stroke(
                    LinearGradient(
                        colors: [
                            borderGlowColor.opacity(controller.alertTone != .none ? 0.82 : 0.42),
                            Color.white.opacity(0.08),
                            borderGlowColor.opacity(controller.alertTone != .none ? 0.50 : 0.12),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    ),
                    lineWidth: controller.alertTone != .none ? 1.25 : 0.9
                )

            // Subtle ambient top light tint matching current mood
            if mode != .compact && mood != .sleeping {
                VStack {
                    LinearGradient(
                        colors: [mood.accentColor.opacity(0.11), .clear],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 54)
                    Spacer()
                }
                .clipShape(shape)
            }

            contentForMode
                .clipShape(shape)
        }
        .shadow(
            color: (controller.alertTone != .none ? controller.alertTone.color : Color.black).opacity(mode == .compact ? 0.42 : 0.58),
            radius: mode == .compact ? 10 : 24,
            y: mode == .compact ? 4 : 10
        )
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
            // Left wing: animated mascot + stage badge
            HStack(spacing: 6) {
                ForgeSparkMascot(mood: mood, size: 17, isActive: mode == .compact)
                if let item {
                    Text(item.isWaitingGate ? "待拍板" : item.isCompleted ? "已完成" : item.isInterrupted ? "可续跑" : item.isFailed ? "需处理" : "\(item.currentStageInfo.shortCode) \(item.currentStageInfo.shortLabel)")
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
            .padding(.leading, metrics.hasNotch ? 20 : 12)

            if metrics.hasNotch {
                // Strictly clear the physical camera notch with 4pt breathing room per side
                Spacer()
                    .frame(width: metrics.notchWidth + 8)
            }

            // Right wing: mini progress ring + elapsed / count
            HStack(spacing: 5) {
                if let item {
                    let count = store.activeItems.count
                    if count > 1 {
                        Text("\(count)")
                            .font(.system(size: 9.5, weight: .bold).monospacedDigit())
                            .foregroundColor(.black)
                            .padding(.horizontal, 4.5)
                            .padding(.vertical, 1)
                            .background(Capsule().fill(Color.white.opacity(0.86)))
                            .fixedSize(horizontal: true, vertical: false)
                    }
                    miniProgressRing(for: item)
                    Text(store.elapsedText(for: item))
                        .font(.system(size: 10.5, weight: .medium, design: .monospaced).monospacedDigit())
                        .foregroundColor(Color.white.opacity(0.76))
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                } else {
                    Circle()
                        .fill(Color.white.opacity(0.28))
                        .frame(width: 6, height: 6)
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.trailing, metrics.hasNotch ? 20 : 12)
        }
        .padding(.top, metrics.hasNotch ? 2 : 0)
    }

    private func miniProgressRing(for item: ActiveIslandItem) -> some View {
        let fraction: Double = item.isCompleted ? 1.0 : Double(item.currentStageInfo.index + (item.isWaitingGate ? 1 : 0)) / 6.0 + (item.isRunning ? 0.08 : 0)
        return ZStack {
            Circle().stroke(Color.white.opacity(0.16), lineWidth: 2)
            Circle()
                .trim(from: 0, to: min(1, max(0.12, fraction)))
                .stroke(mood.accentColor, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
            if item.isRunning && !reduceMotion {
                Circle()
                    .trim(from: 0, to: 0.24)
                    .stroke(mood.accentColor.opacity(0.95), style: StrokeStyle(lineWidth: 2, lineCap: .round))
                    .rotationEffect(.degrees(ringSpin ? 270 : -90))
                    .onAppear {
                        withAnimation(.linear(duration: 1.25).repeatForever(autoreverses: false)) {
                            ringSpin = true
                        }
                    }
                    .onDisappear {
                        ringSpin = false
                    }
            } else if item.isRunning {
                Circle()
                    .fill(mood.accentColor)
                    .frame(width: 4, height: 4)
            }
        }
        .frame(width: 13, height: 13)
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
            headerIconButton(systemName: "plus", help: "新建任务 (⌥⇧F)", size: 21) {
                controller.openQuickCapture()
            }
            if item != nil {
                headerIconButton(
                    systemName: isDeep ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                    help: isDeep ? "收起详情" : "展开更多信息",
                    size: 21
                ) {
                    if isDeep { controller.collapseToExpanded() }
                    else { controller.expandDeep() }
                }
            }
            headerIconButton(systemName: "macwindow", help: "打开主窗口", size: 21) {
                controller.openMainWindow(projectId: item?.project.id, runId: item?.id, tab: item?.isWaitingGate == true ? "gate" : nil)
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
            .padding(.horizontal, 18)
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
                                Text(tab.rawValue)
                                    .font(.system(size: 11.5, weight: deepTab == tab ? .semibold : .medium))
                                    .foregroundColor(deepTab == tab ? .black : Color.white.opacity(0.72))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 5)
                                    .background(
                                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                                            .fill(deepTab == tab ? Color.white.opacity(0.92) : Color.clear)
                                    )
                            }
                            .buttonStyle(.plain)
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
                        islandButton(label: "主窗口", icon: "macwindow", style: .subtle) {
                            controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: item.isWaitingGate ? "gate" : "files")
                        }
                        if item.isCompleted || item.livePreviewURL != nil {
                            islandButton(label: "实时预览", icon: "arrow.up.right.square", style: .primary(mood.accentColor)) {
                                Task { await store.openLivePreview(runId: item.id) }
                            }
                        }
                        if let wsPath = item.project.workspacePath {
                            islandButton(label: "Finder", icon: "folder", style: .subtle) {
                                store.revealInFinder(path: wsPath)
                            }
                        }
                        Spacer()
                        islandButton(label: "收起详情", icon: "arrow.down.right.and.arrow.up.left", style: .ghost) {
                            controller.collapseToExpanded()
                        }
                    }
                } else {
                    idleGreetingCard
                    Spacer()
                }
            }
            .padding(.horizontal, 20)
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
                    .help("关闭 (Esc)")
                }
            }

            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    ForgeSparkMascot(mood: .thinking, size: 28, isActive: true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("一句话新建锻造任务")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundColor(.white)
                        Text("回车即刻在后台启动全自动 6 阶段流水线")
                            .font(.system(size: 10.5))
                            .foregroundColor(Color.white.opacity(0.55))
                    }
                    Spacer()
                    if !metrics.hasNotch {
                        Button { controller.collapse() } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundColor(Color.white.opacity(0.6))
                                .frame(width: 24, height: 24)
                                .background(Circle().fill(Color.white.opacity(0.08)))
                        }
                        .buttonStyle(.plain)
                    }
                }

                TextField("例如：做一个支持多币种记账的极简桌面工具…", text: $quickReq)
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
                    ForEach([
                        ("web-fullstack", "Web"),
                        ("miniprogram", "小程序"),
                        ("mobile-expo", "App"),
                        ("desktop-app", "Desktop"),
                    ], id: \.0) { id, label in
                        Button {
                            quickProfile = id
                        } label: {
                            Text(label)
                                .font(.system(size: 10.5, weight: quickProfile == id ? .semibold : .medium))
                                .foregroundColor(quickProfile == id ? .black : Color.white.opacity(0.74))
                                .padding(.horizontal, 9)
                                .padding(.vertical, 4.5)
                                .background(
                                    Capsule().fill(quickProfile == id ? Color.white.opacity(0.92) : Color.white.opacity(0.07))
                                )
                        }
                        .buttonStyle(.plain)
                    }
                    Spacer()
                    islandButton(label: store.actionBusy ? "创建中…" : "立即锻造", icon: "sparkles", style: .primary(Color(red: 1.0, green: 0.72, blue: 0.28))) {
                        submitQuickCreate()
                    }
                    .disabled(store.actionBusy || quickReq.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .padding(.horizontal, 18)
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
                            .buttonStyle(.plain)
                        }
                    }
                }
            }

            HStack(spacing: 10) {
                ForgeSparkMascot(mood: mood, size: 30, isActive: true)

                VStack(alignment: .leading, spacing: 2) {
                    Text(item?.project.name ?? "ForgeFlow 灵动岛")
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
                            Text("v\(item.run.iterationNo ?? 1) · \(store.elapsedText(for: item))")
                                .font(.system(size: 10.5, design: .monospaced).monospacedDigit())
                                .foregroundColor(Color.white.opacity(0.58))
                        }
                    }
                }

                Spacer()

                if !metrics.hasNotch {
                    HStack(spacing: 5) {
                        headerIconButton(systemName: "plus", help: "新建任务 (⌥⇧F)") {
                            controller.openQuickCapture()
                        }
                        if item != nil {
                            headerIconButton(
                                systemName: isDeep ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                                help: isDeep ? "收起详情" : "展开更多信息"
                            ) {
                                if isDeep { controller.collapseToExpanded() }
                                else { controller.expandDeep() }
                            }
                        }
                        headerIconButton(systemName: "macwindow", help: "打开主窗口") {
                            controller.openMainWindow(projectId: item?.project.id, runId: item?.id, tab: item?.isWaitingGate == true ? "gate" : nil)
                        }
                    }
                }
            }
        }
    }

    private func headerIconButton(systemName: String, help: String, size: CGFloat = 24, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.system(size: size < 23 ? 9.5 : 10.5, weight: .semibold))
                .foregroundColor(Color.white.opacity(0.76))
                .frame(width: size, height: size)
                .background(RoundedRectangle(cornerRadius: size < 23 ? 6 : 7, style: .continuous).fill(Color.white.opacity(0.08)))
        }
        .buttonStyle(.plain)
        .help(help)
    }

    private func stageRail(for item: ActiveIslandItem) -> some View {
        HStack(spacing: 5) {
            ForEach(IslandStageInfo.allCases) { st in
                let stRec = item.stages.first(where: { $0.stageId == st.rawValue })
                let isDone = stRec?.status == "completed" || item.isCompleted
                let isActive = st.rawValue == item.run.currentStage && (item.isRunning || item.isWaitingGate || item.isInterrupted)
                let isLiveRunning = isActive && item.isRunning
                let color: Color = isDone
                    ? Color(red: 0.28, green: 0.84, blue: 0.55)
                    : isActive
                        ? (item.isInterrupted ? Color(red: 0.96, green: 0.68, blue: 0.28) : st.accent)
                        : Color.white.opacity(0.14)
                VStack(spacing: 3) {
                    RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                        .fill(color)
                        .frame(height: isLiveRunning ? 4.5 : 3.5)
                        .shadow(color: isLiveRunning ? st.accent.opacity(0.65) : .clear, radius: isLiveRunning ? 4 : 0)
                        .opacity(isLiveRunning && !reduceMotion ? (ringSpin ? 1.0 : 0.72) : 1.0)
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
                        Button {
                            Task { await store.resolveGate(gateId: gate.id, runId: item.id, action: opt.action, note: opt.note) }
                        } label: {
                            HStack(spacing: 8) {
                                Text(opt.recommended == true ? "推荐" : "选项")
                                    .font(.system(size: 9.5, weight: .bold))
                                    .foregroundColor(opt.recommended == true ? .black : Color.white.opacity(0.72))
                                    .padding(.horizontal, 5.5)
                                    .padding(.vertical, 2)
                                    .background(Capsule().fill(opt.recommended == true ? Color(red: 1.0, green: 0.78, blue: 0.28) : Color.white.opacity(0.12)))
                                Text(opt.label)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .foregroundColor(.white)
                                    .lineLimit(1)
                                Spacer()
                                Image(systemName: "arrow.right")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundColor(Color.white.opacity(0.45))
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6.5)
                            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.white.opacity(opt.recommended == true ? 0.12 : 0.06)))
                        }
                        .buttonStyle(.plain)
                        .disabled(store.actionBusy)
                    }
                }
            } else {
                if let thumb = store.thumbnailsByRunId[item.id] {
                    thumbnailPreviewButton(image: thumb, height: 92, label: "设计稿预览 · 点击看大图") {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "gate")
                    }
                }
                if showRejectInput {
                    HStack(spacing: 6) {
                        TextField("一句话说明修改方向，回车打回…", text: $rejectNote)
                            .textFieldStyle(.plain)
                            .font(.system(size: 11.5))
                            .foregroundColor(.white)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 6)
                            .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Color.white.opacity(0.09)))
                            .focused($rejectFocused)
                            .onSubmit { submitReject(item: item, gate: gate) }
                        islandButton(label: "发送", icon: "paperplane.fill", style: .primary(Color(red: 1.0, green: 0.56, blue: 0.34))) {
                            submitReject(item: item, gate: gate)
                        }
                    }
                }

                HStack(spacing: 7) {
                    islandButton(label: store.actionBusy ? "处理中…" : "批准放行", icon: "checkmark", style: .primary(Color(red: 0.28, green: 0.86, blue: 0.56))) {
                        Task { await store.resolveGate(gateId: gate.id, runId: item.id, action: "approve") }
                    }
                    .disabled(store.actionBusy)

                    islandButton(label: showRejectInput ? "收起输入" : "打回修改", icon: "arrow.uturn.backward", style: .subtle) {
                        showRejectInput.toggle()
                        if showRejectInput {
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { rejectFocused = true }
                        }
                    }

                    Spacer()

                    islandButton(label: item.hasDesignPrototype ? "看设计稿" : "展开详情", icon: "eye", style: .ghost) {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "gate")
                    }
                }
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private func runningCard(item: ActiveIslandItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Circle().fill(item.currentStageInfo.accent).frame(width: 6, height: 6)
                Text("\(item.currentStageInfo.shortCode) · \(item.currentStageInfo.activeVerb)")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
                Spacer()
                Text("查看全部日志")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundColor(Color.white.opacity(0.55))
                    .onTapGesture {
                        deepTab = .logs
                        controller.expandDeep()
                    }
            }

            let recent = Array(item.logs.suffix(2))
            if recent.isEmpty {
                Text("正在同步引擎实时进度…")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundColor(Color.white.opacity(0.45))
            } else {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(recent) { log in
                        HStack(spacing: 6) {
                            Text(log.stageCode)
                                .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                .foregroundColor(Color.white.opacity(0.38))
                            Text(log.text)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundColor(log.tone.color)
                                .lineLimit(1)
                        }
                    }
                }
            }

            HStack(spacing: 7) {
                islandButton(label: "展开详情", icon: "list.bullet.rectangle", style: .subtle) {
                    deepTab = .overview
                    controller.expandDeep()
                }
                islandButton(label: "实时预发", icon: "play.circle", style: .subtle) {
                    Task { await store.openLivePreview(runId: item.id) }
                }
                Spacer()
                islandButton(
                    label: confirmCancelArmed ? "确认中止?" : "中止",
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
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private func completedCard(item: ActiveIslandItem) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                if let thumb = store.thumbnailsByRunId[item.id] {
                    thumbnailPreviewButton(image: thumb, height: 68, label: "大图") {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "quality")
                    }
                    .frame(width: 112)
                }
                HStack(spacing: 6) {
                    metricChip(label: "运行时", value: "\(item.verification?.overallScore ?? 100)", accent: Color(red: 0.28, green: 0.86, blue: 0.56))
                    metricChip(label: "质量", value: "\(item.quality?.overallScore ?? 100)", accent: Color(red: 0.44, green: 0.72, blue: 1.0))
                    metricChip(label: "AC 覆盖", value: "\(item.quality?.acCoveragePercent ?? 100)%", accent: Color(red: 0.76, green: 0.62, blue: 1.0))
                }
            }

            HStack(spacing: 7) {
                islandButton(label: "打开预览", icon: "arrow.up.right.square", style: .primary(Color(red: 0.28, green: 0.86, blue: 0.56))) {
                    Task { await store.openLivePreview(runId: item.id) }
                }
                if let wsPath = item.project.workspacePath {
                    islandButton(label: "Finder", icon: "folder", style: .subtle) {
                        store.revealInFinder(path: wsPath)
                    }
                }
                Spacer()
                islandButton(label: "知道了", icon: "checkmark.circle", style: .ghost) {
                    store.dismissFinishedItem(runId: item.id)
                    controller.collapse()
                }
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private func interruptedCard(item: ActiveIslandItem) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 6) {
                Circle()
                    .fill(Color(red: 0.96, green: 0.68, blue: 0.28))
                    .frame(width: 6, height: 6)
                Text("流水线在 \(item.currentStageInfo.shortCode) 中断，可从断点一键续跑")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundColor(Color(red: 1.0, green: 0.84, blue: 0.52))
                    .lineLimit(1)
            }
            Text("服务重启或手动暂停保留了已完成阶段快照，续跑将从 \(item.currentStageInfo.shortCode) \(item.currentStageInfo.shortLabel) 继续。")
                .font(.system(size: 10.5))
                .foregroundColor(Color.white.opacity(0.66))
                .lineLimit(2)
            HStack(spacing: 7) {
                islandButton(label: store.actionBusy ? "恢复中…" : "断点续跑", icon: "play.fill", style: .primary(Color(red: 0.98, green: 0.70, blue: 0.28))) {
                    Task { await store.resumeRun(runId: item.id) }
                }
                .disabled(store.actionBusy)
                islandButton(label: "打开主窗口", icon: "macwindow", style: .subtle) {
                    controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "logs")
                }
                Spacer()
                islandButton(label: "收起", icon: "chevron.up", style: .ghost) {
                    store.dismissFinishedItem(runId: item.id)
                    controller.collapse()
                }
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private func failedCard(item: ActiveIslandItem) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(item.run.errorMessage ?? "流水线执行遇到异常，请查看主窗口日志。")
                .font(.system(size: 11))
                .foregroundColor(Color(red: 1.0, green: 0.68, blue: 0.70))
                .lineLimit(2)
            HStack(spacing: 7) {
                islandButton(label: "查看排查详情", icon: "exclamationmark.triangle", style: .primary(Color(red: 1.0, green: 0.38, blue: 0.42))) {
                    controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "logs")
                }
                Spacer()
                islandButton(label: "忽略", icon: "xmark", style: .ghost) {
                    store.dismissFinishedItem(runId: item.id)
                    controller.collapse()
                }
            }
        }
        .padding(11)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    private var idleGreetingCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("当前没有运行中的流水线")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(.white)
                    Text("按 ⌥⇧F 或点下方按钮，随时召唤 ForgeSpark 启动新项目")
                        .font(.system(size: 10.5))
                        .foregroundColor(Color.white.opacity(0.56))
                }
                Spacer()
            }
            HStack(spacing: 7) {
                islandButton(label: "一句话新建项目", icon: "sparkles", style: .primary(Color(red: 1.0, green: 0.72, blue: 0.28))) {
                    controller.openQuickCapture()
                }
                islandButton(label: "打开主工作台", icon: "macwindow", style: .subtle) {
                    controller.openMainWindow(projectId: nil, runId: nil, tab: nil)
                }
                Spacer()
            }
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.055)))
    }

    // MARK: - Deep Tab Subviews

    private func deepOverviewTab(item: ActiveIslandItem) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                // 4D Verification Scorecard
                let dims = item.verification?.dimensions
                HStack(spacing: 6) {
                    metricChip(label: "UI 契约", value: dims?.uiContract?.score.map(String.init) ?? "—", accent: Color(red: 0.44, green: 0.72, blue: 1.0))
                    metricChip(label: "安全 DAST", value: dims?.securityDast?.score.map(String.init) ?? "—", accent: Color(red: 0.28, green: 0.86, blue: 0.56))
                    metricChip(label: "弱网韧性", value: dims?.networkResilience?.score.map(String.init) ?? "—", accent: Color(red: 0.26, green: 0.86, blue: 0.82))
                    metricChip(label: "性能基线", value: dims?.performanceBaseline?.score.map(String.init) ?? "—", accent: Color(red: 0.99, green: 0.72, blue: 0.30))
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
                        Text("验收标准覆盖 (\(covered.count)/\(acIds.count))")
                            .font(.system(size: 10.5, weight: .semibold))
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
                    Text("暂无实时日志流，流水线运行后将自动汇总关键里程碑。")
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
                    thumbnailPreviewButton(image: thumb, height: 150, label: "实机验收截图 · 点击在主窗口查看") {
                        controller.openMainWindow(projectId: item.project.id, runId: item.id, tab: "quality")
                    }
                }
                if let digest = item.gateDigest {
                    let highlights = digest.displayHighlights
                    if !highlights.isEmpty {
                        detailBulletSection(title: "亮点摘要", items: highlights, color: Color(red: 0.34, green: 0.90, blue: 0.62))
                    }
                    let risks = digest.displayRisks
                    if !risks.isEmpty {
                        detailBulletSection(title: "需关注风险", items: risks, color: Color(red: 1.0, green: 0.74, blue: 0.28))
                    }
                    let dels = digest.displayDeliverables
                    if !dels.isEmpty {
                        detailBulletSection(title: "核心交付物", items: Array(dels.prefix(10)), color: Color.white.opacity(0.72))
                    }
                } else if item.pendingGate == nil {
                    Text("当前无待审批卡点，可切回「概览」或「日志」查看最新进度。")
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
                    .stroke(Color.white.opacity(0.14), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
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
        .buttonStyle(.plain)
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
        case "completed": return "完成"
        case "running": return "进行中"
        case "waiting_gate": return "待审批"
        case "failed": return "异常"
        case "blocked": return "已暂停"
        default: return "待开始"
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
            }
        }
    }

    private func submitQuickCreate() {
        let req = quickReq.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !req.isEmpty else { return }
        Task {
            let ok = await store.quickCreateProject(requirement: req, profileId: quickProfile)
            if ok {
                quickReq = ""
                controller.collapseToExpanded()
            }
        }
    }
}
