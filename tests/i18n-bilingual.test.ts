import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isEn, locale, setLocale, t, toggleLocale } from '../web/src/i18n/index.js';
import {
  translateActorName,
  translateDeployTarget,
  translateGateCopy,
  translateMobileTarget,
  translatePackLabel,
  translatePerfFactorLabel,
  translateProfileMeta,
  translateRunnerName,
  translateStackOption,
  translateStageMeta,
  translateTerminalBadge,
  translateWatchdogState,
} from '../web/src/i18n/meta-translations.js';
import {
  translateAestheticElement,
  translateDesignCandidate,
  translateEditorialRecipe,
  translateIconStyle,
  translateInteractionPattern,
  translateMotionPreset,
  translateStyleFamily,
  translateTopology,
  translateUxFlow,
} from '../web/src/i18n/catalog-translations.js';
import { EDITORIAL_RECIPES } from '../src/core/design/editorial-recipes.js';
import { UX_FLOW_PATTERNS } from '../src/core/design/ux-flow-patterns.js';
import {
  BACKEND_FRAMEWORKS,
  CSS_LIBRARIES,
  DATABASE_CHOICES,
  FRONTEND_FRAMEWORKS,
  UI_LIBRARIES,
} from '../src/core/profiles/framework-catalog.js';
import {
  ICON_AESTHETIC_LIBRARY,
  INTERACTION_DESIGN_LIBRARY,
  STYLE_FAMILIES,
} from '../src/core/aesthetic-taxonomy.js';
import {
  listAllAestheticElements,
  listAllInteractionTopologies,
  listAllMotionPresets,
  selectDesignCandidates,
} from '../src/core/design/catalog.js';
import {
  buildWorkspaceFileTree,
  detectSourceDomainChips,
  friendlyFileHint,
  topLevelDirBadge,
} from '../web/src/lib/file-tree.js';
import { parseActivityLog, summarizeParsedActivity } from '../web/src/lib/log-parser.js';
import { buildQualityModuleBreakdown } from '../web/src/lib/quality-modules.js';
import {
  activeSectionStatusHint,
  formatLogSourceLabel,
  shortStageLabel,
  statusLabel,
  verdictLabel,
} from '../web/src/lib/workspace-helpers.js';
import type { RunDetail } from '../src/core/types.js';

const CJK_RE = /[\u4e00-\u9fff]/;

afterEach(() => {
  setLocale('zh');
});

describe('bilingual zh/en i18n core & reactivity', () => {
  it('defaults to zh and toggles cleanly between zh and en', () => {
    expect(locale.value).toBe('zh');
    expect(isEn.value).toBe(false);
    expect(t('预览与源码', 'Preview & Code')).toBe('预览与源码');

    const next = toggleLocale();
    expect(next).toBe('en');
    expect(locale.value).toBe('en');
    expect(isEn.value).toBe(true);
    expect(t('预览与源码', 'Preview & Code')).toBe('Preview & Code');

    expect(toggleLocale()).toBe('zh');
    expect(t('预览与源码', 'Preview & Code')).toBe('预览与源码');
  });

  it('translates server metadata cleanly without CJK leakage in English mode', () => {
    setLocale('en');

    const stage = translateStageMeta({
      id: 'S2_ARCH_DB',
      order: 2,
      label: '架构 & 设计规范',
      description: '生成系统架构、DDL 表结构与 UI 设计原型',
    });
    expect(stage.label).toBe('Architecture & Design');
    expect(CJK_RE.test(stage.label)).toBe(false);
    expect(CJK_RE.test(stage.description)).toBe(false);

    const profile = translateProfileMeta({
      id: 'web-fullstack',
      name: '全栈 Web 应用',
      tagline: '前后端一体',
      targetType: 'web',
      stack: ['Node', 'SQLite'],
      database: 'SQLite',
      e2eTool: 'Playwright',
      deployTarget: 'local-sandbox',
      matchKeywords: ['web'],
      commands: { init: 'true', migrate: 'true', typecheck: 'true', test: 'npm test', e2e: 'true', build: 'npm run build', deploy: 'true', healthcheck: 'true' },
    });
    expect(CJK_RE.test(profile.name)).toBe(false);
    expect(CJK_RE.test(profile.tagline)).toBe(false);

    expect(translateRunnerName({ id: 'builtin-sandbox', name: '内置离线演练引擎' })).toContain('Sandbox');
    expect(CJK_RE.test(translateRunnerName({ id: 'api-deepseek', name: 'DeepSeek / 硅基流动 API（国内直连）' }))).toBe(false);

    const mt = translateMobileTarget({
      id: 'auto',
      label: '智能自动选择',
      description: '自动兜底',
      needsEndpoint: false,
    });
    expect(CJK_RE.test(mt.label)).toBe(false);
    expect(CJK_RE.test(mt.description)).toBe(false);

    const dt = translateDeployTarget({
      id: 'local-sandbox',
      label: '本地隔离沙箱发布',
      description: '默认兜底',
      needsEndpoint: false,
    });
    expect(CJK_RE.test(dt.label)).toBe(false);
    expect(CJK_RE.test(dt.description)).toBe(false);

    expect(translateTerminalBadge('小程序 390px')).toBe('Mini-App 390px');
    expect(translatePerfFactorLabel('cold-start', '冷启动')).toBe('Cold Start & Readiness');
    expect(translatePackLabel('domain-financial-ledger', '金融账本')).toBe('Financial Ledger Five Laws');

    const gate = translateGateCopy({
      gateKey: 'GATE_LOOP_GUARD',
      title: '防死循环引擎已提前熔断 (stop_blast_radius)',
      description: '单次修复改动爆炸半径超标',
    });
    expect(gate.title).toContain('stop_blast_radius');
    expect(CJK_RE.test(gate.title)).toBe(false);
    expect(CJK_RE.test(gate.description)).toBe(false);

    const stackOpt = translateStackOption({
      id: 'sqlite',
      name: 'SQLite (WAL 模式 · 零运维嵌入式)',
      shortName: 'SQLite WAL',
      tagline: '单机高可靠 ACID 事务、零外部依赖立即可跑',
    });
    expect(CJK_RE.test(stackOpt.name)).toBe(false);
    expect(CJK_RE.test(stackOpt.tagline)).toBe(false);
  });

  it('localizes workspace helpers, file tree hints, log parser, and quality modules dynamically', () => {
    setLocale('zh');
    expect(shortStageLabel(2, 'fallback')).toBe('设计');
    expect(statusLabel('waiting_gate')).toBe('等待人工卡点');
    expect(verdictLabel('stop_blast_radius')).toBe('爆炸半径熔断');
    expect(friendlyFileHint('.pipeline/01-prd.md')).toBe('产品需求 PRD');
    expect(topLevelDirBadge('miniprogram')).toBe('小程序');

    setLocale('en');
    expect(shortStageLabel(2, 'fallback')).toBe('Design');
    expect(statusLabel('waiting_gate')).toBe('Awaiting Gate');
    expect(verdictLabel('stop_blast_radius')).toBe('Halted (Blast Radius)');
    expect(formatLogSourceLabel('verifier:s5')).toContain('Verification');
    expect(activeSectionStatusHint({
      id: 's1',
      stageId: 'S4_BUILD_HEAL',
      source: 's4:fullstack-coder',
      stream: 'stdout',
      timestamp: new Date().toISOString(),
      text: '📄 正在编写文件：src/App.tsx',
    })).toContain('Writing src/App.tsx');

    expect(friendlyFileHint('.pipeline/01-prd.md')).toBe('Product PRD');
    expect(topLevelDirBadge('miniprogram')).toBe('Mini-App');

    const files = [
      { path: 'app/App.tsx', size: 1200, category: 'source' as const },
      { path: 'miniprogram/app.ts', size: 800, category: 'source' as const },
      { path: 'backend/src/server.mjs', size: 2200, category: 'source' as const },
      { path: '.pipeline/01-prd.md', size: 500, category: 'pipeline' as const },
    ];
    const chips = detectSourceDomainChips(files);
    expect(chips.length).toBeGreaterThanOrEqual(2);
    for (const c of chips) expect(CJK_RE.test(c.label)).toBe(false);
    const tree = buildWorkspaceFileTree(files);
    const appDir = tree.find((n) => n.kind === 'dir' && n.name === 'app');
    expect(appDir?.kind === 'dir' ? appDir.badge : null).toBe('App');

    const parsed = parseActivityLog('✓ 已新建文件：src/server.mjs (+24 / -0)\n✓ 命令校验通过');
    expect(parsed.checks[0]?.category).toBe('Self-Check');
    expect(CJK_RE.test(summarizeParsedActivity(parsed, false))).toBe(false);

    const mockRun = {
      run: { id: 'r1', status: 'completed', currentStage: 'S5_STAGE_VERIFY', iterationNo: 1, durationMs: 1000, estimatedCostUsd: 0.1, maxBudgetUsd: 5 },
      runs: [], stages: [], gates: [], events: [], repairs: [], gitCommits: [],
      workspaceFiles: [], secretKeys: [], screenshots: [], releaseTags: [], incidents: [], lessons: [], featureFlags: [],
      verificationReport: {
        overallScore: 96,
        passed: true,
        checks: [
          { dimension: 'security_dast', id: 'SEC_FRONTEND_DEFENSE', title: 'XSS Check', passed: true, durationMs: 12, detail: 'OK' },
          { dimension: 'performance_baseline', id: 'PERF_LOAD', title: 'Load Test', passed: true, durationMs: 250, detail: 'OK' },
          { dimension: 'ui_contract', id: 'UI_ENTRY_CONTRACT', title: 'Entry Contract', passed: true, durationMs: 10, detail: 'OK' },
        ],
        performance: { concurrency: 10, totalRequests: 100, errorRatePercent: 0, p50Ms: 12, p95Ms: 28, p99Ms: 36, maxMs: 42, rps: 200 },
        verificationPlan: { terminalFormFactor: 'miniprogram', stressTier: 'fast', stressReason: '默认', packs: [] },
      },
      qualityScorecard: null, codeReviewReport: null, watchdogStatus: null,
    } as unknown as RunDetail;

    const breakdown = buildQualityModuleBreakdown(mockRun);
    expect(breakdown.verdictTitle).toBe('Ready for Production Release');
    expect(CJK_RE.test(breakdown.verdictSummary)).toBe(false);
    expect(breakdown.experience.terminalLabel).toBe('Mini-Program');
    for (const g of [...breakdown.security.groups, ...breakdown.performance.groups, ...breakdown.experience.groups]) {
      expect(CJK_RE.test(g.label)).toBe(false);
    }
    for (const f of breakdown.performance.factors) {
      expect(CJK_RE.test(f.label)).toBe(false);
    }
  });

  it('guarantees zero CJK leakage across all stack, aesthetic, design catalogs, actor names, and degraded perf telemetry in English mode', () => {
    setLocale('en');

    // Actor & watchdog translators
    expect(translateActorName('本地管理员')).toBe('Local Admin');
    expect(translateActorName('local-operator')).toBe('Local Admin');
    expect(translateActorName({ id: 'local-operator', displayName: '本地管理员', authMode: 'local' })).toBe('Local Admin');
    expect(translateActorName({ id: 'u1', displayName: 'Lucas', authMode: 'password' })).toBe('Lucas');
    expect(translateWatchdogState('healthy')).toBe('Healthy');
    expect(translateWatchdogState('failing')).toBe('Failing');
    expect(translateWatchdogState(null)).toBe('Pending');

    // All 5 framework/library catalogs
    for (const fe of FRONTEND_FRAMEWORKS) {
      const tr = translateStackOption(fe, 'fe');
      expect(CJK_RE.test(tr.name), `FE ${fe.id} name`).toBe(false);
      expect(CJK_RE.test(tr.shortName), `FE ${fe.id} shortName`).toBe(false);
      expect(CJK_RE.test(tr.tagline), `FE ${fe.id} tagline`).toBe(false);
      expect(CJK_RE.test(tr.moduleLayout), `FE ${fe.id} moduleLayout`).toBe(false);
    }
    for (const be of BACKEND_FRAMEWORKS) {
      const tr = translateStackOption(be, 'be');
      expect(CJK_RE.test(tr.name), `BE ${be.id} name`).toBe(false);
      expect(CJK_RE.test(tr.shortName), `BE ${be.id} shortName`).toBe(false);
      expect(CJK_RE.test(tr.tagline), `BE ${be.id} tagline`).toBe(false);
      expect(CJK_RE.test(tr.moduleLayout), `BE ${be.id} moduleLayout`).toBe(false);
    }
    for (const db of DATABASE_CHOICES) {
      const tr = translateStackOption(db, 'db');
      expect(CJK_RE.test(tr.name), `DB ${db.id} name`).toBe(false);
      expect(CJK_RE.test(tr.shortName), `DB ${db.id} shortName`).toBe(false);
      expect(CJK_RE.test(tr.tagline), `DB ${db.id} tagline`).toBe(false);
    }
    for (const ui of UI_LIBRARIES) {
      const tr = translateStackOption(ui, 'ui');
      expect(CJK_RE.test(tr.name), `UI ${ui.id} name`).toBe(false);
      expect(CJK_RE.test(tr.shortName), `UI ${ui.id} shortName`).toBe(false);
      expect(CJK_RE.test(tr.tagline), `UI ${ui.id} tagline`).toBe(false);
    }
    // Verify disambiguation between frontend 'none' and UI library 'none'
    const feNone = FRONTEND_FRAMEWORKS.find((x) => x.id === 'none')!;
    const uiNone = UI_LIBRARIES.find((x) => x.id === 'none')!;
    expect(translateStackOption(feNone, 'fe').shortName).toBe('Headless / API');
    expect(translateStackOption(uiNone, 'ui').shortName).toBe('No UI Kit');
    expect(translateStackOption(uiNone).shortName).toBe('No UI Kit');
    expect(translateStackOption(UI_LIBRARIES.find((x) => x.id === 'forgeflow-ui')!, 'ui').shortName).toBe('Built-in UI Kit');

    for (const css of CSS_LIBRARIES) {
      const tr = translateStackOption(css, 'css');
      expect(CJK_RE.test(tr.name), `CSS ${css.id} name`).toBe(false);
      expect(CJK_RE.test(tr.shortName), `CSS ${css.id} shortName`).toBe(false);
      expect(CJK_RE.test(tr.tagline), `CSS ${css.id} tagline`).toBe(false);
    }

    // All aesthetic & design catalogs
    for (const fam of STYLE_FAMILIES) {
      const tr = translateStyleFamily(fam);
      expect(CJK_RE.test(tr.name), `Family ${fam.id} name`).toBe(false);
      expect(CJK_RE.test(tr.shortName), `Family ${fam.id} shortName`).toBe(false);
    }
    for (const icon of ICON_AESTHETIC_LIBRARY) {
      expect(CJK_RE.test(translateIconStyle(icon).name), `Icon ${icon.id}`).toBe(false);
    }
    for (const ux of INTERACTION_DESIGN_LIBRARY) {
      const tr = translateInteractionPattern(ux);
      expect(CJK_RE.test(tr.shortLabel), `UX ${ux.id} shortLabel`).toBe(false);
      expect(CJK_RE.test(tr.name), `UX ${ux.id} name`).toBe(false);
    }
    for (const el of listAllAestheticElements()) {
      expect(CJK_RE.test(translateAestheticElement(el).name), `Element ${el.id}`).toBe(false);
    }
    for (const mp of listAllMotionPresets()) {
      const tr = translateMotionPreset(mp);
      expect(CJK_RE.test(tr.shortLabel), `Motion ${mp.id} shortLabel`).toBe(false);
      expect(CJK_RE.test(tr.name), `Motion ${mp.id} name`).toBe(false);
    }
    for (const tp of listAllInteractionTopologies()) {
      const tr = translateTopology(tp);
      expect(CJK_RE.test(tr.shortLabel), `Topology ${tp.id} shortLabel`).toBe(false);
      expect(CJK_RE.test(tr.name), `Topology ${tp.id} name`).toBe(false);
    }
    for (const cand of selectDesignCandidates('加密行情看板')) {
      const tr = translateDesignCandidate(cand);
      expect(CJK_RE.test(tr.name), `Candidate ${cand.id} name`).toBe(false);
      expect(CJK_RE.test(tr.tagline), `Candidate ${cand.id} tagline`).toBe(false);
    }
    for (const recipe of EDITORIAL_RECIPES) {
      const tr = translateEditorialRecipe(recipe);
      expect(CJK_RE.test(tr.shortName), `Editorial ${recipe.id} shortName`).toBe(false);
      expect(CJK_RE.test(tr.name), `Editorial ${recipe.id} name`).toBe(false);
    }
    for (const flow of UX_FLOW_PATTERNS) {
      const tr = translateUxFlow(flow);
      expect(CJK_RE.test(tr.shortName), `UX Flow ${flow.id} shortName`).toBe(false);
      expect(CJK_RE.test(tr.name), `UX Flow ${flow.id} name`).toBe(false);
    }

    // Degraded real-env performance telemetry & deduction notes
    const degradedRun = {
      run: { id: 'r2', status: 'failed', currentStage: 'S5_STAGE_VERIFY', iterationNo: 1, durationMs: 8000, estimatedCostUsd: 0.2, maxBudgetUsd: 5 },
      runs: [], stages: [], gates: [], events: [], repairs: [], gitCommits: [],
      workspaceFiles: [], secretKeys: [], screenshots: [], releaseTags: [], incidents: [], lessons: [], featureFlags: [],
      verificationReport: {
        overallScore: 52,
        passed: false,
        checks: [
          { dimension: 'performance_baseline', id: 'PERF_COLD_START_BOOT', title: 'Cold Start', passed: false, durationMs: 7500, detail: 'Slow' },
          { dimension: 'performance_baseline', id: 'WEB_FRONTEND_PERF_BUDGET', title: 'Perf', passed: true, durationMs: 100, detail: 'TTFB = 1200 ms, FCP = 2800 ms, DOM = 1600 节点' },
          { dimension: 'performance_baseline', id: 'WEB_BUNDLE_BUDGET', title: 'Bundle', passed: true, durationMs: 50, detail: '总计 2048 KB' },
          { dimension: 'network_resilience', id: 'WEB_BROWSER_WEAK_NET_RTT', title: 'WeakNet', passed: false, durationMs: 4200, detail: 'Timeout' },
        ],
        performance: {
          concurrency: 20, totalRequests: 200, errorRatePercent: 4.5, p50Ms: 25, p95Ms: 680, p99Ms: 920, maxMs: 1400, rps: 18,
          hotKeyErrors: 3, recoveryMs: 1600, rssGrowthKb: 42 * 1024, rateLimited429Count: 5,
        },
        verificationPlan: { terminalFormFactor: 'web', stressTier: 'full', stressReason: '压测', packs: [] },
      },
      qualityScorecard: null, codeReviewReport: null, watchdogStatus: { state: 'failing', consecutiveFailures: 3, lastLatencyMs: 900, failureThreshold: 3, lastError: 'timeout' },
    } as unknown as RunDetail;

    const degradedBreakdown = buildQualityModuleBreakdown(degradedRun);
    expect(degradedBreakdown.performance.deductionNotes.length).toBeGreaterThanOrEqual(5);
    for (const note of degradedBreakdown.performance.deductionNotes) {
      expect(CJK_RE.test(note), `deductionNote: ${note}`).toBe(false);
    }
    for (const f of degradedBreakdown.performance.factors) {
      expect(CJK_RE.test(f.label), `factor.label ${f.id}`).toBe(false);
      expect(CJK_RE.test(f.metricSummary), `factor.metricSummary ${f.id}: ${f.metricSummary}`).toBe(false);
      expect(CJK_RE.test(f.note), `factor.note ${f.id}: ${f.note}`).toBe(false);
    }
  });

  it('wires all web Vue components cleanly to i18n with zero XSS sinks, hidden file inputs, or God files', () => {
    const compDir = path.resolve(process.cwd(), 'web/src/components');
    const vueFiles = [
      ...fs.readdirSync(compDir).filter((f) => f.endsWith('.vue')).map((f) => path.join(compDir, f)),
      path.resolve(process.cwd(), 'web/src/App.vue'),
    ];
    expect(vueFiles.length).toBeGreaterThanOrEqual(21);

    const staticCjkAttrRe = /(?<![:@])\b(?:aria-label|placeholder|title)="[^"]*[\u4e00-\u9fff][^"]*"/;
    const fileInputRe = /<input\b[^>]*type="file"[^>]*>/g;

    for (const full of vueFiles) {
      const file = path.basename(full);
      const src = fs.readFileSync(full, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} exceeds 580-line ceiling (${lines}L)`).toBeLessThanOrEqual(580);
      expect(src, `${file} must import i18n`).toMatch(/from ['"](?:\.\.\/|\.\/)i18n\/index\.js['"]/);
      expect(src, `${file} forbidden v-html directive`).not.toMatch(/\bv-html\s*=/);
      expect(src, `${file} forbidden innerHTML sink`).not.toMatch(/\.innerHTML\s*=/);
      expect(src, `${file} forbidden transition-all`).not.toMatch(/\btransition-all\b/);
      expect(src, `${file} static Chinese attribute`).not.toMatch(staticCjkAttrRe);

      for (const m of src.matchAll(fileInputRe)) {
        const tag = m[0];
        expect(tag, `${file} must hide native file input with sr-only or hidden`).toMatch(/\b(?:sr-only|hidden)\b/);
      }
    }

    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'web/src/App.vue'), 'utf8');
    expect(appSrc).toContain('@toggle-locale="ws.cycleLocale"');
    expect(appSrc).toContain("from './i18n/index.js'");
  });
});
