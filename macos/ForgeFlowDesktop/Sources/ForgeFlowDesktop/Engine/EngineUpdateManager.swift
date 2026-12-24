import AppKit
import CryptoKit
import Foundation

// MARK: - Update Manifest & State Models

struct UpdateManifestDTO: Decodable, Equatable {
    let schemaVersion: Int
    let version: String
    let minShellVersion: String
    let prodDepsSha256: String
    let publishedAt: String?
    let releaseNotes: String?
    let downloadUrl: String
    let shellDownloadUrl: String?
    let sha256: String
    let sizeBytes: Int64
    let signature: String

    var canonicalPayload: String {
        [
            "forgeflow-update-v1",
            version,
            minShellVersion,
            prodDepsSha256,
            sha256,
            String(sizeBytes),
            downloadUrl,
        ].joined(separator: "\n")
    }
}

struct ActiveEngineOverlay: Codable, Equatable {
    let version: String
    let installedAt: String
}

enum EngineUpdateState: Equatable {
    case idle
    case checking
    case upToDate(checkedAt: Date)
    case downloading(version: String)
    case readyToApply(version: String, notes: String)
    case engineUpdateAvailableNoKey(version: String, releaseURL: URL, notes: String)
    case shellUpdateRequired(version: String, downloadURL: URL, notes: String)
    case applying(version: String)
    case failed(message: String)
}

// MARK: - Ed25519-Verified Remote Update Manager (Route B, $0 GitHub Releases)

@MainActor
final class EngineUpdateManager: ObservableObject {
    @Published private(set) var state: EngineUpdateState = .idle
    @Published private(set) var activeEngineVersion: String

    let shellVersion: String
    let bundledEngineVersion: String
    let bundledProdDepsSha256: String
    let feedURL: URL?
    let publicKeyBase64: String
    let dataDir: URL

    var onUpdateReady: ((String) -> Void)?
    var onApplyRequested: ((String) async -> Void)?

    private var periodicTimer: Timer?
    private var initialCheckTask: Task<Void, Never>?
    private var isChecking = false
    private let maxTarballBytes = 50 * 1024 * 1024 // 50 MB hard cap

    init(dataDir: URL) {
        self.dataDir = dataDir
        let info = Bundle.main.infoDictionary ?? [:]
        let fallbackVer = (info["CFBundleShortVersionString"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "1.0.0"
        self.shellVersion = ((info["ForgeFlowShellVersion"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 } ?? fallbackVer
        self.bundledEngineVersion = ((info["ForgeFlowEngineVersion"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 } ?? fallbackVer
        self.bundledProdDepsSha256 = (info["ForgeFlowProdDepsSha256"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

        let envFeed = ProcessInfo.processInfo.environment["FORGEFLOW_UPDATE_FEED_URL"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let infoFeed = (info["ForgeFlowUpdateFeedURL"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawFeed = (envFeed?.isEmpty == false ? envFeed : nil) ?? infoFeed ?? ""
        self.feedURL = URL(string: rawFeed).flatMap { Self.isAllowedUpdateURL($0) ? $0 : nil }

        let envPub = ProcessInfo.processInfo.environment["FORGEFLOW_UPDATE_PUBKEY"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let infoPub = (info["ForgeFlowUpdatePublicKey"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.publicKeyBase64 = (envPub?.isEmpty == false ? envPub : nil) ?? infoPub ?? ""

        if let active = Self.resolveActiveOverlay(in: dataDir) {
            self.activeEngineVersion = active.version
        } else {
            self.activeEngineVersion = self.bundledEngineVersion
        }
    }

    func syncActiveEngineVersion(_ version: String) {
        activeEngineVersion = version
    }

    func reportApplyFailure(_ message: String) {
        state = .failed(message: message)
    }

    func reportApplied(version: String) {
        activeEngineVersion = version
        state = .upToDate(checkedAt: Date())
    }

    func setApplying(version: String) {
        state = .applying(version: version)
    }

    func startPeriodicChecks() {
        stopPeriodicChecks()
        initialCheckTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 8_000_000_000)
            guard let self, !Task.isCancelled else { return }
            await self.checkForUpdates(manual: false)
        }
        periodicTimer = Timer.scheduledTimer(withTimeInterval: 6 * 3600, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.checkForUpdates(manual: false)
            }
        }
        periodicTimer?.tolerance = 60
    }

    func stopPeriodicChecks() {
        initialCheckTask?.cancel()
        initialCheckTask = nil
        periodicTimer?.invalidate()
        periodicTimer = nil
    }

    func checkForUpdates(manual: Bool = false) async {
        guard !isChecking else { return }
        guard let feedURL else {
            if manual { state = .failed(message: DesktopL10n.t("未配置有效的更新源地址", "No valid update feed URL configured")) }
            return
        }
        isChecking = true
        defer { isChecking = false }

        if manual || state == .idle {
            state = .checking
        }

        do {
            var req = URLRequest(url: feedURL)
            req.timeoutInterval = 15
            req.cachePolicy = .reloadIgnoringLocalCacheData
            req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
                let code = (resp as? HTTPURLResponse)?.statusCode ?? -1
                if code == 404 && !manual {
                    // No release published yet — stay quietly up to date
                    state = .upToDate(checkedAt: Date())
                    return
                }
                throw NSError(domain: "ForgeFlowUpdate", code: code, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("更新源请求失败 (HTTP \(code))", "Update feed request failed (HTTP \(code))")])
            }
            let manifest = try JSONDecoder().decode(UpdateManifestDTO.self, from: data)
            guard manifest.schemaVersion == 1 else {
                throw NSError(domain: "ForgeFlowUpdate", code: 2, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("不支持的更新清单版本", "Unsupported update manifest schema")])
            }
            guard Self.compareSemVer(manifest.version, activeEngineVersion) == .orderedDescending else {
                state = .upToDate(checkedAt: Date())
                return
            }

            let badVersions = Self.loadBadVersions(in: dataDir)
            if badVersions.contains(manifest.version) {
                state = manual
                    ? .failed(message: DesktopL10n.t("v\(manifest.version) 曾启动失败并被隔离回滚，请等待新版本", "v\(manifest.version) previously failed and was rolled back"))
                    : .upToDate(checkedAt: Date())
                return
            }

            let notes = (manifest.releaseNotes ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let fallbackReleaseURL = URL(string: manifest.shellDownloadUrl ?? "") ?? URL(string: manifest.downloadUrl) ?? feedURL

            // Compatibility check: newer Swift shell or changed production dependencies require full app download
            let needsNewShell = Self.compareSemVer(manifest.minShellVersion, shellVersion) == .orderedDescending
                || (!bundledProdDepsSha256.isEmpty && manifest.prodDepsSha256 != bundledProdDepsSha256)
            if needsNewShell {
                guard Self.isAllowedUpdateURL(fallbackReleaseURL) else {
                    throw NSError(domain: "ForgeFlowUpdate", code: 3, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("更新下载链接协议不安全", "Insecure update download URL")])
                }
                state = .shellUpdateRequired(version: manifest.version, downloadURL: fallbackReleaseURL, notes: notes)
                return
            }

            // Fail-closed: never download/install unsigned engine hot-updates without a pinned Ed25519 public key
            guard !publicKeyBase64.isEmpty else {
                if Self.isAllowedUpdateURL(fallbackReleaseURL) {
                    state = .engineUpdateAvailableNoKey(version: manifest.version, releaseURL: fallbackReleaseURL, notes: notes)
                } else {
                    state = .failed(message: DesktopL10n.t("发现新版 v\(manifest.version)，但当前构建未内置验签公钥", "Update v\(manifest.version) found, but no signing key is embedded"))
                }
                return
            }

            // Reuse already-staged verified version if present
            if Self.hasValidExtractedRelease(version: manifest.version, in: dataDir) {
                state = .readyToApply(version: manifest.version, notes: notes)
                return
            }

            guard let dlURL = URL(string: manifest.downloadUrl), Self.isAllowedUpdateURL(dlURL) else {
                throw NSError(domain: "ForgeFlowUpdate", code: 4, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("引擎包下载地址无效或不安全", "Invalid or insecure engine download URL")])
            }

            state = .downloading(version: manifest.version)
            try await downloadVerifyAndStage(manifest: manifest, downloadURL: dlURL)
            state = .readyToApply(version: manifest.version, notes: notes)
            onUpdateReady?(manifest.version)
        } catch {
            if manual {
                state = .failed(message: error.localizedDescription)
            } else {
                fputs("[EngineUpdateManager] background check error: \(error.localizedDescription)\n", stderr)
                if case .checking = state { state = .idle }
            }
        }
    }

    private func downloadVerifyAndStage(manifest: UpdateManifestDTO, downloadURL: URL) async throws {
        // Prepare staging paths up front so the download streams directly to disk (<=64KB RAM)
        let fm = FileManager.default
        let safeVer = Self.sanitizeVersion(manifest.version)
        guard !safeVer.isEmpty else {
            throw NSError(domain: "ForgeFlowUpdate", code: 11, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("版本号格式非法", "Invalid version format")])
        }
        let releasesDir = Self.updatesDir(in: dataDir).appendingPathComponent("releases", isDirectory: true)
        try fm.createDirectory(at: releasesDir, withIntermediateDirectories: true)

        let tmpTar = releasesDir.appendingPathComponent(".\(safeVer)-\(UUID().uuidString).tar.gz")
        let stagingDir = releasesDir.appendingPathComponent(".\(safeVer).staging", isDirectory: true)
        let finalDir = releasesDir.appendingPathComponent(safeVer, isDirectory: true)
        defer {
            try? fm.removeItem(at: tmpTar)
            if fm.fileExists(atPath: stagingDir.path) { try? fm.removeItem(at: stagingDir) }
        }

        var req = URLRequest(url: downloadURL)
        req.timeoutInterval = 60
        req.cachePolicy = .reloadIgnoringLocalCacheData
        let (actualSize, digest) = try await Self.streamDownloadAndHash(
            request: req,
            destination: tmpTar,
            maxBytes: Int64(maxTarballBytes)
        )
        guard actualSize == manifest.sizeBytes else {
            throw NSError(domain: "ForgeFlowUpdate", code: 6, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("更新包大小与签名清单不匹配", "Update package size mismatch")])
        }

        // 1. Verify SHA-256 digest
        guard digest == manifest.sha256.lowercased() else {
            throw NSError(domain: "ForgeFlowUpdate", code: 7, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("更新包 SHA-256 校验失败，已拒绝安装", "SHA-256 checksum mismatch — rejected")])
        }

        // 2. Verify Ed25519 signature over canonical manifest payload using CryptoKit
        guard let rawPub = Data(base64Encoded: publicKeyBase64), rawPub.count == 32 else {
            throw NSError(domain: "ForgeFlowUpdate", code: 8, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("内置 Ed25519 公钥格式无效", "Invalid embedded Ed25519 public key")])
        }
        guard let sigData = Data(base64Encoded: manifest.signature), sigData.count == 64 else {
            throw NSError(domain: "ForgeFlowUpdate", code: 9, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("更新清单签名格式无效", "Invalid update signature format")])
        }
        let pubKey = try Curve25519.Signing.PublicKey(rawRepresentation: rawPub)
        let payload = Data(manifest.canonicalPayload.utf8)
        guard pubKey.isValidSignature(sigData, for: payload) else {
            throw NSError(domain: "ForgeFlowUpdate", code: 10, userInfo: [NSLocalizedDescriptionKey: DesktopL10n.t("Ed25519 签名校验失败，已拦截可疑更新包", "Invalid Ed25519 signature — blocked")])
        }

        // 3. Audit every tar entry against path traversal before extracting
        try Self.auditTarEntries(tarballURL: tmpTar)

        if fm.fileExists(atPath: stagingDir.path) { try fm.removeItem(at: stagingDir) }
        try fm.createDirectory(at: stagingDir, withIntermediateDirectories: true)

        try Self.runTar(arguments: ["-xzf", tmpTar.path, "-C", stagingDir.path, "--no-same-owner", "--no-same-permissions"])

        // 4. Reject any symlinks inside extracted payload
        try Self.rejectSymlinks(in: stagingDir)

        // 5. Verify required entry files exist
        let required = [
            "dist/server/server/index.js",
            "dist/web/index.html",
            "package.json",
        ]
        for rel in required {
            let abs = stagingDir.appendingPathComponent(rel)
            guard fm.fileExists(atPath: abs.path) else {
                throw NSError(domain: "ForgeFlowUpdate", code: 12, userInfo: [NSLocalizedDescriptionKey: "更新包缺少核心文件：\(rel)"])
            }
        }

        if fm.fileExists(atPath: finalDir.path) { try fm.removeItem(at: finalDir) }
        try fm.moveItem(at: stagingDir, to: finalDir)
        Self.pruneOldReleases(in: releasesDir, keepingNewest: 2, activeVersion: activeEngineVersion, newVersion: safeVer)
    }

    /// Streams response directly to disk in 64KB chunks while computing SHA-256 incrementally,
    /// aborting immediately if Content-Length or actual bytes exceed `maxBytes`.
    nonisolated private static func streamDownloadAndHash(
        request: URLRequest,
        destination: URL,
        maxBytes: Int64
    ) async throws -> (sizeBytes: Int64, sha256Hex: String) {
        let (bytes, resp) = try await URLSession.shared.bytes(for: request)
        guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
            let code = (resp as? HTTPURLResponse)?.statusCode ?? -1
            throw NSError(domain: "ForgeFlowUpdate", code: code, userInfo: [NSLocalizedDescriptionKey: "Engine update download failed (HTTP \(code))"])
        }
        if http.expectedContentLength > 0 && http.expectedContentLength > maxBytes {
            throw NSError(domain: "ForgeFlowUpdate", code: 5, userInfo: [NSLocalizedDescriptionKey: "Update package exceeds 50MB limit"])
        }

        let fm = FileManager.default
        if fm.fileExists(atPath: destination.path) { try? fm.removeItem(at: destination) }
        fm.createFile(atPath: destination.path, contents: nil)
        let handle = try FileHandle(forWritingTo: destination)
        var didFinish = false
        defer {
            try? handle.close()
            if !didFinish { try? fm.removeItem(at: destination) }
        }

        var hasher = SHA256()
        var chunk = Data()
        chunk.reserveCapacity(64 * 1024)
        var totalBytes: Int64 = 0

        for try await byte in bytes {
            chunk.append(byte)
            totalBytes += 1
            if totalBytes > maxBytes {
                throw NSError(domain: "ForgeFlowUpdate", code: 5, userInfo: [NSLocalizedDescriptionKey: "Update package exceeds 50MB limit"])
            }
            if chunk.count >= 64 * 1024 {
                hasher.update(data: chunk)
                try handle.write(contentsOf: chunk)
                chunk.removeAll(keepingCapacity: true)
            }
        }
        if !chunk.isEmpty {
            hasher.update(data: chunk)
            try handle.write(contentsOf: chunk)
        }
        guard totalBytes > 0 else {
            throw NSError(domain: "ForgeFlowUpdate", code: 5, userInfo: [NSLocalizedDescriptionKey: "Update package is empty"])
        }
        let hex = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        didFinish = true
        return (totalBytes, hex)
    }

    // MARK: - Static Persistence & Verification Helpers

    static func updatesDir(in dataDir: URL) -> URL {
        dataDir.appendingPathComponent("updates", isDirectory: true)
    }

    static func activeFileURL(in dataDir: URL) -> URL {
        updatesDir(in: dataDir).appendingPathComponent("active.json")
    }

    static func badVersionsFileURL(in dataDir: URL) -> URL {
        updatesDir(in: dataDir).appendingPathComponent("bad-versions.json")
    }

    static func releaseDir(version: String, in dataDir: URL) -> URL {
        updatesDir(in: dataDir)
            .appendingPathComponent("releases", isDirectory: true)
            .appendingPathComponent(sanitizeVersion(version), isDirectory: true)
    }

    static func hasValidExtractedRelease(version: String, in dataDir: URL) -> Bool {
        let dir = releaseDir(version: version, in: dataDir)
        let fm = FileManager.default
        return fm.fileExists(atPath: dir.appendingPathComponent("dist/server/server/index.js").path)
            && fm.fileExists(atPath: dir.appendingPathComponent("dist/web/index.html").path)
            && fm.fileExists(atPath: dir.appendingPathComponent("package.json").path)
    }

    static func resolveActiveOverlay(in dataDir: URL) -> (version: String, dir: URL)? {
        let url = activeFileURL(in: dataDir)
        guard let data = try? Data(contentsOf: url),
              let active = try? JSONDecoder().decode(ActiveEngineOverlay.self, from: data),
              !loadBadVersions(in: dataDir).contains(active.version),
              hasValidExtractedRelease(version: active.version, in: dataDir) else {
            return nil
        }
        return (active.version, releaseDir(version: active.version, in: dataDir))
    }

    static func activateVersion(_ version: String, in dataDir: URL) {
        let dir = updatesDir(in: dataDir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let payload = ActiveEngineOverlay(version: version, installedAt: ISO8601DateFormatter().string(from: Date()))
        if let data = try? JSONEncoder().encode(payload) {
            try? data.write(to: activeFileURL(in: dataDir), options: .atomic)
        }
    }

    static func clearActiveOverlay(in dataDir: URL) {
        try? FileManager.default.removeItem(at: activeFileURL(in: dataDir))
    }

    static func loadBadVersions(in dataDir: URL) -> Set<String> {
        guard let data = try? Data(contentsOf: badVersionsFileURL(in: dataDir)),
              let list = try? JSONDecoder().decode([String].self, from: data) else {
            return []
        }
        return Set(list)
    }

    static func markVersionBad(_ version: String, in dataDir: URL) {
        var set = loadBadVersions(in: dataDir)
        set.insert(version)
        let dir = updatesDir(in: dataDir)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(Array(set).sorted()) {
            try? data.write(to: badVersionsFileURL(in: dataDir), options: .atomic)
        }
    }

    static func isAllowedUpdateURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return false }
        if scheme == "https" { return true }
        // Allow plain HTTP strictly on loopback for local automated smoke testing
        if scheme == "http" && (host == "127.0.0.1" || host == "localhost" || host == "::1") {
            return true
        }
        return false
    }

    static func sanitizeVersion(_ raw: String) -> String {
        let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard cleaned.range(of: #"^[0-9A-Za-z][0-9A-Za-z.\-_]{0,40}$"#, options: .regularExpression) != nil else {
            return ""
        }
        return cleaned
    }

    static func compareSemVer(_ a: String, _ b: String) -> ComparisonResult {
        let strip = { (s: String) -> [Int] in
            let core = s.trimmingCharacters(in: .whitespacesAndNewlines)
                .trimmingCharacters(in: CharacterSet(charactersIn: "vV"))
                .split(separator: "-", maxSplits: 1)[0]
            return core.split(separator: ".").map { Int($0) ?? 0 }
        }
        let pa = strip(a)
        let pb = strip(b)
        let count = max(pa.count, pb.count, 3)
        for i in 0..<count {
            let va = i < pa.count ? pa[i] : 0
            let vb = i < pb.count ? pb[i] : 0
            if va < vb { return .orderedAscending }
            if va > vb { return .orderedDescending }
        }
        return .orderedSame
    }

    private static func auditTarEntries(tarballURL: URL) throws {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
        proc.arguments = ["-tzf", tarballURL.path]
        let outPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = Pipe()
        try proc.run()
        let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        guard proc.terminationStatus == 0, let listing = String(data: outData, encoding: .utf8) else {
            throw NSError(domain: "ForgeFlowUpdate", code: 13, userInfo: [NSLocalizedDescriptionKey: "无法读取更新压缩包目录"])
        }
        for rawLine in listing.split(separator: "\n", omittingEmptySubsequences: true) {
            let entry = String(rawLine)
            if entry.hasPrefix("/") || entry.contains("\0") || entry.split(separator: "/").contains("..") {
                throw NSError(domain: "ForgeFlowUpdate", code: 14, userInfo: [NSLocalizedDescriptionKey: "检测到非法压缩包路径：\(entry)"])
            }
            if entry.unicodeScalars.contains(where: { $0.value < 0x20 }) {
                throw NSError(domain: "ForgeFlowUpdate", code: 15, userInfo: [NSLocalizedDescriptionKey: "更新包文件名包含控制字符"])
            }
        }
    }

    private static func runTar(arguments: [String]) throws {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
        proc.arguments = arguments
        let errPipe = Pipe()
        proc.standardError = errPipe
        proc.standardOutput = FileHandle.nullDevice
        try proc.run()
        let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
        proc.waitUntilExit()
        guard proc.terminationStatus == 0 else {
            let errText = String(data: errData, encoding: .utf8) ?? "tar exit \(proc.terminationStatus)"
            throw NSError(domain: "ForgeFlowUpdate", code: 16, userInfo: [NSLocalizedDescriptionKey: "解压更新包失败：\(errText.prefix(200))"])
        }
    }

    private static func rejectSymlinks(in root: URL) throws {
        let fm = FileManager.default
        guard let enumerator = fm.enumerator(
            at: root,
            includingPropertiesForKeys: [.isSymbolicLinkKey],
            options: []
        ) else { return }
        for case let url as URL in enumerator {
            let values = try url.resourceValues(forKeys: [.isSymbolicLinkKey])
            if values.isSymbolicLink == true {
                throw NSError(domain: "ForgeFlowUpdate", code: 17, userInfo: [NSLocalizedDescriptionKey: "更新包不允许包含符号链接：\(url.lastPathComponent)"])
            }
        }
    }

    private static func pruneOldReleases(in releasesDir: URL, keepingNewest: Int, activeVersion: String, newVersion: String) {
        let fm = FileManager.default
        guard let items = try? fm.contentsOfDirectory(
            at: releasesDir,
            includingPropertiesForKeys: [.contentModificationDateKey, .isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else { return }
        let sorted = items.sorted { lhs, rhs in
            let lDate = (try? lhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            let rDate = (try? rhs.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
            return lDate > rDate
        }
        var kept = 0
        for item in sorted {
            let name = item.lastPathComponent
            if name == activeVersion || name == newVersion {
                kept += 1
                continue
            }
            if kept < keepingNewest {
                kept += 1
            } else {
                try? fm.removeItem(at: item)
            }
        }
    }
}
