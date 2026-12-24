import AppKit
import Combine

@MainActor
final class MenuBarController: NSObject {
    private let statusItem: NSStatusItem
    private let store: ForgeFlowStore
    private let island: NotchPanelController
    private let dataDir: URL
    private let onOpenWindow: () -> Void
    private let onQuit: () -> Void
    private var cancellables = Set<AnyCancellable>()

    init(
        store: ForgeFlowStore,
        island: NotchPanelController,
        dataDir: URL,
        onOpenWindow: @escaping () -> Void,
        onQuit: @escaping () -> Void
    ) {
        self.store = store
        self.island = island
        self.dataDir = dataDir
        self.onOpenWindow = onOpenWindow
        self.onQuit = onQuit
        self.statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        super.init()

        updateButton()
        rebuildMenu()

        store.$projects
            .combineLatest(store.$runDetailsById)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _, _ in
                self?.updateButton()
                self?.rebuildMenu()
            }
            .store(in: &cancellables)
    }

    private func updateButton() {
        guard let btn = statusItem.button else { return }
        let symbolName = store.pendingGateCount > 0
            ? "exclamationmark.circle.fill"
            : store.runningCount > 0
                ? "bolt.circle.fill"
                : "sparkles"
        let img = NSImage(systemSymbolName: symbolName, accessibilityDescription: "ForgeFlow")
        img?.isTemplate = true
        btn.image = img
        btn.title = store.pendingGateCount > 0 ? " \(store.pendingGateCount)" : ""
    }

    private func rebuildMenu() {
        let menu = NSMenu()
        let statusLine: String = {
            if store.pendingGateCount > 0 { return "ForgeFlow · \(store.pendingGateCount) 个卡点待审批" }
            if store.runningCount > 0 { return "ForgeFlow · \(store.runningCount) 个流水线运行中" }
            return store.isConnected ? "ForgeFlow · 引擎就绪（休眠待命）" : "ForgeFlow · 正在启动引擎…"
        }()
        let statusEntry = NSMenuItem(title: statusLine, action: nil, keyEquivalent: "")
        statusEntry.isEnabled = false
        menu.addItem(statusEntry)
        menu.addItem(.separator())

        let openItem = NSMenuItem(title: "打开主工作台", action: #selector(handleOpenMain), keyEquivalent: "f")
        openItem.keyEquivalentModifierMask = [.command, .shift]
        openItem.target = self
        menu.addItem(openItem)

        let islandItem = NSMenuItem(title: "展开灵动岛 / 极速建项", action: #selector(handleQuickCapture), keyEquivalent: "f")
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
        let policyParent = NSMenuItem(title: "灵动岛显示位置", action: nil, keyEquivalent: "")
        policyParent.submenu = policyMenu
        menu.addItem(policyParent)

        menu.addItem(.separator())

        let finderItem = NSMenuItem(title: "在 Finder 中打开数据目录", action: #selector(handleOpenDataDir), keyEquivalent: "")
        finderItem.target = self
        menu.addItem(finderItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "完全退出 ForgeFlow", action: #selector(handleQuit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    @objc private func handleOpenMain() { onOpenWindow() }
    @objc private func handleQuickCapture() { island.openQuickCapture() }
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
