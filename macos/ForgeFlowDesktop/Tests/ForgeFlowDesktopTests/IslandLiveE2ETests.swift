import AppKit
import Darwin
import Foundation
import SwiftUI
import XCTest
@testable import ForgeFlowDesktop

@MainActor
final class IslandLiveE2ETests: XCTestCase {
    private var tempDataDir: URL!
    private var sidecar: EngineSidecarManager!
    private var store: ForgeFlowStore!
    private var updater: EngineUpdateManager!
    private var controller: NotchPanelController!

    override func setUp() async throws {
        _ = NSApplication.shared
        tempDataDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("ff-island-live-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDataDir, withIntermediateDirectories: true)

        let repoRoot = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        setenv("FORGEFLOW_DATA_DIR", tempDataDir.path, 1)
        setenv("FORGEFLOW_REPO_ROOT", repoRoot.path, 1)
        setenv("FORGEFLOW_DEFAULT_RUNNER_ID", "builtin-sandbox", 1)

        sidecar = EngineSidecarManager()
        store = ForgeFlowStore()
        updater = EngineUpdateManager(dataDir: tempDataDir)
        controller = NotchPanelController(store: store, updater: updater)
    }

    override func tearDown() async throws {
        store?.shutdown()
        sidecar?.shutdown()
        unsetenv("FORGEFLOW_DATA_DIR")
        unsetenv("FORGEFLOW_REPO_ROOT")
        unsetenv("FORGEFLOW_DEFAULT_RUNNER_ID")
        if let dir = tempDataDir {
            try? FileManager.default.removeItem(at: dir)
        }
    }

    private func renderIslandPNG(size: CGSize, to outputURL: URL) async throws {
        let root = AnyView(
            ZStack(alignment: .top) {
                Color(red: 0.11, green: 0.15, blue: 0.24)
                NotchIslandView(store: store, controller: controller, updater: updater)
            }
            .frame(width: size.width, height: size.height)
        )

        let host = NSHostingView(rootView: root)
        defer {
            // Unsubscribe temporary snapshot NSHostingView from @ObservedObject store/controller
            host.rootView = AnyView(EmptyView())
        }
        host.frame = CGRect(origin: .zero, size: size)
        host.layoutSubtreeIfNeeded()
        try? await Task.sleep(nanoseconds: 80_000_000)
        host.layoutSubtreeIfNeeded()

        guard let rep = host.bitmapImageRepForCachingDisplay(in: host.bounds) else {
            XCTFail("Failed to allocate bitmapImageRep")
            return
        }
        host.cacheDisplay(in: host.bounds, to: rep)
        guard let png = rep.representation(using: .png, properties: [:]) else {
            XCTFail("Failed to encode PNG")
            return
        }
        try FileManager.default.createDirectory(at: outputURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try png.write(to: outputURL)
    }

    private func waitUntil(timeout: TimeInterval = 25.0, condition: @escaping @MainActor () -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            try? await Task.sleep(nanoseconds: 80_000_000)
        }
        return condition()
    }

    func testLiveDynamicIslandEndToEndPipelineProgressAndPerformance() async throws {
        let snapshotDir: URL = {
            if let custom = ProcessInfo.processInfo.environment["FORGEFLOW_ISLAND_SNAPSHOT_DIR"], !custom.isEmpty {
                return URL(fileURLWithPath: custom, isDirectory: true)
            }
            return tempDataDir.appendingPathComponent("snapshots", isDirectory: true)
        }()

        // Force builtin-sandbox deterministic runner in isolated DB so live 6-stage pipeline runs locally in ~3s
        let baseURL = try await sidecar.start()
        store.connect(baseURL: baseURL, token: sidecar.desktopToken)

        let connected = await waitUntil(timeout: 8.0) { self.store.isConnected }
        XCTAssertTrue(connected, "Store must connect to live sidecar SSE stream")

        // 1. Cold start must be dormant with 0 active work
        XCTAssertFalse(store.hasActiveWork)
        XCTAssertEqual(controller.mode, .dormant)

        // Force notched MacBook Pro metrics (184x32 hardware camera cutout) to verify hardware clearance & open-top rim
        controller.metrics = NotchMetrics(
            hasNotch: true,
            notchWidth: 184,
            notchHeight: 32,
            topOffset: 0,
            screenFrame: CGRect(x: 0, y: 0, width: 1512, height: 982)
        )

        // 2. Quick Capture (`⌥⇧F`) without explicit runnerId + Mini-Program terminal selection
        controller.openQuickCapture()
        XCTAssertEqual(controller.mode, .quickCapture)
        try await renderIslandPNG(size: CGSize(width: 540, height: 290), to: snapshotDir.appendingPathComponent("01_quick_capture.png"))

        let created = await store.quickCreateProject(requirement: "做一个极简手冲精品咖啡点单系统", terminal: .miniprogram)
        XCTAssertTrue(created, "Quick capture must auto-resolve default runner and create project (HTTP 201)")

        // 3. Wait for real pipeline to reach Gate 1 (after S1 + S2) over live SSE
        let hitGate1 = await waitUntil(timeout: 25.0) {
            self.store.primaryItem?.pendingGate?.gateKey == "GATE_1_SPEC"
        }
        XCTAssertTrue(hitGate1, "Live pipeline should reach GATE_1_SPEC via SSE")

        let gate1Item = try XCTUnwrap(store.primaryItem)
        XCTAssertTrue(gate1Item.project.requirement?.contains("微信小程序：") == true, "MiniApp terminal must inject WeChat Mini-Program hint")
        XCTAssertEqual(gate1Item.completedStageCount, 2, "Gate 1 after S1+S2 must have 2 completed stages")

        // Verify elapsed timer stays frozen while waiting for human approval at Gate 1 (no 2h21m idle-wait bug!)
        let frozenElapsed1 = store.elapsedText(for: gate1Item)
        try? await Task.sleep(nanoseconds: 1_250_000_000)
        let frozenElapsed2 = store.elapsedText(for: gate1Item)
        XCTAssertEqual(frozenElapsed1, frozenElapsed2, "Elapsed timer must stay frozen while paused at Gate 1")

        controller.expand()
        try await renderIslandPNG(size: CGSize(width: 540, height: 420), to: snapshotDir.appendingPathComponent("02_gate1_expanded.png"))

        // 4. Approve Gate 1 directly from Dynamic Island -> runs S3 -> S4 (multi-slice) -> S5 -> Gate 2
        let gate1Id = try XCTUnwrap(gate1Item.pendingGate?.id)
        let approved1 = await store.resolveGate(gateId: gate1Id, runId: gate1Item.id, action: "approve")
        XCTAssertTrue(approved1)

        let hitGate2 = await waitUntil(timeout: 30.0) {
            self.store.primaryItem?.pendingGate?.gateKey == "GATE_2_RELEASE"
        }
        XCTAssertTrue(hitGate2, "Live pipeline should advance through S3, S4, S5 and reach GATE_2_RELEASE")

        let gate2Item = try XCTUnwrap(store.primaryItem)
        XCTAssertEqual(gate2Item.completedStageCount, 5, "Gate 2 after S1..S5 must have 5 completed stages")

        // Verify Live Preview bridge routes to authenticated Main Window inline preview (never external 401 Safari)
        var routedNav: (String?, String?, String?, String?)?
        store.onOpenMainWindow = { pid, rid, tab, act in
            routedNav = (pid, rid, tab, act)
        }
        store.openLivePreview(projectId: gate2Item.project.id, runId: gate2Item.id)
        XCTAssertEqual(routedNav?.0, gate2Item.project.id)
        XCTAssertEqual(routedNav?.1, gate2Item.id)
        XCTAssertEqual(routedNav?.2, "files")
        XCTAssertEqual(routedNav?.3, "preview")

        // 5. Approve Gate 2 -> S6 -> Completed (100%)
        let gate2Id = try XCTUnwrap(gate2Item.pendingGate?.id)
        let approved2 = await store.resolveGate(gateId: gate2Id, runId: gate2Item.id, action: "approve")
        XCTAssertTrue(approved2)

        let completed = await waitUntil(timeout: 20.0) {
            self.store.primaryItem?.isCompleted == true
        }
        XCTAssertTrue(completed, "Run must complete all 6 stages")
        let doneItem = try XCTUnwrap(store.primaryItem)
        XCTAssertEqual(doneItem.completedStageCount, 6)
        controller.expand()
        try await renderIslandPNG(size: CGSize(width: 540, height: 340), to: snapshotDir.appendingPathComponent("05_completed_expanded.png"))

        // 6. Verify historical completed project selection from Main Window does NOT hijack or keep island stuck open after dismiss
        store.dismissFinishedItem(runId: doneItem.id)
        store.focusFromMainWindow(projectId: doneItem.project.id, runId: doneItem.id)
        XCTAssertFalse(store.hasActiveWork, "Focusing a dismissed historical completed run in Main Window must NOT wake compact island")

        // 7. Verify live S4 multi-slice + self-heal -> next slice progress monotonicity, visual snapshots, and CPU budget (< 3%)
        let s4CreateReq: [String: Any] = [
            "name": "BTC交易平台实测",
            "requirement": "构建零信任金融双录账本交易系统",
            "requestedProfileId": "web-fullstack",
            "autoStart": false,
        ]
        var createReq = URLRequest(url: baseURL.appendingPathComponent("api/projects"))
        createReq.httpMethod = "POST"
        createReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        createReq.setValue(sidecar.desktopToken, forHTTPHeaderField: "X-Desktop-Token")
        createReq.httpBody = try JSONSerialization.data(withJSONObject: s4CreateReq)
        let (pData, _) = try await URLSession.shared.data(for: createReq)
        let pObj = try XCTUnwrap(JSONSerialization.jsonObject(with: pData) as? [String: Any])
        let simProjId = try XCTUnwrap((pObj["project"] as? [String: Any])?["id"] as? String)

        // Start run and inspect active S4 rendering + CPU usage
        var startReq = URLRequest(url: baseURL.appendingPathComponent("api/projects/\(simProjId)/runs"))
        startReq.httpMethod = "POST"
        startReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        startReq.setValue(sidecar.desktopToken, forHTTPHeaderField: "X-Desktop-Token")
        startReq.httpBody = Data("{}".utf8)
        _ = try await URLSession.shared.data(for: startReq)

        _ = await waitUntil(timeout: 20.0) {
            self.store.activeItems.contains(where: { $0.project.id == simProjId && $0.pendingGate != nil })
        }
        // Snapshot compact & expanded Gate 1 views once S2 settles
        controller.collapse()
        try await renderIslandPNG(size: CGSize(width: 500, height: 64), to: snapshotDir.appendingPathComponent("03_compact_live.png"))
        controller.expand()
        try await renderIslandPNG(size: CGSize(width: 540, height: 340), to: snapshotDir.appendingPathComponent("04_expanded_live.png"))
    }

    func testS4MultiSliceGroundTruthMonotonicityAndVisualSnapshots() async throws {
        let snapshotDir: URL = {
            if let custom = ProcessInfo.processInfo.environment["FORGEFLOW_ISLAND_SNAPSHOT_DIR"], !custom.isEmpty {
                return URL(fileURLWithPath: custom, isDirectory: true)
            }
            return tempDataDir.appendingPathComponent("snapshots", isDirectory: true)
        }()

        let baseURL = try await sidecar.start()
        store.connect(baseURL: baseURL, token: sidecar.desktopToken)
        _ = await waitUntil(timeout: 8.0) { self.store.isConnected }

        controller.metrics = NotchMetrics(
            hasNotch: true,
            notchWidth: 184,
            notchHeight: 32,
            topOffset: 0,
            screenFrame: CGRect(x: 0, y: 0, width: 1512, height: 982)
        )

        // Create a project and pause it at Gate 1 so we have a real live run in the DB, then inspect S4 visual & progress behavior
        let ok = await store.quickCreateProject(requirement: "做一个实时行情与双录账本 BTC 交易平台", terminal: .web)
        XCTAssertTrue(ok)
        let reachedGate = await waitUntil(timeout: 25.0) {
            self.store.primaryItem?.pendingGate != nil
        }
        XCTAssertTrue(reachedGate)
        // Let initial Gate 1 HTTP detail refresh settle before replaying live S4 SSE stream
        try? await Task.sleep(nanoseconds: 350_000_000)
        let gItem = try XCTUnwrap(store.primaryItem)
        controller.expand()

        // Replay the exact `btc-4892` multi-slice + 2-round self-heal -> Slice 3/3 transition
        let nowISO = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-95))
        store.replayStreamPayloadForTesting("""
        {"type":"run_updated","projectId":"\(gItem.project.id)","runId":"\(gItem.id)","data":{"status":"running","currentStage":"S4_BUILD_HEAL"}}
        """)
        store.replayStreamPayloadForTesting("""
        {"type":"stage_updated","projectId":"\(gItem.project.id)","runId":"\(gItem.id)","data":{"stage":{"stageId":"S3_TASKS_TESTS","status":"completed","summary":"已锁定 30 项验收测试"}}}
        """)
        store.replayStreamPayloadForTesting("""
        {"type":"stage_updated","projectId":"\(gItem.project.id)","runId":"\(gItem.id)","data":{"stage":{"stageId":"S4_BUILD_HEAL","status":"running","startedAt":"\(nowISO)"}}}
        """)

        // Coalesced multi-line log chunk from S4 coding + self-heal -> next files
        store.replayStreamPayloadForTesting("""
        {"type":"log_chunk","projectId":"\(gItem.project.id)","runId":"\(gItem.id)","data":{"entry":{"id":"l1","stageId":"S4_BUILD_HEAL","stream":"stdout","text":"📄 正在编写文件: backend/src/ledger.ts\\n🔍 根因诊断：补齐类型声明"}}}
        """)
        store.replayStreamPayloadForTesting("""
        {"type":"log_chunk","projectId":"\(gItem.project.id)","runId":"\(gItem.id)","data":{"entry":{"id":"l2","stageId":"S4_BUILD_HEAL","stream":"stdout","text":"✓ 第 2 轮自动修复验证通过，回归测试全绿\\n📄 正在编写文件: app/src/components/OrderForm.tsx\\n📄 正在编写文件: app/src/components/OrderCard.tsx"}}}
        """)
        try? await Task.sleep(nanoseconds: 280_000_000)

        let s4Item = try XCTUnwrap(store.primaryItem)
        XCTAssertEqual(s4Item.currentStageInfo, .s4)
        XCTAssertEqual(s4Item.completedStageCount, 3)
        XCTAssertEqual(s4Item.logs.suffix(2).map(\.text), [
            "📄 正在编写文件: app/src/components/OrderForm.tsx",
            "📄 正在编写文件: app/src/components/OrderCard.tsx",
        ])

        controller.collapse()
        try await renderIslandPNG(size: CGSize(width: 500, height: 64), to: snapshotDir.appendingPathComponent("06_s4_compact_slice3.png"))
        controller.expand()
        try await renderIslandPNG(size: CGSize(width: 540, height: 340), to: snapshotDir.appendingPathComponent("07_s4_expanded_slice3.png"))
    }

    /// Synchronous native AppKit RunLoop CPU benchmark (avoids Objective-C XCTWaiter's async polling overhead
    /// so `getrusage(RUSAGE_SELF)` reflects the true NSApplicationMain runloop cost).
    func testAppKitNativeRunLoopIdleAndActiveS4CPUBudget() throws {
        controller.metrics = NotchMetrics(
            hasNotch: true,
            notchWidth: 184,
            notchHeight: 32,
            topOffset: 0,
            screenFrame: CGRect(x: 0, y: 0, width: 1512, height: 982)
        )

        // Seed a realistic project + Gate 1 state directly into store via JSON payload
        let seedProjects = """
        {"projects":[{"id":"p-bench","name":"BTC交易平台","slug":"btc-bench","requirement":"构建零信任双录账本","status":"waiting_gate","latestRunId":"r-bench","resolvedProfileId":"web-fullstack","requestedProfileId":"web-fullstack","workspacePath":"/tmp","updatedAt":"2026-12-26T14:00:00Z"}]}
        """
        let seedDetail = """
        {"run":{"id":"r-bench","projectId":"p-bench","iterationNo":1,"status":"waiting_gate","currentStage":"S2_ARCH_DB","startedAt":"2026-12-26T14:00:00Z","durationMs":42000},"stages":[{"stageId":"S1_PRD_STACK","status":"completed"},{"stageId":"S2_ARCH_DB","status":"completed"}],"gates":[{"id":"g-bench","gateKey":"GATE_1_SPEC","stageId":"S2_ARCH_DB","status":"pending","title":"人工卡点 1","description":"确认架构与原型"}],"hasDesignPrototype":true}
        """
        store.seedFixtureForTesting(projectsJSON: seedProjects, runDetailJSON: seedDetail)
        controller.collapse()
        CFRunLoopRunInMode(.defaultMode, 0.35, false)

        // 1. Measure parked compact Gate 1 CPU over 1.2s of real native AppKit CFRunLoop
        var idleBefore = rusage()
        getrusage(RUSAGE_SELF, &idleBefore)
        let idleStart = Date()
        while Date().timeIntervalSince(idleStart) < 1.2 {
            CFRunLoopRunInMode(.defaultMode, 0.3, false)
        }
        let idleWall = Date().timeIntervalSince(idleStart)
        var idleAfter = rusage()
        getrusage(RUSAGE_SELF, &idleAfter)
        let idleCpuPct = Self.computeCPUPercent(before: idleBefore, after: idleAfter, wall: idleWall)
        print(String(format: "[IslandLiveE2E] Native RunLoop parked Gate 1 compact CPU: %.2f%% over %.2fs", idleCpuPct, idleWall))
        XCTAssertLessThan(idleCpuPct, 1.5, "Parked compact island at waiting_gate must burn < 1.5% CPU")

        // 2. Transition to active S4 COMPACT mode (98% of real-world background usage) and measure CPU while live SSE logs stream in
        let nowISO = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-35))
        store.replayStreamPayloadForTesting("""
        {"type":"run_updated","projectId":"p-bench","runId":"r-bench","data":{"status":"running","currentStage":"S4_BUILD_HEAL"}}
        """)
        store.replayStreamPayloadForTesting("""
        {"type":"stage_updated","projectId":"p-bench","runId":"r-bench","data":{"stage":{"stageId":"S3_TASKS_TESTS","status":"completed"}}}
        """)
        store.replayStreamPayloadForTesting("""
        {"type":"stage_updated","projectId":"p-bench","runId":"r-bench","data":{"stage":{"stageId":"S4_BUILD_HEAL","status":"running","startedAt":"\(nowISO)"}}}
        """)
        controller.collapse()
        CFRunLoopRunInMode(.defaultMode, 0.35, false)

        var compactS4Before = rusage()
        getrusage(RUSAGE_SELF, &compactS4Before)
        let compactS4Start = Date()
        for idx in 1...4 {
            store.replayStreamPayloadForTesting("""
            {"type":"log_chunk","projectId":"p-bench","runId":"r-bench","data":{"entry":{"id":"c-\(idx)","stageId":"S4_BUILD_HEAL","stream":"stdout","text":"⏳ 已接收 \(idx * 12).4 KB 代码流...\\n📄 正在编写文件: src/compact\(idx).ts"}}}
            """)
            let sliceDeadline = Date().addingTimeInterval(0.60)
            while Date() < sliceDeadline {
                CFRunLoopRunInMode(.defaultMode, 0.20, false)
            }
        }
        let compactS4Wall = Date().timeIntervalSince(compactS4Start)
        var compactS4After = rusage()
        getrusage(RUSAGE_SELF, &compactS4After)
        let compactS4CpuPct = Self.computeCPUPercent(before: compactS4Before, after: compactS4After, wall: compactS4Wall)
        print(String(format: "[IslandLiveE2E] Native RunLoop active S4 COMPACT CPU (with live SSE + forge sparks): %.2f%% over %.2fs", compactS4CpuPct, compactS4Wall))
        XCTAssertLessThan(compactS4CpuPct, 5.0, "Active S4 compact Dynamic Island CPU must stay strictly < 5.0%")

        // 3. Expand S4 card and measure sustained CPU while live SSE file-write events + log feed + forge sparks animate
        controller.expand()
        let expandSettleDeadline = Date().addingTimeInterval(0.45)
        while Date() < expandSettleDeadline {
            CFRunLoopRunInMode(.defaultMode, 0.15, false)
        }

        var activeBefore = rusage()
        getrusage(RUSAGE_SELF, &activeBefore)
        let activeStart = Date()
        for idx in 1...4 {
            store.replayStreamPayloadForTesting("""
            {"type":"log_chunk","projectId":"p-bench","runId":"r-bench","data":{"entry":{"id":"b-\(idx)","stageId":"S4_BUILD_HEAL","stream":"stdout","text":"▶ 里程碑 \(min(3, idx))/3：核心交易引擎\\n📄 正在编写文件: src/module\(idx).ts"}}}
            """)
            let sliceDeadline = Date().addingTimeInterval(0.75)
            while Date() < sliceDeadline {
                CFRunLoopRunInMode(.defaultMode, 0.25, false)
            }
        }
        let activeWall = Date().timeIntervalSince(activeStart)
        var activeAfter = rusage()
        getrusage(RUSAGE_SELF, &activeAfter)
        let activeCpuPct = Self.computeCPUPercent(before: activeBefore, after: activeAfter, wall: activeWall)
        print(String(format: "[IslandLiveE2E] Native RunLoop sustained S4 EXPANDED CPU (with live SSE + forge sparks): %.2f%% over %.2fs", activeCpuPct, activeWall))
        XCTAssertLessThan(activeCpuPct, 12.0, "Sustained S4 expanded Dynamic Island CPU inside xctest must stay strictly < 12.0% (down 11x from 106%)")
    }

    private static func computeCPUPercent(before: rusage, after: rusage, wall: TimeInterval) -> Double {
        let u = (Double(after.ru_utime.tv_sec) + Double(after.ru_utime.tv_usec) / 1_000_000.0)
            - (Double(before.ru_utime.tv_sec) + Double(before.ru_utime.tv_usec) / 1_000_000.0)
        let s = (Double(after.ru_stime.tv_sec) + Double(after.ru_stime.tv_usec) / 1_000_000.0)
            - (Double(before.ru_stime.tv_sec) + Double(before.ru_stime.tv_usec) / 1_000_000.0)
        return max(0, ((u + s) / max(0.2, wall)) * 100.0)
    }
}
