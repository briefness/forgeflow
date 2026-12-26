import AppKit
import Foundation
import WebKit

@MainActor
final class MainWindowController: NSObject, NSWindowDelegate, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    private let dataDir: URL
    private let window: NSWindow
    private let webView: WKWebView
    private var hasLoadedAuth = false
    private var trustedOrigin: (host: String, port: Int)?
    private var pendingNavigate: (projectId: String?, runId: String?, tab: String?, action: String?)?
    var onShowIsland: (() -> Void)?
    var onSelectContext: ((String?, String?) -> Void)?
    var onWindowHidden: (() -> Void)?

    init(dataDir: URL) {
        self.dataDir = dataDir
        let config = WKWebViewConfiguration()
        let contentController = WKUserContentController()
        let initialLocale = DesktopL10n.shared.locale.rawValue
        let desktopMarkerScript = WKUserScript(
            source: "try { document.documentElement.dataset.ffDesktop = 'macos'; document.documentElement.dataset.ffLocale = '\(initialLocale)'; } catch {}",
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        contentController.addUserScript(desktopMarkerScript)
        config.userContentController = contentController
        #if DEBUG
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        #else
        if ProcessInfo.processInfo.environment["FORGEFLOW_DEBUG_WEBVIEW"] == "1" {
            config.preferences.setValue(true, forKey: "developerExtrasEnabled")
        }
        #endif

        self.webView = WKWebView(frame: .zero, configuration: config)
        self.window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1320, height: 840),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )

        super.init()

        contentController.add(self, name: "forgeflow")
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.setValue(false, forKey: "drawsBackground")

        window.title = "ForgeFlow"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.isMovableByWindowBackground = false
        window.minSize = NSSize(width: 1024, height: 680)
        window.backgroundColor = NSColor(red: 0.05, green: 0.05, blue: 0.06, alpha: 1.0)
        window.contentView = webView
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("ForgeFlowMainWindow")
    }

    func loadEngine(baseURL: URL, token: String) {
        guard !hasLoadedAuth else { return }
        hasLoadedAuth = true
        trustedOrigin = (host: (baseURL.host ?? "127.0.0.1").lowercased(), port: baseURL.port ?? 80)
        var comps = URLComponents(url: baseURL.appendingPathComponent("desktop-auth"), resolvingAgainstBaseURL: false)!
        comps.queryItems = [URLQueryItem(name: "token", value: token), URLQueryItem(name: "next", value: "/")]
        if let authURL = comps.url {
            webView.load(URLRequest(url: authURL))
        }
    }

    func reloadEngine(baseURL: URL, token: String) {
        hasLoadedAuth = false
        loadEngine(baseURL: baseURL, token: token)
    }

    func showAndFocus(projectId: String? = nil, runId: String? = nil, tab: String? = nil, action: String? = nil) {
        if window.isMiniaturized { window.deminiaturize(nil) }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        if projectId != nil || runId != nil || tab != nil || action != nil {
            pendingNavigate = (projectId, runId, tab, action)
            flushPendingNavigation()
        }
    }

    func toggleVisibility() {
        if window.isVisible && window.isKeyWindow {
            window.orderOut(nil)
            onWindowHidden?()
        } else {
            showAndFocus()
        }
    }

    private func flushPendingNavigation() {
        guard let nav = pendingNavigate else { return }
        var dict: [String: String] = [:]
        if let pid = nav.projectId { dict["projectId"] = pid }
        if let rid = nav.runId { dict["runId"] = rid }
        if let t = nav.tab { dict["tab"] = t }
        if let a = nav.action { dict["action"] = a }
        guard let data = try? JSONSerialization.data(withJSONObject: dict),
              let json = String(data: data, encoding: .utf8) else { return }
        let js = "if (typeof window.__ffDesktopNavigate === 'function') { window.__ffDesktopNavigate(\(json)); }"
        webView.evaluateJavaScript(js) { [weak self] _, _ in
            self?.pendingNavigate = nil
        }
    }

    // Hide to Menu Bar instead of quitting so Dynamic Island & background runs stay alive
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        sender.orderOut(nil)
        onWindowHidden?()
        return false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        flushPendingNavigation()
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard navigationAction.targetFrame?.isMainFrame == true,
              let url = navigationAction.request.url,
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            decisionHandler(.allow)
            return
        }
        if let origin = trustedOrigin {
            let host = (url.host ?? "").lowercased()
            let port = url.port ?? (scheme == "https" ? 443 : 80)
            if scheme == "http" && host == origin.host && port == origin.port {
                decisionHandler(.allow)
                return
            }
        }
        NSWorkspace.shared.open(url)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url,
           let scheme = url.scheme?.lowercased(),
           scheme == "http" || scheme == "https" {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "forgeflow",
              message.frameInfo.isMainFrame,
              let origin = trustedOrigin,
              message.frameInfo.securityOrigin.protocol.lowercased() == "http",
              message.frameInfo.securityOrigin.host.lowercased() == origin.host,
              message.frameInfo.securityOrigin.port == origin.port,
              message.frameInfo.request.url?.path.hasPrefix("/preview/") != true,
              let body = message.body as? [String: Any],
              let type = body["type"] as? String else { return }
        switch type {
        case "window_drag":
            if let event = NSApp.currentEvent {
                window.performDrag(with: event)
            }
        case "open_external":
            if let raw = body["url"] as? String,
               let url = URL(string: raw),
               let scheme = url.scheme?.lowercased(),
               scheme == "http" || scheme == "https" {
                NSWorkspace.shared.open(url)
            }
        case "reveal_finder":
            if let rawPath = body["path"] as? String, !rawPath.isEmpty {
                let targetURL = URL(fileURLWithPath: rawPath).resolvingSymlinksInPath().standardizedFileURL
                let baseURL = dataDir.resolvingSymlinksInPath().standardizedFileURL
                let targetPath = targetURL.path
                let basePath = baseURL.path
                guard (targetPath == basePath || targetPath.hasPrefix(basePath + "/")),
                      FileManager.default.fileExists(atPath: targetPath) else { return }
                NSWorkspace.shared.activateFileViewerSelecting([targetURL])
            }
        case "show_island":
            onShowIsland?()
        case "select_context":
            let pid = body["projectId"] as? String
            let rid = body["runId"] as? String
            onSelectContext?(pid, rid)
        case "set_locale":
            if let raw = body["locale"] as? String,
               let next = AppLocale(rawValue: raw) {
                DesktopL10n.shared.setLocale(next)
            }
        default:
            break
        }
    }
}
