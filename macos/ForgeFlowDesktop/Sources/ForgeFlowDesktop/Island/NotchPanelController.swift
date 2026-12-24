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
    private var activeRect: CGRect = .zero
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
        let local = convert(point, from: superview)
        guard activeRect.contains(local) else { return nil }
        return super.hitTest(point)
    }

    func updateActiveRect(_ rect: CGRect) {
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
    private var isInputFocused = false
    private var isManuallyPinned = false
    private var cancellables = Set<AnyCancellable>()
    private let maxCanvasSize = CGSize(width: 600, height: 560)

    var onOpenMainWindow: ((String?, String?, String?) -> Void)?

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
        store.$projects
            .combineLatest(store.$runDetailsById, store.$focusedRunId)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _, _, _ in
                self?.syncIdleOrCompactMode()
            }
            .store(in: &cancellables)

        $mode
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.refreshHitRegion()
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

        NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.updatePanelGeometryAndVisibility()
            }
        }
    }

    func showInitial() {
        updatePanelGeometryAndVisibility()
        panel.orderFrontRegardless()
    }

    func updateReportedIslandSize(_ size: CGSize) {
        guard size != lastReportedIslandSize else { return }
        lastReportedIslandSize = size
        refreshHitRegion()
    }

    func handleHoverChanged(_ hovering: Bool) {
        hoverEnterWork?.cancel()
        hoverExitWork?.cancel()
        guard displayPolicy != .hidden else { return }

        if hovering {
            guard mode == .compact || mode == .dormant else { return }
            let work = DispatchWorkItem { [weak self] in
                Task { @MainActor [weak self] in
                    guard let self, self.mode == .compact || self.mode == .dormant else { return }
                    self.expand()
                }
            }
            hoverEnterWork = work
            // 160ms anti-misclick hysteresis so sweeping past the menu bar never flashes the island
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.16, execute: work)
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
        updatePanelGeometryAndVisibility()
        mode = .expanded
        refreshHitRegion()
    }

    func expandDeep() {
        guard displayPolicy != .hidden else { return }
        isManuallyPinned = true
        hoverExitWork?.cancel()
        updatePanelGeometryAndVisibility()
        mode = .deepExpanded
        refreshHitRegion()
    }

    func collapseToExpanded() {
        isManuallyPinned = false
        mode = .expanded
        refreshHitRegion()
    }

    func openQuickCapture() {
        guard displayPolicy != .hidden else { return }
        isManuallyPinned = true
        updatePanelGeometryAndVisibility()
        mode = .quickCapture
        refreshHitRegion()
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
        hoverEnterWork?.cancel()
        hoverExitWork?.cancel()
        mode = store.hasActiveWork ? .compact : .dormant
        refreshHitRegion()
    }

    func triggerAlert(tone: IslandAlertTone, autoExpand: Bool = false) {
        guard displayPolicy != .hidden else { return }
        alertTone = tone
        NSHapticFeedbackManager.defaultPerformer.perform(.generic, performanceTime: .now)
        updatePanelGeometryAndVisibility()
        if autoExpand && mode != .deepExpanded && mode != .quickCapture {
            mode = .expanded
        } else if mode == .dormant {
            mode = .compact
        }
        refreshHitRegion()
        alertResetTask?.cancel()
        alertResetTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 4_500_000_000)
            guard let self else { return }
            self.alertTone = .none
        }
    }

    func openMainWindow(projectId: String?, runId: String?, tab: String?) {
        collapse()
        onOpenMainWindow?(projectId, runId, tab)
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
            panel.orderFrontRegardless()
        } else if mode == .compact && !store.hasActiveWork && alertTone == .none {
            mode = .dormant
        }
        refreshHitRegion()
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
            // Narrow top-center hover trigger aligned to hardware notch (or subtle top lip)
            let w = max(metrics.notchWidth, 180)
            let h: CGFloat = metrics.hasNotch ? max(metrics.notchHeight, 32) : 14
            rect = CGRect(x: (canvasW - w) / 2, y: canvasH - h, width: w, height: h)
        case .compact:
            let w = (metrics.hasNotch ? (metrics.notchWidth + 244) : 296) + 12
            let h = (metrics.hasNotch ? max(36, metrics.notchHeight) : 36) + 8
            rect = CGRect(x: (canvasW - w) / 2, y: canvasH - h, width: w, height: h)
        case .expanded, .deepExpanded, .quickCapture:
            let notchPad: CGFloat = metrics.hasNotch ? max(32, metrics.notchHeight) : 0
            let size = lastReportedIslandSize.width > 100
                ? lastReportedIslandSize
                : (mode == .deepExpanded ? CGSize(width: 536, height: 476 + notchPad) : mode == .quickCapture ? CGSize(width: 472, height: 220 + notchPad) : CGSize(width: 472, height: 280 + notchPad))
            let w = min(canvasW, size.width + 16)
            let h = min(canvasH, size.height + 16)
            rect = CGRect(x: (canvasW - w) / 2, y: canvasH - h, width: w, height: h)
        }
        hitFilterView?.updateActiveRect(rect)
    }

    func updatePanelGeometryAndVisibility() {
        if displayPolicy == .hidden {
            panel.orderOut(nil)
            hitFilterView?.updateActiveRect(.zero)
            return
        }
        let screen = targetScreen()
        metrics = NotchMetrics.measure(for: screen)
        panel.setFrame(metrics.panelFrame(for: maxCanvasSize), display: true)
        refreshHitRegion()
        panel.orderFrontRegardless()
    }
}
