import Foundation
import SwiftUI

// MARK: - Stage Metadata & Palette

enum IslandStageInfo: String, CaseIterable, Identifiable {
    case s1 = "S1_PRD_STACK"
    case s2 = "S2_ARCH_DB"
    case s3 = "S3_TASKS_TESTS"
    case s4 = "S4_BUILD_HEAL"
    case s5 = "S5_STAGE_VERIFY"
    case s6 = "S6_DEPLOY_VERIFY"

    var id: String { rawValue }

    var index: Int {
        switch self {
        case .s1: return 0
        case .s2: return 1
        case .s3: return 2
        case .s4: return 3
        case .s5: return 4
        case .s6: return 5
        }
    }

    var shortCode: String { "S\(index + 1)" }

    @MainActor
    var shortLabel: String {
        switch self {
        case .s1: return "PRD"
        case .s2: return DesktopL10n.t("设计", "Design")
        case .s3: return DesktopL10n.t("契约", "Spec")
        case .s4: return DesktopL10n.t("编码", "Code")
        case .s5: return DesktopL10n.t("验收", "Verify")
        case .s6: return DesktopL10n.t("发布", "Ship")
        }
    }

    @MainActor
    var activeVerb: String {
        switch self {
        case .s1: return DesktopL10n.t("拆解需求与技术选型", "Analyzing requirements & stack")
        case .s2: return DesktopL10n.t("构思视觉与冻结架构", "Crafting design & architecture")
        case .s3: return DesktopL10n.t("生成红灯测试与剧本", "Generating red-green tests")
        case .s4: return DesktopL10n.t("模块化编码与自愈", "Building modules & self-healing")
        case .s5: return DesktopL10n.t("四维安全/性能/视觉验收", "4D security, perf & visual QA")
        case .s6: return DesktopL10n.t("准备交付与健康核验", "Preparing release & health check")
        }
    }

    var accent: Color {
        switch self {
        case .s1: return Color(red: 0.44, green: 0.68, blue: 1.00) // crisp sky blue
        case .s2: return Color(red: 0.72, green: 0.56, blue: 0.99) // refined lavender
        case .s3: return Color(red: 0.99, green: 0.72, blue: 0.30) // warm amber
        case .s4: return Color(red: 0.98, green: 0.62, blue: 0.28) // forge orange
        case .s5: return Color(red: 0.26, green: 0.85, blue: 0.80) // crisp cyan
        case .s6: return Color(red: 0.28, green: 0.84, blue: 0.55) // emerald
        }
    }

    static func from(_ raw: String?) -> IslandStageInfo {
        guard let raw, let found = IslandStageInfo(rawValue: raw) else { return .s1 }
        return found
    }
}

// MARK: - Mascot & Island Modes

enum MascotMood: Equatable {
    case sleeping
    case paused
    case thinking
    case forging
    case inspecting
    case waitingGate
    case celebrating
    case alert

    var accentColor: Color {
        switch self {
        case .sleeping: return Color.white.opacity(0.42)
        case .paused: return Color(red: 0.96, green: 0.68, blue: 0.28)
        case .thinking: return Color(red: 0.55, green: 0.74, blue: 1.00)
        case .forging: return Color(red: 1.00, green: 0.66, blue: 0.28)
        case .inspecting: return Color(red: 0.26, green: 0.86, blue: 0.82)
        case .waitingGate: return Color(red: 1.00, green: 0.74, blue: 0.24)
        case .celebrating: return Color(red: 0.28, green: 0.86, blue: 0.56)
        case .alert: return Color(red: 1.00, green: 0.38, blue: 0.42)
        }
    }

    @MainActor
    var caption: String {
        switch self {
        case .sleeping: return DesktopL10n.t("休眠待命中", "Standing by")
        case .paused: return DesktopL10n.t("已暂停 · 可续跑", "Paused · Resumable")
        case .thinking: return DesktopL10n.t("灵感构思中", "Thinking")
        case .forging: return DesktopL10n.t("正在锻造源码", "Forging code")
        case .inspecting: return DesktopL10n.t("实机验收巡检", "Verifying live")
        case .waitingGate: return DesktopL10n.t("等你一键拍板", "Awaiting approval")
        case .celebrating: return DesktopL10n.t("全绿交付完成", "All green")
        case .alert: return DesktopL10n.t("需要留意异常", "Attention needed")
        }
    }
}

enum IslandPresentationMode: Equatable {
    case dormant
    case compact
    case expanded
    case deepExpanded
    case quickCapture
}

enum IslandDeepTab: String, CaseIterable, Identifiable {
    case overview = "overview"
    case logs = "logs"
    case gateDetail = "details"

    var id: String { rawValue }

    @MainActor
    var label: String {
        switch self {
        case .overview: return DesktopL10n.t("概览", "Overview")
        case .logs: return DesktopL10n.t("日志", "Logs")
        case .gateDetail: return DesktopL10n.t("详情", "Details")
        }
    }
}

enum QuickTerminalKind: String, CaseIterable, Identifiable {
    case web
    case miniprogram
    case mobile
    case api

    var id: String { rawValue }

    @MainActor
    var label: String {
        switch self {
        case .web: return "Web"
        case .miniprogram: return DesktopL10n.t("小程序", "MiniApp")
        case .mobile: return "App"
        case .api: return "API"
        }
    }

    var requestedProfileId: String {
        switch self {
        case .web: return "web-fullstack"
        case .miniprogram: return "auto"
        case .mobile: return "mobile-expo"
        case .api: return "api-service"
        }
    }

    @MainActor
    func normalizedRequirement(from raw: String) -> String {
        let lower = raw.lowercased()
        switch self {
        case .miniprogram:
            let hasHint = raw.contains("小程序") || raw.contains("微信") || lower.contains("taro") || lower.contains("uniapp") || lower.contains("miniprogram")
            return hasHint ? raw : DesktopL10n.t("微信小程序：", "WeChat Mini-Program: ") + raw
        case .mobile:
            let hasHint = lower.contains("app") || lower.contains("ios") || lower.contains("android") || raw.contains("移动端") || lower.contains("flutter")
            return hasHint ? raw : DesktopL10n.t("原生移动 App：", "Mobile App: ") + raw
        case .web, .api:
            return raw
        }
    }
}

enum IslandDisplayPolicy: String, CaseIterable {
    case followActiveScreen
    case primaryScreen
    case hidden

    @MainActor
    var label: String {
        switch self {
        case .followActiveScreen: return DesktopL10n.t("跟随当前活跃屏幕", "Follow active display")
        case .primaryScreen: return DesktopL10n.t("固定显示在主屏幕", "Pin to primary display")
        case .hidden: return DesktopL10n.t("暂时隐藏灵动岛", "Hide Dynamic Island")
        }
    }
}

enum IslandAlertTone: Equatable {
    case none
    case gate
    case success
    case error

    var color: Color {
        switch self {
        case .none: return .clear
        case .gate: return Color(red: 1.00, green: 0.72, blue: 0.22)
        case .success: return Color(red: 0.26, green: 0.86, blue: 0.56)
        case .error: return Color(red: 1.00, green: 0.36, blue: 0.40)
        }
    }
}

// MARK: - API DTOs (tolerant decoding so optional fields never crash)

struct ProjectsResponseDTO: Decodable {
    let projects: [ProjectDTO]
}

struct ProjectDTO: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let slug: String?
    let requirement: String?
    let status: String
    let latestRunId: String?
    let resolvedProfileId: String?
    let requestedProfileId: String?
    let workspacePath: String?
    let updatedAt: String?
}

struct RunDetailDTO: Decodable {
    let run: RunDTO
    let stages: [StageDTO]?
    let gates: [GateDTO]?
    let qualityScorecard: QualityReportDTO?
    let verificationReport: VerificationReportDTO?
    let gateDigest: GateDigestDTO?
    let hasDesignPrototype: Bool?
    let livePreview: LivePreviewDTO?
}

struct RunDTO: Decodable, Identifiable, Equatable {
    let id: String
    let projectId: String
    let iterationNo: Int?
    let status: String
    let currentStage: String?
    let startedAt: String?
    let finishedAt: String?
    let errorMessage: String?
    let estimatedCostUsd: Double?
    let durationMs: Double?
}

struct StageDTO: Decodable, Identifiable, Equatable {
    var id: String { stageId }
    let stageId: String
    let status: String
    let summary: String?
    let startedAt: String?
    let finishedAt: String?
}

struct GateDTO: Decodable, Identifiable, Equatable {
    let id: String
    let runId: String
    let stageId: String
    let gateKey: String
    let status: String
    let title: String
    let description: String
    let escalationOptions: [EscalationOptionDTO]?
}

struct EscalationOptionDTO: Decodable, Identifiable, Equatable {
    let id: String
    let label: String
    let labelEn: String?
    let description: String?
    let descriptionEn: String?
    let recommended: Bool?
    let action: String
    let note: String?

    @MainActor
    var localizedLabel: String {
        if DesktopL10n.shared.locale == .en,
           let en = labelEn?.trimmingCharacters(in: .whitespacesAndNewlines),
           !en.isEmpty {
            return en
        }
        return label
    }
}

struct DestructiveSqlFindingDTO: Decodable, Equatable {
    let file: String?
    let rule: String?
    let detail: String?
}

struct DeliveryPackDTO: Decodable, Equatable {
    let changedFilesSample: [String]?
    let riskNotes: [String]?
}

struct ReleaseSummaryDTO: Decodable, Equatable {
    let codeReviewSummary: String?
    let deliveryPack: DeliveryPackDTO?
}

struct TaskSliceDigestDTO: Decodable, Equatable {
    let id: String
    let title: String?
    let scope: String?
}

struct GateDigestDTO: Decodable, Equatable {
    let prdExcerpt: String?
    let archExcerpt: String?
    let uxCompletions: [String]?
    let autoAssumptions: [String]?
    let taskSlices: [TaskSliceDigestDTO]?
    let escalationOptions: [EscalationOptionDTO]?
    let destructiveSqlFindings: [DestructiveSqlFindingDTO]?
    let releaseSummary: ReleaseSummaryDTO?
    // Legacy optional aliases for tolerance
    let headline: String?
    let summary: String?
    let highlights: [String]?
    let risks: [String]?
    let deliverables: [String]?

    var displaySummary: String? {
        if let h = headline?.trimmingCharacters(in: .whitespacesAndNewlines), !h.isEmpty { return h }
        if let s = summary?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty { return s }
        if let r = releaseSummary?.codeReviewSummary?.trimmingCharacters(in: .whitespacesAndNewlines), !r.isEmpty { return r }
        if let p = prdExcerpt?.trimmingCharacters(in: .whitespacesAndNewlines), !p.isEmpty { return p }
        if let a = archExcerpt?.trimmingCharacters(in: .whitespacesAndNewlines), !a.isEmpty { return a }
        return nil
    }

    var displayHighlights: [String] {
        if let highlights, !highlights.isEmpty { return highlights }
        var out: [String] = []
        if let ux = uxCompletions { out.append(contentsOf: ux) }
        if let assumptions = autoAssumptions { out.append(contentsOf: assumptions) }
        return out
    }

    var displayRisks: [String] {
        if let risks, !risks.isEmpty { return risks }
        var out: [String] = []
        if let notes = releaseSummary?.deliveryPack?.riskNotes { out.append(contentsOf: notes) }
        if let findings = destructiveSqlFindings {
            out.append(contentsOf: findings.compactMap { f in
                let parts = [f.rule, f.file, f.detail].compactMap { $0 }.filter { !$0.isEmpty }
                return parts.isEmpty ? nil : parts.joined(separator: " · ")
            })
        }
        return out
    }

    var displayDeliverables: [String] {
        if let deliverables, !deliverables.isEmpty { return deliverables }
        return releaseSummary?.deliveryPack?.changedFilesSample ?? []
    }
}

struct QualityReportDTO: Decodable, Equatable {
    let passed: Bool?
    let overallScore: Int?
    let codeQualityScore: Int?
    let acCoveragePercent: Int?
    let productReadinessScore: Int?
    let specAcIds: [String]?
    let coveredAcIds: [String]?
    let missingAcIds: [String]?
}

struct VerificationReportDTO: Decodable, Equatable {
    let passed: Bool?
    let overallScore: Int?
    let dimensions: VerificationDimensionsDTO?
}

struct VerificationDimensionsDTO: Decodable, Equatable {
    let uiContract: DimensionScoreDTO?
    let securityDast: DimensionScoreDTO?
    let networkResilience: DimensionScoreDTO?
    let performanceBaseline: DimensionScoreDTO?
}

struct DimensionScoreDTO: Decodable, Equatable {
    let passed: Bool?
    let score: Int?
}

struct LivePreviewDTO: Decodable, Equatable {
    let previewUrl: String?
    let url: String?
    let active: Bool?
    let status: String?

    var effectiveURL: String? {
        if let p = previewUrl, !p.isEmpty { return p }
        if let u = url, !u.isEmpty { return u }
        return nil
    }
}

struct LiveLogItem: Identifiable, Equatable {
    enum Tone: Equatable {
        case info, success, warning, error
        var color: Color {
            switch self {
            case .info: return Color.white.opacity(0.66)
            case .success: return Color(red: 0.30, green: 0.86, blue: 0.58)
            case .warning: return Color(red: 1.00, green: 0.74, blue: 0.28)
            case .error: return Color(red: 1.00, green: 0.42, blue: 0.46)
            }
        }
    }

    let id: String
    let timestamp: String
    let stageCode: String
    let text: String
    let tone: Tone
}

struct ActiveIslandItem: Identifiable, Equatable {
    let project: ProjectDTO
    let run: RunDTO
    let stages: [StageDTO]
    let pendingGate: GateDTO?
    let gateDigest: GateDigestDTO?
    let quality: QualityReportDTO?
    let verification: VerificationReportDTO?
    let hasDesignPrototype: Bool
    let livePreviewURL: String?
    let logs: [LiveLogItem]

    var id: String { run.id }

    var currentStageInfo: IslandStageInfo {
        IslandStageInfo.from(run.currentStage ?? pendingGate?.stageId)
    }

    var completedStageCount: Int {
        if isCompleted { return 6 }
        return min(6, stages.filter { $0.status == "completed" }.count)
    }

    var isRunning: Bool {
        run.status == "running" || run.status == "queued"
    }

    var isWaitingGate: Bool {
        pendingGate != nil || run.status == "waiting_gate"
    }

    var isInterrupted: Bool {
        run.status == "interrupted"
    }

    var isCompleted: Bool {
        run.status == "completed"
    }

    var isFailed: Bool {
        run.status == "failed"
    }

    var isAppReadyForPreview: Bool {
        if isCompleted || livePreviewURL != nil { return true }
        if currentStageInfo == .s5 || currentStageInfo == .s6 { return true }
        return stages.contains(where: { $0.stageId == "S4_BUILD_HEAL" && $0.status == "completed" })
    }

    var effectiveEscalationOptions: [EscalationOptionDTO] {
        if let opts = pendingGate?.escalationOptions, !opts.isEmpty { return opts }
        if let opts = gateDigest?.escalationOptions, !opts.isEmpty { return opts }
        return []
    }

    var mood: MascotMood {
        if isWaitingGate { return .waitingGate }
        if isFailed { return .alert }
        if isCompleted { return .celebrating }
        if isInterrupted { return .paused }
        if isRunning {
            switch currentStageInfo {
            case .s1, .s2: return .thinking
            case .s3, .s4: return .forging
            case .s5: return .inspecting
            case .s6: return .celebrating
            }
        }
        return .sleeping
    }
}

struct StreamEventEnvelope: Decodable {
    let type: String
    let projectId: String
    let runId: String
    let timestamp: String?
    let data: [String: AnyCodable]?
}

struct AnyCodable: Decodable {
    let value: Any

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { value = NSNull() }
        else if let b = try? c.decode(Bool.self) { value = b }
        else if let i = try? c.decode(Int.self) { value = i }
        else if let d = try? c.decode(Double.self) { value = d }
        else if let s = try? c.decode(String.self) { value = s }
        else if let arr = try? c.decode([AnyCodable].self) { value = arr.map { $0.value } }
        else if let dict = try? c.decode([String: AnyCodable].self) { value = dict.mapValues { $0.value } }
        else { value = NSNull() }
    }
}
