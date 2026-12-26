import Foundation
import Security

@MainActor
final class EngineSidecarManager: ObservableObject {
    @Published private(set) var baseURL: URL?
    @Published private(set) var isReady = false
    @Published private(set) var lastError: String?
    @Published private(set) var activeEngineVersion: String
    @Published private(set) var isUsingHotUpdate = false
    @Published private(set) var lastRollbackMessage: String?

    let desktopToken: String
    let dataDir: URL

    private var process: Process?
    private var stdoutBuffer = ""
    private var stderrTail = ""
    private var readyContinuation: CheckedContinuation<URL, Error>?
    private var isShuttingDown = false
    private let bundledVersion: String

    init() {
        self.desktopToken = Self.generateHexToken(bytes: 32)
        let info = Bundle.main.infoDictionary ?? [:]
        let fallback = (info["CFBundleShortVersionString"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "1.0.0"
        self.bundledVersion = ((info["ForgeFlowEngineVersion"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 } ?? fallback
        self.activeEngineVersion = self.bundledVersion

        if let envData = ProcessInfo.processInfo.environment["FORGEFLOW_DATA_DIR"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !envData.isEmpty {
            self.dataDir = URL(fileURLWithPath: envData, isDirectory: true)
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support", isDirectory: true)
            self.dataDir = appSupport.appendingPathComponent("ForgeFlow", isDirectory: true)
        }
    }

    func start() async throws -> URL {
        if let existing = baseURL, isReady { return existing }
        isShuttingDown = false
        lastError = nil
        lastRollbackMessage = nil

        try FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
        reapOrphanSidecarIfPresent()

        guard let nodeURL = Self.resolveNodeBinary() else {
            let msg = DesktopL10n.t(
                "未找到 Node.js 22 运行时，请先安装 Node 22 或使用 scripts/build-macos-app.sh --bundle-node 打包。",
                "Node.js 22 runtime not found. Install Node 22 or rebuild with scripts/build-macos-app.sh --bundle-node."
            )
            lastError = msg
            throw NSError(domain: "ForgeFlowDesktop", code: 1, userInfo: [NSLocalizedDescriptionKey: msg])
        }

        // Try Ed25519-verified hot-update overlay first when bundled node_modules exist
        if let overlay = EngineUpdateManager.resolveActiveOverlay(in: dataDir),
           let bundledRoot = Self.resolveBundledEngineRoot() {
            let overlayEntry = overlay.dir.appendingPathComponent("dist/server/server/index.js")
            let bundledModules = bundledRoot.appendingPathComponent("node_modules", isDirectory: true)
            if FileManager.default.fileExists(atPath: overlayEntry.path)
                && FileManager.default.fileExists(atPath: bundledModules.path) {
                do {
                    Self.ensureNodeModulesSymlink(at: overlay.dir, target: bundledModules)
                    let url = try await bootEngine(
                        nodeURL: nodeURL,
                        engineRoot: overlay.dir,
                        serverEntry: overlayEntry,
                        isOverlay: true,
                        timeoutSeconds: 15
                    )
                    self.activeEngineVersion = overlay.version
                    self.isUsingHotUpdate = true
                    self.baseURL = url
                    self.isReady = true
                    return url
                } catch {
                    // Automatic fail-safe rollback to built-in healthy engine
                    shutdown()
                    isShuttingDown = false
                    EngineUpdateManager.markVersionBad(overlay.version, in: dataDir)
                    EngineUpdateManager.clearActiveOverlay(in: dataDir)
                    lastRollbackMessage = DesktopL10n.t(
                        "热更版本 v\(overlay.version) 启动异常，已自动回滚至内置 v\(bundledVersion)",
                        "Update v\(overlay.version) failed to start; rolled back to built-in v\(bundledVersion)"
                    )
                    fputs("[EngineSidecarManager] \(lastRollbackMessage!): \(error.localizedDescription)\n", stderr)
                }
            }
        }

        guard let (engineRoot, serverEntry) = Self.resolveEngineEntry() else {
            let msg = DesktopL10n.t(
                "未找到 ForgeFlow 引擎入口 (dist/server/server/index.js)，请先执行 pnpm build:web && pnpm build:server。",
                "ForgeFlow engine entry missing (dist/server/server/index.js). Run pnpm build:web && pnpm build:server first."
            )
            lastError = msg
            throw NSError(domain: "ForgeFlowDesktop", code: 2, userInfo: [NSLocalizedDescriptionKey: msg])
        }

        let url = try await bootEngine(
            nodeURL: nodeURL,
            engineRoot: engineRoot,
            serverEntry: serverEntry,
            isOverlay: false,
            timeoutSeconds: 18
        )
        self.activeEngineVersion = bundledVersion
        self.isUsingHotUpdate = false
        self.baseURL = url
        self.isReady = true
        return url
    }

    func restartForUpdate(targetVersion: String) async throws -> URL {
        EngineUpdateManager.activateVersion(targetVersion, in: dataDir)
        shutdown()
        baseURL = nil
        let url = try await start()
        if let rollback = lastRollbackMessage {
            throw NSError(domain: "ForgeFlowUpdate", code: 20, userInfo: [NSLocalizedDescriptionKey: rollback])
        }
        return url
    }

    private func bootEngine(
        nodeURL: URL,
        engineRoot: URL,
        serverEntry: URL,
        isOverlay: Bool,
        timeoutSeconds: UInt64
    ) async throws -> URL {
        let proc = Process()
        proc.executableURL = nodeURL
        proc.arguments = [serverEntry.path]
        proc.currentDirectoryURL = engineRoot

        var env = ProcessInfo.processInfo.environment
        env["FORGEFLOW_HOST"] = "127.0.0.1"
        env["PORT"] = "0"
        env["FORGEFLOW_DESKTOP_TOKEN"] = desktopToken
        env["FORGEFLOW_DATA_DIR"] = dataDir.path
        env["FORGEFLOW_PARENT_PID"] = String(getpid())
        if isOverlay {
            env["FORGEFLOW_ROOT_DIR"] = engineRoot.path
        } else {
            env.removeValue(forKey: "FORGEFLOW_ROOT_DIR")
        }
        env["PATH"] = Self.augmentedPATH(existing: env["PATH"])
        proc.environment = env

        let stdoutPipe = Pipe()
        let stderrPipe = Pipe()
        proc.standardOutput = stdoutPipe
        proc.standardError = stderrPipe
        proc.standardInput = FileHandle.nullDevice

        stdoutBuffer = ""
        stderrTail = ""

        stdoutPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            guard let text = String(data: data, encoding: .utf8) else { return }
            Task { @MainActor [weak self] in
                self?.consumeStdout(text)
            }
        }

        stderrPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            guard let text = String(data: data, encoding: .utf8) else { return }
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.stderrTail = String((self.stderrTail + text).suffix(1200))
            }
        }

        proc.terminationHandler = { [weak self] p in
            stdoutPipe.fileHandleForReading.readabilityHandler = nil
            stderrPipe.fileHandleForReading.readabilityHandler = nil
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.isReady = false
                if !self.isShuttingDown {
                    let detail = self.stderrTail.trimmingCharacters(in: .whitespacesAndNewlines)
                    let msg = detail.isEmpty
                        ? DesktopL10n.t("本地引擎意外退出 (code \(p.terminationStatus))", "Local engine exited unexpectedly (code \(p.terminationStatus))")
                        : DesktopL10n.t("本地引擎异常退出：\(detail.prefix(240))", "Local engine exited: \(detail.prefix(240))")
                    self.lastError = msg
                    self.readyContinuation?.resume(throwing: NSError(domain: "ForgeFlowDesktop", code: Int(p.terminationStatus), userInfo: [NSLocalizedDescriptionKey: msg]))
                    self.readyContinuation = nil
                }
            }
        }

        self.process = proc
        try proc.run()
        writeSidecarPidFile(childPid: proc.processIdentifier)

        // Isolate child into its own process group so shutdown cleans up spawned sandboxes cleanly
        _ = setpgid(proc.processIdentifier, proc.processIdentifier)

        let readyURL: URL = try await withCheckedThrowingContinuation { cont in
            self.readyContinuation = cont
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: timeoutSeconds * 1_000_000_000)
                guard let self, let pending = self.readyContinuation else { return }
                self.readyContinuation = nil
                let msg = self.stderrTail.isEmpty
                    ? DesktopL10n.t("等待本地引擎启动超时 (\(timeoutSeconds)s)", "Timed out waiting for local engine (\(timeoutSeconds)s)")
                    : DesktopL10n.t("启动超时：\(self.stderrTail.prefix(200))", "Startup timeout: \(self.stderrTail.prefix(200))")
                self.lastError = msg
                pending.resume(throwing: NSError(domain: "ForgeFlowDesktop", code: 3, userInfo: [NSLocalizedDescriptionKey: msg]))
            }
        }
        return readyURL
    }

    func shutdown() {
        isShuttingDown = true
        defer { removeSidecarPidFile() }
        guard let proc = process, proc.isRunning else { return }
        let pid = proc.processIdentifier
        // Send SIGTERM to the entire process group first
        kill(-pid, SIGTERM)
        kill(pid, SIGTERM)
        let deadline = Date().addingTimeInterval(2.5)
        while proc.isRunning && Date() < deadline {
            usleep(40_000)
        }
        if proc.isRunning {
            kill(-pid, SIGKILL)
            kill(pid, SIGKILL)
        }
        process = nil
        isReady = false
    }

    private var sidecarPidFileURL: URL {
        dataDir.appendingPathComponent("engine-sidecar.pid")
    }

    private func writeSidecarPidFile(childPid: Int32) {
        let content = "\(childPid):\(getpid())\n"
        try? content.write(to: sidecarPidFileURL, atomically: true, encoding: .utf8)
    }

    private func removeSidecarPidFile() {
        try? FileManager.default.removeItem(at: sidecarPidFileURL)
    }

    private func reapOrphanSidecarIfPresent() {
        guard let raw = try? String(contentsOf: sidecarPidFileURL, encoding: .utf8) else { return }
        let parts = raw.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ":")
        guard let childPid = parts.first.flatMap({ Int32($0) }), childPid > 1 else {
            removeSidecarPidFile()
            return
        }
        let oldParentPid = parts.count > 1 ? Int32(parts[1]) : nil
        let parentAlive: Bool = {
            guard let ppid = oldParentPid, ppid > 1, ppid != getpid() else { return false }
            return kill(ppid, 0) == 0
        }()
        guard !parentAlive else { return }
        if kill(childPid, 0) == 0 {
            _ = kill(-childPid, SIGTERM)
            _ = kill(childPid, SIGTERM)
            let deadline = Date().addingTimeInterval(2.0)
            while kill(childPid, 0) == 0 && Date() < deadline {
                usleep(40_000)
            }
            if kill(childPid, 0) == 0 {
                _ = kill(-childPid, SIGKILL)
                _ = kill(childPid, SIGKILL)
            }
        }
        removeSidecarPidFile()
    }

    private func consumeStdout(_ chunk: String) {
        stdoutBuffer += chunk
        let lines = stdoutBuffer.components(separatedBy: .newlines)
        stdoutBuffer = lines.last ?? ""
        for line in lines.dropLast() {
            if let range = line.range(of: "[forgeflow] READY ") {
                let jsonStr = String(line[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
                if let data = jsonStr.data(using: .utf8),
                   let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let port = obj["port"] as? Int,
                   let url = URL(string: "http://127.0.0.1:\(port)") {
                    readyContinuation?.resume(returning: url)
                    readyContinuation = nil
                }
            }
        }
    }

    private static func generateHexToken(bytes: Int) -> String {
        var buf = [UInt8](repeating: 0, count: bytes)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes, &buf)
        return buf.map { String(format: "%02x", $0) }.joined()
    }

    private static func augmentedPATH(existing: String?) -> String {
        let home = NSHomeDirectory()
        var parts = [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "\(home)/n/bin",
            "\(home)/.volta/bin",
            "\(home)/.local/share/fnm/aliases/default/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ]
        if let existing, !existing.isEmpty {
            parts.append(contentsOf: existing.split(separator: ":").map(String.init))
        }
        var seen = Set<String>()
        return parts.filter { seen.insert($0).inserted }.joined(separator: ":")
    }

    private static func resolveNodeBinary() -> URL? {
        let fm = FileManager.default
        if let resURL = Bundle.main.resourceURL {
            let bundled = resURL.appendingPathComponent("node/bin/node")
            if fm.isExecutableFile(atPath: bundled.path) { return bundled }
        }
        let home = NSHomeDirectory()
        var candidates: [String] = []
        if let envBin = ProcessInfo.processInfo.environment["FORGEFLOW_NODE_BIN"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !envBin.isEmpty {
            candidates.append(envBin)
        }
        if let nPrefix = ProcessInfo.processInfo.environment["N_PREFIX"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !nPrefix.isEmpty {
            candidates.append("\(nPrefix)/bin/node")
        }
        candidates.append(contentsOf: [
            "\(home)/n/bin/node",
            "\(home)/.volta/bin/node",
            "\(home)/.local/share/fnm/aliases/default/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/opt/homebrew/opt/node@22/bin/node",
        ])
        let nvmDir = URL(fileURLWithPath: home).appendingPathComponent(".nvm/versions/node")
        if let versions = try? fm.contentsOfDirectory(atPath: nvmDir.path).sorted(by: >) {
            for v in versions {
                candidates.append(nvmDir.appendingPathComponent("\(v)/bin/node").path)
            }
        }
        if let pathEnv = ProcessInfo.processInfo.environment["PATH"], !pathEnv.isEmpty {
            for dir in pathEnv.split(separator: ":") {
                candidates.append("\(dir)/node")
            }
        }
        for path in candidates where fm.isExecutableFile(atPath: path) {
            return URL(fileURLWithPath: path)
        }
        return nil
    }

    private static func resolveBundledEngineRoot() -> URL? {
        guard let resURL = Bundle.main.resourceURL else { return nil }
        let bundledRoot = resURL.appendingPathComponent("engine", isDirectory: true)
        let bundledEntry = bundledRoot.appendingPathComponent("dist/server/server/index.js")
        return FileManager.default.fileExists(atPath: bundledEntry.path) ? bundledRoot : nil
    }

    private static func ensureNodeModulesSymlink(at overlayDir: URL, target bundledModules: URL) {
        let fm = FileManager.default
        let linkURL = overlayDir.appendingPathComponent("node_modules")
        if let existingDest = try? fm.destinationOfSymbolicLink(atPath: linkURL.path),
           existingDest == bundledModules.path {
            return
        }
        try? fm.removeItem(at: linkURL)
        try? fm.createSymbolicLink(at: linkURL, withDestinationURL: bundledModules)
    }

    private static func resolveEngineEntry() -> (URL, URL)? {
        let fm = FileManager.default
        if let resURL = Bundle.main.resourceURL {
            let bundledRoot = resURL.appendingPathComponent("engine", isDirectory: true)
            let bundledEntry = bundledRoot.appendingPathComponent("dist/server/server/index.js")
            if fm.fileExists(atPath: bundledEntry.path) { return (bundledRoot, bundledEntry) }
        }
        if let envRoot = ProcessInfo.processInfo.environment["FORGEFLOW_REPO_ROOT"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !envRoot.isEmpty {
            let r = URL(fileURLWithPath: envRoot, isDirectory: true)
            let e = r.appendingPathComponent("dist/server/server/index.js")
            if fm.fileExists(atPath: e.path) { return (r, e) }
        }
        // Walk up from current working directory and executable path for `swift run` dev workflow
        var starts: [URL] = [URL(fileURLWithPath: fm.currentDirectoryPath, isDirectory: true)]
        if let execURL = Bundle.main.executableURL {
            starts.append(execURL.deletingLastPathComponent())
        }
        for start in starts {
            var cur = start.standardizedFileURL
            for _ in 0..<8 {
                let candidate = cur.appendingPathComponent("dist/server/server/index.js")
                if fm.fileExists(atPath: candidate.path) { return (cur, candidate) }
                let parent = cur.deletingLastPathComponent()
                if parent.path == cur.path { break }
                cur = parent
            }
        }
        return nil
    }
}
