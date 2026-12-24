import AppKit
import Carbon
import Foundation
import UserNotifications

@MainActor
final class ForgeFlowAppDelegate: NSObject, NSApplicationDelegate {
    private let sidecar = EngineSidecarManager()
    private let store = ForgeFlowStore()
    private var islandController: NotchPanelController!
    private var mainWindow: MainWindowController!
    private var menuBar: MenuBarController!
    private var hotKeyRefs: [EventHotKeyRef?] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        setupMainMenu()

        islandController = NotchPanelController(store: store)
        mainWindow = MainWindowController()
        mainWindow.onShowIsland = { [weak self] in self?.islandController.expand() }
        mainWindow.onSelectContext = { [weak self] pid, rid in
            self?.store.focusFromMainWindow(projectId: pid, runId: rid)
        }
        islandController.onOpenMainWindow = { [weak self] pid, rid, tab in
            self?.mainWindow.showAndFocus(projectId: pid, runId: rid, tab: tab)
        }
        store.onOpenMainWindow = { [weak self] pid, rid, tab in
            self?.mainWindow.showAndFocus(projectId: pid, runId: rid, tab: tab)
        }
        store.onGateCreated = { [weak self] item in
            self?.islandController.triggerAlert(tone: .gate, autoExpand: true)
            self?.postNotification(
                title: "ForgeFlow · 待审批卡点",
                body: "\(item.project.name)：\(item.pendingGate?.title ?? "请确认后继续推进")"
            )
        }
        store.onRunCompleted = { [weak self] item in
            self?.islandController.triggerAlert(tone: .success, autoExpand: true)
            self?.postNotification(
                title: "ForgeFlow · 交付完成",
                body: "\(item.project.name) 已全绿通过验收（运行时 \(item.verification?.overallScore ?? 100)/100）"
            )
        }
        store.onRunFailed = { [weak self] item in
            self?.islandController.triggerAlert(tone: .error, autoExpand: true)
            self?.postNotification(
                title: "ForgeFlow · 运行异常",
                body: "\(item.project.name)：\(item.run.errorMessage ?? "请打开主窗口排查")"
            )
        }

        menuBar = MenuBarController(
            store: store,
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
                mainWindow.loadEngine(baseURL: url, token: sidecar.desktopToken)
                store.connect(baseURL: url, token: sidecar.desktopToken)
            } catch {
                let alert = NSAlert()
                alert.alertStyle = .critical
                alert.messageText = "ForgeFlow 本地引擎启动失败"
                alert.informativeText = error.localizedDescription
                alert.addButton(withTitle: "退出")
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
        store.shutdown()
        sidecar.shutdown()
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
        appMenu.addItem(withTitle: "打开主工作台", action: #selector(openMainAction), keyEquivalent: "0")
        appMenu.addItem(withTitle: "展开灵动岛", action: #selector(openIslandAction), keyEquivalent: "i")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "关闭窗口（保持后台）", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        appMenu.addItem(withTitle: "退出 ForgeFlow", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: Selector(("undo:")), keyEquivalent: "z")
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        NSApp.mainMenu = mainMenu
    }

    @objc private func openMainAction() { mainWindow.showAndFocus() }
    @objc private func openIslandAction() { islandController.expand() }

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
