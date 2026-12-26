import AppKit
import Foundation

/// Chunked background SSE parser backed by a serial DispatchQueue so high-frequency
/// agent log streaming never hops onto @MainActor per byte.
private final class BackgroundSSEClient: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let queue = DispatchQueue(label: "dev.forgeflow.sse", qos: .utility)
    private let opQueue: OperationQueue
    private let maxLineBytes = 512 * 1024

    private var lineBuffer = Data()
    private var currentEvent = ""
    private var dataLines: [String] = []
    private var session: URLSession?
    private var dataTask: URLSessionDataTask?
    private var continuation: CheckedContinuation<Void, Error>?
    private var onConnected: (@Sendable () -> Void)?
    private var onPipelineEvent: (@Sendable (String) -> Void)?
    private var finished = false

    override init() {
        let q = OperationQueue()
        q.maxConcurrentOperationCount = 1
        q.underlyingQueue = self.queue
        self.opQueue = q
        super.init()
        self.lineBuffer.reserveCapacity(2048)
    }

    func connect(
        request: URLRequest,
        onConnected: @escaping @Sendable () -> Void,
        onPipelineEvent: @escaping @Sendable (String) -> Void
    ) async throws {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                queue.async {
                    self.continuation = cont
                    self.onConnected = onConnected
                    self.onPipelineEvent = onPipelineEvent
                    self.finished = false
                    self.lineBuffer.removeAll(keepingCapacity: true)
                    self.currentEvent = ""
                    self.dataLines.removeAll(keepingCapacity: true)

                    let cfg = URLSessionConfiguration.ephemeral
                    cfg.timeoutIntervalForRequest = 3600
                    cfg.timeoutIntervalForResource = 0
                    let sess = URLSession(configuration: cfg, delegate: self, delegateQueue: self.opQueue)
                    self.session = sess
                    let task = sess.dataTask(with: request)
                    self.dataTask = task
                    task.resume()
                }
            }
        } onCancel: {
            self.cancel()
        }
    }

    func cancel() {
        queue.async {
            self.finish(error: CancellationError())
        }
    }

    private func finish(error: Error?) {
        guard !finished else { return }
        finished = true
        dataTask?.cancel()
        dataTask = nil
        session?.invalidateAndCancel()
        session = nil
        let cont = continuation
        continuation = nil
        onConnected = nil
        onPipelineEvent = nil
        if let error {
            cont?.resume(throwing: error)
        } else {
            cont?.resume()
        }
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        if let http = response as? HTTPURLResponse, http.statusCode == 200 {
            onConnected?()
            completionHandler(.allow)
        } else {
            completionHandler(.cancel)
            finish(error: URLError(.badServerResponse))
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        var remaining = data
        while let nlIndex = remaining.firstIndex(of: 0x0A) {
            let chunk = remaining[remaining.startIndex..<nlIndex]
            if lineBuffer.count < maxLineBytes {
                let allowed = max(0, maxLineBytes - lineBuffer.count)
                lineBuffer.append(chunk.prefix(allowed))
            }
            if lineBuffer.last == 0x0D { lineBuffer.removeLast() }
            let line = String(data: lineBuffer, encoding: .utf8) ?? ""
            lineBuffer.removeAll(keepingCapacity: true)
            processLine(line)

            let nextStart = remaining.index(after: nlIndex)
            remaining = remaining[nextStart...]
        }
        if !remaining.isEmpty && lineBuffer.count < maxLineBytes {
            let allowed = max(0, maxLineBytes - lineBuffer.count)
            lineBuffer.append(remaining.prefix(allowed))
        }
    }

    private func processLine(_ line: String) {
        if line.isEmpty {
            if currentEvent == "pipeline" && !dataLines.isEmpty {
                let payload = dataLines.joined(separator: "\n")
                onPipelineEvent?(payload)
            }
            currentEvent = ""
            dataLines.removeAll(keepingCapacity: true)
        } else if line.hasPrefix(":") {
            return
        } else if line.hasPrefix("event:") {
            currentEvent = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
        } else if line.hasPrefix("data:") {
            dataLines.append(line.dropFirst(5).trimmingCharacters(in: .whitespaces))
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        finish(error: error)
    }
}

@MainActor
final class ForgeFlowStore: ObservableObject {
    @Published private(set) var projects: [ProjectDTO] = []
    @Published private(set) var runDetailsById: [String: RunDetailDTO] = [:]
    @Published private(set) var logsByRunId: [String: [LiveLogItem]] = [:]
    @Published private(set) var thumbnailsByRunId: [String: NSImage] = [:]
    @Published private(set) var isConnected = false
    @Published private(set) var actionBusy = false
    @Published private(set) var lastActionFeedback: String?
    @Published var selectedRunId: String?
    @Published private(set) var focusedProjectId: String?
    @Published private(set) var focusedRunId: String?
    @Published private(set) var nowTick = Date()

    var onGateCreated: ((ActiveIslandItem) -> Void)?
    var onRunCompleted: ((ActiveIslandItem) -> Void)?
    var onRunFailed: ((ActiveIslandItem) -> Void)?
    var onOpenMainWindow: ((String?, String?, String?) -> Void)?

    private var baseURL: URL?
    private var desktopToken: String = ""
    private var sseTask: Task<Void, Never>?
    private var activeSSEClient: BackgroundSSEClient?
    private var refreshDebounceTasks: [String: Task<Void, Never>] = [:]
    private var pendingLogs: [String: [LiveLogItem]] = [:]
    private var logFlushTask: Task<Void, Never>?
    private var clockTimer: Timer?
    private var knownAlertedGates = Set<String>()
    private var recentlyFinishedRuns = Set<String>()
    private var thumbnailOrder: [String] = []
    private var thumbnailFetchesInFlight = Set<String>()

    var activeItems: [ActiveIslandItem] {
        var out: [ActiveIslandItem] = []
        for proj in projects {
            let isFocusedProject = (focusedProjectId != nil && proj.id == focusedProjectId)
            let rid = (isFocusedProject ? focusedRunId : nil) ?? proj.latestRunId
            guard let rid else { continue }
            let detail = runDetailsById[rid]
            let run = detail?.run ?? RunDTO(
                id: rid, projectId: proj.id, iterationNo: 1,
                status: proj.status, currentStage: nil,
                startedAt: proj.updatedAt, finishedAt: nil,
                errorMessage: nil, estimatedCostUsd: nil, durationMs: nil
            )
            let isFocused = isFocusedProject || (focusedRunId != nil && rid == focusedRunId)
            let isRelevant = run.status == "running"
                || run.status == "queued"
                || run.status == "waiting_gate"
                || recentlyFinishedRuns.contains(rid)
                || isFocused
            guard isRelevant else { continue }
            let pendingGate = run.status == "waiting_gate"
                ? detail?.gates?.last(where: { $0.status == "pending" })
                : nil
            out.append(ActiveIslandItem(
                project: proj,
                run: run,
                stages: detail?.stages ?? [],
                pendingGate: pendingGate,
                gateDigest: detail?.gateDigest,
                quality: detail?.qualityScorecard,
                verification: detail?.verificationReport,
                hasDesignPrototype: detail?.hasDesignPrototype ?? false,
                livePreviewURL: detail?.livePreview?.url,
                logs: logsByRunId[rid] ?? []
            ))
        }
        return out.sorted { lhs, rhs in
            let lScore = lhs.isWaitingGate ? 3 : lhs.isRunning ? 2 : (lhs.isInterrupted || lhs.isFailed) ? 1 : 0
            let rScore = rhs.isWaitingGate ? 3 : rhs.isRunning ? 2 : (rhs.isInterrupted || rhs.isFailed) ? 1 : 0
            if lScore != rScore { return lScore > rScore }
            return (lhs.project.updatedAt ?? "") > (rhs.project.updatedAt ?? "")
        }
    }

    var primaryItem: ActiveIslandItem? {
        let items = activeItems
        if let sel = selectedRunId, let found = items.first(where: { $0.id == sel }) { return found }
        return items.first
    }

    var pendingGateCount: Int {
        activeItems.filter { $0.isWaitingGate }.count
    }

    var runningCount: Int {
        activeItems.filter { $0.isRunning }.count
    }

    var currentMood: MascotMood {
        if let p = primaryItem { return p.mood }
        return .sleeping
    }

    var hasActiveWork: Bool {
        !activeItems.isEmpty
    }

    func connect(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.desktopToken = token
        sseTask?.cancel()
        Task { await refreshProjects() }
        sseTask = Task { [weak self] in
            await self?.runSSELoop()
        }
    }

    func shutdown() {
        sseTask?.cancel()
        sseTask = nil
        activeSSEClient?.cancel()
        activeSSEClient = nil
        logFlushTask?.cancel()
        logFlushTask = nil
        refreshDebounceTasks.values.forEach { $0.cancel() }
        refreshDebounceTasks.removeAll()
        stopClockTimer()
    }

    func elapsedText(for item: ActiveIslandItem) -> String {
        guard let raw = item.run.startedAt, let start = Self.parseISO(raw) else {
            return "00:00"
        }
        let end: Date
        if item.isRunning {
            end = nowTick
        } else if let finRaw = item.run.finishedAt, let fin = Self.parseISO(finRaw) {
            end = fin
        } else {
            end = nowTick
        }
        let total = max(0, Int(end.timeIntervalSince(start)))
        let mins = total / 60
        let secs = total % 60
        if mins >= 60 {
            return String(format: "%dh%02dm", mins / 60, mins % 60)
        }
        return String(format: "%02d:%02d", mins, secs)
    }

    func focusFromMainWindow(projectId: String?, runId: String?) {
        focusedProjectId = projectId
        let targetRunId = runId ?? projects.first(where: { $0.id == projectId })?.latestRunId
        focusedRunId = targetRunId
        if let targetRunId {
            selectedRunId = targetRunId
            Task { [weak self] in
                guard let self else { return }
                if let pid = projectId, !self.projects.contains(where: { $0.id == pid }) {
                    await self.refreshProjects()
                }
                await self.refreshRunDetail(runId: targetRunId)
            }
        } else {
            selectedRunId = activeItems.first?.id
        }
        updateClockTimerState()
        updateDockBadge()
    }

    func refreshProjects() async {
        guard let resp: ProjectsResponseDTO = await requestJSON(path: "/api/projects") else { return }
        self.projects = resp.projects
        if let pid = focusedProjectId, focusedRunId == nil,
           let matched = resp.projects.first(where: { $0.id == pid }),
           let rid = matched.latestRunId {
            focusedRunId = rid
            selectedRunId = rid
        }
        for proj in resp.projects {
            if let rid = proj.latestRunId,
               proj.status == "running" || proj.status == "queued" || proj.status == "waiting_gate" || proj.id == focusedProjectId {
                await refreshRunDetail(runId: rid)
            }
        }
        updateClockTimerState()
        updateDockBadge()
    }

    func refreshRunDetail(runId: String) async {
        guard let detail: RunDetailDTO = await requestJSON(path: "/api/runs/\(runId)") else { return }
        runDetailsById[runId] = detail
        if let idx = projects.firstIndex(where: { $0.id == detail.run.projectId }) {
            let old = projects[idx]
            let isLatest = old.latestRunId == nil || old.latestRunId == detail.run.id
            if isLatest {
                projects[idx] = ProjectDTO(
                    id: old.id, name: old.name, slug: old.slug, requirement: old.requirement,
                    status: detail.run.status, latestRunId: detail.run.id,
                    resolvedProfileId: old.resolvedProfileId, requestedProfileId: old.requestedProfileId,
                    workspacePath: old.workspacePath, updatedAt: detail.run.finishedAt ?? detail.run.startedAt ?? old.updatedAt
                )
            }
        }
        if detail.hasDesignPrototype == true || detail.run.status == "completed" {
            Task { [weak self] in
                await self?.fetchThumbnailIfNeeded(
                    runId: runId,
                    preferCompleted: detail.run.status == "completed"
                )
            }
        }
        if (logsByRunId[runId]?.isEmpty ?? true) {
            Task { [weak self] in
                await self?.fetchRunLogsIfEmpty(runId: runId)
            }
        }
        if selectedRunId == nil || !activeItems.contains(where: { $0.id == selectedRunId }) {
            selectedRunId = focusedRunId ?? activeItems.first?.id
        }
        updateClockTimerState()
        updateDockBadge()
    }

    private func classifyLogTone(text trimmed: String, stream: String) -> LiveLogItem.Tone {
        if trimmed.hasPrefix("✕")
            || trimmed.hasPrefix("⛔")
            || trimmed.hasPrefix("❌")
            || (stream == "stderr" && (trimmed.contains("Error") || trimmed.contains("失败") || trimmed.contains("熔断") || trimmed.contains("未通过"))) {
            return .error
        }
        if trimmed.hasPrefix("⚠") || trimmed.hasPrefix("↺") { return .warning }
        if trimmed.hasPrefix("✓") || trimmed.hasPrefix("🔒") || trimmed.hasPrefix("🏆") { return .success }
        return .info
    }

    private static func containsCJK(_ s: String) -> Bool {
        for scalar in s.unicodeScalars {
            if (0x4E00...0x9FFF).contains(scalar.value) || (0x3400...0x4DBF).contains(scalar.value) {
                return true
            }
        }
        return false
    }

    /// Condenses raw multi-line runner chunks into human-centric 1-line Dynamic Island updates and drops machine exploration spam.
    private static func humanizeIslandLogLine(_ rawText: String) -> String? {
        let lines = rawText
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !lines.isEmpty else { return nil }

        // Handle 2-line `$ <cmd>\n✓ 命令校验通过` or `$ <cmd>\n⚠ 命令校验未通过：...`
        if lines.first?.hasPrefix("$ ") == true {
            let cmd = String(lines[0].dropFirst(2)).trimmingCharacters(in: .whitespaces)
            if lines.count >= 2 {
                let second = lines[1]
                if second == "✓ 命令校验通过" {
                    return "✓ 校验通过 (\(cmd))"
                }
                if second.hasPrefix("⚠ 命令校验未通过") {
                    return second
                }
            }
            return nil
        }

        // Handle `▶ 任务目标：...\n  ↳ 模型引擎：...`
        if let first = lines.first, first.hasPrefix("▶ 任务目标：") {
            let title = String(first.dropFirst("▶ 任务目标：".count)).trimmingCharacters(in: .whitespaces)
            return title.isEmpty ? nil : "▶ \(title)"
        }

        let primary = lines[0]
        // Drop low-signal read/search/experimental-warning machine noise from the tiny Island view
        if primary.hasPrefix("📖 读取文件：")
            || primary.hasPrefix("📂 浏览目录：")
            || primary.hasPrefix("🔍 搜索代码：")
            || primary.hasPrefix("(node:")
            || primary.hasPrefix("# (node:")
            || primary.hasPrefix("(Use `node --trace-warnings")
            || primary.hasPrefix("Node.js v") {
            return nil
        }
        if primary.hasPrefix("💭 思考：") || primary.hasPrefix("💭 思考:") {
            // Only show concise CJK thoughts in Dynamic Island; skip raw English internal CoT monologues
            let body = primary.replacingOccurrences(of: "💭 思考：", with: "").replacingOccurrences(of: "💭 思考:", with: "")
            guard containsCJK(body) else { return nil }
        }
        return String(primary.prefix(200))
    }

    private func fetchRunLogsIfEmpty(runId: String) async {
        guard logsByRunId[runId]?.isEmpty ?? true else { return }
        guard let resp: [String: AnyCodable] = await requestJSON(path: "/api/runs/\(runId)/logs"),
              let rawLogs = resp["logs"]?.value as? [[String: Any]], !rawLogs.isEmpty else { return }
        var items: [LiveLogItem] = []
        items.reserveCapacity(min(40, rawLogs.count))
        for entry in rawLogs.suffix(60) {
            guard let rawText = entry["text"] as? String,
                  let normalized = Self.humanizeIslandLogLine(rawText) else { continue }
            let stage = IslandStageInfo.from(entry["stageId"] as? String).shortCode
            let stream = entry["stream"] as? String ?? "stdout"
            let item = LiveLogItem(
                id: (entry["id"] as? String) ?? UUID().uuidString,
                timestamp: (entry["timestamp"] as? String) ?? "",
                stageCode: stage,
                text: normalized,
                tone: classifyLogTone(text: normalized, stream: stream)
            )
            if let prev = items.last, prev.stageCode == stage {
                if prev.text == normalized { continue }
                if prev.text.hasPrefix("⏳") && normalized.hasPrefix("⏳") {
                    items[items.count - 1] = item
                    continue
                }
                if prev.text.hasPrefix("⏳") && (normalized.hasPrefix("📄") || normalized.hasPrefix("✎") || normalized.hasPrefix("✓")) {
                    items[items.count - 1] = item
                    continue
                }
            }
            items.append(item)
        }
        if items.count > 40 { items.removeFirst(items.count - 40) }
        if !items.isEmpty && (logsByRunId[runId]?.isEmpty ?? true) {
            logsByRunId[runId] = items
        }
    }

    func dismissFinishedItem(runId: String) {
        recentlyFinishedRuns.remove(runId)
        if focusedRunId == runId {
            focusedRunId = nil
            focusedProjectId = nil
        }
        if selectedRunId == runId { selectedRunId = activeItems.first?.id }
        updateClockTimerState()
    }

    // MARK: - Actions (Direct from Dynamic Island)

    func resolveGate(gateId: String, runId: String, action: String, note: String? = nil) async -> Bool {
        actionBusy = true
        defer { actionBusy = false }
        var body: [String: Any] = ["action": action]
        if let note, !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            body["note"] = note.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard let _: [String: AnyCodable] = await requestJSON(
            path: "/api/gates/\(gateId)/resolve",
            method: "POST",
            body: body
        ) else {
            lastActionFeedback = DesktopL10n.t("审批请求失败，请打开主窗口重试", "Approval failed — please retry in workspace")
            return false
        }
        lastActionFeedback = action == "approve"
            ? DesktopL10n.t("已批准放行，流水线继续推进", "Approved — pipeline continuing")
            : DesktopL10n.t("已反馈修改意见", "Revision feedback sent")
        await refreshRunDetail(runId: runId)
        return true
    }

    func resumeRun(runId: String) async -> Bool {
        actionBusy = true
        defer { actionBusy = false }
        guard let _: [String: AnyCodable] = await requestJSON(
            path: "/api/runs/\(runId)/resume",
            method: "POST",
            body: [:]
        ) else {
            lastActionFeedback = DesktopL10n.t("断点续跑失败，请打开主窗口重试", "Resume failed — please retry in workspace")
            return false
        }
        lastActionFeedback = DesktopL10n.t("已从断点恢复执行", "Resumed from checkpoint")
        await refreshRunDetail(runId: runId)
        return true
    }

    func cancelRun(runId: String) async {
        actionBusy = true
        defer { actionBusy = false }
        let _: [String: AnyCodable]? = await requestJSON(
            path: "/api/runs/\(runId)/cancel",
            method: "POST",
            body: ["reason": "Cancelled from macOS Dynamic Island"]
        )
        await refreshRunDetail(runId: runId)
        recentlyFinishedRuns.remove(runId)
        updateClockTimerState()
    }

    func openLivePreview(runId: String) async {
        guard let baseURL else { return }
        if let urlStr = runDetailsById[runId]?.livePreview?.url, !urlStr.isEmpty {
            let full = urlStr.hasPrefix("http") ? URL(string: urlStr) : URL(string: urlStr, relativeTo: baseURL)
            if let full { NSWorkspace.shared.open(full); return }
        }
        actionBusy = true
        defer { actionBusy = false }
        if let resp: [String: AnyCodable] = await requestJSON(path: "/api/runs/\(runId)/preview/start", method: "POST", body: [:]),
           let preview = resp["preview"]?.value as? [String: Any],
           let urlStr = preview["url"] as? String {
            let full = urlStr.hasPrefix("http") ? URL(string: urlStr) : URL(string: urlStr, relativeTo: baseURL)
            if let full { NSWorkspace.shared.open(full) }
            await refreshRunDetail(runId: runId)
        } else {
            let fallback = baseURL.appendingPathComponent("preview/\(runId)/")
            NSWorkspace.shared.open(fallback)
        }
    }

    func quickCreateProject(requirement: String, profileId: String) async -> Bool {
        let trimmed = requirement.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        actionBusy = true
        defer { actionBusy = false }
        let shortName = String(trimmed.prefix(18))
        let body: [String: Any] = [
            "name": shortName,
            "requirement": trimmed,
            "requestedProfileId": profileId,
            "autoStart": true,
        ]
        guard let _: [String: AnyCodable] = await requestJSON(path: "/api/projects", method: "POST", body: body) else {
            lastActionFeedback = DesktopL10n.t("创建失败，请检查模型配置", "Creation failed — check model settings")
            return false
        }
        await refreshProjects()
        lastActionFeedback = DesktopL10n.t("已创建并启动流水线", "Project created & pipeline started")
        return true
    }

    func revealInFinder(path: String?) {
        guard let path, !path.isEmpty else { return }
        let url = URL(fileURLWithPath: path)
        if FileManager.default.fileExists(atPath: url.path) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        }
    }

    func fetchThumbnailIfNeeded(runId: String, preferCompleted: Bool) async {
        guard let baseURL, thumbnailsByRunId[runId] == nil, !thumbnailFetchesInFlight.contains(runId) else { return }
        thumbnailFetchesInFlight.insert(runId)
        defer { thumbnailFetchesInFlight.remove(runId) }

        let candidates = preferCompleted
            ? ["web-desktop-screenshot.png", "design-prototype-preview.png"]
            : ["design-prototype-preview.png", "web-desktop-screenshot.png"]

        for name in candidates {
            let url = baseURL
                .appendingPathComponent("api/runs")
                .appendingPathComponent(runId)
                .appendingPathComponent("screenshots")
                .appendingPathComponent(name)
            var req = URLRequest(url: url)
            req.timeoutInterval = 8
            req.setValue(desktopToken, forHTTPHeaderField: "X-Desktop-Token")
            guard let (data, resp) = try? await URLSession.shared.data(for: req),
                  let http = resp as? HTTPURLResponse,
                  http.statusCode == 200,
                  let image = NSImage(data: data) else { continue }
            // Keep bounded LRU cache of at most 6 thumbnails
            thumbnailsByRunId[runId] = image
            thumbnailOrder.removeAll(where: { $0 == runId })
            thumbnailOrder.append(runId)
            while thumbnailOrder.count > 6 {
                let oldest = thumbnailOrder.removeFirst()
                thumbnailsByRunId.removeValue(forKey: oldest)
            }
            return
        }
    }

    // MARK: - SSE Event Stream (Single Connection + Exponential Backoff)

    private func runSSELoop() async {
        var retryDelaySec: Double = 1.0
        while !Task.isCancelled {
            guard let baseURL else { break }
            let url = baseURL.appendingPathComponent("api/events")
            var req = URLRequest(url: url)
            req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            req.setValue(desktopToken, forHTTPHeaderField: "X-Desktop-Token")
            req.timeoutInterval = 3600

            let client = BackgroundSSEClient()
            activeSSEClient = client
            do {
                try await client.connect(
                    request: req,
                    onConnected: { [weak self] in
                        Task { @MainActor [weak self] in
                            guard let self else { return }
                            self.isConnected = true
                            await self.refreshProjects()
                        }
                    },
                    onPipelineEvent: { [weak self] payload in
                        Task { @MainActor [weak self] in
                            self?.handleStreamPayload(payload)
                        }
                    }
                )
                retryDelaySec = 1.0
            } catch {
                if Task.isCancelled { break }
                isConnected = false
            }
            if activeSSEClient === client { activeSSEClient = nil }

            try? await Task.sleep(nanoseconds: UInt64(retryDelaySec * 1_000_000_000))
            retryDelaySec = min(8.0, retryDelaySec * 2.0)
        }
        activeSSEClient?.cancel()
        activeSSEClient = nil
        isConnected = false
    }

    private func patchRunStatusInMemory(runId: String, projectId: String?, status: String, currentStage: String?) {
        if let detail = runDetailsById[runId] {
            let old = detail.run
            let patchedRun = RunDTO(
                id: old.id, projectId: old.projectId, iterationNo: old.iterationNo,
                status: status, currentStage: currentStage ?? old.currentStage,
                startedAt: old.startedAt, finishedAt: status == "running" || status == "queued" ? nil : old.finishedAt,
                errorMessage: status == "running" || status == "queued" ? nil : old.errorMessage,
                estimatedCostUsd: old.estimatedCostUsd, durationMs: old.durationMs
            )
            runDetailsById[runId] = RunDetailDTO(
                run: patchedRun, stages: detail.stages, gates: detail.gates,
                qualityScorecard: detail.qualityScorecard, verificationReport: detail.verificationReport,
                gateDigest: detail.gateDigest, hasDesignPrototype: detail.hasDesignPrototype,
                livePreview: detail.livePreview
            )
        }
        if let idx = projects.firstIndex(where: { $0.latestRunId == runId || (projectId != nil && $0.id == projectId && $0.latestRunId == runId) }) {
            let old = projects[idx]
            projects[idx] = ProjectDTO(
                id: old.id, name: old.name, slug: old.slug, requirement: old.requirement,
                status: status, latestRunId: old.latestRunId,
                resolvedProfileId: old.resolvedProfileId, requestedProfileId: old.requestedProfileId,
                workspacePath: old.workspacePath, updatedAt: old.updatedAt
            )
        }
        updateClockTimerState()
    }

    private func patchStageInMemory(runId: String, projectId: String, stageDict: [String: Any]) {
        guard let stageId = stageDict["stageId"] as? String,
              let stageStatus = stageDict["status"] as? String else { return }
        if let detail = runDetailsById[runId] {
            var nextStages = detail.stages ?? []
            let patchedStage = StageDTO(
                stageId: stageId,
                status: stageStatus,
                summary: stageDict["summary"] as? String,
                startedAt: stageDict["startedAt"] as? String,
                finishedAt: stageDict["finishedAt"] as? String
            )
            if let sIdx = nextStages.firstIndex(where: { $0.stageId == stageId }) {
                nextStages[sIdx] = patchedStage
            } else {
                nextStages.append(patchedStage)
            }
            let nextRunStatus = stageStatus == "running" ? "running" : detail.run.status
            let nextCurrentStage = stageStatus == "running" ? stageId : detail.run.currentStage
            let patchedRun = RunDTO(
                id: detail.run.id, projectId: detail.run.projectId, iterationNo: detail.run.iterationNo,
                status: nextRunStatus, currentStage: nextCurrentStage,
                startedAt: detail.run.startedAt, finishedAt: stageStatus == "running" ? nil : detail.run.finishedAt,
                errorMessage: stageStatus == "running" ? nil : detail.run.errorMessage,
                estimatedCostUsd: detail.run.estimatedCostUsd, durationMs: detail.run.durationMs
            )
            runDetailsById[runId] = RunDetailDTO(
                run: patchedRun, stages: nextStages, gates: detail.gates,
                qualityScorecard: detail.qualityScorecard, verificationReport: detail.verificationReport,
                gateDigest: detail.gateDigest, hasDesignPrototype: detail.hasDesignPrototype,
                livePreview: detail.livePreview
            )
        }
        if stageStatus == "running" {
            patchRunStatusInMemory(runId: runId, projectId: projectId, status: "running", currentStage: stageId)
        }
    }

    private func handleStreamPayload(_ json: String) {
        guard let data = json.data(using: .utf8),
              let env = try? JSONDecoder().decode(StreamEventEnvelope.self, from: data) else { return }

        switch env.type {
        case "log_chunk":
            if let entry = env.data?["entry"]?.value as? [String: Any],
               let rawText = entry["text"] as? String,
               let normalized = Self.humanizeIslandLogLine(rawText) {
                let stage = IslandStageInfo.from(entry["stageId"] as? String).shortCode
                let stream = entry["stream"] as? String ?? "stdout"
                let item = LiveLogItem(
                    id: (entry["id"] as? String) ?? UUID().uuidString,
                    timestamp: (entry["timestamp"] as? String) ?? "",
                    stageCode: stage,
                    text: normalized,
                    tone: classifyLogTone(text: normalized, stream: stream)
                )
                enqueueLog(runId: env.runId, item: item)
            }
        case "gate_created":
            patchRunStatusInMemory(runId: env.runId, projectId: env.projectId, status: "waiting_gate", currentStage: nil)
            Task {
                await refreshProjects()
                await refreshRunDetail(runId: env.runId)
                if let item = activeItems.first(where: { $0.id == env.runId }),
                   let gid = item.pendingGate?.id,
                   knownAlertedGates.insert(gid).inserted {
                    selectedRunId = env.runId
                    onGateCreated?(item)
                }
            }
        case "run_updated":
            let st = env.data?["status"]?.value as? String ?? ""
            let nextStage = env.data?["currentStage"]?.value as? String
            if !st.isEmpty && st != "deleted" {
                patchRunStatusInMemory(runId: env.runId, projectId: env.projectId, status: st, currentStage: nextStage)
            }
            if st == "completed" || st == "failed" {
                recentlyFinishedRuns.insert(env.runId)
                Task {
                    await refreshRunDetail(runId: env.runId)
                    if let item = activeItems.first(where: { $0.id == env.runId }) {
                        if st == "completed" { onRunCompleted?(item) }
                        else { onRunFailed?(item) }
                    }
                }
            } else if st == "deleted" || st == "cancelled" {
                recentlyFinishedRuns.remove(env.runId)
                Task { await refreshProjects() }
            } else {
                scheduleRunRefresh(runId: env.runId)
            }
        case "stage_updated":
            if let stageDict = env.data?["stage"]?.value as? [String: Any] {
                patchStageInMemory(runId: env.runId, projectId: env.projectId, stageDict: stageDict)
            }
            scheduleRunRefresh(runId: env.runId)
        case "gate_resolved", "repair_recorded":
            scheduleRunRefresh(runId: env.runId)
        default:
            break
        }
    }

    private func enqueueLog(runId: String, item: LiveLogItem) {
        if let lastPending = pendingLogs[runId]?.last,
           lastPending.stageCode == item.stageCode && lastPending.text == item.text {
            return
        }
        if pendingLogs[runId]?.isEmpty ?? true,
           let lastExisting = logsByRunId[runId]?.last,
           lastExisting.stageCode == item.stageCode && lastExisting.text == item.text {
            return
        }
        pendingLogs[runId, default: []].append(item)
        guard logFlushTask == nil else { return }
        // 200ms coalescing keeps SwiftUI at 120fps even under heavy agent streaming
        logFlushTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 200_000_000)
            guard let self else { return }
            for (rid, batch) in self.pendingLogs {
                var existing = self.logsByRunId[rid] ?? []
                for entry in batch {
                    if let prev = existing.last, prev.stageCode == entry.stageCode {
                        if prev.text == entry.text { continue }
                        if prev.text.hasPrefix("⏳") && (entry.text.hasPrefix("⏳") || entry.text.hasPrefix("📄") || entry.text.hasPrefix("✎") || entry.text.hasPrefix("✓")) {
                            existing[existing.count - 1] = entry
                            continue
                        }
                    }
                    existing.append(entry)
                }
                if existing.count > 40 { existing.removeFirst(existing.count - 40) }
                self.logsByRunId[rid] = existing
            }
            self.pendingLogs.removeAll()
            self.logFlushTask = nil
        }
    }

    private func scheduleRunRefresh(runId: String) {
        refreshDebounceTasks[runId]?.cancel()
        refreshDebounceTasks[runId] = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 250_000_000)
            guard let self, !Task.isCancelled else { return }
            if !self.projects.contains(where: { $0.latestRunId == runId }) {
                await self.refreshProjects()
            }
            await self.refreshRunDetail(runId: runId)
        }
    }

    private func updateClockTimerState() {
        let needsTick = activeItems.contains(where: { $0.isRunning })
        if needsTick && clockTimer == nil {
            clockTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.nowTick = Date()
                }
            }
            clockTimer?.tolerance = 0.2
        } else if !needsTick {
            stopClockTimer()
        }
    }

    private func stopClockTimer() {
        clockTimer?.invalidate()
        clockTimer = nil
    }

    private func updateDockBadge() {
        let count = pendingGateCount
        NSApp.dockTile.badgeLabel = count > 0 ? "\(count)" : nil
    }

    private func requestJSON<T: Decodable>(path: String, method: String = "GET", body: [String: Any]? = nil) async -> T? {
        guard let baseURL else { return nil }
        let clean = path.hasPrefix("/") ? String(path.dropFirst()) : path
        let url = baseURL.appendingPathComponent(clean)
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 15
        req.setValue(desktopToken, forHTTPHeaderField: "X-Desktop-Token")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { return nil }
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            fputs("[ForgeFlowStore] decode error for \(path): \(error)\n", stderr)
            return nil
        }
    }

    private static let isoWithFrac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static let isoBasic: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    private static func parseISO(_ raw: String) -> Date? {
        isoWithFrac.date(from: raw) ?? isoBasic.date(from: raw)
    }
}
