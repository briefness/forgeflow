import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  EFFECT_PRIMITIVES,
  LAYOUT_PATTERNS,
  SURFACE_MATERIALS,
  resolveDynamicAestheticBlueprint,
} from '../src/core/aesthetic-taxonomy.js';
import {
  extractLiveWebsiteStyleDna,
  formatReferenceReplicaPromptBlock,
} from '../src/core/aesthetic-intelligence.js';
import { captureBrownfieldBaseline } from '../src/core/brownfield.js';
import {
  buildInlineMotionKitBundleJs,
  buildMotionKitCss,
  buildMotionKitJs,
} from '../src/core/profiles/motion-kit-template.js';
import { evaluateWorkspaceQuality } from '../src/core/quality-gate.js';
import { auditInteractiveDesignPrototype } from '../src/core/visual-qa.js';
import {
  DESIGN_PROTOTYPE_REL,
  DESIGN_SPEC_REL,
  DESIGN_TOKENS_CSS_REL,
  ROOT_DESIGN_MD_REL,
  attachVisualDnaToDesignSpec,
  computeContrastRatio,
  detectInteractionTopology,
  ensureDesignArtifactsForS2,
  listDesignReferences,
  loadDesignSpec,
  mergeCustomTokens,
  promoteDesignPrototypeToPublic,
  runAntiSlopAudit,
  sanitizeImportedFigmaSvg,
  saveImportedDesignAssets,
  scanExistingProjectStyle,
  selectDesignDirectionForWorkspace,
} from '../src/core/design-system.js';
import { webFullstackProfile } from '../src/core/profiles/web-fullstack.js';
import {
  buildStagePrompt,
  buildWorkspaceContextSnapshot,
  deriveUxExpansionForRequirement,
  parsePrdUxExpansionSections,
} from '../src/core/runners/cli-runner.js';
import type { AgentRunner, AgentTaskContext, AgentTaskResult } from '../src/core/runners/types.js';
import { buildAdversarialReviewPrompt } from '../src/core/code-reviewer.js';
import { auditPrototypeToProductionParity, runVisualQa } from '../src/core/visual-qa.js';
import { createForgeFlowServer } from '../src/server/index.js';

// Valid minimal 1x1 PNG (67 bytes)
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

describe('UI Design Workflow (Greenfield Prototype, Brownfield Preserve-Existing, Imported Mockups)', () => {
  it('generates design-spec.json + interactive HTML prototype for greenfield web projects, but skips prototype for API-only projects', () => {
    const webWs = makeTempDir('ff-design-web-');
    const webOut = ensureDesignArtifactsForS2({
      workspacePath: webWs,
      projectName: '工单看板系统',
      requirement: '做一个 SaaS 工单看板网站，支持创建与状态流转',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'web',
    });

    expect(webOut.spec.mode).toBe('generate');
    expect(webOut.spec.prototypeFile).toBe(DESIGN_PROTOTYPE_REL);
    expect(webOut.spec.candidates).toHaveLength(3);
    expect(webOut.spec.selectedDirectionId).toBe(webOut.spec.candidates[0]!.id);
    expect(fs.existsSync(path.join(webWs, DESIGN_SPEC_REL))).toBe(true);
    expect(fs.existsSync(path.join(webWs, DESIGN_PROTOTYPE_REL))).toBe(true);
    expect(fs.existsSync(path.join(webWs, DESIGN_TOKENS_CSS_REL))).toBe(true);
    expect(fs.existsSync(path.join(webWs, ROOT_DESIGN_MD_REL))).toBe(true);
    const html = fs.readFileSync(path.join(webWs, DESIGN_PROTOTYPE_REL), 'utf8');
    expect(html).toContain('工单看板系统');
    expect(html).toContain('data-state="empty"');
    const designMd = fs.readFileSync(path.join(webWs, ROOT_DESIGN_MD_REL), 'utf8');
    expect(designMd).toContain('反 AI 味铁律');

    const apiWs = makeTempDir('ff-design-api-');
    const apiOut = ensureDesignArtifactsForS2({
      workspacePath: apiWs,
      projectName: '订单结算微服务',
      requirement: '纯后端 REST API 结算服务',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'api',
    });

    expect(apiOut.spec.mode).toBe('none');
    expect(apiOut.spec.prototypeFile).toBeNull();
    expect(fs.existsSync(path.join(apiWs, DESIGN_PROTOTYPE_REL))).toBe(false);
  });

  it('preserves existing style for brownfield legacy repos without generating a new design prototype', () => {
    const legacyWs = makeTempDir('ff-design-legacy-');
    fs.writeFileSync(
      path.join(legacyWs, 'package.json'),
      JSON.stringify({
        name: 'legacy-admin',
        dependencies: { vue: '^3.4.0', 'element-plus': '^2.8.0' },
        devDependencies: { tailwindcss: '^3.4.0' },
      }),
      'utf8'
    );
    fs.mkdirSync(path.join(legacyWs, 'src', 'styles'), { recursive: true });
    fs.writeFileSync(
      path.join(legacyWs, 'src', 'styles', 'theme.css'),
      ':root { --brand-primary: #1677ff; --surface-bg: #f5f7fa; }\n',
      'utf8'
    );

    const style = scanExistingProjectStyle(legacyWs);
    expect(style.uiLibraries).toContain('Element Plus');
    expect(style.cssFrameworks).toContain('Tailwind CSS');
    expect(style.cssVariablesSample.some((v) => v.includes('--brand-primary'))).toBe(true);

    const out = ensureDesignArtifactsForS2({
      workspacePath: legacyWs,
      projectName: '旧后台增量需求',
      requirement: '在现有后台新增导出按钮',
      requestedMode: 'auto',
      isBrownfield: true,
      targetType: 'web',
    });

    expect(out.spec.mode).toBe('preserve-existing');
    expect(out.spec.prototypeFile).toBeNull();
    expect(out.spec.existingStyle?.uiLibraries).toContain('Element Plus');
    expect(fs.existsSync(path.join(legacyWs, DESIGN_PROTOTYPE_REL))).toBe(false);
  });

  it('imports design mockups with magic-byte validation and attaches them to S5 Visual QA', async () => {
    const ws = makeTempDir('ff-design-import-');
    const spec = saveImportedDesignAssets(
      ws,
      {
        designMode: 'imported',
        designNotes: '主色 #0F766E，卡片 12px 圆角，顶部固定搜索栏',
        images: [{ name: 'home-desktop.png', label: '首页桌面稿', dataUrl: TINY_PNG_DATA_URL }],
      },
      {
        projectName: '导入设计稿测试',
        requirement: '按照设计稿还原首页',
        isBrownfield: false,
        targetType: 'web',
        requestedMode: 'imported',
      }
    );

    expect(spec.mode).toBe('imported');
    expect(spec.references).toHaveLength(1);
    expect(listDesignReferences(ws)).toHaveLength(1);
    expect(loadDesignSpec(ws)?.designNotes).toContain('#0F766E');

    // Reject forged non-image payload disguised as PNG
    expect(() =>
      saveImportedDesignAssets(
        ws,
        {
          images: [
            {
              name: 'evil.png',
              dataUrl: `data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`,
            },
          ],
        },
        {
          projectName: '导入设计稿测试',
          requirement: 'x',
          isBrownfield: false,
          targetType: 'web',
          requestedMode: 'imported',
        }
      )
    ).toThrow(/PNG \/ JPEG \/ WebP/);

    // Verify S5 Visual QA picks up imported design references
    const pipelineDir = path.join(ws, '.pipeline');
    fs.mkdirSync(pipelineDir, { recursive: true });
    fs.writeFileSync(
      path.join(pipelineDir, 'web-desktop-screenshot.png'),
      Buffer.from(TINY_PNG_BASE64, 'base64')
    );

    const prevFlag = process.env.FORGEFLOW_VISUAL_QA;
    process.env.FORGEFLOW_VISUAL_QA = 'false';
    try {
      const { report } = await runVisualQa(ws);
      expect(report).not.toBeNull();
      expect(report?.passed).toBe(true);
      expect(report?.designReferencesCompared).toEqual([spec.references[0]!.filename]);
    } finally {
      if (prevFlag === undefined) delete process.env.FORGEFLOW_VISUAL_QA;
      else process.env.FORGEFLOW_VISUAL_QA = prevFlag;
    }
  });

  it('serves sandboxed design prototype & imported references over HTTP API with strict CSP headers', async () => {
    const dataDir = makeTempDir('ff-design-srv-');
    const srv = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind server');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Create a greenfield project (autoStart: false) and upload a design ref
      const createRes = await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({
          name: '设计流联调项目',
          requirement: '做一个带看板的客户反馈管理系统网站',
          requestedProfileId: 'web-fullstack',
          runnerId: 'builtin-sandbox',
          designMode: 'generate',
          requireGate1: true,
          requireGate2: false,
          autoStart: false,
        }),
      });
      expect(createRes.status).toBe(201);
      const { project } = (await createRes.json()) as { project: { id: string; workspacePath: string } };

      // 2. Start run and wait until it pauses at GATE_1_SPEC (after S2)
      const startRes = await fetch(`${base}/api/projects/${project.id}/runs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({}),
      });
      expect(startRes.status).toBe(201);
      const { run } = (await startRes.json()) as { run: { id: string } };

      let status = 'queued';
      for (let i = 0; i < 60; i += 1) {
        const detailRes = await fetch(`${base}/api/runs/${run.id}`);
        const detail = (await detailRes.json()) as {
          run: { status: string };
          hasDesignPrototype: boolean;
          designSpec: { mode: string } | null;
        };
        status = detail.run.status;
        if (status === 'waiting_gate' || status === 'completed' || status === 'failed') {
          expect(detail.hasDesignPrototype).toBe(true);
          expect(detail.designSpec?.mode).toBe('generate');
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(status).toBe('waiting_gate');

      // 3. Verify prototype endpoint returns sandboxed CSP + SAMEORIGIN + supports 3-direction switching & locking
      const protoRes = await fetch(`${base}/api/runs/${run.id}/design-prototype`);
      expect(protoRes.status).toBe(200);
      expect(protoRes.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(protoRes.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
      expect(protoRes.headers.get('x-frame-options')).toBe('SAMEORIGIN');
      const protoBody = await protoRes.text();
      expect(protoBody).toContain('设计流联调项目');

      const detailBefore = (await (await fetch(`${base}/api/runs/${run.id}`)).json()) as {
        designSpec: { candidates: { id: string; name: string }[]; selectedDirectionId: string };
      };
      expect(detailBefore.designSpec.candidates).toHaveLength(3);
      const altDirection = detailBefore.designSpec.candidates[1]!;

      // Live preview alternative direction via query param
      const altProtoRes = await fetch(
        `${base}/api/runs/${run.id}/design-prototype?direction=${encodeURIComponent(altDirection.id)}`
      );
      expect(altProtoRes.status).toBe(200);
      expect(await altProtoRes.text()).toContain(altDirection.name);

      // Lock alternative direction + custom modular aesthetic element mix + motion preset
      const lockRes = await fetch(`${base}/api/runs/${run.id}/design-direction`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({
          directionId: altDirection.id,
          aestheticElementIds: ['tabular-hairline-grid', 'asymmetric-bento-focus', 'tactile-press-controls'],
          motionPresetId: 'fluid-spring',
        }),
      });
      expect(lockRes.status).toBe(200);
      const locked = (await lockRes.json()) as {
        designSpec: {
          selectedDirectionId: string;
          aestheticElements: { id: string }[];
          motionProfile: { id: string; durationBase: string };
        };
      };
      expect(locked.designSpec.selectedDirectionId).toBe(altDirection.id);
      expect(locked.designSpec.aestheticElements.map((e) => e.id)).toContain('asymmetric-bento-focus');
      expect(locked.designSpec.motionProfile.id).toBe('fluid-spring');
      expect(fs.readFileSync(path.join(project.workspacePath, ROOT_DESIGN_MD_REL), 'utf8')).toContain(
        altDirection.name
      );
      const updatedProto = fs.readFileSync(
        path.join(project.workspacePath, DESIGN_PROTOTYPE_REL),
        'utf8'
      );
      expect(updatedProto).toContain('bento-hero');
      expect(updatedProto).toContain('drawer-backdrop');
      expect(updatedProto).toContain('ff-shimmer');

      // Verify /api/meta exposes designCatalog
      const metaRes = await fetch(`${base}/api/meta`);
      const metaJson = (await metaRes.json()) as {
        designCatalog: { aestheticElements: unknown[]; motionPresets: unknown[] };
      };
      expect(metaJson.designCatalog.aestheticElements).toHaveLength(8);
      expect(metaJson.designCatalog.motionPresets).toHaveLength(4);

      // Verify attachVisualDnaToDesignSpec writes VLM visual DNA into DESIGN.md
      attachVisualDnaToDesignSpec(
        project.workspacePath,
        '设计流联调项目',
        '- **提取色板**: 暖纸 #F8F5EF + 陶土红 #9A3412'
      );
      expect(fs.readFileSync(path.join(project.workspacePath, ROOT_DESIGN_MD_REL), 'utf8')).toContain(
        '提取色板'
      );

      // 4. Upload a style-moodboard reference image via POST /api/projects/:id/design and fetch it via /api/runs/:runId/design-refs/:name
      const uploadRes = await fetch(`${base}/api/projects/${project.id}/design`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({
          designMode: 'imported',
          referenceKind: 'style-moodboard',
          designNotes: '参考此情绪板的暖纸底与克制排版',
          images: [{ name: 'moodboard.png', label: '风格情绪板', dataUrl: TINY_PNG_DATA_URL }],
        }),
      });
      expect(uploadRes.status).toBe(200);
      const uploaded = (await uploadRes.json()) as {
        designSpec: { referenceKind: string };
        designRefs: { filename: string }[];
      };
      expect(uploaded.designSpec.referenceKind).toBe('style-moodboard');
      expect(uploaded.designRefs).toHaveLength(1);

      const refFilename = uploaded.designRefs[0]!.filename;
      const imgRes = await fetch(`${base}/api/runs/${run.id}/design-refs/${encodeURIComponent(refFilename)}`);
      expect(imgRes.status).toBe(200);
      expect(imgRes.headers.get('content-type')).toBe('image/png');
      expect(imgRes.headers.get('x-content-type-options')).toBe('nosniff');

      // 5. Also verify brownfield imported repo keeps existing style without prototype
      const repoSrc = makeTempDir('ff-design-bf-repo-');
      fs.writeFileSync(
        path.join(repoSrc, 'package.json'),
        JSON.stringify({ name: 'old-app', dependencies: { antd: '^5.0.0' } }),
        'utf8'
      );
      execFileSync('git', ['init', '-b', 'main'], { cwd: repoSrc, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoSrc, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoSrc, stdio: 'ignore' });
      execFileSync('git', ['add', '.'], { cwd: repoSrc, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repoSrc, stdio: 'ignore' });

      const bfBaseline = captureBrownfieldBaseline(repoSrc);
      expect(bfBaseline.isBrownfield).toBe(true);
    } finally {
      await srv.gracefulShutdown('test-done');
    }
  });

  it('flags AI-slop gradients, generic copy, emoji buttons, and transition-all in Anti-Slop audit and composes modular aesthetic elements + motion tokens', () => {
    const ws = makeTempDir('ff-anti-slop-');
    // Hybrid requirement (financial metrics + editorial docs) should mix modular aesthetic elements per zone
    const hybridOut = ensureDesignArtifactsForS2({
      workspacePath: ws,
      projectName: '投研知识库与账单平台',
      requirement: '一个面向分析团队的财务报表统计与深度研究文档知识库网站',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'web',
    });
    const elIds = hybridOut.spec.aestheticElements.map((e) => e.id);
    expect(elIds).toContain('tabular-hairline-grid');
    expect(elIds).toContain('editorial-reading-rhythm');
    expect(hybridOut.spec.motionProfile.durationBase).toBeTruthy();

    const tokensCss = fs.readFileSync(path.join(ws, DESIGN_TOKENS_CSS_REL), 'utf8');
    expect(tokensCss).toContain('--ff-duration-base');
    expect(tokensCss).toContain('prefers-reduced-motion: reduce');

    const protoHtml = fs.readFileSync(path.join(ws, DESIGN_PROTOTYPE_REL), 'utf8');
    expect(protoHtml).toContain('ff-fade-up');
    expect(protoHtml).toContain('prefers-reduced-motion: reduce');

    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'src', 'Hero.vue'),
      `<template>
  <section class="bg-gradient-to-r from-indigo-500 to-purple-600 transition-all">
    <div class="blur-3xl rounded-full opacity-30"></div>
    <input class="outline-none" />
    <h1>Revolutionize your workflow with Lorem ipsum</h1>
    <button>🚀 Launch</button>
  </section>
</template>`,
      'utf8'
    );

    const findings = runAntiSlopAudit(ws);
    const rules = findings.map((f) => f.rule);
    expect(rules).toContain('SLOP_PURPLE_BLUE_GRADIENT');
    expect(rules).toContain('SLOP_GENERIC_AI_COPY');
    expect(rules).toContain('SLOP_EMOJI_UI_ICONS');
    expect(rules).toContain('SLOP_TRANSITION_ALL');
    expect(rules).toContain('SLOP_FLOATING_GLOW_BLOBS');
    expect(rules).toContain('SLOP_NAKED_OUTLINE_NONE');
  });

  it('synthesizes bespoke WCAG-AA palettes, 5 domain topologies, W3C/CSS token imports, S2 slop-healing, and live app token injection', async () => {
    // 1. Two projects in the same lifestyle/commerce archetype get distinct bespoke color signatures & WCAG AA >= 4.5
    const coffeeWs = makeTempDir('ff-bespoke-coffee-');
    const oceanWs = makeTempDir('ff-bespoke-ocean-');
    const coffeeOut = ensureDesignArtifactsForS2({
      workspacePath: coffeeWs,
      projectName: '山谷精品咖啡烘焙坊',
      requirement: '精品咖啡豆商城与风味展示目录',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'web',
    });
    const oceanOut = ensureDesignArtifactsForS2({
      workspacePath: oceanWs,
      projectName: '深蓝航海潜水俱乐部',
      requirement: '潜水预约日程与航海排班系统',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'web',
    });

    expect(coffeeOut.spec.tokens.primaryColor).not.toBe(oceanOut.spec.tokens.primaryColor);
    expect(coffeeOut.spec.topology).toBe('catalog-gallery');
    expect(oceanOut.spec.topology).toBe('timeline');
    expect(detectInteractionTopology('企业工单看板与缺陷流转')).toBe('kanban');
    expect(detectInteractionTopology('跨境财务结算对账单系统')).toBe('data-ledger');
    expect(detectInteractionTopology('团队技术知识库与研报文档')).toBe('reader-split');

    const contrast = computeContrastRatio(
      coffeeOut.spec.tokens.onPrimaryColor ?? '#ffffff',
      coffeeOut.spec.tokens.primaryColor
    );
    expect(contrast).toBeGreaterThanOrEqual(4.5);

    // 2. W3C Figma Design Tokens ($value) and raw :root CSS Custom Properties import
    const w3cMerged = mergeCustomTokens(
      coffeeOut.spec.tokens,
      JSON.stringify({
        color: { primary: { $value: '#1b5e5a' }, background: { $value: '#f3f7f6' } },
        radius: { base: { $value: '14px' } },
      })
    );
    expect(w3cMerged.primaryColor).toBe('#1b5e5a');
    expect(w3cMerged.borderRadius).toBe('14px');
    expect(w3cMerged.innerBorderRadius).toBe('10px');

    const cssMerged = mergeCustomTokens(
      coffeeOut.spec.tokens,
      ':root { --primary: #6b1d2f; --bg: #fffaf5; --radius: 8px; }'
    );
    expect(cssMerged.primaryColor).toBe('#6b1d2f');
    expect(cssMerged.backgroundColor).toBe('#fffaf5');
    expect(cssMerged.innerBorderRadius).toBe('4px');

    // 3. Gate 1 customization survives S2 re-run & sloppy LLM prototype is automatically healed
    selectDesignDirectionForWorkspace({
      workspacePath: coffeeWs,
      projectName: '山谷精品咖啡烘焙坊',
      requirement: '精品咖啡豆商城与风味展示目录',
      topology: 'kanban',
      aestheticElementIds: ['offset-hard-frame'],
      motionPresetId: 'minimal-instant',
    });
    // Simulate an S2 LLM writing a sloppy indigo-purple prototype
    fs.writeFileSync(
      path.join(coffeeWs, DESIGN_PROTOTYPE_REL),
      '<html><body class="from-indigo-500 to-purple-600">Lorem ipsum</body></html>',
      'utf8'
    );
    const healed = ensureDesignArtifactsForS2({
      workspacePath: coffeeWs,
      projectName: '山谷精品咖啡烘焙坊',
      requirement: '精品咖啡豆商城与风味展示目录',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'web',
    });
    expect(healed.healedSlopPrototype).toBe(true);
    expect(healed.spec.topology).toBe('kanban');
    expect(healed.spec.motionProfile.id).toBe('minimal-instant');
    expect(healed.spec.aestheticElements.map((e) => e.id)).toEqual(['offset-hard-frame']);
    const healedHtml = fs.readFileSync(path.join(coffeeWs, DESIGN_PROTOTYPE_REL), 'utf8');
    expect(healedHtml).toContain('data-topology="kanban"');
    expect(healedHtml).not.toContain('Lorem ipsum');

    // 4. Scaffolded web-fullstack live server physically consumes .pipeline/design-tokens.css
    webFullstackProfile.scaffold(coffeeWs, {
      projectName: '山谷精品咖啡烘焙坊',
      slug: 'valley-coffee',
      requirement: '精品咖啡豆商城',
    });
    const serverModPath = path.join(coffeeWs, 'src', 'server.mjs');
    const serverSrc = fs.readFileSync(serverModPath, 'utf8');
    expect(serverSrc).toContain('.pipeline/design-tokens.css');
    expect(serverSrc).toContain('--ff-radius-inner');

    // 5. Brand/official websites use Apple-inspired Narrative Showcase (no forced CRUD form)
    const brandWs = makeTempDir('ff-brand-showcase-');
    const brandOut = ensureDesignArtifactsForS2({
      workspacePath: brandWs,
      projectName: 'Aether 声学耳机官网',
      requirement: '做一个极简声学耳机品牌官网与产品发布落地页',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'web',
    });
    expect(brandOut.spec.topology).toBe('scrollytelling-showcase');
    const brandHtml = fs.readFileSync(path.join(brandWs, DESIGN_PROTOTYPE_REL), 'utf8');
    expect(brandHtml).toContain('kinetic-stage');

    // 6. Real AI Art Director original creation is preserved 100% untouched (no template overwrite!)
    const aiWs = makeTempDir('ff-ai-art-director-');
    fs.mkdirSync(path.join(aiWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(aiWs, ROOT_DESIGN_MD_REL),
      '# DESIGN.md — Bespoke Dieter Rams Analog Metaphor\nCustom rotary dial centerpiece.\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(aiWs, DESIGN_TOKENS_CSS_REL),
      ':root { --ff-color-primary: #2d4a3e; --ff-radius: 6px; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(aiWs, DESIGN_PROTOTYPE_REL),
      '<!doctype html><html><body><canvas id="bespoke-analog-dial"></canvas></body></html>',
      'utf8'
    );

    const preserved = ensureDesignArtifactsForS2({
      workspacePath: aiWs,
      projectName: '博朗风合成器官网',
      requirement: '模块化合成器产品展示站',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'web',
      preserveAgentAuthored: true,
    });
    expect(preserved.spec.authoredBy).toBe('ai-art-director');
    expect(preserved.spec.tokens.primaryColor).toBe('#2d4a3e');
    expect(fs.readFileSync(path.join(aiWs, DESIGN_PROTOTYPE_REL), 'utf8')).toContain(
      'bespoke-analog-dial'
    );
    expect(fs.readFileSync(path.join(aiWs, ROOT_DESIGN_MD_REL), 'utf8')).toContain(
      'Dieter Rams Analog Metaphor'
    );

    // 7. S4 Workspace Context Snapshot includes .pipeline/design-prototype.html and .css/.html files
    const snap = buildWorkspaceContextSnapshot(aiWs);
    expect(snap).toContain('--- FILE: .pipeline/design-prototype.html ---');
    expect(snap).toContain('bespoke-analog-dial');
    expect(snap).toContain('--- FILE: .pipeline/design-tokens.css ---');

    const cdPrompt = buildStagePrompt({
      role: 'creative-director',
      stageId: 'S2_ARCH_DB',
      projectName: '博朗风合成器官网',
      slug: 'braun-synth',
      requirement: '模块化合成器产品展示站',
      iterationNo: 1,
      profile: webFullstackProfile,
      workspacePath: aiWs,
      visualCritique: 'Make the rotary dial centerpiece 40% larger with warmer cream negative space.',
    });
    expect(cdPrompt).toContain('Lead Creative Art Director & Motion Choreographer');
    expect(cdPrompt).toContain('Make the rotary dial centerpiece 40% larger');
  });

  it('runs a dedicated creative-director pass separate from solution-architect for generative AI runners', async () => {
    const dataDir = makeTempDir('ff-cd-pass-');
    const srv = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });

    const rolesInvoked: string[] = [];
    const baseBuiltin = srv.runners.get('builtin-sandbox');
    const mockGenerativeRunner: AgentRunner = {
      info: {
        id: 'mock-creative-llm',
        name: 'Mock Creative LLM',
        kind: 'api',
        available: true,
        description: 'Simulates a real generative API runner',
        detail: 'test',
      },
      async runTask(ctx: AgentTaskContext): Promise<AgentTaskResult> {
        rolesInvoked.push(`${ctx.stageId}:${ctx.role}`);
        if (ctx.stageId === 'S2_ARCH_DB' && ctx.role === 'creative-director') {
          fs.mkdirSync(path.join(ctx.workspacePath, '.pipeline'), { recursive: true });
          fs.writeFileSync(
            path.join(ctx.workspacePath, ROOT_DESIGN_MD_REL),
            '# DESIGN.md — Bespoke Acoustic Aluminium Stage\n',
            'utf8'
          );
          fs.writeFileSync(
            path.join(ctx.workspacePath, DESIGN_TOKENS_CSS_REL),
            ':root { --ff-color-primary: #1f4e46; --ff-radius: 12px; }\n',
            'utf8'
          );
          fs.writeFileSync(
            path.join(ctx.workspacePath, DESIGN_PROTOTYPE_REL),
            '<!doctype html><html><body><svg id="bespoke-acoustic-wave"></svg></body></html>',
            'utf8'
          );
          return {
            summary: 'Crafted bespoke acoustic stage',
            filesWritten: [ROOT_DESIGN_MD_REL, DESIGN_TOKENS_CSS_REL, DESIGN_PROTOTYPE_REL],
            rawOutput: '',
          };
        }
        return baseBuiltin.runTask(ctx);
      },
    };
    srv.runners.register(mockGenerativeRunner);

    try {
      const proj = srv.orchestrator.createProject({
        name: '声学工作室品牌站',
        requirement: '打造极简声学工作室品牌官网与交互调音展示台',
        requestedProfileId: 'web-fullstack',
        runnerId: 'mock-creative-llm',
        requireGate1: true,
        requireGate2: false,
      });
      const prevVqa = process.env.FORGEFLOW_VISUAL_QA;
      process.env.FORGEFLOW_VISUAL_QA = 'false';
      try {
        const run = srv.orchestrator.startRun(proj.id);
        await srv.orchestrator.waitForRunIdle(run.id);
        const detail = srv.orchestrator.getRunDetail(run.id)!;
        expect(detail.run.status).toBe('waiting_gate');
        expect(rolesInvoked).toContain('S2_ARCH_DB:solution-architect');
        expect(rolesInvoked).toContain('S2_ARCH_DB:creative-director');
        expect(detail.designSpec?.authoredBy).toBe('ai-art-director');
        expect(detail.designSpec?.tokens.primaryColor).toBe('#1f4e46');
        expect(srv.orchestrator.readDesignPrototypeHtmlForRun(run.id)).toContain(
          'bespoke-acoustic-wave'
        );
      } finally {
        if (prevVqa === undefined) delete process.env.FORGEFLOW_VISUAL_QA;
        else process.env.FORGEFLOW_VISUAL_QA = prevVqa;
      }
    } finally {
      await srv.gracefulShutdown('test-done');
    }
  });

  it('preserves greenfield classification & approved brand identity across v1 → v2 iterations and exports design contract in audit report', async () => {
    const dataDir = makeTempDir('ff-v1-v2-continuity-');
    const srv = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });

    try {
      const proj = srv.orchestrator.createProject({
        name: '山海咖啡会员工作台',
        requirement: '做一个精品咖啡会员管理与烘焙订单网站',
        requestedProfileId: 'web-fullstack',
        runnerId: 'builtin-sandbox',
        requireGate1: false,
        requireGate2: false,
      });

      const run1 = srv.orchestrator.startRun(proj.id);
      await srv.orchestrator.waitForRunIdle(run1.id);
      const detail1 = srv.orchestrator.getRunDetail(run1.id)!;
      expect(detail1.run.status).toBe('completed');
      expect(detail1.designSpec?.isBrownfield).toBe(false);
      expect(detail1.designSpec?.mode).toBe('generate');
      const v1Primary = detail1.designSpec?.tokens.primaryColor;

      // Start Iteration v2 (non-visual backend change): must NOT flip to brownfield even though package.json now exists
      const run2 = srv.orchestrator.startRun(proj.id, {
        changeRequest: '补充订单批量导出 CSV 能力',
      });
      await srv.orchestrator.waitForRunIdle(run2.id);
      const detail2 = srv.orchestrator.getRunDetail(run2.id)!;
      expect(detail2.run.status).toBe('completed');
      expect(detail2.designSpec?.isBrownfield).toBe(false);
      expect(detail2.designSpec?.mode).toBe('generate');
      expect(detail2.designSpec?.tokens.primaryColor).toBe(v1Primary);

      const exportedMd = srv.orchestrator.exportRunReportMarkdown(run2.id);
      expect(exportedMd).toContain('## 2.2 UI 设计契约与视觉方案');
      expect(exportedMd).toContain(v1Primary!);
      expect(exportedMd).toContain('design-figma.svg');
    } finally {
      await srv.gracefulShutdown('test-done');
    }
  });

  it('exports Figma-ready multi-artboard layered vector SVG and W3C DTCG Figma Variables JSON via HTTP API', async () => {
    const dataDir = makeTempDir('ff-figma-export-');
    const srv = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const proj = srv.orchestrator.createProject({
        name: '北辰工单看板',
        requirement: '打造极简敏捷团队看板拖拽与工单流转系统',
        requestedProfileId: 'web-fullstack',
        runnerId: 'builtin-sandbox',
        requireGate1: true,
        requireGate2: false,
      });

      const run = srv.orchestrator.startRun(proj.id);
      await srv.orchestrator.waitForRunIdle(run.id);
      const detail = srv.orchestrator.getRunDetail(run.id)!;
      expect(detail.run.status).toBe('waiting_gate');
      expect(detail.designSpec?.figmaSvgFile).toBe('.pipeline/design-figma.svg');
      expect(detail.designSpec?.figmaTokensFile).toBe('.pipeline/design-tokens.figma.json');

      // 1. Fetch Figma Layered Vector Artboards (.svg)
      const svgRes = await fetch(`${base}/api/runs/${run.id}/design-figma.svg?download=1`);
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get('content-type')).toContain('image/svg+xml');
      expect(svgRes.headers.get('content-disposition')).toContain('-figma.svg');
      const svgText = await svgRes.text();
      expect(svgText).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
      expect(svgText).toContain('id="Artboard_1_Design_System_Tokens"');
      expect(svgText).toContain('id="Artboard_2_Desktop_1440x900"');
      expect(svgText).toContain('id="Artboard_3_Mobile_390x844"');
      expect(svgText).not.toContain('<foreignObject');
      expect(svgText.toLowerCase()).toContain(detail.designSpec!.tokens.primaryColor.toLowerCase());

      // 2. Fetch W3C DTCG Figma Variables (.json)
      const tokensRes = await fetch(
        `${base}/api/runs/${run.id}/design-tokens.figma.json?download=1`
      );
      expect(tokensRes.status).toBe(200);
      expect(tokensRes.headers.get('content-type')).toContain('application/json');
      expect(tokensRes.headers.get('content-disposition')).toContain('-figma-tokens.json');
      const tokensJson = (await tokensRes.json()) as {
        color: { primary: { $type: string; $value: string } };
        radius: { outer: { $type: string; $value: string }; inner: { $type: string; $value: string } };
        motion: { easing: { $type: string; $value: number[] } };
      };
      expect(tokensJson.color.primary.$type).toBe('color');
      expect(tokensJson.color.primary.$value).toBe(detail.designSpec!.tokens.primaryColor);
      expect(tokensJson.radius.outer.$type).toBe('dimension');
      expect(tokensJson.motion.easing.$type).toBe('cubicBezier');
      expect(tokensJson.motion.easing.$value).toHaveLength(4);
    } finally {
      await srv.gracefulShutdown('test-done');
    }
  });

  it('supports optional GATE_0_PRD and GATE_1B_TESTS checkpoints with inline gateDigest and intercepts destructive SQL at GATE_DESTRUCTIVE_SQL', async () => {
    const dataDir = makeTempDir('ff-human-gates-');
    const srv = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });

    try {
      // Part A: Optional GATE_0_PRD (after S1) & GATE_1B_TESTS (after S3)
      const projA = srv.orchestrator.createProject({
        name: '严选供应链台账',
        requirement: '开发企业采购订单台账与对账核销系统',
        requestedProfileId: 'api-service',
        runnerId: 'builtin-sandbox',
        requirePrdGate: true,
        requireGate1: false,
        requireTestGate: true,
        requireGate2: false,
      });

      const runA = srv.orchestrator.startRun(projA.id);
      await srv.orchestrator.waitForRunIdle(runA.id);
      let detailA = srv.orchestrator.getRunDetail(runA.id)!;
      const gate0 = detailA.gates.find((g) => g.gateKey === 'GATE_0_PRD' && g.status === 'pending');
      expect(gate0).toBeDefined();
      expect(detailA.gateDigest?.prdExcerpt).toBeTruthy();

      srv.orchestrator.resolveGate(gate0!.id, 'approve', 'PRD 范围确认无误');
      await srv.orchestrator.waitForRunIdle(runA.id);
      detailA = srv.orchestrator.getRunDetail(runA.id)!;
      const gate1b = detailA.gates.find(
        (g) => g.gateKey === 'GATE_1B_TESTS' && g.status === 'pending'
      );
      expect(gate1b).toBeDefined();
      expect((detailA.gateDigest?.taskSlices.length ?? 0) > 0).toBe(true);
      expect((detailA.gateDigest?.lockedTestFiles.length ?? 0) > 0).toBe(true);

      srv.orchestrator.resolveGate(gate1b!.id, 'approve', '验收切片与测试锁确认通过');
      await srv.orchestrator.waitForRunIdle(runA.id);
      detailA = srv.orchestrator.getRunDetail(runA.id)!;
      expect(detailA.run.status).toBe('completed');

      // Part B: Smart GATE_DESTRUCTIVE_SQL pauses unattended runs before migrate executes
      const builtin = srv.runners.get('builtin-sandbox');
      let injectedDropSql = false;
      srv.runners.register({
        info: {
          id: 'mock-destructive-sql-runner',
          name: 'Destructive SQL Mock',
          kind: 'builtin',
          available: true,
          description: 'Injects DROP TABLE migration once in S4',
          detail: 'Mock runner for GATE_DESTRUCTIVE_SQL test',
        },
        async runTask(ctx) {
          const res = await builtin.runTask(ctx);
          if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder' && !injectedDropSql) {
            injectedDropSql = true;
            const migDir = path.join(ctx.workspacePath, 'migrations');
            fs.mkdirSync(migDir, { recursive: true });
            fs.writeFileSync(
              path.join(migDir, '999_cleanup_obsolete.sql'),
              'DROP TABLE IF EXISTS obsolete_audit_tmp;\n',
              'utf8'
            );
          }
          return res;
        },
      });

      const projB = srv.orchestrator.createProject({
        name: '数据迁移审批演练',
        requirement: '构建带历史表清理的后端接口服务',
        requestedProfileId: 'api-service',
        runnerId: 'mock-destructive-sql-runner',
        requireGate1: false,
        requireGate2: false,
      });
      const runB = srv.orchestrator.startRun(projB.id);
      await srv.orchestrator.waitForRunIdle(runB.id);
      let detailB = srv.orchestrator.getRunDetail(runB.id)!;
      expect(detailB.run.status).toBe('waiting_gate');
      const sqlGate = detailB.gates.find(
        (g) => g.gateKey === 'GATE_DESTRUCTIVE_SQL' && g.status === 'pending'
      );
      expect(sqlGate).toBeDefined();
      expect(detailB.gateDigest?.destructiveSqlFindings[0]?.rule).toBe('DROP_TABLE');

      // Admin approves the intentional DROP TABLE -> pipeline resumes S4 and completes!
      srv.orchestrator.resolveGate(sqlGate!.id, 'approve', 'DBA 已确认废弃临时表可清理', 'dba-admin');
      await srv.orchestrator.waitForRunIdle(runB.id);
      detailB = srv.orchestrator.getRunDetail(runB.id)!;
      expect(detailB.run.status).toBe('completed');
      expect(
        detailB.events.some((e) => e.eventType === 'migration_guard_human_approved')
      ).toBe(true);
    } finally {
      await srv.gracefulShutdown('test-done');
    }
  });

  it('proactively completes implicit UX essentials for brief requirements while restraining unrequested login/payment bloat and exposing transparent Gate digest', async () => {
    // 1. Brief requirement without auth/payment -> completes UX essentials & restrains login/payment walls
    const brief = deriveUxExpansionForRequirement('做一个精品咖啡馆菜单与点单页面', 'web');
    expect(brief.isBriefRequirement).toBe(true);
    expect(brief.uxCompletions.some((c) => c.includes('示例数据'))).toBe(true);
    expect(brief.uxCompletions.some((c) => c.includes('闭环'))).toBe(true);
    expect(brief.restrainedNonGoals.some((n) => n.includes('免登录'))).toBe(true);
    expect(brief.restrainedNonGoals.some((n) => n.includes('支付网关'))).toBe(true);

    // 2. Explicit auth + payment requirement -> respects user intent and does NOT exclude auth/payment
    const explicit = deriveUxExpansionForRequirement(
      '开发一个支持账号注册登录、RBAC 角色鉴权与微信支付收银的企业采购商城',
      'web'
    );
    expect(explicit.restrainedNonGoals.some((n) => n.includes('免登录'))).toBe(false);
    expect(explicit.restrainedNonGoals.some((n) => n.includes('支付网关'))).toBe(false);

    // 3. Parses custom LLM-authored UX sections from 01-prd.md and surfaces them in Gate 1 digest
    const parsedCustom = parsePrdUxExpansionSections(
      [
        '# PRD',
        '## 体验自动补全 (UX Experience Completions)',
        '- 首屏预置 4 款精品手冲豆单，支持按烘焙度即时筛选',
        '- 加入清单自动计算杯数与小计，提交时防连点并弹出取餐号反馈',
        '## 首期克制边界 (Restrained Non-Goals)',
        '- 免注册直接点单，不设强制手机号登录墙',
      ].join('\n'),
      '做一个咖啡点单页',
      'web'
    );
    expect(parsedCustom.uxCompletions).toHaveLength(2);
    expect(parsedCustom.uxCompletions[0]).toContain('手冲豆单');
    expect(parsedCustom.restrainedNonGoals).toEqual(['免注册直接点单，不设强制手机号登录墙']);

    const dataDir = makeTempDir('ff-ux-brief-gate-');
    const srv = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });
    try {
      const proj = srv.orchestrator.createProject({
        name: '极简点单台',
        requirement: '做一个精品咖啡点单页',
        requestedProfileId: 'web-fullstack',
        runnerId: 'builtin-sandbox',
        requireGate1: true,
        requireGate2: false,
      });
      const run = srv.orchestrator.startRun(proj.id);
      await srv.orchestrator.waitForRunIdle(run.id);
      const detail = srv.orchestrator.getRunDetail(run.id)!;
      expect(detail.run.status).toBe('waiting_gate');
      expect(detail.gateDigest?.isBriefRequirement).toBe(true);
      expect((detail.gateDigest?.uxCompletions?.length ?? 0) >= 3).toBe(true);
      expect(detail.gateDigest?.restrainedNonGoals?.some((n) => n.includes('免登录'))).toBe(true);
    } finally {
      await srv.gracefulShutdown('test-done');
    }
  });

  it('catches prototype 0px card padding, SVG ring text overflow, fused <svgwidth=> tags, transparent sticky nav, and dead JS events, and verifies operable mock demos', async () => {
    const {
      inspectPrototypeStaticIntegrity,
      prepareSandboxedPrototypeHtml,
    } = await import('../src/core/design-system.js');
    const { auditInteractiveDesignPrototype } = await import('../src/core/visual-qa.js');
    const { detectBrowserToolchain } = await import('../src/core/web-browser-verifier.js');

    // 1. Broken prototype reproducing all 6 real defects:
    //    - Fused <svgwidth="19"> leaving an empty .icon-box
    //    - Undefined CSS variable var(--missing-card-pad) collapsing .bento-card padding to 0px
    //    - SVG <text> "transactions / sec" overflowing r=37 ring stroke
    //    - Transparent fixed .nav bleeding over scrolled content
    //    - Leaked engineering meta-copy ("骨架屏、异常重试和空态")
    //    - Inline <script> SyntaxError (`translate3d(...));`) killing FAQ/Swap click handlers
    const brokenWs = makeTempDir('ff-proto-broken-');
    fs.mkdirSync(path.join(brokenWs, '.pipeline'), { recursive: true });
    const brokenHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #05070d; color: #f4f8fb; font-family: sans-serif; }
    .nav { position: fixed; top: 0; left: 0; right: 0; height: 64px; z-index: 50; display: flex; align-items: center; padding: 0 24px; }
    main > section { padding: var(--missing-sec-pad) 0; }
    .bento-card { padding: var(--missing-card-pad); min-height: 180px; width: 360px; border: 1px solid rgba(255,255,255,0.2); border-radius: 16px; background: rgba(255,255,255,0.04); }
    .icon-box { width: 38px; height: 38px; display: grid; place-items: center; border: 1px solid rgba(34,211,238,0.3); border-radius: 10px; }
  </style>
</head>
<body>
  <nav class="nav">NovaChain</nav>
  <main style="padding-top: 80px;">
    <section id="features" style="min-height: 620px;">
      <article class="bento-card">
        <div style="display:flex;justify-content:space-between;">
          <div><h3>跨链流动性桥</h3><p>资产路径自动选择。</p></div>
          <span class="icon-box"><svgwidth="19" height="19" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5"/></svg></span>
        </div>
        <svg viewBox="0 0 120 120" style="width:168px;height:168px;">
          <circle cx="60" cy="60" r="48" fill="none" stroke="#22d3ee" stroke-width="10"/>
          <circle cx="60" cy="60" r="37" fill="none" stroke="#34d399" stroke-width="2"/>
          <text x="60" y="56" text-anchor="middle" fill="#f4f8fb" font-size="24">12k</text>
          <text x="60" y="76" text-anchor="middle" fill="#9aa8ba" font-size="11">transactions / sec</text>
        </svg>
      </article>
    </section>
    <section id="market" style="min-height: 560px;">
      <h2>实时行情</h2>
      <p>搜索、筛选、骨架屏、异常重试和空态全部可直接体验。</p>
      <table><tbody id="marketBody"></tbody></table>
      <div class="faq-item"><button class="faq-q" aria-expanded="false">合约是否经过审计？</button><div class="faq-panel" style="max-height:0;overflow:hidden;"><p>三方机构审计。</p></div></div>
      <button data-open-swap type="button">启动模拟兑换</button>
    </section>
  </main>
  <script>
    const bad = () => {
      document.body.style.transform = \`translate3d(0,0,0)\`);
    };
  </script>
</body>
</html>`;
    fs.writeFileSync(path.join(brokenWs, '.pipeline/design-prototype.html'), brokenHtml, 'utf8');

    const staticBroken = inspectPrototypeStaticIntegrity(brokenHtml);
    expect(staticBroken.valid).toBe(false);
    expect(staticBroken.hasFatalSyntaxOrTagError).toBe(true);
    expect(staticBroken.violations.some((v) => v.includes('<svgwidth='))).toBe(true);
    expect(staticBroken.violations.some((v) => v.includes('JavaScript 语法错误'))).toBe(true);
    expect(staticBroken.violations.some((v) => v.includes('--missing-card-pad'))).toBe(true);
    expect(staticBroken.violations.some((v) => v.includes('SLOP_PROMPT_META_LEAKAGE'))).toBe(true);

    const browser = detectBrowserToolchain(true);
    if (browser.available && browser.executablePath) {
      const brokenLive = await auditInteractiveDesignPrototype(brokenWs);
      expect(brokenLive.passed).toBe(false);
      expect(brokenLive.layoutViolations.some((v) => v.includes('卡片容器缺少内边距'))).toBe(true);
      expect(brokenLive.layoutViolations.some((v) => v.includes('SVG 环形图内文字'))).toBe(true);
      expect(brokenLive.layoutViolations.some((v) => v.includes('空白图标容器'))).toBe(true);
      expect(brokenLive.layoutViolations.some((v) => v.includes('吸顶导航栏'))).toBe(true);
      expect(brokenLive.interactionViolations.some((v) => v.includes('语法') || v.includes('异常') || v.includes('未展开'))).toBe(true);

      // 2. Clean operable mock prototype with externalized design-tokens.css + localStorage usage passes 100%
      const cleanWs = makeTempDir('ff-proto-clean-');
      fs.mkdirSync(path.join(cleanWs, '.pipeline'), { recursive: true });
      fs.writeFileSync(
        path.join(cleanWs, '.pipeline/design-tokens.css'),
        ':root { --ff-space-section: 64px; --ff-space-card: 24px; --ff-color-primary: #22d3ee; }\n',
        'utf8'
      );
      const cleanHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #05070d; color: #f4f8fb; font-family: sans-serif; }
    .nav { position: fixed; top: 0; left: 0; right: 0; height: 64px; z-index: 50; display: flex; align-items: center; justify-content: space-between; padding: 0 28px; background: rgba(5,7,13,0.82); backdrop-filter: blur(16px); border-bottom: 1px solid rgba(255,255,255,0.08); }
    main > section { padding: var(--ff-space-section) 28px; max-width: 1120px; margin: 0 auto; }
    .bento-card { padding: var(--ff-space-card); min-height: 190px; border: 1px solid rgba(255,255,255,0.12); border-radius: 16px; background: rgba(255,255,255,0.04); }
    .icon-box { width: 38px; height: 38px; display: grid; place-items: center; border: 1px solid rgba(34,211,238,0.3); border-radius: 10px; color: #22d3ee; }
    .faq-panel { display: none; padding: 12px 0 4px; color: #9aa8ba; }
    .faq-item.open .faq-panel { display: block; }
    .modal-backdrop { position: fixed; inset: 0; display: none; place-items: center; background: rgba(0,0,0,0.65); z-index: 80; }
    .modal-backdrop.open { display: grid; }
    .modal { width: 360px; padding: 24px; border-radius: 16px; background: #111827; border: 1px solid rgba(34,211,238,0.3); }
  </style>
</head>
<body>
  <nav class="nav"><strong>NovaChain</strong><button data-open-swap type="button" style="min-height:40px;padding:0 16px;">立即体验</button></nav>
  <main style="padding-top: 72px;">
    <section id="features">
      <article class="bento-card">
        <div style="display:flex;justify-content:space-between;align-items:start;gap:16px;">
          <div><h3 style="margin:0 0 6px;">跨链流动性桥</h3><p style="margin:0;color:#9aa8ba;">十二条主流网络原子清算通路，亚秒级确认。</p></div>
          <span class="icon-box"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="12" r="3"/><circle cx="18" cy="12" r="3"/><path d="M9 12h6"/></svg></span>
        </div>
        <div style="display:flex;align-items:center;gap:18px;margin-top:16px;">
          <svg viewBox="0 0 120 120" style="width:140px;height:140px;">
            <circle cx="60" cy="60" r="48" fill="none" stroke="#22d3ee" stroke-width="9"/>
            <circle cx="60" cy="60" r="37" fill="none" stroke="#34d399" stroke-width="2"/>
            <text x="60" y="57" text-anchor="middle" fill="#f4f8fb" font-size="22" font-weight="700">12k</text>
            <text x="60" y="76" text-anchor="middle" fill="#9aa8ba" font-size="11">TPS</text>
          </svg>
          <span style="color:#9aa8ba;font-size:13px;">峰值每秒并发清算笔数</span>
        </div>
      </article>
    </section>
    <section id="market">
      <h2 style="margin:0 0 16px;">实时链上行情</h2>
      <div style="display:flex;gap:10px;margin-bottom:16px;flex-wrap:wrap;">
        <input id="searchInput" type="search" placeholder="搜索 NOVA / BTC" style="min-height:40px;padding:0 12px;" />
        <button type="button" data-filter="all" aria-pressed="true" style="min-height:40px;padding:0 12px;">全部</button>
        <button type="button" data-filter="up" aria-pressed="false" style="min-height:40px;padding:0 12px;">上涨</button>
      </div>
      <table style="width:100%;border-collapse:collapse;"><tbody id="marketBody"></tbody></table>
    </section>
    <section id="faq">
      <h2 style="margin:0 0 14px;">常见问题</h2>
      <div class="faq-item" style="padding:16px 20px;border:1px solid rgba(255,255,255,0.12);border-radius:12px;">
        <button class="faq-q" type="button" aria-expanded="false" style="width:100%;background:none;border:0;color:#f4f8fb;text-align:left;font-size:15px;">NovaChain 是否经过合约审计？</button>
        <div class="faq-panel">核心金库与跨链桥合约已完成三轮独立安全审计并公开链上时间锁。</div>
      </div>
    </section>
  </main>
  <div id="swapModal" class="modal-backdrop">
    <div class="modal" role="dialog" aria-modal="true" aria-label="模拟兑换">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <strong>模拟兑换</strong>
        <button id="closeSwap" type="button" aria-label="关闭">×</button>
      </div>
      <input id="swapAmt" value="100" style="width:100%;min-height:40px;padding:0 10px;margin-bottom:10px;" />
      <button type="button" data-percent="25" style="min-height:34px;padding:0 10px;">25%</button>
    </div>
  </div>
  <script>
    const coins = [{ s: 'NOVA', p: '2.418', up: true }, { s: 'BTC', p: '67,420', up: true }, { s: 'ETH', p: '3,580', up: false }];
    let filter = 'all', q = '';
    const tbody = document.getElementById('marketBody');
    function render() {
      const list = coins.filter(c => (filter === 'all' || c.up) && (!q || c.s.toLowerCase().includes(q)));
      tbody.replaceChildren();
      if (!list.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.style.padding = '10px';
        td.textContent = '无匹配币种';
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
      }
      for (const c of list) {
        const tr = document.createElement('tr');
        const td1 = document.createElement('td');
        td1.style.padding = '10px';
        td1.textContent = c.s;
        const td2 = document.createElement('td');
        td2.style.padding = '10px';
        td2.textContent = '$' + c.p;
        tr.append(td1, td2);
        tbody.appendChild(tr);
      }
    }
    render();
    document.getElementById('searchInput').addEventListener('input', e => { q = e.target.value.trim().toLowerCase(); render(); });
    document.querySelectorAll('[data-filter]').forEach(btn => btn.addEventListener('click', () => {
      filter = btn.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      render();
    }));
    const faqItem = document.querySelector('.faq-item');
    const faqBtn = document.querySelector('.faq-q');
    faqBtn.addEventListener('click', () => {
      const open = faqItem.classList.toggle('open');
      faqBtn.setAttribute('aria-expanded', String(open));
    });
    const modal = document.getElementById('swapModal');
    document.querySelector('[data-open-swap]').addEventListener('click', () => {
      localStorage.setItem('novachain.lastOpen', '1');
      modal.classList.add('open');
    });
    document.querySelector('[data-percent]').addEventListener('click', () => {
      document.getElementById('swapAmt').value = '2500';
      localStorage.setItem('novachain.quote', '2500');
    });
    document.getElementById('closeSwap').addEventListener('click', () => modal.classList.remove('open'));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') modal.classList.remove('open'); });
  </script>
</body>
</html>`;
      fs.writeFileSync(path.join(cleanWs, '.pipeline/design-prototype.html'), cleanHtml, 'utf8');

      const sandboxed = prepareSandboxedPrototypeHtml(cleanWs, cleanHtml);
      expect(sandboxed).toContain('--ff-space-card: 24px');
      expect(sandboxed).toContain('ff-sandbox-storage-shim');

      const cleanLive = await auditInteractiveDesignPrototype(cleanWs);
      expect(
        cleanLive.passed,
        [...cleanLive.staticViolations, ...cleanLive.layoutViolations, ...cleanLive.interactionViolations].join(' | ')
      ).toBe(true);
      expect(cleanLive.verifiedInteractions).toBeGreaterThanOrEqual(4);
      expect(cleanLive.screenshotCaptured).toBe(true);
    }
  });

  it('auto-inlines 120fps Motion Kit + WebGL 3D engine into S2 prototypes and verifies live 3D mount in Headless Chrome', async () => {
    // 1. Verify inline Motion+WebGL+Globe bundle compiles with zero JS syntax errors
    const inlineJs = buildInlineMotionKitBundleJs();
    expect(() => new vm.Script(inlineJs)).not.toThrow();
    expect(inlineJs).toContain('window.ForgeFlowMotion');
    expect(inlineJs).toContain('mountWebglStage');
    expect(inlineJs).toContain('mountInteractiveGlobe');

    // 2. Verify SSRF protection blocks loopback / RFC1918 / non-HTTPS targets before launching Chrome
    expect(await extractLiveWebsiteStyleDna('http://example.com')).toBeNull();
    expect(await extractLiveWebsiteStyleDna('https://127.0.0.1:8080/')).toBeNull();
    expect(await extractLiveWebsiteStyleDna('https://localhost/')).toBeNull();
    expect(await extractLiveWebsiteStyleDna('https://192.168.1.10/')).toBeNull();

    // 3. Verify Replica Blueprint formatter emits authoritative color, nav, hero & section directives
    const replicaPrompt = formatReferenceReplicaPromptBlock(
      {
        url: 'https://www.bitget.com/',
        title: 'Bitget | The Universal Exchange',
        polarity: 'dark',
        backgroundColor: '#151517',
        headerBackground: '#000000',
        surfaceColor: '#1d1e22',
        textColor: '#ffffff',
        mutedTextColor: '#9ca3af',
        accentColor: '#00f0ff',
        accentTextColor: '#151517',
        paletteSwatches: ['#00f0ff', '#151517', '#ffffff'],
        headingFont: 'Pulse, Arial, sans-serif',
        bodyFont: 'Pulse, Arial, sans-serif',
        h1FontSize: '56px',
        borderRadius: '8px',
        ctaBorderRadius: '8px',
        boxShadow: 'none',
        navItems: ['Buy crypto', 'Markets', 'Trade', 'Futures', 'Earn'],
        heroHeadline: 'GLOBAL ALPHA IN ONE',
        heroSubheadline: 'Sign up to claim a 6200 USDT welcome pack',
        heroCtas: ['Start now'],
        heroLayout: 'split-2col',
        sections: [
          {
            heading: 'Markets Overview',
            subtext: 'Real-time spot and futures liquidity',
            layoutHint: 'data-table',
            itemCount: 8,
            sampleLabels: ['BTC/USDT', 'ETH/USDT', 'BGB/USDT'],
          },
        ],
      },
      true
    );
    expect(replicaPrompt).toContain('REPLICA PRIORITY LAW');
    expect(replicaPrompt).toContain('#00f0ff');
    expect(replicaPrompt).toContain('Buy crypto | Markets | Trade | Futures | Earn');
    expect(replicaPrompt).toContain('GLOBAL ALPHA IN ONE');
    expect(replicaPrompt).toContain('Markets Overview');

    // 4. Verify S2 prepareSandboxedPrototypeHtml auto-injects Motion Kit CSS + JS and mounts WebGL 3D in real Chrome
    const { prepareSandboxedPrototypeHtml } = await import('../src/core/design-system.js');
    const { auditInteractiveDesignPrototype } = await import('../src/core/visual-qa.js');
    const { detectBrowserToolchain } = await import('../src/core/web-browser-verifier.js');

    const ws = makeTempDir('ff-proto-motion-3d-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.pipeline/design-tokens.css'),
      ':root { --ff-color-primary: #00f0ff; --ff-color-bg: #151517; --ff-color-surface: #1c1d21; --ff-color-text: #ffffff; --ff-space-card: 24px; }\n',
      'utf8'
    );
    const motionProtoHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Bitget-Caliber Spatial Exchange</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, sans-serif; background: var(--ff-color-bg, #151517); color: var(--ff-color-text, #fff); }
    header { position: sticky; top: 0; z-index: 50; height: 64px; display: flex; align-items: center; justify-content: space-between; padding: 0 32px; background: rgba(16, 16, 19, 0.88); border-bottom: 1px solid rgba(255,255,255,0.08); }
    main { max-width: 1180px; margin: 0 auto; padding: 48px 24px 80px; }
    main > section { margin-bottom: 64px; }
    .hero { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 32px; align-items: center; }
    .card { padding: var(--ff-space-card, 24px); border-radius: 12px; border: 1px solid rgba(255,255,255,0.1); background: var(--ff-color-surface, #1c1d21); }
    .kpi-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
    .btn { padding: 12px 22px; border-radius: 8px; border: 0; background: var(--ff-color-primary, #00f0ff); color: #151517; font-weight: 700; cursor: pointer; }
  </style>
</head>
<body>
  <header>
    <strong>BitFlow Exchange</strong>
    <nav style="display:flex;gap:18px;"><a href="#hero" style="color:#fff;text-decoration:none;">Markets</a><a href="#kpi" style="color:#fff;text-decoration:none;">Futures</a></nav>
    <button class="btn" type="button" data-ff-magnetic>Start now</button>
  </header>
  <main>
    <section id="hero" class="hero">
      <div>
        <h1 style="margin:0 0 14px;font-size:44px;line-height:1.15;">Global Alpha in One</h1>
        <p style="margin:0 0 20px;color:#cbd5e1;line-height:1.6;">Trade spot, futures and cross-chain liquidity with 120fps spatial telemetry.</p>
        <button class="btn" type="button" data-ff-magnetic>Launch Console</button>
      </div>
      <div class="card" data-ff-spotlight data-ff-tilt>
        <canvas data-ff-webgl="prism" data-ff-primary="#00f0ff" data-ff-accent="#10b981" style="width:100%;height:320px;display:block;"></canvas>
      </div>
    </section>
    <section id="kpi" class="kpi-grid">
      <article class="card" data-ff-spotlight data-ff-reveal>
        <h3 style="margin:0 0 8px;">24h Volume</h3>
        <div style="font-size:28px;font-weight:700;" data-ff-ticker="4280" data-ff-prefix="$" data-ff-suffix="M">0</div>
      </article>
      <article class="card" data-ff-spotlight data-ff-reveal>
        <h3 style="margin:0 0 8px;">Active Pairs</h3>
        <div style="font-size:28px;font-weight:700;" data-ff-ticker="820" data-ff-suffix="+">0</div>
      </article>
      <article class="card" data-ff-spotlight data-ff-reveal>
        <h3 style="margin:0 0 8px;">Reserve Ratio</h3>
        <div style="font-size:28px;font-weight:700;" data-ff-ticker="186" data-ff-suffix="%">0</div>
      </article>
    </section>
  </main>
</body>
</html>`;
    fs.writeFileSync(path.join(ws, '.pipeline/design-prototype.html'), motionProtoHtml, 'utf8');

    const sandboxed = prepareSandboxedPrototypeHtml(ws, motionProtoHtml);
    expect(sandboxed).toContain('ff-motion-kit-css');
    expect(sandboxed).toContain('ff-motion-kit-runtime');

    const browser = detectBrowserToolchain(true);
    if (browser.available && browser.executablePath) {
      const liveAudit = await auditInteractiveDesignPrototype(ws);
      expect(
        liveAudit.passed,
        [...liveAudit.staticViolations, ...liveAudit.layoutViolations, ...liveAudit.interactionViolations].join(' | ')
      ).toBe(true);
      expect(liveAudit.verifiedInteractions).toBeGreaterThanOrEqual(1);
    }
  });

  it('supports anytime export -> edit -> re-import round-trip for HTML prototype, Figma SVG, Variables JSON, and reference images', async () => {
    const dataDir = makeTempDir('ff-design-roundtrip-');
    const srv = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const proj = srv.orchestrator.createProject({
        name: '双向设计稿联调',
        requirement: '做一个极简财务看板与报销审批平台',
        requestedProfileId: 'web-fullstack',
        runnerId: 'builtin-sandbox',
        requireGate1: true,
        requireGate2: false,
      });

      const run = srv.orchestrator.startRun(proj.id);
      await srv.orchestrator.waitForRunIdle(run.id);
      const detail = srv.orchestrator.getRunDetail(run.id)!;
      expect(detail.run.status).toBe('waiting_gate');
      const selectedDirId = detail.designSpec!.selectedDirectionId!;

      // 1. Export HTML prototype (standalone download), edit title & CSS token, re-import
      const exportedProtoRes = await fetch(
        `${base}/api/projects/${proj.id}/design/artifacts/prototype?download=1`
      );
      expect(exportedProtoRes.status).toBe(200);
      const exportedHtml = await exportedProtoRes.text();
      expect(exportedHtml).toContain('双向设计稿联调');

      const editedHtml = exportedHtml
        .replace('双向设计稿联调', '双向设计稿联调 · 精修版 V2')
        .replace(/--ff-color-primary:\s*#[0-9a-fA-F]{3,8};/, '--ff-color-primary: #c2410c;');

      const reimportProtoRes = await fetch(`${base}/api/projects/${proj.id}/design`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({ prototypeHtml: editedHtml }),
      });
      expect(reimportProtoRes.status).toBe(200);
      const reimportedProto = (await reimportProtoRes.json()) as {
        designSpec: {
          authoredBy?: string;
          customPrototypeImported?: boolean;
          tokens: { primaryColor: string };
        };
      };
      expect(reimportedProto.designSpec.authoredBy).toBe('user-edited');
      expect(reimportedProto.designSpec.customPrototypeImported).toBe(true);
      expect(reimportedProto.designSpec.tokens.primaryColor.toLowerCase()).toBe('#c2410c');

      // Verify Gate 1 preview with current selectedDirectionId serves the edited HTML without duplicating injected tags
      const previewRes = await fetch(
        `${base}/api/runs/${run.id}/design-prototype?direction=${encodeURIComponent(selectedDirId)}`
      );
      expect(previewRes.status).toBe(200);
      const previewHtml = await previewRes.text();
      expect(previewHtml).toContain('双向设计稿联调 · 精修版 V2');
      expect(previewHtml.match(/id="ff-design-tokens-inline"/g)?.length).toBe(1);
      expect(previewHtml.match(/id="ff-sandbox-storage-shim"/g)?.length).toBe(1);

      // 2. Export Figma SVG, edit it (with an XSS probe), re-import & verify sanitization + persistence
      const exportedSvgRes = await fetch(
        `${base}/api/projects/${proj.id}/design/artifacts/figma-svg?download=1`
      );
      expect(exportedSvgRes.status).toBe(200);
      const exportedSvg = await exportedSvgRes.text();
      const editedSvg = exportedSvg.replace(
        '</svg>',
        '<g id="User_Edited_Badge" onload="alert(1)"><text x="40" y="40">Figma_Custom_Header_V2</text></g><script>alert(1)</script></svg>'
      );
      const reimportSvgRes = await fetch(`${base}/api/projects/${proj.id}/design`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({ figmaSvg: editedSvg }),
      });
      expect(reimportSvgRes.status).toBe(200);
      const runSvgAfter = await (await fetch(`${base}/api/runs/${run.id}/design-figma.svg`)).text();
      expect(runSvgAfter).toContain('Figma_Custom_Header_V2');
      expect(runSvgAfter).not.toContain('<script>');
      expect(runSvgAfter).not.toContain('onload=');

      // 3. Export Figma Variables JSON, edit primary + textMuted + radius.outer, re-import & verify full round-trip
      const exportedTokensRes = await fetch(
        `${base}/api/projects/${proj.id}/design/artifacts/figma-tokens?download=1`
      );
      expect(exportedTokensRes.status).toBe(200);
      const exportedTokens = (await exportedTokensRes.json()) as {
        color: { primary: { $value: string }; textMuted: { $value: string } };
        radius: { outer: { $value: string } };
      };
      exportedTokens.color.primary.$value = '#0f766e';
      exportedTokens.color.textMuted.$value = '#64748b';
      exportedTokens.radius.outer.$value = '18px';

      const reimportTokensRes = await fetch(`${base}/api/projects/${proj.id}/design`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({ designTokensJson: JSON.stringify(exportedTokens) }),
      });
      expect(reimportTokensRes.status).toBe(200);
      const afterTokens = (await reimportTokensRes.json()) as {
        designSpec: {
          tokens: { primaryColor: string; mutedTextColor: string; borderRadius: string };
        };
      };
      expect(afterTokens.designSpec.tokens.primaryColor).toBe('#0f766e');
      expect(afterTokens.designSpec.tokens.mutedTextColor).toBe('#64748b');
      expect(afterTokens.designSpec.tokens.borderRadius).toBe('18px');

      const tokensCssAfter = await (
        await fetch(`${base}/api/projects/${proj.id}/design/artifacts/tokens-css`)
      ).text();
      expect(tokensCssAfter).toContain('--ff-color-primary: #0f766e;');
      expect(tokensCssAfter).toContain('--ff-color-text-muted: #64748b;');
      expect(tokensCssAfter).toContain('--ff-radius: 18px;');

      // Custom Figma SVG must still be preserved after token update
      const svgStillPreserved = await (
        await fetch(`${base}/api/projects/${proj.id}/design/artifacts/figma-svg`)
      ).text();
      expect(svgStillPreserved).toContain('Figma_Custom_Header_V2');

      // 4. Verify ensureDesignArtifactsForS2 preserves user-edited HTML & SVG
      const s2Check = ensureDesignArtifactsForS2({
        workspacePath: proj.workspacePath,
        projectName: proj.name,
        requirement: proj.requirement,
        requestedMode: proj.designMode,
        isBrownfield: false,
        targetType: 'web',
      });
      expect(s2Check.spec.authoredBy).toBe('user-edited');
      expect(s2Check.spec.customPrototypeImported).toBe(true);
      expect(s2Check.spec.customFigmaSvgImported).toBe(true);
      expect(
        fs.readFileSync(path.join(proj.workspacePath, DESIGN_PROTOTYPE_REL), 'utf8')
      ).toContain('双向设计稿联调 · 精修版 V2');

      // 5. Upload 2 reference images and remove 1 individually via removeImageFilenames
      const addImgsRes = await fetch(`${base}/api/projects/${proj.id}/design`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({
          images: [
            { name: 'screen-a.png', label: '首页稿', dataUrl: TINY_PNG_DATA_URL },
            { name: 'screen-b.png', label: '详情稿', dataUrl: TINY_PNG_DATA_URL },
          ],
        }),
      });
      expect(addImgsRes.status).toBe(200);
      const addedImgs = (await addImgsRes.json()) as {
        designRefs: { filename: string }[];
      };
      expect(addedImgs.designRefs).toHaveLength(2);

      const removeOneRes = await fetch(`${base}/api/projects/${proj.id}/design`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({
          removeImageFilenames: [addedImgs.designRefs[0]!.filename],
        }),
      });
      expect(removeOneRes.status).toBe(200);
      const afterRemove = (await removeOneRes.json()) as {
        designRefs: { filename: string }[];
      };
      expect(afterRemove.designRefs).toHaveLength(1);
      expect(afterRemove.designRefs[0]!.filename).toBe(addedImgs.designRefs[1]!.filename);

      const refFetchRes = await fetch(
        `${base}/api/projects/${proj.id}/design-refs/${encodeURIComponent(afterRemove.designRefs[0]!.filename)}`
      );
      expect(refFetchRes.status).toBe(200);
      expect(refFetchRes.headers.get('content-type')).toBe('image/png');
    } finally {
      await srv.gracefulShutdown('test-done');
    }
  });

  it('promotes S2 design prototype 1:1 into public/, preserves <body> in S4 snapshots, and flags visual/DOM drift in S5 parity audit', () => {
    const ws = makeTempDir('ff-design-parity-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    const hugeStylePad = Array.from(
      { length: 450 },
      (_, i) => `.pad-${i} { color: var(--ff-color-text); margin: 0; padding: 0; }`
    ).join('\n');
    const prototypeHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>NEXA | 全球虚拟资产交易平台</title>
  <link rel="stylesheet" href="./design-tokens.css">
  <style>
    body { background: var(--ff-color-bg); color: var(--ff-color-text); }
    ${hugeStylePad}
  </style>
</head>
<body>
  <nav class="nav">
    <a href="#buy">Buy crypto</a>
    <a href="#markets">Markets</a>
    <a href="#trade">Trade</a>
    <a href="#futures">Futures</a>
    <a href="#earn">Earn</a>
    <a href="#inst">Institution</a>
    <a href="#ai">AI &amp; more</a>
  </nav>
  <main>
    <section id="hero"><h1>GLOBAL ALPHA IN ONE</h1><div class="hero-kpis" data-ff-reveal>$28.6B</div></section>
    <section id="markets"><h2>Markets</h2></section>
    <section id="bento"><h2>Capabilities</h2></section>
    <section id="console"><h2>Console</h2></section>
    <section id="security"><h2>Security</h2></section>
    <section id="faq"><h2>FAQ</h2></section>
  </main>
  <script>window.__NEXA_BOOTED__ = true;</script>
</body>
</html>`;
    fs.writeFileSync(path.join(ws, DESIGN_PROTOTYPE_REL), prototypeHtml, 'utf8');
    fs.writeFileSync(
      path.join(ws, DESIGN_SPEC_REL),
      JSON.stringify({ mode: 'generate', authoredBy: 'ai-art-director', tokens: { primaryColor: '#00f0ff' } }),
      'utf8'
    );

    // 1. S4 workspace snapshot preserves <body> even when <style> exceeds 25KB
    const snapshot = buildWorkspaceContextSnapshot(ws, 180_000, {
      stageId: 'S4_BUILD_HEAL',
      role: 'fullstack-coder',
    });
    expect(snapshot).toContain('GLOBAL ALPHA IN ONE');
    expect(snapshot).toContain('Buy crypto');
    expect(snapshot).toContain('id="faq"');

    // 2. promoteDesignPrototypeToPublic extracts CSS/JS into CSP-safe public/ files with 1:1 DOM fidelity
    const promoted = promoteDesignPrototypeToPublic(ws);
    expect(promoted.promoted).toBe(true);
    expect(promoted.filesWritten).toContain('public/index.html');
    expect(promoted.filesWritten).toContain('public/styles.css');
    expect(promoted.filesWritten).toContain('public/app.js');
    expect(promoted.filesWritten).toContain('public/prototype-runtime.js');

    const prodHtml = fs.readFileSync(path.join(ws, 'public/index.html'), 'utf8');
    expect(prodHtml).toContain('GLOBAL ALPHA IN ONE');
    expect(prodHtml).toContain('Buy crypto');
    expect(prodHtml).toContain('href="/styles.css"');
    expect(prodHtml).toContain('href="/motion-kit.css"');
    expect(prodHtml).toContain('src="/app.js"');
    expect(prodHtml).toContain('src="/prototype-runtime.js"');
    expect(prodHtml).not.toContain('window.__NEXA_BOOTED__'); // No inline script violating script-src 'self'

    const runtimeJs = fs.readFileSync(path.join(ws, 'public/prototype-runtime.js'), 'utf8');
    expect(runtimeJs).toContain('window.__NEXA_BOOTED__ = true');

    // 3. Faithfully promoted production page passes S5 deterministic parity audit with 0 findings
    expect(auditPrototypeToProductionParity(ws)).toHaveLength(0);

    // 4. Rewriting public/index.html (dropping nav links & sections) or breaking motion-kit.css is caught immediately!
    fs.writeFileSync(
      path.join(ws, 'public/index.html'),
      `<!doctype html><html><body><nav><a href="#m">行情</a><a href="#t">交易</a></nav><main><section id="hero"><h1>GLOBAL ALPHA</h1></section><section id="m"></section></main></body></html>`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'public/motion-kit.css'),
      `[data-ff-reveal] {\n  opacity: 0;\n  transform: translate3d(0, 16px, 0);\n}\n`,
      'utf8'
    );
    const driftFindings = auditPrototypeToProductionParity(ws);
    expect(driftFindings.some((f) => f.category === 'missing_ui' && f.severity === 'critical')).toBe(true);
    expect(driftFindings.some((f) => f.category === 'design_mismatch' && f.title.includes('顶部导航栏'))).toBe(true);
    expect(driftFindings.some((f) => f.category === 'design_mismatch' && f.title.includes('页面模块数量'))).toBe(true);

    // 5. Static/mock showcase PRD switches code-reviewer to frontend static review mode (no bogus SQLite/Outbox demand)
    fs.writeFileSync(
      path.join(ws, '.pipeline/01-prd.md'),
      '# PRD\n就一个页面即可，不要后端服务，纯web页面即可，数据可以mock，主要是官网的风格，炫酷的动画效果\n',
      'utf8'
    );
    const reviewPrompt = buildAdversarialReviewPrompt(ws);
    expect(reviewPrompt).toContain('STATIC / MOCK-DATA WEB SHOWCASE');
    expect(reviewPrompt).toContain('do NOT fail or demand SQLite tables');

    // 6. S3 qa-engineer prompt warns that motion-kit.js is DOM-only & read-only so it never locks impossible DPR assertions
    const s3Prompt = buildStagePrompt({
      role: 'qa-engineer',
      stageId: 'S3_TASKS_TESTS',
      projectName: '虚拟币官网',
      slug: 'crypto-site',
      requirement: '就一个页面即可，不要后端服务，纯web页面即可，数据可以mock',
      iterationNo: 1,
      profile: webFullstackProfile,
      workspacePath: ws,
    });
    expect(s3Prompt).toContain('IMMUTABLE BUILT-IN KIT FILES');
    expect(s3Prompt).toContain('public/motion-kit.js');
    expect(s3Prompt).toContain('devicePixelRatio');
  });

  it('hardens SVG XSS sanitization, separates ESM module scripts during prototype promotion, and serves ETag/304 on design artifacts', async () => {
    // 1. Hardened SVG XSS sanitization
    const hostileSvg = `<svg xmlns="http://www.w3.org/2000/svg" onload="evil()">
      <style>@import url("https://evil.test/x.css"); .a { fill: url(javascript:alert(1)); }</style>
      <foreignObject width="100" height="100"><body xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></body></foreignObject>
      <a href="data:text/html,<script>alert(1)</script>" xlink:href="vbscript:msgbox(1)"><rect width="40" height="40"/></a>
      <g id="Safe_Layer"><text x="10" y="20">Clean Vector</text></g>
    </svg>`;
    const cleanSvg = sanitizeImportedFigmaSvg(hostileSvg);
    expect(cleanSvg).toContain('Clean Vector');
    expect(cleanSvg).not.toMatch(/<script|<foreignObject|onload=|@import|javascript:|vbscript:|data:text\/html/i);

    // 2. promoteDesignPrototypeToPublic keeps <script type="module"> in prototype-module.js and strips <base>
    const ws = makeTempDir('ff-esm-promote-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, DESIGN_PROTOTYPE_REL),
      `<!doctype html><html><head><base href="https://evil.test/"><title>ESM Proto</title></head><body><h1>Hello</h1><script type="module">import { initMotionKit } from './motion-kit.js'; initMotionKit();</script><script>window.__classic = 1;</script></body></html>`,
      'utf8'
    );
    const promoted = promoteDesignPrototypeToPublic(ws);
    expect(promoted.filesWritten).toContain('public/prototype-module.js');
    expect(promoted.filesWritten).toContain('public/prototype-runtime.js');
    const promotedHtml = fs.readFileSync(path.join(ws, 'public/index.html'), 'utf8');
    expect(promotedHtml).not.toContain('<base');
    expect(promotedHtml).toContain('src="/prototype-module.js"');
    const modJs = fs.readFileSync(path.join(ws, 'public/prototype-module.js'), 'utf8');
    expect(modJs).toContain("import { initMotionKit } from './motion-kit.js';");
    expect(modJs).not.toContain('(function(){');

    // 3. HTTP ETag + 304 Not Modified and automatic invalidation on re-import
    const dataDir = makeTempDir('ff-etag-srv-');
    const srv = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;
    try {
      const proj = srv.orchestrator.createProject({
        name: '缓存联调项目',
        requirement: '做一个极简展示页',
        requestedProfileId: 'web-fullstack',
        runnerId: 'builtin-sandbox',
      });
      await fetch(`${base}/api/projects/${proj.id}/design`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({
          prototypeHtml: '<!doctype html><html><head><title>V1</title></head><body><h1>V1</h1></body></html>',
        }),
      });
      const first = await fetch(`${base}/api/projects/${proj.id}/design/artifacts/prototype`);
      expect(first.status).toBe(200);
      const etag1 = first.headers.get('etag');
      expect(etag1).toBeTruthy();

      const cached = await fetch(`${base}/api/projects/${proj.id}/design/artifacts/prototype`, {
        headers: { 'if-none-match': etag1! },
      });
      expect(cached.status).toBe(304);

      // Re-import edited prototype -> ETag changes -> 200 with fresh HTML
      await fetch(`${base}/api/projects/${proj.id}/design`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({
          prototypeHtml: '<!doctype html><html><head><title>V2</title></head><body><h1>V2</h1></body></html>',
        }),
      });
      const updated = await fetch(`${base}/api/projects/${proj.id}/design/artifacts/prototype`, {
        headers: { 'if-none-match': etag1! },
      });
      expect(updated.status).toBe(200);
      expect(updated.headers.get('etag')).not.toBe(etag1);
      expect(await updated.text()).toContain('<h1>V2</h1>');
    } finally {
      await srv.gracefulShutdown('test-done');
    }
  });

  it('provides structured layout/surface/effect registries, compiles extended 120fps motion-kit cleanly, and keeps promoted prototypes + readonly kit blocker-free', () => {
    // 1. Structured aesthetic library: showcase vs restrained admin
    expect(Object.keys(LAYOUT_PATTERNS)).toHaveLength(5);
    expect(Object.keys(SURFACE_MATERIALS)).toHaveLength(6);
    expect(EFFECT_PRIMITIVES.length).toBeGreaterThanOrEqual(8);

    const cryptoBp = resolveDynamicAestheticBlueprint('做一个炫酷动效的虚拟币交易官网');
    expect(cryptoBp.layoutPattern.id).toBe('asymmetric-split-stage');
    expect(cryptoBp.surfaceMaterial.id).toBe('obsidian-glass');
    expect(cryptoBp.recommendedEffects).toContain('[data-ff-tabs]');
    expect(cryptoBp.promptBlock).toContain('Layout Architecture');
    expect(cryptoBp.promptBlock).toContain('Optical Surface Material');

    const adminBp = resolveDynamicAestheticBlueprint('做一个高密度财务报销ERP后台管理系统，不要动画');
    expect(adminBp.layoutPattern.id).toBe('command-workbench');
    expect(adminBp.surfaceMaterial.id).toBe('swiss-hairline');
    expect(adminBp.recommendedEffects.some((e) => /webgl|globe|beam|marquee/.test(e))).toBe(false);

    // 2. Upgraded motion-kit CSS + JS bundle compiles with 0 syntax errors & exports new primitives
    const kitCss = buildMotionKitCss();
    expect(kitCss).toContain('.ff-bento');
    expect(kitCss).toContain('.ff-glass');
    expect(kitCss).toContain('.ff-pressable');
    expect(kitCss).toContain('[data-ff-tabs]');
    expect(kitCss).toContain('[data-ff-shimmer]');
    expect(kitCss).toContain('[data-ff-scroll-progress]');
    expect(kitCss).toContain('[data-ff-grid-bg]');

    const inlineBundle = buildInlineMotionKitBundleJs();
    expect(() => new vm.Script(inlineBundle)).not.toThrow();
    expect(inlineBundle).toContain('mountSlidingTabs');
    expect(inlineBundle).toContain('mountScrollEffects');

    // 3. Promoted prototype normalizes empty catch {} and built-in motion-kit.js is exempt from GOD_FILE_MONOLITH
    const ws = makeTempDir('ff-aesthetic-stability-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'public'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'public/motion-kit.js'), buildMotionKitJs(), 'utf8');
    fs.writeFileSync(path.join(ws, 'public/motion-kit.css'), kitCss, 'utf8');
    fs.writeFileSync(
      path.join(ws, DESIGN_PROTOTYPE_REL),
      `<!doctype html><html><head><title>Stable</title></head><body><div data-ff-tabs><button aria-selected="true">A</button></div><script>try { localStorage.setItem('k','1'); } catch {}</script></body></html>`,
      'utf8'
    );

    const promoted = promoteDesignPrototypeToPublic(ws);
    expect(promoted.promoted).toBe(true);
    const runtimeJs = fs.readFileSync(path.join(ws, 'public/prototype-runtime.js'), 'utf8');
    expect(runtimeJs).not.toMatch(/catch\s*\{\s*\}/);
    expect(runtimeJs).toContain('console.warn');

    const quality = evaluateWorkspaceQuality(ws, 'web');
    expect(quality.blockers.filter((f) => f.rule === 'NO_SWALLOWED_ERRORS' || f.rule === 'GOD_FILE_MONOLITH')).toHaveLength(0);
    expect([...quality.blockers, ...quality.warnings].some((f) => f.file === 'public/motion-kit.js')).toBe(false);
  });

  it('prevents .ff-3d-stage double-frame clipping on HTML cards and deterministically catches ancestor clipping + floating overlay occlusion in Headless Chrome', async () => {
    const kitCss = buildMotionKitCss();
    expect(kitCss).toContain('.ff-3d-stage:not(:has(canvas))');

    const badWs = makeTempDir('ff-clip-overlap-bad-');
    fs.mkdirSync(path.join(badWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(badWs, DESIGN_PROTOTYPE_REL),
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin: 0; padding: 32px; background: #0a1410; color: #f0f5f2; font-family: sans-serif; }
        .clip-box { position: relative; width: 340px; padding: 24px; border: 1px solid #31463a; border-radius: 18px; overflow: hidden; }
        .status-row { display: flex; justify-content: space-between; margin-top: 24px; }
        .float-badge { position: absolute; right: -22px; bottom: 16px; width: 200px; padding: 10px 14px; background: #0d1e16; border: 1px solid #3b5043; border-radius: 12px; }
      </style></head><body>
        <main><section><h1>Protocol Telemetry</h1>
        <div class="clip-box">
          <div>当前区块 #8,426,913</div>
          <div class="status-row"><span>0x7ae4...91c2</span><span>FINALIZED · 128 已确认</span></div>
          <div class="float-badge">模块化安全共识 ZK READY</div>
        </div></section></main>
      </body></html>`,
      'utf8'
    );
    const badAudit = await auditInteractiveDesignPrototype(badWs, { requirement: '协议监控展示页' });
    if (badAudit.screenshotCaptured) {
      expect(badAudit.passed).toBe(false);
      expect(badAudit.layoutViolations.some((v) => v.includes('overflow:hidden/clip 裁切溢出'))).toBe(true);
      expect(badAudit.layoutViolations.some((v) => v.includes('重叠遮挡'))).toBe(true);
    }

    const cleanWs = makeTempDir('ff-clip-overlap-clean-');
    fs.mkdirSync(path.join(cleanWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(cleanWs, DESIGN_PROTOTYPE_REL),
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin: 0; padding: 32px; background: #0a1410; color: #f0f5f2; font-family: sans-serif; }
        .clean-card { width: 360px; padding: 24px; border: 1px solid #31463a; border-radius: 18px; display: flex; flex-direction: column; gap: 16px; }
        .status-row { display: flex; justify-content: space-between; }
        .flow-badge { padding: 10px 14px; background: #0d1e16; border: 1px solid #3b5043; border-radius: 12px; }
      </style></head><body>
        <main><section><h1>Protocol Telemetry</h1>
        <div class="ff-3d-stage"><div class="clean-card">
          <div>当前区块 #8,426,913</div>
          <div class="status-row"><span>0x7ae4...91c2</span><span>FINALIZED · 128 已确认</span></div>
          <div class="flow-badge">模块化安全共识 ZK READY</div>
        </div></div></section></main>
      </body></html>`,
      'utf8'
    );
    const cleanAudit = await auditInteractiveDesignPrototype(cleanWs, { requirement: '协议监控展示页' });
    if (cleanAudit.screenshotCaptured) {
      expect(cleanAudit.layoutViolations.filter((v) => v.includes('裁切溢出') || v.includes('重叠遮挡'))).toHaveLength(0);
    }
  });

  it('prevents [data-ff-scroll-progress] nested inside backdrop-filter headers from expanding over the brand logo and catches oversized progress overlays when scrolled', async () => {
    const kitCss = buildMotionKitCss();
    expect(kitCss).toContain('max-height: 6px');
    expect(kitCss).toContain(':is(header, nav) > [data-ff-scroll-progress]');
    expect(kitCss).toContain(':is([class*="progress"], [class*="track"]) > [data-ff-scroll-progress]');

    // 1. Nested [data-ff-scroll-progress] inside a backdrop-filter sticky header with unlayered height: 100%
    //    must stay a crisp 1px bottom hairline and NEVER expand to cover the brand logo!
    const nestedWs = makeTempDir('ff-scroll-progress-nested-');
    fs.mkdirSync(path.join(nestedWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(nestedWs, DESIGN_PROTOTYPE_REL),
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin: 0; background: #090d0a; color: #f4f7f5; font-family: sans-serif; }
        .nav-header { position: sticky; top: 0; z-index: 50; height: 68px; background: rgba(9, 13, 10, 0.85); backdrop-filter: blur(18px); border-bottom: 1px solid #222; }
        .nav-shell { height: 100%; display: flex; align-items: center; justify-content: space-between; padding: 0 32px; }
        .brand { color: #fff; font-weight: 700; text-decoration: none; }
        .scroll-progress { position: absolute; left: 0; right: 0; bottom: -1px; height: 1px; pointer-events: none; }
        .scroll-progress span { display: block; width: 100%; height: 100%; background: #d4ff00; transform: scaleX(0); transform-origin: left; }
        main section { min-height: 900px; padding: 64px 32px; }
      </style></head><body>
        <header class="nav-header">
          <div class="nav-shell"><a class="brand" href="#top">NOVA NETWORK</a><nav><a href="#s2" style="color:#ccc">生态</a></nav></div>
          <div class="scroll-progress" aria-hidden="true"><span data-ff-scroll-progress></span></div>
        </header>
        <main><section id="top"><h1>NOVA Protocol</h1><p>Layer 1 infrastructure showcase.</p></section><section id="s2"><h2>Ecosystem</h2><p>Scrollable content section.</p></section></main>
      </body></html>`,
      'utf8'
    );
    const nestedAudit = await auditInteractiveDesignPrototype(nestedWs, { requirement: '区块链官网' });
    if (nestedAudit.screenshotCaptured) {
      expect(nestedAudit.layoutViolations.filter((v) => v.includes('滚动进度条高度异常') || v.includes('顶部导航区域存在不透明定位浮层'))).toHaveLength(0);
    }

    // 2. Deliberately broken custom progress overlay (64px tall covering top-left brand when scrolled)
    //    must be deterministically caught by scrolled-state Headless Chrome audit.
    const brokenWs = makeTempDir('ff-scroll-progress-broken-');
    fs.mkdirSync(path.join(brokenWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(brokenWs, DESIGN_PROTOTYPE_REL),
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin: 0; background: #090d0a; color: #f4f7f5; font-family: sans-serif; }
        .nav-header { position: sticky; top: 0; z-index: 50; height: 68px; background: rgba(9, 13, 10, 0.85); backdrop-filter: blur(18px); border-bottom: 1px solid #222; }
        .nav-shell { height: 100%; display: flex; align-items: center; justify-content: space-between; padding: 0 32px; }
        .brand { color: #fff; font-weight: 700; text-decoration: none; }
        .broken-scroll-progress { position: fixed; top: 0; left: 0; width: 240px; height: 64px; z-index: 90; background: #d4ff00; pointer-events: none; }
        main section { min-height: 900px; padding: 64px 32px; }
      </style></head><body>
        <header class="nav-header">
          <div class="nav-shell"><a class="brand" href="#top">NOVA NETWORK</a><nav><a href="#s2" style="color:#ccc">生态</a></nav></div>
          <div class="broken-scroll-progress" aria-hidden="true"></div>
        </header>
        <main><section id="top"><h1>NOVA Protocol</h1><p>Layer 1 infrastructure showcase.</p></section><section id="s2"><h2>Ecosystem</h2><p>Scrollable content section.</p></section></main>
      </body></html>`,
      'utf8'
    );
    const brokenAudit = await auditInteractiveDesignPrototype(brokenWs, { requirement: '区块链官网' });
    if (brokenAudit.screenshotCaptured) {
      expect(brokenAudit.passed).toBe(false);
      expect(brokenAudit.layoutViolations.some((v) => v.includes('滚动进度条高度异常'))).toBe(true);
      expect(brokenAudit.layoutViolations.some((v) => v.includes('顶部导航区域存在不透明定位浮层'))).toBe(true);
    }
  });

  it('upgrades <select> dropdowns to token-themed dark/light popovers compatible with Playwright selectOption and audits color-scheme parity', async () => {
    const { buildInlineUiKitBundleJs } = await import('../src/core/profiles/ui-kit-template.js');
    const { prepareSandboxedPrototypeHtml } = await import('../src/core/design-system.js');
    const { withPlaywrightPage, detectBrowserToolchain } = await import('../src/core/web-browser-verifier.js');
    const { OVERLAP_AND_CLIP_AUDIT_JS } = await import('../src/core/qa/dom-geometry-checks.js');

    const uiJs = buildInlineUiKitBundleJs();
    expect(() => new vm.Script(uiJs)).not.toThrow();
    expect(uiJs).toContain('mountThemedSelects');
    expect(uiJs).toContain('syncNativeTheme');

    const ws = makeTempDir('ff-themed-select-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    // Intentionally omit `color-scheme: dark` to verify automatic polarity inference + themed select popover
    const rawHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
      :root { --ff-color-bg: #090a0b; --ff-color-surface: #111411; --ff-color-text: #f2f5ee; --ff-color-primary: #d4ff00; --ff-color-border: #282f28; }
      body { margin: 0; padding: 32px; background: var(--ff-color-bg); color: var(--ff-color-text); font-family: sans-serif; }
      .ff-select { width: 320px; height: 46px; background: #090c09; color: var(--ff-color-text); border: 1px solid var(--ff-color-border); border-radius: 10px; }
    </style></head><body>
      <main><section><h1>测试网登记</h1>
      <form id="f">
        <label for="role">你的身份</label>
        <select id="role" class="ff-select">
          <option value="">请选择最接近的角色</option>
          <option value="developer">开发者</option>
          <option value="researcher">研究者 / 学生</option>
        </select>
        <div id="out">none</div>
      </form></section></main>
      <script>
        document.getElementById('role').addEventListener('change', (e) => {
          document.getElementById('out').textContent = e.target.value;
        });
      </script>
    </body></html>`;
    const sandboxed = prepareSandboxedPrototypeHtml(ws, rawHtml);
    expect(sandboxed).toContain('color-scheme: dark;');
    expect(sandboxed).toContain('id="ff-ui-kit-runtime"');

    const browser = detectBrowserToolchain(true);
    if (browser.available && browser.executablePath) {
      await withPlaywrightPage({ executablePath: browser.executablePath, viewport: { width: 1280, height: 800 } }, async (page) => {
        await page.setContent(sandboxed, { waitUntil: 'load' });

        // 1. Clicking <select> opens dark token-themed popover (.ff-select-menu) instead of OS light popup
        await page.click('#role');
        await page.waitForSelector('.ff-select-menu.is-open');
        const menuTheme = await page.evaluate(() => {
          const menu = document.querySelector('.ff-select-menu.is-open');
          const st = menu ? getComputedStyle(menu) : null;
          return { bg: st?.backgroundColor, color: st?.color, rootCs: getComputedStyle(document.documentElement).colorScheme };
        });
        expect(menuTheme.bg).toBe('rgb(17, 20, 17)');
        expect(menuTheme.color).toBe('rgb(242, 245, 238)');
        expect(menuTheme.rootCs).toContain('dark');

        // 2. Clicking an option in the themed popover updates native <select> and fires `change`
        await page.locator('.ff-select-option', { hasText: '开发者' }).dispatchEvent('mousedown');
        expect(await page.locator('#role').inputValue()).toBe('developer');
        expect(await page.locator('#out').textContent()).toBe('developer');
        expect(await page.locator('.ff-select-display').textContent()).toBe('开发者');

        // 3. Native Playwright selectOption() continues to work seamlessly & syncs display label
        await page.locator('#role').selectOption('researcher');
        expect(await page.locator('#role').inputValue()).toBe('researcher');
        expect(await page.locator('.ff-select-display').textContent()).toBe('研究者 / 学生');

        // 4. Clean themed page passes native form control theme parity audit
        const cleanIssues = (await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS)) as string[];
        expect(cleanIssues.filter((v) => v.includes('color-scheme') || v.includes('亮白背景'))).toHaveLength(0);

        // 5. Raw dark page missing color-scheme & with unstyled native <select> is caught deterministically
        await page.setContent(
          '<!doctype html><html><body style="background:#090a0b;color:#fff"><select data-ff-native style="background:#ffffff;color:#000"><option>A</option></select></body></html>',
          { waitUntil: 'load' }
        );
        const badIssues = (await page.evaluate(OVERLAP_AND_CLIP_AUDIT_JS)) as string[];
        expect(badIssues.some((v) => v.includes('color-scheme: dark'))).toBe(true);
      });
    }
  });

  it('supports 1:1 bidirectional Figma export (Playwright DOM capture -> Scene JSON + Layered SVG) and 1:1 Figma-to-HTML project import', async () => {
    const {
      capturePrototypeToFigmaScene,
      compileFigmaSceneToPrototype,
      parseFigmaShareUrl,
      saveImportedDesignAssets,
    } = await import('../src/core/design-system.js');

    // 1. Bundled Figma Bridge plugin syntax & manifest sanity (every devAllowedDomain must be a valid URL for Figma Desktop)
    const pluginManifest = JSON.parse(fs.readFileSync(path.resolve('figma-plugin/manifest.json'), 'utf8')) as {
      main: string; ui: string; networkAccess?: { devAllowedDomains?: string[] };
    };
    expect(pluginManifest.main).toBe('code.js');
    expect(pluginManifest.ui).toBe('ui.html');
    for (const u of pluginManifest.networkAccess?.devAllowedDomains ?? []) {
      const parsed = new URL(u);
      expect(parsed.hostname).not.toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    }
    const pluginCode = fs.readFileSync(path.resolve('figma-plugin/code.js'), 'utf8');
    expect(() => new vm.Script(pluginCode)).not.toThrow();

    // 2. Strict Figma URL parsing & SSRF protection
    expect(parseFigmaShareUrl('https://www.figma.com/design/AbCdEf1234567890/Nova-Site?node-id=42-108')).toEqual({
      fileKey: 'AbCdEf1234567890',
      nodeId: '42:108',
    });
    expect(() => parseFigmaShareUrl('https://evil.example.com/design/AbCdEf1234567890')).toThrow(/官方 figma\.com/);

    // 3. Round-trip: Real Prototype -> Playwright 1:1 Capture -> Modify in Figma IR -> 1:1 Compile & Import back into workspace
    const srcWs = makeTempDir('ff-figma-roundtrip-src-');
    fs.mkdirSync(path.join(srcWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(srcWs, DESIGN_PROTOTYPE_REL),
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        :root { color-scheme: dark; --ff-color-bg: #090a0b; --ff-color-surface: #111411; --ff-color-text: #f2f5ee; --ff-color-primary: #d4ff00; --ff-color-border: #282f28; }
        body { margin: 0; background: var(--ff-color-bg); color: var(--ff-color-text); font-family: sans-serif; }
        header { display: flex; align-items: center; justify-content: space-between; padding: 18px 40px; border-bottom: 1px solid var(--ff-color-border); background: #111411; }
        .card { margin: 40px; padding: 28px; border-radius: 16px; border: 1px solid var(--ff-color-border); background: linear-gradient(135deg, #111411 0%, #182018 100%); box-shadow: 0 18px 40px rgba(0,0,0,0.45); }
        .cta { display: inline-flex; padding: 10px 20px; border-radius: 999px; background: var(--ff-color-primary); color: #090a0b; font-weight: 700; }
        .icon-box { display: grid; place-items: center; width: 42px; height: 42px; color: var(--ff-color-primary); background: #161d17; border-radius: 12px; }
        .icon { width: 19px; height: 19px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
      </style></head><body>
        <svg width="0" height="0" style="position:absolute;overflow:hidden"><defs><symbol id="i-bolt" viewBox="0 0 24 24"><path d="M13 2L4 14h7l-1 8 9-12h-7z"/></symbol></defs></svg>
        <header>
          <div style="display:flex;align-items:center;gap:10px">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/></svg>
            <span>NOVA NETWORK</span>
          </div>
          <button class="cta" type="button">加入测试网</button>
        </header>
        <main><section class="card">
          <span class="icon-box"><svg class="icon" aria-hidden="true"><use href="#i-bolt"/></svg></span>
          <h1>下一代价值清算网络</h1>
          <p>低延迟确定性确认与模块化状态证明。</p>
          <svg width="160" height="160" viewBox="0 0 240 240"><circle cx="120" cy="120" r="88" pathLength="100" fill="none" stroke="#d4ff00" stroke-width="18" stroke-dasharray="40 60"/></svg>
        </section></main>
      </body></html>`,
      'utf8'
    );

    const captured = await capturePrototypeToFigmaScene(srcWs, 'NOVA', { force: true });
    if (captured) {
      expect(captured.fromCache).toBe(false);
      expect(captured.bundle.artboards).toHaveLength(1);
      expect(captured.bundle.artboards[0]!.width).toBe(1440);
      expect(captured.bundle.tokens['--ff-color-primary']).toBe('#d4ff00');
      expect(captured.svg).toContain('NOVA NETWORK');
      expect(captured.svg).toContain('下一代价值清算网络');
      expect(captured.svg).toContain('<linearGradient');

      // Verify <use href="#i-bolt"> inherits <symbol viewBox="0 0 24 24">, fill="none", and live stroke color
      const capturedSvgs: string[] = [];
      const walkSvgs = (n: { type?: string; svgMarkup?: string; children?: unknown[] }) => {
        if (n.type === 'SVG' && n.svgMarkup) capturedSvgs.push(n.svgMarkup);
        for (const c of (n.children ?? []) as Array<{ type?: string; svgMarkup?: string; children?: unknown[] }>) walkSvgs(c);
      };
      walkSvgs(captured.bundle.artboards[0]!.root);
      const boltSvg = capturedSvgs.find((m) => m.includes('M13 2L4 14h7l-1 8 9-12h-7z'));
      expect(boltSvg).toBeDefined();
      expect(boltSvg).toContain('viewBox="0 0 24 24"');
      expect(boltSvg).toContain('fill="none"');
      expect(boltSvg).toContain('stroke="rgb(212, 255, 0)"');
      const ringSvg = capturedSvgs.find((m) => m.includes('r="88"'));
      expect(ringSvg).toBeDefined();
      expect(ringSvg).not.toContain('pathLength=');
      expect(ringSvg).toMatch(/stroke-dasharray="\d+(?:\.\d+)?\s+\d+(?:\.\d+)?"/);

      // Verify Figma plugin code.js builds all layers synchronously and isolates single-node failures
      const vm = await import('node:vm');
      const pluginMessages: Array<{ ok?: boolean; text?: string }> = [];
      const loadedFonts = new Set<string>();
      const makeMockNode = (type: string) => {
        const node: Record<string, unknown> = {
          type,
          children: [] as unknown[],
          width: 10,
          height: 10,
          x: 0,
          y: 0,
          resize(w: number, h: number) { this.width = w; this.height = h; },
          appendChild(c: unknown) { (this.children as unknown[]).push(c); },
        };
        if (type === 'TEXT') {
          let fontVal: { family: string; style: string } | null = null;
          Object.defineProperty(node, 'fontName', {
            get: () => fontVal,
            set(v: { family: string; style: string }) {
              if (!loadedFonts.has(`${v.family}::${v.style}`)) throw new Error(`unloaded font ${v.family}::${v.style}`);
              fontVal = v;
            },
          });
        }
        return node;
      };
      const mockFigma = {
        showUI() {},
        viewport: { center: { x: 0, y: 0 }, scrollAndZoomIntoView() {} },
        currentPage: { children: [] as unknown[], selection: [] as unknown[], appendChild(c: unknown) { this.children.push(c); } },
        root: { name: 'Doc' },
        async listAvailableFontsAsync() {
          return [
            { fontName: { family: 'PingFang SC', style: 'Regular' } },
            { fontName: { family: 'PingFang SC', style: 'Semibold' } },
            { fontName: { family: 'Inter', style: 'Regular' } },
            { fontName: { family: 'Inter', style: 'Bold' } },
          ];
        },
        async loadFontAsync(fn: { family: string; style: string }) { loadedFonts.add(`${fn.family}::${fn.style}`); },
        createFrame: () => makeMockNode('FRAME'),
        createRectangle: () => makeMockNode('RECTANGLE'),
        createText: () => makeMockNode('TEXT'),
        createNodeFromSvg: (svg: string) => {
          if (svg.includes('BROKEN_SVG')) throw new Error('invalid svg');
          return makeMockNode('FRAME');
        },
        createImage: () => ({ hash: 'h1' }),
        variables: {
          createVariableCollection: () => ({ modes: [{ modeId: 'm1' }] }),
          createVariable: () => ({ setValueForMode() {} }),
        },
        ui: { onmessage: null as ((m: unknown) => Promise<void>) | null, postMessage(m: { ok?: boolean; text?: string }) { pluginMessages.push(m); } },
      };
      const pluginCode = fs.readFileSync(path.resolve(process.cwd(), 'figma-plugin/code.js'), 'utf8');
      vm.runInNewContext(pluginCode, { figma: mockFigma, __html__: '', console, Map, Set, Uint8Array, Array, Number, String, Math, JSON, Object, Error, RegExp, parseInt, parseFloat, isFinite });
      const bundleWithFault = JSON.parse(JSON.stringify(captured.bundle));
      bundleWithFault.artboards[0].root.children.splice(1, 0, { id: 'bad-svg', name: 'bad', type: 'SVG', x: 0, y: 0, width: 10, height: 10, svgMarkup: 'BROKEN_SVG' });
      await mockFigma.ui.onmessage?.({ type: 'import-scene', payload: bundleWithFault });
      const pluginStatus = pluginMessages.at(-1);
      expect(pluginStatus?.ok).toBe(true);
      expect(pluginStatus?.text).toContain('跳过 1 个异常节点');
      // Siblings after the broken node must still be created!
      expect((mockFigma.currentPage.children[0] as { children: unknown[] }).children.length).toBeGreaterThanOrEqual(2);

      // Second call hits fast hash cache
      const cached = await capturePrototypeToFigmaScene(srcWs, 'NOVA');
      expect(cached?.fromCache).toBe(true);

      // Compile captured Figma scene back into 1:1 HTML/CSS prototype & import into a fresh project
      const compiled = compileFigmaSceneToPrototype(captured.bundle);
      expect(compiled.prototypeHtml).toContain('NOVA NETWORK');
      expect(compiled.prototypeHtml).toContain('下一代价值清算网络');
      expect(compiled.prototypeHtml).toContain('linear-gradient');
      expect(compiled.tokensCss).toContain('color-scheme: dark');

      const destWs = makeTempDir('ff-figma-roundtrip-dest-');
      const spec = saveImportedDesignAssets(
        destWs,
        { figmaSceneJson: JSON.stringify(captured.bundle), designMode: 'imported', referenceKind: 'exact-mockup' },
        { projectName: 'NOVA Import', requirement: '区块链官网', isBrownfield: false, targetType: 'web', requestedMode: 'imported' }
      );
      expect(spec.mode).toBe('imported');
      expect(spec.customPrototypeImported).toBe(true);
      expect(spec.summary).toContain('Figma 1:1 场景稿');
      expect(fs.existsSync(path.join(destWs, DESIGN_PROTOTYPE_REL))).toBe(true);
      expect(fs.readFileSync(path.join(destWs, DESIGN_PROTOTYPE_REL), 'utf8')).toContain('下一代价值清算网络');
      expect(spec.references.length).toBeGreaterThanOrEqual(1);
    }
  });
});
