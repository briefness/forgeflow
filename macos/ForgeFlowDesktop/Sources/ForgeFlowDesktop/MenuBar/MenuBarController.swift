import AppKit
import Combine

@MainActor
final class MenuBarController: NSObject {
    private let statusItem: NSStatusItem
    private let store: ForgeFlowStore
    private let sidecar: EngineSidecarManager
    private let updater: EngineUpdateManager
    private let island: NotchPanelController
    private let dataDir: URL
    private let onOpenWindow: () -> Void
    private let onQuit: () -> Void
    private var lastButtonState: (badge: Int, running: Bool, locale: AppLocale)?
    private var cancellables = Set<AnyCancellable>()

    init(
        store: ForgeFlowStore,
        sidecar: EngineSidecarManager,
        updater: EngineUpdateManager,
        island: NotchPanelController,
        dataDir: URL,
        onOpenWindow: @escaping () -> Void,
        onQuit: @escaping () -> Void
    ) {
        self.store = store
        self.sidecar = sidecar
        self.updater = updater
        self.island = island
        self.dataDir = dataDir
        self.onOpenWindow = onOpenWindow
        self.onQuit = onQuit
        self.statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        super.init()

        updateButton()
        rebuildMenu()

        store.$activeItems
            .combineLatest(store.$isConnected)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _, _ in
                self?.updateButton()
                self?.rebuildMenu()
            }
            .store(in: &cancellables)

        updater.$state
            .combineLatest(sidecar.$activeEngineVersion)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _, _ in
                self?.rebuildMenu()
            }
            .store(in: &cancellables)

        DesktopL10n.shared.$locale
            .dropFirst()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.updateButton()
                self?.rebuildMenu()
            }
            .store(in: &cancellables)
    }

    private func updateButton() {
        guard let btn = statusItem.button else { return }
        let badgeCount = store.pendingGateCount
        let isRunning = store.runningCount > 0
        let curLocale = DesktopL10n.shared.locale
        if let prev = lastButtonState,
           prev.badge == badgeCount && prev.running == isRunning && prev.locale == curLocale {
            return
        }
        lastButtonState = (badgeCount, isRunning, curLocale)
        let img = Self.renderBrandTemplateIcon(badgeCount: badgeCount, showRunningDot: !isRunning ? false : (badgeCount == 0))
        img.isTemplate = true
        btn.image = img
        btn.imagePosition = .imageOnly
        btn.title = ""
        btn.setAccessibilityLabel(
            badgeCount > 0
                ? DesktopL10n.t("ForgeFlow（\(badgeCount) 个卡点待审批）", "ForgeFlow (\(badgeCount) awaiting approval)")
                : isRunning ? DesktopL10n.t("ForgeFlow（流水线运行中）", "ForgeFlow (pipeline running)") : "ForgeFlow"
        )
    }

    /// Renders ForgeFlow's exact Dual-Blade "FF" brand mark (shared 24×24 SVG coordinates
    /// with AppIcon.icns & Web console) as a native macOS monochrome template icon.
    private static func renderBrandTemplateIcon(badgeCount: Int, showRunningDot: Bool) -> NSImage {
        let hasCornerBadge = badgeCount > 0
        let size = NSSize(width: hasCornerBadge ? 22 : 18, height: 18)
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

        let image = NSImage(size: size, flipped: false) { _ in
            guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
            ctx.clear(CGRect(origin: .zero, size: size))

            // Rounded squircle tile matching AppIcon.icns
            let iconRect = CGRect(x: 1, y: 1.5, width: 15, height: 15)
            let tilePath = NSBezierPath(roundedRect: iconRect, xRadius: 3.6, yRadius: 3.6)
            NSColor.black.setFill()
            tilePath.fill()

            // Punch out exact Dual-Blade "FF" brand mark using shared 24×24 SVG geometry
            ctx.saveGState()
            ctx.setBlendMode(.destinationOut)
            let markRect = iconRect.insetBy(dx: 1.35, dy: 1.35)
            svgPoly(upperBladeSVG, in: markRect).fill()
            svgPoly(lowerBladeSVG, in: markRect).fill()
            ctx.restoreGState()

            // Corner status indicator (native template style, just like Telegram/Slack)
            if badgeCount > 0 {
                let badgeRect = CGRect(x: size.width - 10.5, y: 0.5, width: 10, height: 10)
                // Cutout halo so the badge pops cleanly off the squircle
                ctx.saveGState()
                ctx.setBlendMode(.destinationOut)
                NSBezierPath(ovalIn: badgeRect.insetBy(dx: -1.1, dy: -1.1)).fill()
                ctx.restoreGState()

                NSColor.black.setFill()
                NSBezierPath(ovalIn: badgeRect).fill()

                // Punch out the count numeral with anti-aliased alpha so macOS tints it cleanly
                let label = badgeCount > 9 ? "9" : "\(badgeCount)"
                let attrs: [NSAttributedString.Key: Any] = [
                    .font: NSFont.systemFont(ofSize: 7.4, weight: .heavy),
                    .foregroundColor: NSColor.black,
                ]
                let strSize = (label as NSString).size(withAttributes: attrs)
                let strOrigin = CGPoint(
                    x: badgeRect.midX - strSize.width / 2,
                    y: badgeRect.midY - strSize.height / 2 + 0.15
                )
                ctx.saveGState()
                ctx.setBlendMode(.destinationOut)
                (label as NSString).draw(at: strOrigin, withAttributes: attrs)
                ctx.restoreGState()
            } else if showRunningDot {
                let dotRect = CGRect(x: iconRect.maxX - 3.6, y: iconRect.minY - 0.6, width: 4.8, height: 4.8)
                ctx.saveGState()
                ctx.setBlendMode(.destinationOut)
                NSBezierPath(ovalIn: dotRect.insetBy(dx: -1.0, dy: -1.0)).fill()
                ctx.restoreGState()

                NSColor.black.setFill()
                NSBezierPath(ovalIn: dotRect).fill()
            }

            return true
        }
        image.isTemplate = true
        return image
    }

    private func rebuildMenu() {
        let menu = NSMenu()
        let verTag = sidecar.isUsingHotUpdate
            ? "v\(sidecar.activeEngineVersion) · \(DesktopL10n.t("热更", "Hot"))"
            : "v\(sidecar.activeEngineVersion)"
        let statusLine: String = {
            if store.pendingGateCount > 0 {
                return DesktopL10n.t(
                    "ForgeFlow \(verTag) · \(store.pendingGateCount) 个卡点待审批",
                    "ForgeFlow \(verTag) · \(store.pendingGateCount) awaiting approval"
                )
            }
            if store.runningCount > 0 {
                return DesktopL10n.t(
                    "ForgeFlow \(verTag) · \(store.runningCount) 个流水线运行中",
                    "ForgeFlow \(verTag) · \(store.runningCount) running"
                )
            }
            return store.isConnected
                ? DesktopL10n.t("ForgeFlow \(verTag) · 引擎就绪", "ForgeFlow \(verTag) · Ready")
                : DesktopL10n.t("ForgeFlow \(verTag) · 正在启动…", "ForgeFlow \(verTag) · Starting…")
        }()
        let statusEntry = NSMenuItem(title: statusLine, action: nil, keyEquivalent: "")
        statusEntry.isEnabled = false
        menu.addItem(statusEntry)
        menu.addItem(.separator())

        let openItem = NSMenuItem(title: DesktopL10n.t("打开主工作台", "Open Workspace"), action: #selector(handleOpenMain), keyEquivalent: "f")
        openItem.keyEquivalentModifierMask = [.command, .shift]
        openItem.target = self
        menu.addItem(openItem)

        let islandItem = NSMenuItem(title: DesktopL10n.t("展开灵动岛 / 极速建项", "Dynamic Island / Quick Create"), action: #selector(handleQuickCapture), keyEquivalent: "f")
        islandItem.keyEquivalentModifierMask = [.option, .shift]
        islandItem.target = self
        menu.addItem(islandItem)

        let policyMenu = NSMenu()
        for policy in IslandDisplayPolicy.allCases {
            let pItem = NSMenuItem(title: policy.label, action: #selector(handleSelectPolicy(_:)), keyEquivalent: "")
            pItem.representedObject = policy.rawValue
            pItem.state = island.displayPolicy == policy ? .on : .off
            pItem.target = self
            policyMenu.addItem(pItem)
        }
        let policyParent = NSMenuItem(title: DesktopL10n.t("灵动岛显示位置", "Dynamic Island Display"), action: nil, keyEquivalent: "")
        policyParent.submenu = policyMenu
        menu.addItem(policyParent)

        menu.addItem(.separator())

        // Remote update menu item
        let updateItem: NSMenuItem = {
            switch updater.state {
            case .checking:
                let i = NSMenuItem(title: DesktopL10n.t("正在检查更新…", "Checking for updates…"), action: nil, keyEquivalent: "")
                i.isEnabled = false
                return i
            case .downloading(let v):
                let i = NSMenuItem(title: DesktopL10n.t("正在下载验签 v\(v)…", "Downloading & verifying v\(v)…"), action: nil, keyEquivalent: "")
                i.isEnabled = false
                return i
            case .applying(let v):
                let i = NSMenuItem(title: DesktopL10n.t("正在热更至 v\(v)…", "Updating to v\(v)…"), action: nil, keyEquivalent: "")
                i.isEnabled = false
                return i
            case .readyToApply(let v, _):
                if store.runningCount > 0 {
                    let i = NSMenuItem(
                        title: DesktopL10n.t("v\(v) 已就绪（任务完成后可热更）", "v\(v) ready (apply after run finishes)"),
                        action: nil, keyEquivalent: ""
                    )
                    i.isEnabled = false
                    return i
                }
                let i = NSMenuItem(title: DesktopL10n.t("立即热更至 v\(v)", "Apply Update v\(v)"), action: #selector(handleApplyUpdate(_:)), keyEquivalent: "")
                i.representedObject = v
                i.target = self
                return i
            case .shellUpdateRequired(let v, let url, _):
                let i = NSMenuItem(title: DesktopL10n.t("下载桌面壳新版 v\(v)…", "Download Desktop App v\(v)…"), action: #selector(handleOpenUpdateURL(_:)), keyEquivalent: "")
                i.representedObject = url
                i.target = self
                return i
            case .engineUpdateAvailableNoKey(let v, let url, _):
                let i = NSMenuItem(title: DesktopL10n.t("发现新版 v\(v)（查看发布）…", "New version v\(v) (View Release)…"), action: #selector(handleOpenUpdateURL(_:)), keyEquivalent: "")
                i.representedObject = url
                i.target = self
                return i
            case .upToDate:
                let i = NSMenuItem(title: DesktopL10n.t("检查更新…（当前最新）", "Check for Updates… (Up to date)"), action: #selector(handleCheckUpdates), keyEquivalent: "")
                i.target = self
                return i
            case .idle, .failed:
                let i = NSMenuItem(title: DesktopL10n.t("检查更新…", "Check for Updates…"), action: #selector(handleCheckUpdates), keyEquivalent: "")
                i.target = self
                return i
            }
        }()
        menu.addItem(updateItem)

        let finderItem = NSMenuItem(title: DesktopL10n.t("在 Finder 中打开数据目录", "Reveal Data Folder in Finder"), action: #selector(handleOpenDataDir), keyEquivalent: "")
        finderItem.target = self
        menu.addItem(finderItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: DesktopL10n.t("完全退出 ForgeFlow", "Quit ForgeFlow"), action: #selector(handleQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    @objc private func handleOpenMain() { onOpenWindow() }
    @objc private func handleQuickCapture() { island.openQuickCapture() }
    @objc private func handleCheckUpdates() {
        Task { await updater.checkForUpdates(manual: true) }
    }
    @objc private func handleApplyUpdate(_ sender: NSMenuItem) {
        if let version = sender.representedObject as? String {
            Task { await updater.onApplyRequested?(version) }
        }
    }
    @objc private func handleOpenUpdateURL(_ sender: NSMenuItem) {
        if let url = sender.representedObject as? URL {
            NSWorkspace.shared.open(url)
        }
    }
    @objc private func handleOpenDataDir() {
        NSWorkspace.shared.open(dataDir)
    }
    @objc private func handleSelectPolicy(_ sender: NSMenuItem) {
        if let raw = sender.representedObject as? String,
           let p = IslandDisplayPolicy(rawValue: raw) {
            island.displayPolicy = p
            rebuildMenu()
        }
    }
    @objc private func handleQuit() { onQuit() }
}
