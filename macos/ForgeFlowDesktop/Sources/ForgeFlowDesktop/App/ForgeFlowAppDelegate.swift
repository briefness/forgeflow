import AppKit
import Carbon
import Combine
import Foundation
import UserNotifications

@MainActor
final class ForgeFlowAppDelegate: NSObject, NSApplicationDelegate {
    private let sidecar = EngineSidecarManager()
    private let store = ForgeFlowStore()
    private var updater: EngineUpdateManager!
    private var islandController: NotchPanelController!
    private var mainWindow: MainWindowController!
    private var menuBar: MenuBarController!
    private var hotKeyRefs: [EventHotKeyRef?] = []
    private var cancellables = Set<AnyCancellable>()

    func applicationDidFinishLaunching(_ notification: Notification) {
        let myPid = ProcessInfo.processInfo.processIdentifier
        let bundleId = Bundle.main.bundleIdentifier ?? "dev.forgeflow.desktop"
        let peers = NSWorkspace.shared.runningApplications.filter { app in
            guard app.processIdentifier != myPid, !app.isTerminated else { return false }
            if app.bundleIdentifier == bundleId { return true }
            return app.executableURL?.lastPathComponent == "ForgeFlowDesktop"
        }
        if let existing = peers.first {
            existing.activate(options: [.activateAllWindows])
            exit(0)
        }

        NSApp.setActivationPolicy(.regular)
        setupMainMenu()

        DesktopL10n.shared.$locale
            .dropFirst()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                self?.setupMainMenu()
            }
            .store(in: &cancellables)

        updater = EngineUpdateManager(dataDir: sidecar.dataDir)
        updater.onUpdateReady = { [weak self] version in
            self?.postNotification(
                title: DesktopL10n.t("ForgeFlow · 新引擎已就绪", "ForgeFlow · Engine Update Ready"),
                body: DesktopL10n.t(
                    "v\(version) 已通过 Ed25519 验签下载，随时可在灵动岛或菜单栏一键热更。",
                    "v\(version) is verified (Ed25519) and ready to hot-swap from the Dynamic Island or menu bar."
                )
            )
            self?.islandController.triggerAlert(tone: .success, autoExpand: false)
        }
        updater.onApplyRequested = { [weak self] version in
            await self?.applyEngineHotUpdate(targetVersion: version)
        }

        islandController = NotchPanelController(store: store, updater: updater)
        mainWindow = MainWindowController(dataDir: sidecar.dataDir)
        mainWindow.onShowIsland = { [weak self] in self?.islandController.expand() }
        mainWindow.onSelectContext = { [weak self] pid, rid in
            self?.store.focusFromMainWindow(projectId: pid, runId: rid)
        }
        mainWindow.onWindowHidden = { [weak self] in
            self?.store.clearPassiveMainWindowFocus()
        }
        islandController.onOpenMainWindow = { [weak self] pid, rid, tab, action in
            self?.mainWindow.showAndFocus(projectId: pid, runId: rid, tab: tab, action: action)
        }
        store.onOpenMainWindow = { [weak self] pid, rid, tab, action in
            self?.mainWindow.showAndFocus(projectId: pid, runId: rid, tab: tab, action: action)
        }
        store.onGateCreated = { [weak self] item in
            self?.islandController.triggerAlert(tone: .gate, autoExpand: true, autoCollapseAfter: nil)
            self?.postNotification(
                title: DesktopL10n.t("ForgeFlow · 待审批卡点", "ForgeFlow · Approval Needed"),
                body: "\(item.project.name)：\(item.pendingGate?.title ?? DesktopL10n.t("请确认后继续推进", "Please review to continue"))"
            )
        }
        store.onRunCompleted = { [weak self] item in
            self?.islandController.triggerAlert(tone: .success, autoExpand: true, autoCollapseAfter: 6.0)
            self?.postNotification(
                title: DesktopL10n.t("ForgeFlow · 交付完成", "ForgeFlow · Delivery Complete"),
                body: DesktopL10n.t(
                    "\(item.project.name) 已全绿通过验收（运行时 \(item.verification?.overallScore ?? 100)/100）",
                    "\(item.project.name) passed all checks (runtime \(item.verification?.overallScore ?? 100)/100)"
                )
            )
        }
        store.onRunFailed = { [weak self] item in
            self?.islandController.triggerAlert(tone: .error, autoExpand: true, autoCollapseAfter: nil)
            self?.postNotification(
                title: DesktopL10n.t("ForgeFlow · 运行异常", "ForgeFlow · Run Failed"),
                body: "\(item.project.name)：\(item.run.errorMessage ?? DesktopL10n.t("请打开主窗口排查", "Open main window to inspect"))"
            )
        }

        menuBar = MenuBarController(
            store: store,
            sidecar: sidecar,
            updater: updater,
            island: islandController,
            dataDir: sidecar.dataDir,
            onOpenWindow: { [weak self] in self?.mainWindow.showAndFocus() },
            onQuit: { NSApp.terminate(nil) }
        )

        if Bundle.main.bundleURL.pathExtension == "app" {
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
        }

        registerGlobalHotKeys()
        islandController.showInitial()
        mainWindow.showAndFocus()

        Task {
            do {
                let url = try await sidecar.start()
                updater.syncActiveEngineVersion(sidecar.activeEngineVersion)
                if let rollback = sidecar.lastRollbackMessage {
                    postNotification(title: DesktopL10n.t("ForgeFlow · 自动回滚保护", "ForgeFlow · Auto-Rollback"), body: rollback)
                }
                mainWindow.loadEngine(baseURL: url, token: sidecar.desktopToken)
                store.connect(baseURL: url, token: sidecar.desktopToken)
                updater.startPeriodicChecks()
            } catch {
                let alert = NSAlert()
                alert.alertStyle = .critical
                alert.messageText = DesktopL10n.t("ForgeFlow 本地引擎启动失败", "ForgeFlow Engine Failed to Start")
                alert.informativeText = error.localizedDescription
                alert.addButton(withTitle: DesktopL10n.t("退出", "Quit"))
                alert.runModal()
                NSApp.terminate(nil)
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { mainWindow.showAndFocus() }
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        unregisterGlobalHotKeys()
        updater?.stopPeriodicChecks()
        store.shutdown()
        sidecar.shutdown()
    }

    private func applyEngineHotUpdate(targetVersion: String) async {
        guard store.runningCount == 0 else {
            updater.reportApplyFailure(DesktopL10n.t("当前有流水线正在运行，完成后再热更", "A pipeline is running — apply update once finished"))
            return
        }
        updater.setApplying(version: targetVersion)
        store.shutdown()
        do {
            let newURL = try await sidecar.restartForUpdate(targetVersion: targetVersion)
            updater.reportApplied(version: sidecar.activeEngineVersion)
            mainWindow.reloadEngine(baseURL: newURL, token: sidecar.desktopToken)
            store.connect(baseURL: newURL, token: sidecar.desktopToken)
            postNotification(
                title: DesktopL10n.t("ForgeFlow · 热更完成", "ForgeFlow · Update Applied"),
                body: DesktopL10n.t(
                    "引擎已无缝升级至 v\(sidecar.activeEngineVersion)",
                    "Engine upgraded seamlessly to v\(sidecar.activeEngineVersion)"
                )
            )
        } catch {
            // EngineSidecarManager already rolled back to the built-in healthy engine if restart failed
            if let fallbackURL = sidecar.baseURL, sidecar.isReady {
                updater.syncActiveEngineVersion(sidecar.activeEngineVersion)
                mainWindow.reloadEngine(baseURL: fallbackURL, token: sidecar.desktopToken)
                store.connect(baseURL: fallbackURL, token: sidecar.desktopToken)
            }
            updater.reportApplyFailure(error.localizedDescription)
            postNotification(title: DesktopL10n.t("ForgeFlow · 热更已回滚", "ForgeFlow · Update Rolled Back"), body: error.localizedDescription)
        }
    }

    private func postNotification(title: String, body: String) {
        guard Bundle.main.bundleURL.pathExtension == "app" else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let req = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: DesktopL10n.t("打开主工作台", "Open Workspace"), action: #selector(openMainAction), keyEquivalent: "0")
        appMenu.addItem(withTitle: DesktopL10n.t("展开灵动岛", "Expand Dynamic Island"), action: #selector(openIslandAction), keyEquivalent: "i")
        appMenu.addItem(withTitle: DesktopL10n.t("检查更新…", "Check for Updates…"), action: #selector(checkUpdatesAction), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: DesktopL10n.t("关闭窗口（保持后台）", "Close Window (Keep Running)"), action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        appMenu.addItem(withTitle: DesktopL10n.t("退出 ForgeFlow", "Quit ForgeFlow"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: DesktopL10n.t("编辑", "Edit"))
        editMenu.addItem(withTitle: DesktopL10n.t("撤销", "Undo"), action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: DesktopL10n.t("剪切", "Cut"), action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: DesktopL10n.t("拷贝", "Copy"), action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: DesktopL10n.t("粘贴", "Paste"), action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: DesktopL10n.t("全选", "Select All"), action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    @objc private func openMainAction() { mainWindow.showAndFocus() }
    @objc private func openIslandAction() { islandController.expand() }
    @objc private func checkUpdatesAction() {
        Task { await updater.checkForUpdates(manual: true) }
    }

    private func registerGlobalHotKeys() {
        var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(
            GetApplicationEventTarget(),
            { _, event, userData -> OSStatus in
                guard let event, let userData else { return OSStatus(eventNotHandledErr) }
                var hotKeyID = EventHotKeyID()
                let status = GetEventParameter(
                    event,
                    EventParamName(kEventParamDirectObject),
                    EventParamType(typeEventHotKeyID),
                    nil,
                    MemoryLayout<EventHotKeyID>.size,
                    nil,
                    &hotKeyID
                )
                guard status == noErr else { return status }
                let delegate = Unmanaged<ForgeFlowAppDelegate>.fromOpaque(userData).takeUnretainedValue()
                Task { @MainActor in
                    if hotKeyID.id == 1 {
                        delegate.islandController.toggleFromHotkey()
                    } else if hotKeyID.id == 2 {
                        delegate.mainWindow.toggleVisibility()
                    }
                }
                return noErr
            },
            1,
            &eventType,
            selfPtr,
            nil
        )

        let sig: OSType = 0x46464C57 // 'FFLW'
        var hk1: EventHotKeyRef?
        let id1 = EventHotKeyID(signature: sig, id: 1)
        // Option + Shift + F -> Quick Capture / Toggle Island
        RegisterEventHotKey(UInt32(kVK_ANSI_F), UInt32(optionKey | shiftKey), id1, GetApplicationEventTarget(), 0, &hk1)
        hotKeyRefs.append(hk1)

        var hk2: EventHotKeyRef?
        let id2 = EventHotKeyID(signature: sig, id: 2)
        // Command + Shift + F -> Toggle Main Window
        RegisterEventHotKey(UInt32(kVK_ANSI_F), UInt32(cmdKey | shiftKey), id2, GetApplicationEventTarget(), 0, &hk2)
        hotKeyRefs.append(hk2)
    }

    private func unregisterGlobalHotKeys() {
        for ref in hotKeyRefs {
            if let ref { UnregisterEventHotKey(ref) }
        }
        hotKeyRefs.removeAll()
    }
}
