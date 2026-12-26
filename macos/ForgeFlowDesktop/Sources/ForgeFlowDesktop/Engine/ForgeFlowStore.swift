import AppKit
import Foundation
import ImageIO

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
    @Published private(set) var mascotPulseToken: UInt64 = 0
    @Published private(set) var activeItems: [ActiveIslandItem] = []
    @Published private(set) var isConnected = false
    @Published private(set) var actionBusy = false
    @Published private(set) var lastActionFeedback: String?
    @Published var selectedRunId: String? {
        didSet {
            if oldValue != selectedRunId { setActionFeedback(nil) }
        }
    }
    @Published private(set) var focusedProjectId: String?
    @Published private(set) var focusedRunId: String?
    @Published private(set) var nowTick = Date()

    /// 1Hz cadence toggle piggybacking on the existing elapsed clock timer (0 extra timers, 0% 120fps spinner drain).
    var isLiveHeartbeatOn: Bool {
        Int(nowTick.timeIntervalSinceReferenceDate) % 2 == 0
    }

    var onGateCreated: ((ActiveIslandItem) -> Void)?
    var onRunCompleted: ((ActiveIslandItem) -> Void)?
    var onRunFailed: ((ActiveIslandItem) -> Void)?
    var onOpenMainWindow: ((String?, String?, String?, String?) -> Void)?

    private var baseURL: URL?
    private var desktopToken: String = ""
    private var sseTask: Task<Void, Never>?
    private var activeSSEClient: BackgroundSSEClient?
    private var refreshDebounceTasks: [String: Task<Void, Never>] = [:]
    private var logStorageByRunId: [String: [LiveLogItem]] = [:]
    private var lastMascotPulseUptime: TimeInterval = 0
    private var pendingLogs: [String: [LiveLogItem]] = [:]
    private var logFlushTask: Task<Void, Never>?
    private var feedbackClearTask: Task<Void, Never>?
    private var isIslandExpandedVisible = false
    private var clockTimer: Timer?
    private var knownAlertedGates = Set<String>()
    private var recentlyFinishedRuns = Set<String>()
    private var dismissedInterruptedRuns = Set<String>()
    private var thumbnailOrder: [String] = []
    private var thumbnailFetchesInFlight = Set<String>()

    private func rebuildActiveItems() {
        var out: [ActiveIslandItem] = []
        out.reserveCapacity(min(projects.count, 8))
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
            let isRelevant = run.status == "running"
                || run.status == "queued"
                || run.status == "waiting_gate"
                || (run.status == "interrupted" && !dismissedInterruptedRuns.contains(rid))
                || recentlyFinishedRuns.contains(rid)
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
                livePreviewURL: detail?.livePreview?.effectiveURL,
                logs: isIslandExpandedVisible ? (logStorageByRunId[rid] ?? []) : []
            ))
        }
        out.sort { lhs, rhs in
            let lScore = lhs.isWaitingGate ? 3 : lhs.isRunning ? 2 : (lhs.isInterrupted || lhs.isFailed) ? 1 : 0
            let rScore = rhs.isWaitingGate ? 3 : rhs.isRunning ? 2 : (rhs.isInterrupted || rhs.isFailed) ? 1 : 0
            if lScore != rScore { return lScore > rScore }
            return (lhs.project.updatedAt ?? "") > (rhs.project.updatedAt ?? "")
        }
        if activeItems != out {
            activeItems = out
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
        feedbackClearTask?.cancel()
        feedbackClearTask = nil
        refreshDebounceTasks.values.forEach { $0.cancel() }
        refreshDebounceTasks.removeAll()
        stopClockTimer()
    }

    func setIslandExpandedVisible(_ visible: Bool) {
        guard isIslandExpandedVisible != visible else { return }
        isIslandExpandedVisible = visible
        if visible {
            logsByRunId = logStorageByRunId
        }
        rebuildActiveItems()
    }

    private func setActionFeedback(_ text: String?) {
        feedbackClearTask?.cancel()
        feedbackClearTask = nil
        lastActionFeedback = text
        guard let text, !text.isEmpty else { return }
        feedbackClearTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 3_200_000_000)
            guard let self, !Task.isCancelled else { return }
            self.lastActionFeedback = nil
        }
    }

    func elapsedText(for item: ActiveIslandItem) -> String {
        // Sum actual active stage execution duration (excluding hours spent paused at human review gates or interrupted)
        var activeSeconds: Double = 0
        let recordedMs = item.run.durationMs ?? 0
        if recordedMs > 0 {
            activeSeconds = recordedMs / 1000.0
        } else {
            for st in item.stages where st.status == "completed" {
                if let sRaw = st.startedAt, let fRaw = st.finishedAt,
                   let sDate = Self.parseISO(sRaw), let fDate = Self.parseISO(fRaw) {
                    activeSeconds += max(0, fDate.timeIntervalSince(sDate))
                }
            }
        }
        if item.isRunning {
            let runningStage = item.stages.first(where: { $0.stageId == item.run.currentStage && $0.status == "running" })
                ?? item.stages.first(where: { $0.status == "running" })
            if let sRaw = runningStage?.startedAt, var sDate = Self.parseISO(sRaw) {
                // Guard against legacy pre-fix rows where resumed stage_runs kept an earlier attempt's started_at
                if recordedMs > 0,
                   let runStartRaw = item.run.startedAt,
                   let runStart = Self.parseISO(runStartRaw) {
                    let earliestCurrentAttemptStart = runStart.addingTimeInterval(recordedMs / 1000.0)
                    if sDate < earliestCurrentAttemptStart {
                        sDate = earliestCurrentAttemptStart
                    }
                }
                activeSeconds += max(0, nowTick.timeIntervalSince(sDate))
            } else if activeSeconds == 0, let raw = item.run.startedAt, let start = Self.parseISO(raw) {
                activeSeconds = max(0, nowTick.timeIntervalSince(start))
            }
        } else if activeSeconds == 0, let raw = item.run.startedAt, let start = Self.parseISO(raw) {
            if let finRaw = item.run.finishedAt, let fin = Self.parseISO(finRaw) {
                activeSeconds = max(0, fin.timeIntervalSince(start))
            }
        }
        let total = max(0, Int(activeSeconds.rounded()))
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
        rebuildActiveItems()
        if let targetRunId, let matched = activeItems.first(where: { $0.id == targetRunId }) {
            // Only switch island selection if the focused run is itself active and we don't demote a waiting gate
            let currentIsGate = primaryItem?.isWaitingGate == true
            if !currentIsGate || matched.isWaitingGate || matched.isRunning {
                selectedRunId = targetRunId
            }
        } else if selectedRunId == nil || !activeItems.contains(where: { $0.id == selectedRunId }) {
            selectedRunId = activeItems.first?.id
        }
        updateClockTimerState()
        updateDockBadge()
    }

    func clearPassiveMainWindowFocus() {
        focusedProjectId = nil
        focusedRunId = nil
        rebuildActiveItems()
        if let sel = selectedRunId, !activeItems.contains(where: { $0.id == sel }) {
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
        }
        let activeRunIds: [String] = resp.projects.compactMap { proj in
            guard let rid = proj.latestRunId else { return nil }
            let needDetail = proj.status == "running"
                || proj.status == "queued"
                || proj.status == "waiting_gate"
                || (proj.status == "interrupted" && !dismissedInterruptedRuns.contains(rid))
                || recentlyFinishedRuns.contains(rid)
            return needDetail ? rid : nil
        }
        if !activeRunIds.isEmpty {
            await withTaskGroup(of: Void.self) { group in
                for rid in activeRunIds {
                    group.addTask { [weak self] in
                        await self?.refreshRunDetail(runId: rid)
                    }
                }
            }
        }
        rebuildActiveItems()
        if selectedRunId == nil || !activeItems.contains(where: { $0.id == selectedRunId }) {
            selectedRunId = activeItems.first?.id
        }
        updateClockTimerState()
        updateDockBadge()
    }

    func refreshRunDetail(runId: String) async {
        guard let detail: RunDetailDTO = await requestJSON(path: "/api/runs/\(runId)") else { return }
        if detail.run.status == "running" || detail.run.status == "queued" {
            dismissedInterruptedRuns.remove(runId)
        }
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
        if (logStorageByRunId[runId]?.isEmpty ?? true) {
            Task { [weak self] in
                await self?.fetchRunLogsIfEmpty(runId: runId)
            }
        }
        rebuildActiveItems()
        if selectedRunId == nil || !activeItems.contains(where: { $0.id == selectedRunId }) {
            selectedRunId = activeItems.first?.id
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
    private static func humanizeIslandLogLines(_ rawText: String) -> [String] {
        let lines = rawText
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !lines.isEmpty else { return [] }

        var out: [String] = []
        var idx = 0
        while idx < lines.count {
            let line = lines[idx]
            if line.hasPrefix("$ ") {
                let cmd = String(line.dropFirst(2)).trimmingCharacters(in: .whitespaces)
                if idx + 1 < lines.count {
                    let second = lines[idx + 1]
                    if second == "✓ 命令校验通过" {
                        out.append("✓ 校验通过 (\(cmd))")
                        idx += 2
                        continue
                    }
                    if second.hasPrefix("⚠ 命令校验未通过") {
                        out.append(String(second.prefix(200)))
                        idx += 2
                        continue
                    }
                }
                idx += 1
                continue
            }
            if line.hasPrefix("↳") {
                idx += 1
                continue
            }
            if line.hasPrefix("▶ 任务目标：") {
                let title = String(line.dropFirst("▶ 任务目标：".count)).trimmingCharacters(in: .whitespaces)
                if !title.isEmpty { out.append("▶ \(title)") }
                idx += 1
                continue
            }
            if line.hasPrefix("📖 读取文件：")
                || line.hasPrefix("📂 浏览目录：")
                || line.hasPrefix("🔍 搜索代码：")
                || line.hasPrefix("(node:")
                || line.hasPrefix("# (node:")
                || line.hasPrefix("(Use `node --trace-warnings")
                || line.hasPrefix("Node.js v") {
                idx += 1
                continue
            }
            if line.hasPrefix("💭 思考：") || line.hasPrefix("💭 思考:") {
                let body = line.replacingOccurrences(of: "💭 思考：", with: "").replacingOccurrences(of: "💭 思考:", with: "")
                if containsCJK(body) {
                    out.append(String(line.prefix(200)))
                }
                idx += 1
                continue
            }
            out.append(String(line.prefix(200)))
            idx += 1
        }
        return out
    }

    private func fetchRunLogsIfEmpty(runId: String) async {
        guard logStorageByRunId[runId]?.isEmpty ?? true else { return }
        guard let resp: [String: AnyCodable] = await requestJSON(path: "/api/runs/\(runId)/logs"),
              let rawLogs = resp["logs"]?.value as? [[String: Any]], !rawLogs.isEmpty else { return }
        var items: [LiveLogItem] = []
        items.reserveCapacity(min(40, rawLogs.count))
        for entry in rawLogs.suffix(60) {
            guard let rawText = entry["text"] as? String else { continue }
            let humanized = Self.humanizeIslandLogLines(rawText)
            guard !humanized.isEmpty else { continue }
            let stage = IslandStageInfo.from(entry["stageId"] as? String).shortCode
            let stream = entry["stream"] as? String ?? "stdout"
            let baseId = (entry["id"] as? String) ?? UUID().uuidString
            let ts = (entry["timestamp"] as? String) ?? ""
            for (lineIdx, normalized) in humanized.enumerated() {
                let item = LiveLogItem(
                    id: lineIdx == 0 ? baseId : "\(baseId)#\(lineIdx)",
                    timestamp: ts,
                    stageCode: stage,
                    text: normalized,
                    tone: classifyLogTone(text: normalized, stream: stream)
                )
                if let prev = items.last, prev.stageCode == stage {
                    if prev.text == normalized { continue }
                    if prev.text.hasPrefix("⏳") && (normalized.hasPrefix("⏳") || normalized.hasPrefix("📄") || normalized.hasPrefix("✎") || normalized.hasPrefix("✓")) {
                        items[items.count - 1] = item
                        continue
                    }
                }
                items.append(item)
            }
        }
        if items.count > 40 { items.removeFirst(items.count - 40) }
        if !items.isEmpty && (logStorageByRunId[runId]?.isEmpty ?? true) {
            logStorageByRunId[runId] = items
            if isIslandExpandedVisible {
                logsByRunId[runId] = items
                rebuildActiveItems()
            }
        }
    }

    func dismissFinishedItem(runId: String) {
        recentlyFinishedRuns.remove(runId)
        dismissedInterruptedRuns.insert(runId)
        if focusedRunId == runId {
            focusedRunId = nil
            focusedProjectId = nil
        }
        rebuildActiveItems()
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
            setActionFeedback(DesktopL10n.t("审批请求失败，请打开主窗口重试", "Approval failed — please retry in workspace"))
            return false
        }
        if action == "approve" {
            setActionFeedback(DesktopL10n.t("已批准放行，流水线继续推进", "Approved — pipeline continuing"))
        } else if action == "reject" {
            setActionFeedback(DesktopL10n.t("已终止当前流水线并保留快照", "Pipeline stopped — snapshot preserved"))
        } else {
            setActionFeedback(DesktopL10n.t("已提交修改方向，流水线继续推进", "Revision sent — pipeline resuming"))
        }
        await refreshRunDetail(runId: runId)
        return true
    }

    func resumeRun(runId: String) async -> Bool {
        actionBusy = true
        defer { actionBusy = false }
        dismissedInterruptedRuns.remove(runId)
        guard let _: [String: AnyCodable] = await requestJSON(
            path: "/api/runs/\(runId)/resume",
            method: "POST",
            body: [:]
        ) else {
            setActionFeedback(DesktopL10n.t("断点续跑失败，请打开主窗口重试", "Resume failed — please retry in workspace"))
            return false
        }
        setActionFeedback(DesktopL10n.t("已从断点恢复执行", "Resumed from checkpoint"))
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
        recentlyFinishedRuns.remove(runId)
        await refreshRunDetail(runId: runId)
        updateClockTimerState()
    }

    func openLivePreview(projectId: String, runId: String) {
        onOpenMainWindow?(projectId, runId, "files", "preview")
    }

    func openDesignPrototype(projectId: String, runId: String) {
        onOpenMainWindow?(projectId, runId, "files", "prototype")
    }

    private static func deriveQuickProjectName(from raw: String) -> String {
        var cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let prefixes = ["帮我开发一个", "帮我做一个", "请帮我做", "开发一个", "构建一个", "设计一个", "实现一个", "做一个", "帮我", "我想", "请"]
        var stripped = true
        while stripped {
            stripped = false
            for p in prefixes where cleaned.hasPrefix(p) && cleaned.count > p.count + 1 {
                cleaned = String(cleaned.dropFirst(p.count)).trimmingCharacters(in: .whitespaces)
                stripped = true
            }
        }
        if let cut = cleaned.firstIndex(where: { "，。！？、；：,.!?;:\n".contains($0) }) {
            let head = String(cleaned[..<cut]).trimmingCharacters(in: .whitespaces)
            if head.count >= 2 { cleaned = head }
        }
        let clipped = String(cleaned.prefix(18)).trimmingCharacters(in: .whitespacesAndNewlines)
        return clipped.isEmpty ? DesktopL10n.t("新建工程项目", "New Project") : clipped
    }

    func quickCreateProject(requirement: String, terminal: QuickTerminalKind) async -> Bool {
        let trimmed = requirement.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        actionBusy = true
        defer { actionBusy = false }
        let body: [String: Any] = [
            "name": Self.deriveQuickProjectName(from: trimmed),
            "requirement": terminal.normalizedRequirement(from: trimmed),
            "requestedProfileId": terminal.requestedProfileId,
            "autoStart": true,
        ]
        guard let resp: [String: AnyCodable] = await requestJSON(path: "/api/projects", method: "POST", body: body) else {
            setActionFeedback(DesktopL10n.t("创建失败，请检查模型配置", "Creation failed — check model settings"))
            return false
        }
        let createdProjectId = (resp["project"]?.value as? [String: Any])?["id"] as? String
        let createdRunId = (resp["run"]?.value as? [String: Any])?["id"] as? String
        await refreshProjects()
        if let createdRunId {
            selectedRunId = createdRunId
        }
        if let createdProjectId, let createdRunId {
            onOpenMainWindow?(createdProjectId, createdRunId, "logs", nil)
        }
        setActionFeedback(DesktopL10n.t("已创建并启动全自动流水线", "Project created & pipeline started"))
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
                  let image = await Self.decodeDownsampledThumbnail(data: data, maxPixelSize: 880) else { continue }
            // Keep bounded LRU cache of at most 6 downsampled thumbnails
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

    nonisolated private static func decodeDownsampledThumbnail(data: Data, maxPixelSize: Int) async -> NSImage? {
        await Task.detached(priority: .utility) {
            let srcOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
            guard let src = CGImageSourceCreateWithData(data as CFData, srcOpts as CFDictionary) else {
                return NSImage(data: data)
            }
            let thumbOpts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
            ]
            guard let cgImg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) else {
                return NSImage(data: data)
            }
            return NSImage(cgImage: cgImg, size: NSSize(width: cgImg.width, height: cgImg.height))
        }.value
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
        if status == "running" || status == "queued" {
            dismissedInterruptedRuns.remove(runId)
        }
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
                gateDigest: detail.gateDigest,
                hasDesignPrototype: detail.hasDesignPrototype, livePreview: detail.livePreview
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
        rebuildActiveItems()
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
                gateDigest: detail.gateDigest,
                hasDesignPrototype: detail.hasDesignPrototype, livePreview: detail.livePreview
            )
        }
        if stageStatus == "running" {
            patchRunStatusInMemory(runId: runId, projectId: projectId, status: "running", currentStage: stageId)
        } else {
            rebuildActiveItems()
        }
    }

    func seedFixtureForTesting(projectsJSON: String, runDetailJSON: String) {
        if let pData = projectsJSON.data(using: .utf8),
           let resp = try? JSONDecoder().decode(ProjectsResponseDTO.self, from: pData) {
            projects = resp.projects
        }
        if let dData = runDetailJSON.data(using: .utf8),
           let detail = try? JSONDecoder().decode(RunDetailDTO.self, from: dData) {
            runDetailsById[detail.run.id] = detail
        }
        rebuildActiveItems()
        selectedRunId = activeItems.first?.id
        updateClockTimerState()
    }

    func replayStreamPayloadForTesting(_ json: String, skipServerSync: Bool = true) {
        if skipServerSync {
            refreshDebounceTasks.values.forEach { $0.cancel() }
            refreshDebounceTasks.removeAll()
        }
        handleStreamPayload(json, skipServerSync: skipServerSync)
    }

    private func handleStreamPayload(_ json: String, skipServerSync: Bool = false) {
        guard let data = json.data(using: .utf8),
              let env = try? JSONDecoder().decode(StreamEventEnvelope.self, from: data) else { return }

        switch env.type {
        case "log_chunk":
            if let entry = env.data?["entry"]?.value as? [String: Any],
               let rawText = entry["text"] as? String {
                let stage = IslandStageInfo.from(entry["stageId"] as? String).shortCode
                let humanized = Self.humanizeIslandLogLines(rawText)
                if !humanized.isEmpty && isIslandExpandedVisible {
                    let nowUp = ProcessInfo.processInfo.systemUptime
                    if nowUp - lastMascotPulseUptime >= 2.40 {
                        lastMascotPulseUptime = nowUp
                        mascotPulseToken &+= 1
                    }
                }
                let stream = entry["stream"] as? String ?? "stdout"
                let baseId = (entry["id"] as? String) ?? UUID().uuidString
                let ts = (entry["timestamp"] as? String) ?? ""
                for (lineIdx, normalized) in humanized.enumerated() {
                    let item = LiveLogItem(
                        id: lineIdx == 0 ? baseId : "\(baseId)#\(lineIdx)",
                        timestamp: ts,
                        stageCode: stage,
                        text: normalized,
                        tone: classifyLogTone(text: normalized, stream: stream)
                    )
                    enqueueLog(runId: env.runId, item: item)
                }
            }
        case "gate_created":
            patchRunStatusInMemory(runId: env.runId, projectId: env.projectId, status: "waiting_gate", currentStage: nil)
            guard !skipServerSync else { return }
            Task {
                if !self.projects.contains(where: { $0.latestRunId == env.runId }) {
                    await self.refreshProjects()
                } else {
                    await self.refreshRunDetail(runId: env.runId)
                }
                if let item = self.activeItems.first(where: { $0.id == env.runId }),
                   let gid = item.pendingGate?.id,
                   self.knownAlertedGates.insert(gid).inserted {
                    self.selectedRunId = env.runId
                    self.onGateCreated?(item)
                }
            }
        case "run_updated":
            let st = env.data?["status"]?.value as? String ?? ""
            let nextStage = env.data?["currentStage"]?.value as? String
            if !st.isEmpty && st != "deleted" {
                patchRunStatusInMemory(runId: env.runId, projectId: env.projectId, status: st, currentStage: nextStage)
            }
            guard !skipServerSync else { return }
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
            if !skipServerSync {
                scheduleRunRefresh(runId: env.runId)
            }
        case "gate_resolved", "repair_recorded":
            if !skipServerSync {
                scheduleRunRefresh(runId: env.runId)
            }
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
           let lastExisting = logStorageByRunId[runId]?.last,
           lastExisting.stageCode == item.stageCode && lastExisting.text == item.text {
            return
        }
        pendingLogs[runId, default: []].append(item)
        guard logFlushTask == nil else { return }
        // 200ms coalescing; only publishes to SwiftUI when expanded so collapsed pill burns 0% view diff CPU
        logFlushTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 200_000_000)
            guard let self else { return }
            var changedVisible = false
            for (rid, batch) in self.pendingLogs {
                var existing = self.logStorageByRunId[rid] ?? []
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
                self.logStorageByRunId[rid] = existing
                if self.isIslandExpandedVisible {
                    self.logsByRunId[rid] = existing
                    changedVisible = true
                }
            }
            self.pendingLogs.removeAll()
            self.logFlushTask = nil
            if changedVisible {
                self.rebuildActiveItems()
            }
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
