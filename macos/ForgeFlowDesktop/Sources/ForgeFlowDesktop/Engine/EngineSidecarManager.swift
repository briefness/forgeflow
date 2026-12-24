import Foundation
import Security

@MainActor
final class EngineSidecarManager: ObservableObject {
    @Published private(set) var baseURL: URL?
    @Published private(set) var isReady = false
    @Published private(set) var lastError: String?

    let desktopToken: String
    let dataDir: URL

    private var process: Process?
    private var stdoutBuffer = ""
    private var stderrTail = ""
    private var readyContinuation: CheckedContinuation<URL, Error>?
    private var isShuttingDown = false

    init() {
        self.desktopToken = Self.generateHexToken(bytes: 32)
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

        try FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)

        guard let nodeURL = Self.resolveNodeBinary() else {
            let msg = "未找到 Node.js 22 运行时，请先安装 Node 22 或使用 scripts/build-macos-app.sh --bundle-node 打包。"
            lastError = msg
            throw NSError(domain: "ForgeFlowDesktop", code: 1, userInfo: [NSLocalizedDescriptionKey: msg])
        }

        guard let (engineRoot, serverEntry) = Self.resolveEngineEntry() else {
            let msg = "未找到 ForgeFlow 引擎入口 (dist/server/server/index.js)，请先执行 pnpm build:web && pnpm build:server。"
            lastError = msg
            throw NSError(domain: "ForgeFlowDesktop", code: 2, userInfo: [NSLocalizedDescriptionKey: msg])
        }

        let proc = Process()
        proc.executableURL = nodeURL
        proc.arguments = [serverEntry.path]
        proc.currentDirectoryURL = engineRoot

        var env = ProcessInfo.processInfo.environment
        env["FORGEFLOW_HOST"] = "127.0.0.1"
        env["PORT"] = "0"
        env["FORGEFLOW_DESKTOP_TOKEN"] = desktopToken
        env["FORGEFLOW_DATA_DIR"] = dataDir.path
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
            guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
            Task { @MainActor [weak self] in
                self?.consumeStdout(text)
            }
        }

        stderrPipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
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
                    let msg = detail.isEmpty ? "本地引擎意外退出 (code \(p.terminationStatus))" : "本地引擎异常退出：\(detail.prefix(240))"
                    self.lastError = msg
                    self.readyContinuation?.resume(throwing: NSError(domain: "ForgeFlowDesktop", code: Int(p.terminationStatus), userInfo: [NSLocalizedDescriptionKey: msg]))
                    self.readyContinuation = nil
                }
            }
        }

        self.process = proc
        try proc.run()

        // Isolate child into its own process group so shutdown cleans up spawned sandboxes cleanly
        _ = setpgid(proc.processIdentifier, proc.processIdentifier)

        let readyURL: URL = try await withCheckedThrowingContinuation { cont in
            self.readyContinuation = cont
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 18_000_000_000)
                guard let self, let pending = self.readyContinuation else { return }
                self.readyContinuation = nil
                let msg = self.stderrTail.isEmpty ? "等待本地引擎启动超时 (18s)" : "启动超时：\(self.stderrTail.prefix(200))"
                self.lastError = msg
                pending.resume(throwing: NSError(domain: "ForgeFlowDesktop", code: 3, userInfo: [NSLocalizedDescriptionKey: msg]))
            }
        }

        self.baseURL = readyURL
        self.isReady = true
        return readyURL
    }

    func shutdown() {
        isShuttingDown = true
        guard let proc = process, proc.isRunning else { return }
        let pid = proc.processIdentifier
        // Send SIGTERM to the entire process group first
        kill(-pid, SIGTERM)
        let deadline = Date().addingTimeInterval(2.5)
        while proc.isRunning && Date() < deadline {
            usleep(40_000)
        }
        if proc.isRunning {
            kill(-pid, SIGKILL)
        }
        process = nil
        isReady = false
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
        var parts = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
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
        var candidates: [String] = []
        if let envBin = ProcessInfo.processInfo.environment["FORGEFLOW_NODE_BIN"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !envBin.isEmpty {
            candidates.append(envBin)
        }
        candidates.append(contentsOf: [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/opt/homebrew/opt/node@22/bin/node",
        ])
        let nvmDir = URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent(".nvm/versions/node")
        if let versions = try? fm.contentsOfDirectory(atPath: nvmDir.path).sorted(by: >) {
            for v in versions {
                candidates.append(nvmDir.appendingPathComponent("\(v)/bin/node").path)
            }
        }
        for path in candidates where fm.isExecutableFile(atPath: path) {
            return URL(fileURLWithPath: path)
        }
        return nil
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
