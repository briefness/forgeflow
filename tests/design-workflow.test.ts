import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { captureBrownfieldBaseline } from '../src/core/brownfield.js';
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
  runAntiSlopAudit,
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
import { runVisualQa } from '../src/core/visual-qa.js';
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
});
