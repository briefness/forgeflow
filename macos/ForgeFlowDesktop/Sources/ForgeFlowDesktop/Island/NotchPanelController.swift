import AppKit
import Combine
import SwiftUI

private final class NonActivatingNotchPanel: NSPanel {
    var onEscape: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 { // Escape
            onEscape?()
            return
        }
        super.keyDown(with: event)
    }
}

/// Transparent click-through container that strictly limits hit testing and hover
/// tracking to the visible Dynamic Island silhouette (or a narrow dormant notch strip).
private final class NotchHitFilterView: NSView {
    private let hostedView: NSView
    private(set) var activeRect: CGRect = .zero
    private var passthroughClicks = false
    private var trackingArea: NSTrackingArea?
    var onHoverChanged: ((Bool) -> Void)?

    init(hostedView: NSView) {
        self.hostedView = hostedView
        super.init(frame: .zero)
        wantsLayer = true
        layer?.backgroundColor = NSColor.clear.cgColor
        hostedView.translatesAutoresizingMaskIntoConstraints = false
        addSubview(hostedView)
        NSLayoutConstraint.activate([
            hostedView.leadingAnchor.constraint(equalTo: leadingAnchor),
            hostedView.trailingAnchor.constraint(equalTo: trailingAnchor),
            hostedView.topAnchor.constraint(equalTo: topAnchor),
            hostedView.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard !passthroughClicks else { return nil }
        let local = convert(point, from: superview)
        guard activeRect.contains(local) else { return nil }
        return super.hitTest(point)
    }

    func updateActiveRect(_ rect: CGRect, passthroughClicks: Bool = false) {
        self.passthroughClicks = passthroughClicks
        guard rect != activeRect else { return }
        activeRect = rect
        if let existing = trackingArea {
            removeTrackingArea(existing)
        }
        guard !rect.isEmpty else {
            trackingArea = nil
            return
        }
        let area = NSTrackingArea(
            rect: rect,
            options: [.mouseEnteredAndExited, .activeAlways],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
    }

    override func mouseEntered(with event: NSEvent) {
        onHoverChanged?(true)
    }

    override func mouseExited(with event: NSEvent) {
        onHoverChanged?(false)
    }
}

@MainActor
final class NotchPanelController: ObservableObject {
    @Published var mode: IslandPresentationMode = .dormant
    @Published var metrics: NotchMetrics
    @Published var alertTone: IslandAlertTone = .none
    @Published var preferredDeepTab: IslandDeepTab?
    @Published private(set) var isPowerSavingPaused: Bool = ProcessInfo.processInfo.isLowPowerModeEnabled
    @Published var displayPolicy: IslandDisplayPolicy = .followActiveScreen {
        didSet { updatePanelGeometryAndVisibility() }
    }

    private let store: ForgeFlowStore
    private let updater: EngineUpdateManager
    private let panel: NonActivatingNotchPanel
    private var hitFilterView: NotchHitFilterView?
    private var hostingView: NSHostingView<NotchIslandView>?
    private var lastReportedIslandSize: CGSize = .zero
    private var hoverEnterWork: DispatchWorkItem?
    private var hoverExitWork: DispatchWorkItem?
    private var alertResetTask: Task<Void, Never>?
    private var autoCollapseTask: Task<Void, Never>?
    private var globalClickMonitor: Any?
    private var localClickMonitor: Any?
    private var isPointerInside = false
    private var isDisplaySleeping = false
    private var isInputFocused = false
    private var isManuallyPinned = false
    private var cancellables = Set<AnyCancellable>()
    private let maxCanvasSize = CGSize(width: 600, height: 580)

    var onOpenMainWindow: ((String?, String?, String?, String?) -> Void)?

    init(store: ForgeFlowStore, updater: EngineUpdateManager) {
        self.store = store
        self.updater = updater
        let initialScreen = NSScreen.main ?? NSScreen.screens.first!
        self.metrics = NotchMetrics.measure(for: initialScreen)

        self.panel = NonActivatingNotchPanel(
            contentRect: CGRect(x: 0, y: 0, width: maxCanvasSize.width, height: maxCanvasSize.height),
            styleMask: [.borderless, .nonactivatingPanel, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .statusBar
        panel.becomesKeyOnlyIfNeeded = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.hidesOnDeactivate = false
        panel.onEscape = { [weak self] in self?.collapse() }

        let host = NSHostingView(rootView: NotchIslandView(store: store, controller: self, updater: updater))
        self.hostingView = host
        let filter = NotchHitFilterView(hostedView: host)
        filter.onHoverChanged = { [weak self] hovering in
            self?.handleHoverChanged(hovering)
        }
        self.hitFilterView = filter
        panel.contentView = filter

        observeStoreAndScreens()
        syncIdleOrCompactMode()
        updatePanelGeometryAndVisibility()
    }

    private func observeStoreAndScreens() {
        store.$activeItems
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.syncIdleOrCompactMode()
            }
            .store(in: &cancellables)

        $mode
            .receive(on: DispatchQueue.main)
            .sink { [weak self] nextMode in
                guard let self else { return }
                self.store.setIslandExpandedVisible(nextMode == .expanded || nextMode == .deepExpanded)
                self.syncOutsideClickMonitors(for: nextMode)
                self.refreshHitRegion()
            }
            .store(in: &cancellables)

        NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.updatePanelGeometryAndVisibility()
            }
        }

        let wsCenter = NSWorkspace.shared.notificationCenter
        wsCenter.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.updatePanelGeometryAndVisibility()
            }
        }

        wsCenter.addObserver(forName: NSWorkspace.screensDidSleepNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.setDisplaySleeping(true) }
        }
        wsCenter.addObserver(forName: NSWorkspace.sessionDidResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.setDisplaySleeping(true) }
        }
        wsCenter.addObserver(forName: NSWorkspace.screensDidWakeNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.setDisplaySleeping(false) }
        }
        wsCenter.addObserver(forName: NSWorkspace.sessionDidBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor [weak self] in self?.setDisplaySleeping(false) }
        }

        NotificationCenter.default.addObserver(
            forName: Notification.Name.NSProcessInfoPowerStateDidChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.refreshPowerSavingState()
            }
        }
    }

    private func setDisplaySleeping(_ sleeping: Bool) {
        isDisplaySleeping = sleeping
        refreshPowerSavingState()
    }

    private func refreshPowerSavingState() {
        let next = isDisplaySleeping || ProcessInfo.processInfo.isLowPowerModeEnabled
        if isPowerSavingPaused != next {
            isPowerSavingPaused = next
        }
    }

    private func syncOutsideClickMonitors(for nextMode: IslandPresentationMode) {
        let shouldMonitor = nextMode == .expanded || nextMode == .deepExpanded || nextMode == .quickCapture
        if shouldMonitor {
            if globalClickMonitor == nil {
                globalClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
                    Task { @MainActor [weak self] in
                        self?.handlePotentialOutsideClick()
                    }
                }
            }
            if localClickMonitor == nil {
                localClickMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
                    guard let self else { return event }
                    if event.window !== self.panel {
                        self.handlePotentialOutsideClick()
                    } else if let filter = self.hitFilterView {
                        let pt = filter.convert(event.locationInWindow, from: nil)
                        if !filter.activeRect.contains(pt) {
                            self.handlePotentialOutsideClick()
                        }
                    }
                    return event
                }
            }
        } else {
            if let g = globalClickMonitor { NSEvent.removeMonitor(g); globalClickMonitor = nil }
            if let l = localClickMonitor { NSEvent.removeMonitor(l); localClickMonitor = nil }
        }
    }

    private func handlePotentialOutsideClick() {
        guard mode == .expanded || mode == .deepExpanded || mode == .quickCapture else { return }
        guard !store.actionBusy else { return }
        if let filter = hitFilterView {
            let screenMouse = NSEvent.mouseLocation
            let windowPt = panel.convertPoint(fromScreen: screenMouse)
            let localPt = filter.convert(windowPt, from: nil)
            if filter.activeRect.contains(localPt) { return }
        }
        collapse()
    }

    func showInitial() {
        updatePanelGeometryAndVisibility()
    }

    func updateReportedIslandSize(_ size: CGSize) {
        guard size != lastReportedIslandSize else { return }
        lastReportedIslandSize = size
        refreshHitRegion()
    }

    func handleHoverChanged(_ hovering: Bool) {
        isPointerInside = hovering
        hoverEnterWork?.cancel()
        hoverExitWork?.cancel()
        if hovering {
            autoCollapseTask?.cancel()
        }
        guard displayPolicy != .hidden else { return }

        if hovering {
            guard mode == .compact || mode == .dormant else { return }
            if mode == .dormant && !metrics.hasNotch { return }
            let dwell: Double = mode == .dormant ? 0.36 : 0.16
            let work = DispatchWorkItem { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self, self.mode == .compact || self.mode == .dormant else { return }
                    self.expand()
                }
            }
            hoverEnterWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + dwell, execute: work)
        } else {
            guard mode == .expanded, !isInputFocused, !isManuallyPinned, !store.actionBusy else { return }
            let work = DispatchWorkItem { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self, self.mode == .expanded, !self.isInputFocused, !self.isManuallyPinned, !self.store.actionBusy else { return }
                    self.collapse()
                }
            }
            hoverExitWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.34, execute: work)
        }
    }

    func setInputFocused(_ focused: Bool) {
        isInputFocused = focused
    }

    func expand() {
        guard displayPolicy != .hidden else { return }
        hoverEnterWork?.cancel()
        hoverExitWork?.cancel()
        autoCollapseTask?.cancel()
        mode = .expanded
        updatePanelGeometryAndVisibility()
    }

    func expandDeep(tab: IslandDeepTab? = nil) {
        guard displayPolicy != .hidden else { return }
        isManuallyPinned = true
        hoverExitWork?.cancel()
        autoCollapseTask?.cancel()
        preferredDeepTab = tab
        mode = .deepExpanded
        updatePanelGeometryAndVisibility()
    }

    func collapseToExpanded() {
        isManuallyPinned = false
        mode = .expanded
        refreshHitRegion()
    }

    func openQuickCapture() {
        guard displayPolicy != .hidden else { return }
        isManuallyPinned = true
        autoCollapseTask?.cancel()
        mode = .quickCapture
        updatePanelGeometryAndVisibility()
        panel.makeKeyAndOrderFront(nil)
    }

    func toggleFromHotkey() {
        if mode == .quickCapture || mode == .expanded || mode == .deepExpanded {
            collapse()
        } else {
            openQuickCapture()
        }
    }

    func collapse() {
        isManuallyPinned = false
        isInputFocused = false
        isPointerInside = false
        hoverEnterWork?.cancel()
        hoverExitWork?.cancel()
        autoCollapseTask?.cancel()
        mode = store.hasActiveWork ? .compact : .dormant
        updatePanelGeometryAndVisibility()
    }

    func collapseSoonAfterAction(delaySeconds: Double = 0.52) {
        autoCollapseTask?.cancel()
        autoCollapseTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delaySeconds * 1_000_000_000))
            guard let self, !Task.isCancelled else { return }
            if self.mode == .expanded && !self.store.actionBusy {
                self.collapse()
            }
        }
    }

    func triggerAlert(tone: IslandAlertTone, autoExpand: Bool = false, autoCollapseAfter: Double? = nil) {
        guard displayPolicy != .hidden else { return }
        alertTone = tone
        NSHapticFeedbackManager.defaultPerformer.perform(.generic, performanceTime: .now)
        if autoExpand && mode != .deepExpanded && mode != .quickCapture {
            mode = .expanded
        } else if mode == .dormant {
            mode = .compact
        }
        updatePanelGeometryAndVisibility()
        alertResetTask?.cancel()
        alertResetTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 4_500_000_000)
            guard let self, !Task.isCancelled else { return }
            self.alertTone = .none
        }
        autoCollapseTask?.cancel()
        if let seconds = autoCollapseAfter, seconds > 0, !isPointerInside {
            autoCollapseTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                guard let self, !Task.isCancelled else { return }
                if self.mode == .expanded && !self.isPointerInside && !self.isManuallyPinned && !self.isInputFocused && !self.store.actionBusy {
                    self.collapse()
                }
            }
        }
    }

    func openMainWindow(projectId: String?, runId: String?, tab: String?, action: String? = nil) {
        collapse()
        onOpenMainWindow?(projectId, runId, tab, action)
    }

    private func syncIdleOrCompactMode() {
        if displayPolicy == .hidden {
            mode = .dormant
            panel.orderOut(nil)
            hitFilterView?.updateActiveRect(.zero)
            return
        }
        if mode == .dormant && store.hasActiveWork {
            mode = .compact
            updatePanelGeometryAndVisibility()
        } else if mode == .compact && !store.hasActiveWork && alertTone == .none {
            mode = .dormant
            updatePanelGeometryAndVisibility()
        } else {
            refreshHitRegion()
        }
    }

    private func targetScreen() -> NSScreen {
        switch displayPolicy {
        case .primaryScreen:
            return NSScreen.screens.first ?? NSScreen.main!
        case .followActiveScreen, .hidden:
            let mouse = NSEvent.mouseLocation
            return NSScreen.screens.first(where: { NSMouseInRect(mouse, $0.frame, false) }) ?? NSScreen.main ?? NSScreen.screens.first!
        }
    }

    private func refreshHitRegion() {
        guard displayPolicy != .hidden else {
            hitFilterView?.updateActiveRect(.zero)
            return
        }
        let canvasW = maxCanvasSize.width
        let canvasH = maxCanvasSize.height
        let rect: CGRect
        switch mode {
        case .dormant:
            guard metrics.hasNotch else {
                hitFilterView?.updateActiveRect(.zero, passthroughClicks: true)
                return
            }
            // Narrow top-center hover trigger aligned strictly to hardware notch; never intercepts clicks
            let w = max(metrics.notchWidth, 180)
            let h = max(metrics.notchHeight, 32)
            rect = CGRect(x: (canvasW - w) / 2, y: canvasH - h, width: w, height: h)
            hitFilterView?.updateActiveRect(rect, passthroughClicks: true)
            return
        case .compact:
            let w = (metrics.hasNotch ? (metrics.notchWidth + 272) : 320) + 12
            let h = (metrics.hasNotch ? max(36, metrics.notchHeight) : 36) + 8
            rect = CGRect(x: (canvasW - w) / 2, y: canvasH - h, width: w, height: h)
        case .expanded, .deepExpanded, .quickCapture:
            let notchPad: CGFloat = metrics.hasNotch ? max(32, metrics.notchHeight) : 0
            let size = lastReportedIslandSize.width > 100
                ? lastReportedIslandSize
                : (mode == .deepExpanded ? CGSize(width: 556, height: 476 + notchPad) : mode == .quickCapture ? CGSize(width: 500, height: 220 + notchPad) : CGSize(width: 500, height: 280 + notchPad))
            let w = min(canvasW, size.width + 16)
            let h = min(canvasH, size.height + 16)
            rect = CGRect(x: (canvasW - w) / 2, y: canvasH - h, width: w, height: h)
        }
        hitFilterView?.updateActiveRect(rect, passthroughClicks: false)
    }

    func updatePanelGeometryAndVisibility() {
        if displayPolicy == .hidden {
            panel.orderOut(nil)
            hitFilterView?.updateActiveRect(.zero, passthroughClicks: true)
            return
        }
        let screen = targetScreen()
        metrics = NotchMetrics.measure(for: screen)
        if mode == .dormant && !metrics.hasNotch {
            panel.orderOut(nil)
            hitFilterView?.updateActiveRect(.zero, passthroughClicks: true)
            return
        }
        panel.setFrame(metrics.panelFrame(for: maxCanvasSize), display: true)
        refreshHitRegion()
        panel.orderFrontRegardless()
    }
}
