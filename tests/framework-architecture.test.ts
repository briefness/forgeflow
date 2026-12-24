import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { runAcceptanceScenarios } from '../src/core/acceptance-runner.js';
import {
  ICON_AESTHETIC_LIBRARY,
  INTERACTION_DESIGN_LIBRARY,
  MOTION_3D_LIBRARY,
  WEBGL_STAGE_PRESETS,
  resolveDynamicAestheticBlueprint,
} from '../src/core/aesthetic-taxonomy.js';
import { buildAdversarialReviewPrompt, runDeterministicAdversarialAudit } from '../src/core/code-reviewer.js';
import { LivePreviewManager } from '../src/core/preview-manager.js';
import {
  DESIGN_PROTOTYPE_REL,
  DESIGN_TOKENS_CSS_REL,
  deriveMotionBudgetGuide,
  ensureDesignArtifactsForS2,
  inspectPrototypeStaticIntegrity,
  mergeCustomTokens,
  prepareSandboxedPrototypeHtml,
  promoteDesignPrototypeToPublic,
  stripSandboxedPrototypeInjections,
  surgicallyHealAgentPrototype,
} from '../src/core/design-system.js';
import {
  collectRecentDesignFingerprints,
  compileBespokeDesignBrief,
} from '../src/core/design-brief.js';
import {
  computeContrastRatio,
  hueDistanceDeg,
  synthesizeDynamicAestheticDirection,
} from '../src/core/design/aesthetic-director.js';
import {
  CURATED_EDITORIAL_PALETTES,
  DESIGN_INSPIRATION_BENCHMARKS,
  buildCreativeExemplarPromptBlock,
  selectEditorialPalette,
} from '../src/core/design-exemplars.js';
import { runIncrementalMutationTesting } from '../src/core/mutation-tester.js';
import { buildProjectAgentsCharter } from '../src/core/profiles/engineering-charter.js';
import {
  BACKEND_FRAMEWORKS,
  CSS_LIBRARIES,
  DATABASE_CHOICES,
  FRONTEND_FRAMEWORKS,
  UI_LIBRARIES,
  normalizeStackPreferences,
  resolveFrameworkPlan,
} from '../src/core/profiles/framework-catalog.js';
import {
  buildGlobe3dJs,
  buildInlineMotionKitBundleJs,
  buildMotionKitCss,
  buildMotionKitJs,
  buildWebglStageJs,
} from '../src/core/profiles/motion-kit-template.js';
import {
  buildInlineUiKitBundleJs,
  buildUiKitCss,
  buildUiKitJs,
} from '../src/core/profiles/ui-kit-template.js';
import { webFullstackProfile } from '../src/core/profiles/web-fullstack.js';
import {
  hasUnclosedFencedFileBlock,
  parseStructuredJson,
  validateFileWriteIntegrity,
} from '../src/core/runners/api-runner.js';
import { buildStagePrompt } from '../src/core/runners/cli-runner.js';
import { DeterministicRunner } from '../src/core/runners/deterministic-runner.js';
import {
  auditPrototypeToProductionParity,
  comparePrototypeToProductionPixels,
} from '../src/core/visual-qa.js';
import { scanWorkspaceSecurity, stripCommentsStringsAndRegex } from '../src/core/security.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Dynamic Framework & Modular Architecture System', () => {
  it('auto-infers diverse frontend, backend, and database combinations from requirement text', () => {
    const vueFastapi = resolveFrameworkPlan({
      requirement: '用 Vue 3 和 Python FastAPI + PostgreSQL 构建企业数据分析工作台',
      targetType: 'web',
    });
    expect(vueFastapi.frontend.id).toBe('vue3-vite');
    expect(vueFastapi.uiLibrary.id).toBe('shadcn-vue');
    expect(vueFastapi.backend.id).toBe('python-fastapi');
    expect(vueFastapi.database.id).toBe('postgresql');
    expect(vueFastapi.isStaticMockOnly).toBe(false);
    expect(vueFastapi.inferred).toEqual({
      frontend: true,
      backend: true,
      database: true,
      uiLibrary: true,
      cssLibrary: true,
    });
    expect(vueFastapi.cssLibrary.id).toBe('tailwindcss');

    const reactHono = resolveFrameworkPlan({
      requirement: 'Build a modern SaaS with React, shadcn, and Hono edge API',
      targetType: 'web',
    });
    expect(reactHono.frontend.id).toBe('react-vite');
    expect(reactHono.backend.id).toBe('hono-ts');
    expect(reactHono.database.id).toBe('sqlite');

    const staticShowcase = resolveFrameworkPlan({
      requirement: '做一个极简品牌展示官网，纯前端不要后端，数据可以 mock',
      targetType: 'web',
    });
    expect(staticShowcase.backend.id).toBe('static-mock');
    expect(staticShowcase.database.id).toBe('none-mock');
    expect(staticShowcase.isStaticMockOnly).toBe(true);

    const apiOnly = resolveFrameworkPlan({
      requirement: '高并发结算网关，使用 Go Gin',
      targetType: 'api',
    });
    expect(apiOnly.frontend.id).toBe('none');
    expect(apiOnly.backend.id).toBe('go-gin');

    const mobileDefault = resolveFrameworkPlan({
      requirement: '习惯打卡移动端 App',
      targetType: 'mobile',
    });
    expect(mobileDefault.frontend.id).toBe('expo-rn');
  });

  it('normalizes stackPreferences safely and prioritizes explicit user overrides over text cues', () => {
    expect(normalizeStackPreferences(null)).toBeNull();
    expect(
      normalizeStackPreferences({
        frontendFramework: 'auto',
        backendFramework: 'auto',
        database: 'auto',
      })
    ).toBeNull();
    expect(
      normalizeStackPreferences({
        frontendFramework: 'invalid-fw' as never,
        backendFramework: 'fastify-ts',
      })
    ).toEqual({
      frontendFramework: 'auto',
      backendFramework: 'fastify-ts',
      database: 'auto',
      uiLibrary: 'auto',
    });

    const overridden = resolveFrameworkPlan({
      requirement: '用 React 和 Express 做一个看板',
      targetType: 'web',
      preferences: {
        frontendFramework: 'astro-islands',
        uiLibrary: 'none',
        backendFramework: 'go-gin',
        database: 'postgresql',
      },
    });
    expect(overridden.frontend.id).toBe('astro-islands');
    expect(overridden.uiLibrary.id).toBe('none');
    expect(overridden.usesBuiltinUiKit).toBe(false);
    expect(overridden.backend.id).toBe('go-gin');
    expect(overridden.database.id).toBe('postgresql');
    expect(overridden.inferred).toEqual({
      frontend: false,
      backend: false,
      database: false,
      uiLibrary: false,
      cssLibrary: true,
    });
  });

  it('injects dynamic framework modular boundaries into AGENTS.md and S1/S2/S4 stage prompts', async () => {
    const ws = createTempDir('ff-fw-charter-');
    const prefs = {
      frontendFramework: 'vue3-vite' as const,
      backendFramework: 'hono-ts' as const,
      database: 'postgresql' as const,
    };

    const charter = buildProjectAgentsCharter(
      {
        projectName: 'Aurora Console',
        slug: 'aurora-console',
        requirement: '构建多团队研发度量看板',
        stackPreferences: prefs,
      },
      'web'
    );
    expect(charter).toContain('Selected Stack Blueprint');
    expect(charter).toContain('Vue 3 (<script setup>)');
    expect(charter).toContain('Hono + TypeScript + Zod');
    expect(charter).toContain('PostgreSQL');
    expect(charter).toContain('composables/');

    const s1Prompt = buildStagePrompt({
      role: 'product-analyst',
      stageId: 'S1_PRD_STACK',
      projectName: 'Aurora Console',
      slug: 'aurora-console',
      requirement: '构建多团队研发度量看板',
      iterationNo: 1,
      profile: webFullstackProfile,
      stackPreferences: prefs,
      workspacePath: ws,
    });
    expect(s1Prompt).toContain('P0 FIRST-PRIORITY LAW');
    expect(s1Prompt).toContain('Dynamic Stack: Vue 3 + Tailwind v4 + shadcn-vue + Hono + PostgreSQL');
    expect(s1Prompt).toContain('Dynamic Framework, Terminal Form-Factor, CSS/UI Library & Modular Architecture Plan');
    expect(charter).toContain('P0 FIRST-PRIORITY LAW: Performance & Security Above All Else');

    const s4StaticPrompt = buildStagePrompt({
      role: 'fullstack-coder',
      stageId: 'S4_BUILD_HEAL',
      projectName: 'Brand Site',
      slug: 'brand-site',
      requirement: '展示智能硬件产品特性',
      iterationNo: 1,
      profile: webFullstackProfile,
      stackPreferences: {
        frontendFramework: 'vanilla-esm',
        backendFramework: 'static-mock',
        database: 'none-mock',
      },
      workspacePath: ws,
    });
    expect(s4StaticPrompt).toContain('Static/Mock Showcase Priority');
    expect(s4StaticPrompt).toContain('public/adapters/mock-*-repository.js');

    // DeterministicRunner writes resolved framework IDs into .pipeline/stack.json and code-reviewer respects static-mock
    const runner = new DeterministicRunner();
    await runner.runTask({
      role: 'product-analyst',
      stageId: 'S1_PRD_STACK',
      projectName: 'Brand Site',
      slug: 'brand-site',
      requirement: '展示智能硬件产品特性',
      iterationNo: 1,
      profile: webFullstackProfile,
      stackPreferences: {
        frontendFramework: 'vanilla-esm',
        backendFramework: 'static-mock',
        database: 'none-mock',
      },
      workspacePath: ws,
    });
    const stackJson = JSON.parse(fs.readFileSync(path.join(ws, '.pipeline/stack.json'), 'utf8')) as {
      frontendFramework: string;
      backendFramework: string;
      databaseChoice: string;
    };
    expect(stackJson.frontendFramework).toBe('vanilla-esm');
    expect(stackJson.backendFramework).toBe('static-mock');
    expect(stackJson.databaseChoice).toBe('none-mock');

    const reviewPrompt = buildAdversarialReviewPrompt(ws);
    expect(reviewPrompt).toContain('STATIC / MOCK-DATA WEB SHOWCASE');
  });

  it('persists and updates stackPreferences via HTTP API and exposes frameworkCatalog on /api/meta', async () => {
    const tmp = createTempDir('ff-fw-api-');
    const app = createForgeFlowServer({
      dbPath: path.join(tmp, 'test.sqlite'),
      workspacesRoot: path.join(tmp, 'workspaces'),
      enforceTeamAuth: false,
    });

    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind ephemeral port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const metaRes = await fetch(`${baseUrl}/api/meta`);
      expect(metaRes.status).toBe(200);
      const meta = (await metaRes.json()) as {
        frameworkCatalog: {
          frontend: { id: string }[];
          backend: { id: string }[];
          database: { id: string }[];
          uiLibraries: { id: string }[];
        };
      };
      expect(meta.frameworkCatalog.frontend.length).toBe(FRONTEND_FRAMEWORKS.length);
      expect(meta.frameworkCatalog.backend.length).toBe(BACKEND_FRAMEWORKS.length);
      expect(meta.frameworkCatalog.database.length).toBe(DATABASE_CHOICES.length);
      expect(meta.frameworkCatalog.uiLibraries.length).toBe(UI_LIBRARIES.length);

      const createRes = await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Dynamic Stack App',
          requirement: '做一个高质感交互产品官网',
          requestedProfileId: 'web-fullstack',
          runnerId: 'builtin-sandbox',
          autoStart: false,
          stackPreferences: {
            frontendFramework: 'vue3-vite',
            uiLibrary: 'naive-ui',
            backendFramework: 'python-fastapi',
            database: 'postgresql',
          },
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        project: { id: string; stackPreferences: Record<string, string> | null };
      };
      expect(created.project.stackPreferences).toEqual({
        frontendFramework: 'vue3-vite',
        uiLibrary: 'naive-ui',
        backendFramework: 'python-fastapi',
        database: 'postgresql',
      });

      const patchRes = await fetch(`${baseUrl}/api/projects/${created.project.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stackPreferences: {
            frontendFramework: 'react-vite',
            uiLibrary: 'shadcn-ui',
            backendFramework: 'static-mock',
            database: 'none-mock',
          },
        }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        project: { stackPreferences: Record<string, string> | null };
      };
      expect(patched.project.stackPreferences).toEqual({
        frontendFramework: 'react-vite',
        uiLibrary: 'shadcn-ui',
        backendFramework: 'static-mock',
        database: 'none-mock',
      });

      const resetRes = await fetch(`${baseUrl}/api/projects/${created.project.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stackPreferences: null }),
      });
      expect(resetRes.status).toBe(200);
      const reset = (await resetRes.json()) as {
        project: { stackPreferences: Record<string, string> | null };
      };
      expect(reset.project.stackPreferences).toBeNull();
    } finally {
      await app.gracefulShutdown('test');
    }
  });

  it('prevents XML <search>/<replace> and stray patch-prose corruption inside <<<FILE>>> blocks', () => {
    const xmlWrapped = [
      'SUMMARY: patch script tag',
      '<<<FILE: public/index.html>>>',
      '<search>',
      '  <script src="/old.js"></script>',
      '</search>',
      '<replace>',
      '  <script type="module" src="/app.js"></script>',
      '</replace>',
      '<<<END_FILE>>>',
    ].join('\n');
    const parsed = parseStructuredJson(xmlWrapped);
    expect(parsed.files).toHaveLength(0);
    expect(parsed.patches).toHaveLength(1);
    expect(parsed.patches[0]?.path).toBe('public/index.html');
    expect(parsed.patches[0]?.edits[0]?.search).toContain('<script src="/old.js"></script>');
    expect(parsed.patches[0]?.edits[0]?.replace).toContain('<script type="module" src="/app.js"></script>');

    const strayProse = [
      'SUMMARY: oops',
      '<<<FILE: public/index.html>>>',
      'SEARCH/REPLACE block outside of <<<FILE>>> failed',
      '<<<END_FILE>>>',
    ].join('\n');
    expect(() => parseStructuredJson(strayProse)).toThrow(/CORRUPTED_CONFLICT_MARKERS/);
  });

  it('prevents [data-ff-reveal] opacity:0 traps, skips orphan prototype scripts in audit, and mutates frontend domain on static-mock apps', async () => {
    const ws = createTempDir('ff-root-cause-regressions-');

    // 1. Motion kit self-boots 1:1 with S2 preview, reveals both .is-revealed and .in, and guards bare + html.js-anim opacity:0
    expect(buildMotionKitCss()).toContain('html [data-ff-reveal].in');
    expect(buildMotionKitJs()).toContain("classList.add('is-revealed', 'in')");
    expect(buildMotionKitJs()).toContain('autoBootMotionKit');

    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.pipeline/design-prototype.html'),
      `<!doctype html><html><head><style>[data-ff-reveal]{opacity:0;transform:translateY(16px)}html.js-anim [data-ff-reveal]:not(.in){opacity:0}</style></head><body><section data-ff-reveal>Hero</section><script>document.body.innerHTML = '<span>demo</span>';</script></body></html>`,
      'utf8'
    );
    const promoted = promoteDesignPrototypeToPublic(ws);
    expect(promoted.promoted).toBe(true);
    const promotedHtml = fs.readFileSync(path.join(ws, 'public/index.html'), 'utf8');
    expect(promotedHtml).toContain('<script type="module" src="/motion-kit.js"></script>');
    expect(promotedHtml.indexOf('/motion-kit.js')).toBeLessThan(promotedHtml.indexOf('/app.js'));
    const promotedCss = fs.readFileSync(path.join(ws, 'public/styles.css'), 'utf8');
    expect(promotedCss).toContain('html.ff-motion-ready [data-ff-reveal]:not(.is-revealed):not(.in):not(.is-visible)');
    expect(promotedCss).toContain('html.js-anim [data-ff-reveal]:not(.in):not(.is-revealed)');
    expect(fs.existsSync(path.join(ws, 'public/prototype-runtime.js'))).toBe(true);

    // 2. Once S4 removes prototype-runtime.js from public/index.html, deterministic audit ignores the orphan file
    fs.writeFileSync(
      path.join(ws, 'public/index.html'),
      '<!doctype html><html><body><main id="app"></main><script type="module" src="/app.js"></script></body></html>',
      'utf8'
    );
    fs.writeFileSync(path.join(ws, 'public/app.js'), 'export const ok = true;\n', 'utf8');
    const findings = runDeterministicAdversarialAudit(ws);
    expect(findings.some((f) => f.file === 'public/prototype-runtime.js')).toBe(false);

    // 3. Static-mock mutation testing targets public/domain/*.js instead of unused src/domain.mjs
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'public/domain'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.pipeline/stack.json'),
      JSON.stringify({ backendFramework: 'static-mock' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'src/domain.mjs'),
      'export function unused(x) { if (!x) return false; return true; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'public/domain/swap.js'),
      'export function isValidAmount(n, enabled) { if (!enabled) return false; return n >= 1; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'tests/acceptance.test.mjs'),
      `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { isValidAmount } from '../public/domain/swap.js';\ntest('validates amount', () => { assert.equal(isValidAmount(5, false), false); assert.equal(isValidAmount(0, true), false); assert.equal(isValidAmount(1, true), true); });\n`,
      'utf8'
    );
    const { report } = await runIncrementalMutationTesting(ws, 'node --test tests/acceptance.test.mjs', 2);
    expect(report.totalMutants).toBeGreaterThan(0);
    expect(report.details.every((d) => d.file === 'public/domain/swap.js')).toBe(true);
    expect(report.scorePercent).toBe(100);
    expect(report.passed).toBe(true);

    // 4. Chinese static-mock stack.json without public/domain/*.js never mutates unused src/domain.mjs
    const cnStaticWs = createTempDir('ff-cn-static-mock-');
    fs.mkdirSync(path.join(cnStaticWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(cnStaticWs, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(cnStaticWs, '.pipeline/stack.json'),
      JSON.stringify({ backendFramework: '纯前端 Mock 适配器（无后端服务）' }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(cnStaticWs, 'src/domain.mjs'),
      'export function unused(x) { if (!x) return false; return true; }\n',
      'utf8'
    );
    const cnMut = await runIncrementalMutationTesting(cnStaticWs, 'node -e "process.exit(0)"', 2);
    expect(cnMut.report.totalMutants).toBe(0);
    expect(cnMut.report.passed).toBe(true);

    // 5. acceptance-runner supports expectStatusOneOf, expectTextContains, and expectHeaders cleanly
    const apiWs = createTempDir('ff-api-assert-');
    fs.mkdirSync(path.join(apiWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(apiWs, '.pipeline/acceptance-scenarios.json'),
      JSON.stringify({
        version: 1,
        scenarios: [
          {
            id: 'static-delivery-rules',
            title: 'Multi-status & header assertions',
            kind: 'api',
            steps: [
              {
                action: 'api_assert',
                method: 'GET',
                path: '/',
                expectStatus: 200,
                expectTextContains: 'NovaX',
                expectHeaders: { 'x-frame-options': 'DENY' },
              },
              {
                action: 'api_assert',
                method: 'GET',
                path: '/%2e%2e/src/server.mjs',
                expectStatusOneOf: [400, 404],
              },
            ],
          },
        ],
      }),
      'utf8'
    );
    const srv = http.createServer((req, res) => {
      if ((req.url ?? '') === '/') {
        res.writeHead(200, { 'content-type': 'text/html', 'x-frame-options': 'DENY' });
        res.end('<h1>NovaX</h1>');
        return;
      }
      if ((req.url ?? '').includes('%2e%2e')) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid request path' }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    });
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const port = (srv.address() as { port: number }).port;
    try {
      const res = await runAcceptanceScenarios(apiWs, `http://127.0.0.1:${port}`);
      expect(res.results).toHaveLength(1);
      expect(res.results[0]?.passed).toBe(true);
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  it('dynamically toggles built-in UI/Icon kit and enforces S2 static & S5 pixel-level design fidelity', async () => {
    // 1. Dynamic opt-in vs opt-out of built-in UI/Icon kit in scaffold
    const wsWithUi = createTempDir('ff-ui-kit-on-');
    webFullstackProfile.scaffold(wsWithUi, {
      projectName: 'With UI Kit',
      slug: 'with-ui-kit',
      requirement: '做一个极简产品官网',
      stackPreferences: { uiLibrary: 'forgeflow-ui' },
    });
    expect(fs.existsSync(path.join(wsWithUi, 'public/ui-kit.css'))).toBe(true);
    expect(fs.existsSync(path.join(wsWithUi, 'public/ui-kit.js'))).toBe(true);
    expect(buildUiKitCss()).toContain('.ff-btn-primary');
    expect(buildUiKitJs()).toContain('ffIcon');

    const wsNoUi = createTempDir('ff-ui-kit-off-');
    webFullstackProfile.scaffold(wsNoUi, {
      projectName: 'No UI Kit',
      slug: 'no-ui-kit',
      requirement: '做一个极简产品官网',
      stackPreferences: { uiLibrary: 'none' },
    });
    expect(fs.existsSync(path.join(wsNoUi, 'public/ui-kit.css'))).toBe(false);
    expect(fs.existsSync(path.join(wsNoUi, 'public/ui-kit.js'))).toBe(false);

    // 2. S2 sandboxed preview auto-inlines UI kit when used & strips cleanly on round-trip export
    const protoRaw =
      '<!doctype html><html><head><title>Demo</title></head><body><button class="ff-btn ff-btn-primary"><i data-ff-icon="shield-check"></i>Go</button></body></html>';
    const sandboxed = prepareSandboxedPrototypeHtml(wsWithUi, protoRaw);
    expect(sandboxed).toContain('id="ff-ui-kit-css"');
    expect(sandboxed).toContain('id="ff-ui-kit-runtime"');
    const stripped = stripSandboxedPrototypeInjections(sandboxed);
    expect(stripped).not.toContain('id="ff-ui-kit-css"');
    expect(stripped).not.toContain('id="ff-ui-kit-runtime"');

    // 3. S2 static integrity catches unclosed attribute quotes & DOM-ID function shadowing
    const brokenProto = `<!doctype html><html><body>
      <div class="kpi-mini><strong>0</strong></div>
      <button id="submitTrade">Go</button>
      <script>function submitTrade(){} submitTrade.addEventListener('click', submitTrade);</script>
    </body></html>`;
    const integrity = inspectPrototypeStaticIntegrity(brokenProto);
    expect(integrity.valid).toBe(false);
    expect(integrity.hasFatalSyntaxOrTagError).toBe(true);
    expect(integrity.violations.some((v) => v.includes('引号未闭合'))).toBe(true);
    expect(integrity.violations.some((v) => v.includes('submitTrade'))).toBe(true);

    // 4. S5 parity gate catches dropped 3D stage AND pixel drift between real PNGs
    const parityWs = createTempDir('ff-parity-pixel-');
    fs.mkdirSync(path.join(parityWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(parityWs, 'public'), { recursive: true });
    fs.writeFileSync(
      path.join(parityWs, '.pipeline/design-prototype.html'),
      '<!doctype html><html><body><h1>NovaX</h1><canvas id="stage" data-ff-webgl="prism"></canvas></body></html>',
      'utf8'
    );
    fs.writeFileSync(
      path.join(parityWs, 'public/index.html'),
      '<!doctype html><html><body><h1>NovaX</h1><div id="stage"></div></body></html>',
      'utf8'
    );
    const findings = auditPrototypeToProductionParity(parityWs, { forceCheck: true });
    expect(findings.some((f) => f.severity === 'critical' && f.title.includes('3D WebGL'))).toBe(true);

    // Build two valid 32x32 uncompressed-IDAT PNGs (solid dark vs solid white) to test comparePrototypeToProductionPixels
    const zlib = await import('node:zlib');
    const makeSolidPng = (r: number, g: number, b: number) => {
      const w = 32;
      const h = 32;
      const raw = Buffer.alloc(h * (1 + w * 3));
      for (let y = 0; y < h; y += 1) {
        const row = y * (1 + w * 3);
        raw[row] = 0;
        for (let x = 0; x < w; x += 1) {
          raw[row + 1 + x * 3] = r;
          raw[row + 1 + x * 3 + 1] = g;
          raw[row + 1 + x * 3 + 2] = b;
        }
      }
      const crcTable = new Uint32Array(256);
      for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[i] = c >>> 0;
      }
      const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length, 0);
        const tb = Buffer.from(type, 'ascii');
        const body = Buffer.concat([tb, data]);
        let crc = 0xffffffff;
        for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
        const crcBuf = Buffer.alloc(4);
        crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0);
        return Buffer.concat([len, body, crcBuf]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(w, 0);
      ihdr.writeUInt32BE(h, 4);
      ihdr[8] = 8;
      ihdr[9] = 2; // RGB
      return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
      ]);
    };
    const pngA = path.join(parityWs, '.pipeline/design-prototype-preview.png');
    const pngB = path.join(parityWs, '.pipeline/web-desktop-screenshot.png');
    fs.writeFileSync(pngA, makeSolidPng(15, 18, 24));
    fs.writeFileSync(pngB, makeSolidPng(15, 18, 24));
    const identical = comparePrototypeToProductionPixels(pngA, pngB);
    expect(identical?.fidelityPercent).toBe(100);

    fs.writeFileSync(pngB, makeSolidPng(245, 245, 245));
    const drifted = comparePrototypeToProductionPixels(pngA, pngB);
    expect(drifted?.diffPercent).toBe(100);
    expect(drifted?.fidelityPercent).toBe(0);
    const driftFindings = auditPrototypeToProductionParity(parityWs, { forceCheck: true });
    expect(driftFindings.some((f) => f.severity === 'critical' && f.title.includes('像素差异过大'))).toBe(true);

    // 5. Shorthand data-webgl normalization, pre-script runtime mount order, and dual-renderer canvas conflict guard
    const canvasWs = createTempDir('ff-canvas-parity-');
    fs.mkdirSync(path.join(canvasWs, '.pipeline'), { recursive: true });
    const rawShorthand = `<!doctype html><html><head><title>Nova</title></head><body>
      <canvas id="heroCanvas" data-webgl="prism" data-primary="#22d3ee" data-accent="#34d399"></canvas>
      <script>const c = document.getElementById('heroCanvas'); const ctx = c.getContext('2d');</script>
    </body></html>`;
    const conflictReport = inspectPrototypeStaticIntegrity(rawShorthand);
    expect(conflictReport.hasFatalSyntaxOrTagError).toBe(true);
    expect(conflictReport.violations.some((v) => v.includes('#heroCanvas') && v.includes('getContext'))).toBe(true);

    const sandboxedCanvas = prepareSandboxedPrototypeHtml(canvasWs, rawShorthand);
    expect(sandboxedCanvas).toContain('data-ff-webgl="prism"');
    expect(sandboxedCanvas).toContain('data-ff-primary="#22d3ee"');
    expect(sandboxedCanvas).toContain('id="ff-motion-kit-runtime"');
    // Built-in motion-kit runtime MUST execute BEFORE the prototype's own inline script (1:1 with S4 load order)
    expect(sandboxedCanvas.indexOf('id="ff-motion-kit-runtime"')).toBeLessThan(
      sandboxedCanvas.indexOf("getElementById('heroCanvas')")
    );
  });

  it('prevents HTTP 304 body corruption and injects sandbox localStorage shim in LivePreviewManager', async () => {
    const upstream = http.createServer((req, res) => {
      if (req.headers['if-none-match'] === '"v1"') {
        res.writeHead(304, { etag: '"v1"' });
        res.end();
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', etag: '"v1"' });
      res.end('<!doctype html><html><head><title>Preview</title></head><body><script type="module" src="/app.js"></script></body></html>');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as { port: number }).port;

    const preview = new LivePreviewManager();
    // Register synthetic upstream entry via proxy server
    (preview as unknown as { active: Map<string, unknown> }).active.set('run-304', {
      info: {
        runId: 'run-304',
        active: true,
        previewUrl: '/preview/run-304/',
        port: upstreamPort,
        startedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      app: {
        port: upstreamPort,
        close: async () => {},
      },
      accessKey: 'test-key-123',
      expireTimer: setTimeout(() => {}, 60_000).unref(),
    });

    const proxy = http.createServer((req, res) => {
      preview.proxyHttpRequest('run-304', req.url || '/', req, res);
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const proxyPort = (proxy.address() as { port: number }).port;

    try {
      // Even when browser sends If-None-Match, proxy strips it and returns valid rewritten 200 HTML with localStorage shim
      const res = await fetch(`http://127.0.0.1:${proxyPort}/`, {
        headers: { 'if-none-match': '"v1"' },
      });
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('localStorage');
      expect(html).toContain('src="/preview/run-304/app.js"');
    } finally {
      await preview.stopAll();
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('curates GitHub motion/3D aesthetic library, 6 WebGL shader presets, spring presets, and exposes them in /api/meta', async () => {
    // 1. Taxonomy curates 8 GitHub-grounded motion/3D libraries & 7 stage presets (6 WebGL + globe)
    expect(MOTION_3D_LIBRARY.length).toBeGreaterThanOrEqual(8);
    expect(WEBGL_STAGE_PRESETS.map((p) => p.id)).toEqual([
      'beams',
      'prism',
      'aurora',
      'mesh',
      'cosmos',
      'ribbon',
      'rings',
      'liquid',
      'vortex',
      'silk',
      'globe',
      'caustics',
      'iridescent',
      'contour',
      'halftone',
    ]);

    // 2. Domain-calibrated 3D preset & library routing with strict restraint
    const cryptoBp = resolveDynamicAestheticBlueprint('做一个虚拟币交易所官网');
    expect(cryptoBp.recommendedWebglPreset).toBe('globe');
    expect(cryptoBp.matchedMotionLibraries.some((l) => l.id === 'cobe-orthographic-globe')).toBe(true);
    expect(cryptoBp.promptBlock).toContain('Curated Open-Source Motion & 3D Aesthetic References');

    const fintechBp = resolveDynamicAestheticBlueprint('做一个跨境支付官网与费率测算平台');
    expect(fintechBp.recommendedWebglPreset).toBe('mesh');
    expect(fintechBp.matchedMotionLibraries.some((l) => l.id === 'ogl-stripe-shaders')).toBe(true);

    const devtoolsBp = resolveDynamicAestheticBlueprint('做一个 AI 智能体开发者云平台官网');
    expect(devtoolsBp.recommendedWebglPreset).toBe('ribbon');

    const hardwareBp = resolveDynamicAestheticBlueprint('做一个旗舰智能穿戴硬件发布官网');
    expect(hardwareBp.recommendedWebglPreset).toBe('rings');

    const cosmosOverride = resolveDynamicAestheticBlueprint('做一个 AI 开发者平台，主视觉要散景星云');
    expect(cosmosOverride.recommendedWebglPreset).toBe('cosmos');

    const adminBp = resolveDynamicAestheticBlueprint('做一个高密度财务报销 ERP 后台管理系统');
    expect(adminBp.recommendedWebglPreset).toBe('none');
    expect(adminBp.matchedMotionLibraries.every((l) => l.category !== 'shader-3d')).toBe(true);

    const noAnimBp = resolveDynamicAestheticBlueprint('做一个虚拟币官网，不要动画');
    expect(noAnimBp.recommendedWebglPreset).toBe('none');

    // 3. Built-in Motion & WebGL runtime ships all 6 GPU presets, SPRING_PRESETS, and micro-FX primitives with valid JS syntax
    const css = buildMotionKitCss();
    expect(css).toContain('[data-ff-blur-in]');
    expect(css).toContain('[data-ff-glow-border]');
    expect(css).toContain('filter: none !important');

    const js = buildMotionKitJs();
    expect(js).toContain('export const SPRING_PRESETS');
    expect(js).toContain('[data-ff-stagger-group]');
    expect(js).toContain('[data-ff-glow-border]');

    const webgl = buildWebglStageJs();
    for (const preset of ['beams', 'prism', 'aurora', 'mesh', 'cosmos', 'ribbon', 'rings', 'liquid', 'vortex', 'silk']) {
      expect(webgl).toContain(`'${preset}'`);
    }
    expect(webgl).toContain('snoise2');
    expect(webgl).toContain('studioEnvDispersed');
    expect(webgl).toContain('minCone');
    expect(webgl).toContain('float smin(');

    const inlineBundle = buildInlineMotionKitBundleJs();
    expect(inlineBundle).toContain('SPRING_PRESETS');
    // Must parse cleanly as standard browser IIFE script (zero leftover ESM export/import syntax)
    expect(() => new vm.Script(inlineBundle)).not.toThrow();

    // 4. Sandbox prototype helper auto-inlines motion kit when new micro-FX hooks are present
    const ws = createTempDir('ff-motion-sandbox-');
    const sandboxed = prepareSandboxedPrototypeHtml(
      ws,
      '<!doctype html><html><head></head><body><h1 data-ff-blur-in>Hello</h1><div data-ff-glow-border>Card</div></body></html>'
    );
    expect(sandboxed).toContain('id="ff-motion-kit-css"');
    expect(sandboxed).toContain('id="ff-motion-kit-runtime"');

    // 5. GET /api/meta exposes motion3dLibrary and webglPresets in designCatalog
    const dataDir = createTempDir('ff-meta-motion-');
    const app = createForgeFlowServer({
      dbPath: path.join(dataDir, 'meta-motion.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = app.server.address() as { port: number };
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/meta`);
      expect(res.status).toBe(200);
      const meta = (await res.json()) as {
        designCatalog?: {
          motion3dLibrary?: { id: string }[];
          webglPresets?: { id: string }[];
        };
      };
      expect(meta.designCatalog?.motion3dLibrary?.length).toBeGreaterThanOrEqual(8);
      expect(meta.designCatalog?.webglPresets?.map((p) => p.id)).toEqual([
        'beams',
        'prism',
        'aurora',
        'mesh',
        'cosmos',
        'ribbon',
        'rings',
        'liquid',
        'vortex',
        'silk',
        'globe',
        'caustics',
        'iridescent',
        'contour',
        'halftone',
      ]);
    } finally {
      await app.gracefulShutdown('test');
    }
  });

  it('curates Icon, Interaction & CSS libraries, ships 75+ zero-empty SVG icons + CMDK/copy primitives, and escalates rich animations when requested', async () => {
    // 1. Icon, Interaction & CSS catalogs are curated and non-empty
    expect(ICON_AESTHETIC_LIBRARY.length).toBeGreaterThanOrEqual(5);
    expect(INTERACTION_DESIGN_LIBRARY.length).toBeGreaterThanOrEqual(5);
    expect(CSS_LIBRARIES.length).toBeGreaterThanOrEqual(6);

    // 2. Expanded built-in UI/Icon runtime parses cleanly, ships >=75 icons, resolves aliases without blank fallback, and wires CMDK + Copy
    const uiCss = buildUiKitCss();
    expect(uiCss).toContain('.ff-cmdk-panel');
    expect(uiCss).toContain('.ff-stack');
    expect(uiCss).toContain('.ff-grid-3');

    const uiJs = buildUiKitJs();
    expect(uiJs).toContain('export function resolveIconName');
    expect(uiJs).toContain('mountCommandPalettes');
    expect(uiJs).toContain('mountCopyControls');

    const inlineUi = buildInlineUiKitBundleJs();
    const sandboxWindow: Record<string, unknown> = {};
    const fakeDoc = {
      readyState: 'loading',
      addEventListener: () => {},
      querySelectorAll: () => [],
    };
    const ctx = vm.createContext({
      window: sandboxWindow,
      document: fakeDoc,
      console,
    });
    new vm.Script(inlineUi).runInContext(ctx);
    const ffUi = sandboxWindow.ForgeFlowUI as {
      FF_ICONS: Record<string, string[]>;
      resolveIconName: (name: string) => string;
    };
    expect(Object.keys(ffUi.FF_ICONS).length).toBeGreaterThanOrEqual(75);
    expect(ffUi.resolveIconName('crypto')).toBe('coins');
    expect(ffUi.resolveIconName('shieldCheck')).toBe('shield-check');
    expect(ffUi.resolveIconName('totallyUnknownIconName')).toBe('layers');

    // 3. Static integrity gate rejects empty data-ff-icon="" and empty <img src="">
    const badIconCheck = inspectPrototypeStaticIntegrity(
      '<!doctype html><html><body><i data-ff-icon=""></i><img src="" alt="x"></body></html>'
    );
    expect(badIconCheck.violations.length).toBeGreaterThanOrEqual(2);
    expect(badIconCheck.violations.some((v) => v.includes('data-ff-icon'))).toBe(true);
    expect(badIconCheck.violations.some((v) => v.includes('<img>'))).toBe(true);

    // 4. Explicit animation/effects request escalates motion & 3D richness in both taxonomy and budget guide
    const richAnimBp = resolveDynamicAestheticBlueprint('做一个知识库工作台，要求丰富的动画特效和微交互');
    expect(richAnimBp.explicitMotionRequest).toBe(true);
    expect(richAnimBp.dials.motion).toBeGreaterThanOrEqual(9);
    expect(richAnimBp.recommendedWebglPreset).not.toBe('none');
    expect(richAnimBp.recommendedIconStyle.id).toBeTruthy();
    expect(richAnimBp.matchedInteractionPatterns.length).toBeGreaterThanOrEqual(3);
    expect(richAnimBp.promptBlock).toContain('EXPLICIT RICH ANIMATION & FX ESCALATION');
    expect(richAnimBp.promptBlock).toContain('ZERO-EMPTY-ICON LAW');
    expect(richAnimBp.promptBlock).toContain('Flagship Interaction Design Architecture');

    const richBudget = deriveMotionBudgetGuide('做一个数据工作台，需要炫酷动画特效');
    expect(richBudget.tier).toBe('showcase-3d');
    expect(richBudget.directive).toContain('USER EXPLICITLY REQUESTED ANIMATIONS/EFFECTS');

    // 5. CSS library dynamic inference + explicit user override
    const unoPlan = resolveFrameworkPlan({
      requirement: '用 Vue 3 和 UnoCSS 构建高效开发者平台',
      targetType: 'web',
    });
    expect(unoPlan.cssLibrary.id).toBe('unocss');

    const vanillaPlan = resolveFrameworkPlan({
      requirement: '做一个极简产品官网',
      targetType: 'web',
    });
    expect(vanillaPlan.cssLibrary.id).toBe('open-props-tokens');

    const overrideCssPlan = resolveFrameworkPlan({
      requirement: '做一个产品官网',
      targetType: 'web',
      preferences: { cssLibrary: 'css-modules' },
    });
    expect(overrideCssPlan.cssLibrary.id).toBe('css-modules');
    expect(overrideCssPlan.inferred.cssLibrary).toBe(false);
    expect(overrideCssPlan.promptBlock).toContain('CSS Styling Library: CSS Modules');

    // 6. GET /api/meta exposes iconLibraries, interactionPatterns & cssLibraries
    const dataDir = createTempDir('ff-meta-icon-ux-css-');
    const app = createForgeFlowServer({
      dbPath: path.join(dataDir, 'meta-ux.sqlite'),
      workspacesRoot: path.join(dataDir, 'workspaces'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = app.server.address() as { port: number };
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/meta`);
      expect(res.status).toBe(200);
      const meta = (await res.json()) as {
        designCatalog?: {
          iconLibraries?: { id: string }[];
          interactionPatterns?: { id: string }[];
        };
        frameworkCatalog?: {
          cssLibraries?: { id: string }[];
        };
      };
      expect(meta.designCatalog?.iconLibraries?.length).toBe(ICON_AESTHETIC_LIBRARY.length);
      expect(meta.designCatalog?.interactionPatterns?.length).toBe(INTERACTION_DESIGN_LIBRARY.length);
      expect(meta.frameworkCatalog?.cssLibraries?.length).toBe(CSS_LIBRARIES.length);
    } finally {
      await app.gracefulShutdown('test');
    }
  });

  it('prevents S2 prototype nuke via surgical in-place healing, fixes multiline/rgba token bugs, rescues Chinese aria-label icons, and injects 21st.dev/Godly code exemplars', () => {
    // 1. Surgical in-place healer preserves substantial AI Art Director designs instead of wiping them into wireframes
    const ws = createTempDir('ff-surgical-heal-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, DESIGN_TOKENS_CSS_REL),
      `:root {\n  --ff-color-primary: #22d3ee;\n  --ff-color-bg: #07090e;\n  --ff-color-surface: #0d111a;\n  --ff-color-border: rgba(255, 255, 255, 0.08);\n  --ff-font-sans: Inter, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC",\n    system-ui, sans-serif;\n}\n`,
      'utf8'
    );
    const bespokeNebulaHtml = [
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><title>Nebula Vault</title>',
      '<style>',
      ':root { --ff-font-sans: Inter, "Noto Sans SC",; }',
      '.hero-card { padding: 24px; transition: all 0.25s ease; will-change: all; }',
      '.expand-panel { transition: width 220ms ease, filter 260ms ease; }',
      '.headline { font-size: 76px; }',
      '</style></head><body>',
      '<main class="ff-ambient-stage"><section class="ff-container ff-hero-split">',
      '<div><h1>Nebula Vault 链上流动性引擎</h1><p>不是三张空泛概念卡，支持实时深度聚合与低滑点结算。</p></div>',
      '<div class="ff-3d-stage"><canvas data-ff-globe data-ff-primary="#22d3ee" style="width:100%;height:320px"></canvas></div>',
      '</section>',
      '<section class="ff-container">' + '<!-- bespoke content padding -->'.repeat(30) + '</section>',
      '</main></body></html>',
    ].join('\n');
    fs.writeFileSync(path.join(ws, DESIGN_PROTOTYPE_REL), bespokeNebulaHtml, 'utf8');

    const directHeal = surgicallyHealAgentPrototype(bespokeNebulaHtml);
    expect(directHeal.healedRules).toEqual(
      expect.arrayContaining([
        'CSS_TRAILING_COMMA',
        'SLOP_TRANSITION_ALL',
        'PERF_WILL_CHANGE_ABUSE',
        'PERF_NON_COMPOSITED_ANIMATION',
        'SLOP_OVERSIZED_BILLBOARD_FONT',
        'SLOP_PROMPT_META_LEAKAGE',
      ])
    );

    const ensured = ensureDesignArtifactsForS2({
      workspacePath: ws,
      projectName: 'Nebula Vault',
      requirement: '做一个炫酷 3D 动效的虚拟币官网，纯前端不要后端',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'web',
      preserveAgentAuthored: true,
    });
    expect(ensured.spec.authoredBy).toBe('ai-art-director');
    expect(ensured.healedSlopPrototype).toBe(true);
    const preservedHtml = fs.readFileSync(path.join(ws, DESIGN_PROTOTYPE_REL), 'utf8');
    expect(preservedHtml).toContain('Nebula Vault 链上流动性引擎');
    expect(preservedHtml).not.toContain('transition: all');
    expect(preservedHtml).not.toContain('不是三张空泛概念卡');
    expect(preservedHtml).not.toContain(',;');

    // 2. Multiline CSS token merge & deterministic fallback dark border / crypto domain hygiene
    const baseTokens = ensured.spec.tokens;
    const merged = mergeCustomTokens(
      baseTokens,
      ':root {\n  --ff-color-border: rgba(255, 255, 255, 0.09);\n  --ff-font-body: Inter, "PingFang SC",\n    sans-serif;\n}'
    );
    expect(merged.borderColor).toBe('rgba(255, 255, 255, 0.09)');
    expect(merged.fontFamily).toBe('Inter, "PingFang SC", sans-serif');
    expect(merged.fontFamily.endsWith(',')).toBe(false);

    const fallbackWs = createTempDir('ff-crypto-fallback-');
    const fallbackOut = ensureDesignArtifactsForS2({
      workspacePath: fallbackWs,
      projectName: '虚拟币官网',
      requirement: '就一个页面即可，不要后端服务，纯web页面即可，数据可以mock，主要是官网的风格，炫酷的动画效果',
      requestedMode: 'auto',
      isBrownfield: false,
      targetType: 'web',
    });
    const fallbackHtml = fs.readFileSync(path.join(fallbackWs, DESIGN_PROTOTYPE_REL), 'utf8');
    expect(fallbackOut.spec.selectedDirectionId).toBe('obsidian-spatial');
    expect(fallbackHtml).not.toContain('--ff-color-border: #e2e2dd');
    expect(fallbackHtml).not.toContain('就一个页面即可，不要后端服务');
    expect(fallbackHtml).not.toContain('客户工单 #TK-1042');
    expect(fallbackHtml).toContain('BTC / USDT');
    expect(fallbackHtml).toContain('data-ff-globe');

    // 3. Chinese aria-label icon mapping rescues empty .icon-btn slots cleanly
    const inlineUi = buildInlineUiKitBundleJs();
    const sandboxWindow: Record<string, unknown> = {};
    vm.runInNewContext(inlineUi, {
      window: sandboxWindow,
      document: { readyState: 'loading', addEventListener: () => {}, querySelectorAll: () => [] },
      console,
    });
    const ffUi = sandboxWindow.ForgeFlowUI as { resolveIconName: (s: string) => string };
    expect(ffUi.resolveIconName('搜索')).toBe('search');
    expect(ffUi.resolveIconName('钱包')).toBe('wallet');
    expect(ffUi.resolveIconName('安全')).toBe('shield-check');

    // 4. Concrete 21st.dev / Godly code exemplar & non-masking law are injected into S2 creative-director prompt
    expect(DESIGN_INSPIRATION_BENCHMARKS.length).toBeGreaterThanOrEqual(4);
    const exBlock = buildCreativeExemplarPromptBlock('做一个炫酷 3D 虚拟币官网');
    expect(exBlock).toContain('.ff-3d-stage');
    expect(exBlock).toContain('21st.dev');
    expect(exBlock).toContain('Godly.website');

    const s2CreativePrompt = buildStagePrompt({
      role: 'creative-director',
      stageId: 'S2_ARCH_DB',
      projectName: 'Nebula Vault',
      slug: 'nebula-vault',
      requirement: '做一个炫酷 3D 虚拟币官网',
      iterationNo: 1,
      profile: webFullstackProfile,
      workspacePath: ws,
    });
    expect(s2CreativePrompt).toContain('NON-MASKING & ZERO-BOILERPLATE');
    expect(s2CreativePrompt).toContain('ZERO-BOILERPLATE');
    expect(s2CreativePrompt).toContain('BESPOKE ART DIRECTION');
    expect(s2CreativePrompt.length).toBeLessThan(9500);
  });

  it('cures NebulaX visual regressions: kit-before-author CSS cascade, container mask-image blackout, icon ::after double-box + dynamic MutationObserver, and 3D globe graticule', () => {
    const ws = createTempDir('ff-nebulax-regressions-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    const nebulaxRaw = [
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><title>NebulaX</title>',
      '<style>',
      '.ff-nav-frosted { position: fixed; height: 64px; }',
      '.ff-btn-primary { background: linear-gradient(180deg, #7dd3fc, #22b8e6); }',
      '.grid-bg { background-image: radial-gradient(rgba(255,255,255,0.08) 1px, transparent 1px); mask-image: linear-gradient(to bottom, black, transparent 72%); }',
      '.grid-bg::after { content: ""; mask-image: radial-gradient(#000, transparent); }',
      'i[data-ff-icon] { display: inline-grid; }',
      'i[data-ff-icon]::after { content: ""; width: 18px; height: 18px; border: 1.7px solid currentColor; }',
      '</style></head><body>',
      '<header class="ff-nav-frosted"><i data-ff-icon="rocket"></i></header>',
      '<main id="top" class="grid-bg"><canvas data-ff-globe></canvas></main>',
      '</body></html>',
    ].join('\n');
    fs.writeFileSync(path.join(ws, DESIGN_PROTOTYPE_REL), nebulaxRaw, 'utf8');

    // 1. S2 sandboxed HTML places #ff-ui-kit-css & #ff-motion-kit-css BEFORE author <style> and strips container mask-image
    const sandboxed = prepareSandboxedPrototypeHtml(ws, nebulaxRaw);
    const uiKitIdx = sandboxed.indexOf('id="ff-ui-kit-css"');
    const motionKitIdx = sandboxed.indexOf('id="ff-motion-kit-css"');
    const authorStyleIdx = sandboxed.indexOf('.ff-btn-primary { background: linear-gradient');
    expect(uiKitIdx).toBeGreaterThan(0);
    expect(motionKitIdx).toBeGreaterThan(uiKitIdx);
    expect(authorStyleIdx).toBeGreaterThan(motionKitIdx);

    // Container .grid-bg mask-image is stripped while ::after mask-image is preserved!
    expect(sandboxed).not.toContain('mask-image: linear-gradient(to bottom, black, transparent 72%)');
    expect(sandboxed).toContain('.grid-bg::after { content: ""; mask-image: radial-gradient(#000, transparent); }');
    expect(sandboxed).toContain('i[data-ff-icon]:empty::after');
    expect(buildUiKitCss()).toContain('[data-ff-icon]::after');
    expect(buildUiKitCss()).toContain('content: none !important');
    expect(buildUiKitJs()).toContain('new MutationObserver');

    // 2. S4 promoted public/index.html links /ui-kit.css and /motion-kit.css BEFORE /styles.css
    const promoted = promoteDesignPrototypeToPublic(ws);
    expect(promoted.promoted).toBe(true);
    const indexHtml = fs.readFileSync(path.join(ws, 'public/index.html'), 'utf8');
    expect(indexHtml.indexOf('/ui-kit.css')).toBeLessThan(indexHtml.indexOf('/styles.css'));
    expect(indexHtml.indexOf('/motion-kit.css')).toBeLessThan(indexHtml.indexOf('/styles.css'));

    // 3. Upgraded WebGL Cobe 3D Globe includes real continent polygons, Fibonacci lattice, graticule & elevated arcs and compiles cleanly
    const globeJs = buildGlobe3dJs();
    expect(globeJs).toContain('WORLD_POLYGONS');
    expect(globeJs).toContain('nearestFibonacci');
    expect(globeJs).toContain('buildArcBuffers');
    expect(globeJs).toContain('latGrid');
    expect(() => new vm.Script(buildInlineMotionKitBundleJs())).not.toThrow();

    // 4. Designer-Mindset Editorial Palettes (zero generic #38bdf8 sky-cyan cliché), Awwwards layouts, kinetic text & aligned toolbar/search primitives
    expect(CURATED_EDITORIAL_PALETTES.length).toBeGreaterThanOrEqual(8);
    expect(CURATED_EDITORIAL_PALETTES.every((p) => p.primary.toLowerCase() !== '#38bdf8')).toBe(true);
    expect(selectEditorialPalette('黑金私行级加密协议官网').id).toBe('emerald-champagne');
    expect(selectEditorialPalette('酸性荧光绿赛博创意官网').id).toBe('carbon-acid-volt');
    expect(selectEditorialPalette('高奢建筑暖纸赤陶画册官网').id).toBe('raw-linen-terracotta');

    const motionCss = buildMotionKitCss();
    expect(motionCss).toContain('.ff-blueprint-grid');
    expect(motionCss).toContain('.ff-crosshair::before');
    expect(motionCss).toContain('.ff-grain-overlay');
    expect(motionCss).toContain('[data-ff-glare-card]');
    expect(motionCss).toContain('.ff-scroll-story');
    expect(motionCss).toContain('.ff-k-mask');

    const uiCss = buildUiKitCss();
    expect(uiCss).toContain('--ff-z-bg: -1');
    expect(uiCss).toContain('.ff-search-field');
    expect(uiCss).toContain('.ff-toolbar');
    expect(uiCss).toContain('.ff-select-compact');

    const designerBlock = buildCreativeExemplarPromptBlock('做一个有创意动画特效的虚拟币官网');
    expect(designerBlock).toContain('Bespoke Editorial Color Story');
    expect(designerBlock).toContain('ff-blueprint-grid');
    expect(designerBlock).toContain('data-ff-kinetic-text');
    expect(designerBlock).toContain('data-ff-scroll-story');
    expect(designerBlock).toContain('ff-search-field');
    expect(designerBlock).toContain('ff-toolbar');
  });

  it('compiles a unified bespoke S2 brief with cross-project anti-repetition memory and modular kit facades', () => {
    // 1. Create sibling workspaces with prior visual fingerprints to verify anti-repetition rotation
    const root = createTempDir('ff-anti-repeat-root-');
    const prevWs = path.join(root, 'prev-exchange');
    const currWs = path.join(root, 'new-exchange');
    fs.mkdirSync(path.join(prevWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(currWs, '.pipeline'), { recursive: true });

    const baselineSeed = selectEditorialPalette('做一个炫酷动效的虚拟币交易官网');
    fs.writeFileSync(
      path.join(prevWs, '.pipeline/design-spec.json'),
      JSON.stringify({
        tokens: {
          primaryColor: baselineSeed.primary,
          bgColor: baselineSeed.bg,
          accentColor: baselineSeed.accent,
        },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(prevWs, '.pipeline/design-prototype.html'),
      `<main class="ff-blueprint-grid"><canvas data-ff-webgl="${baselineSeed.recommendedShader}"></canvas><section class="ff-scroll-story"></section></main>`,
      'utf8'
    );

    const fps = collectRecentDesignFingerprints(currWs);
    expect(fps).toHaveLength(1);
    expect(fps[0]?.workspaceName).toBe('prev-exchange');
    expect(fps[0]?.primaryHex).toBe(baselineSeed.primary.toLowerCase());
    expect(fps[0]?.shaderPreset).toBe(baselineSeed.recommendedShader);
    expect(fps[0]?.layoutMotifs).toEqual(expect.arrayContaining(['blueprint-grid', 'sticky-scroll-story']));

    const compiled = compileBespokeDesignBrief({
      projectName: 'Solstice Protocol',
      requirement: '做一个炫酷动效的虚拟币交易官网',
      workspacePath: currWs,
      usesBuiltinUiKit: true,
      uiLibraryName: 'ForgeFlow UI Kit',
      cssLibraryName: 'Open Props Tokens',
      cssLibraryShortName: 'Open Props',
    });

    // Automatically rotates BOTH inspiration seed palette AND 3D shader away from sibling project
    expect(compiled.inspirationSeed.primary.toLowerCase()).not.toBe(baselineSeed.primary.toLowerCase());
    expect(compiled.recommendedShader).not.toBe(baselineSeed.recommendedShader);
    expect(compiled.promptBlock).toContain('CROSS-PROJECT ANTI-REPETITION MEMORY');
    expect(compiled.promptBlock).toContain('prev-exchange');
    expect(compiled.promptBlock).toContain('Mandatory Engine Delegation');
    expect(compiled.promptBlock.length).toBeLessThan(8500);

    // 2. Modularized kit facades stay thin while preserving full valid runtime output
    const motionFacadeLines = fs
      .readFileSync(path.resolve('src/core/profiles/motion-kit-template.ts'), 'utf8')
      .split('\n').length;
    const uiFacadeLines = fs
      .readFileSync(path.resolve('src/core/profiles/ui-kit-template.ts'), 'utf8')
      .split('\n').length;
    expect(motionFacadeLines).toBeLessThan(90);
    expect(uiFacadeLines).toBeLessThan(65);
    expect(() => new vm.Script(buildInlineMotionKitBundleJs())).not.toThrow();
    expect(() => new vm.Script(buildInlineUiKitBundleJs())).not.toThrow();

    // 3. Cures mid-page blank-void bug: orphan `.stagger` containers + destructive IntersectionObserver toggle('in', e.isIntersecting)
    const blankVoidProto = [
      '<!doctype html><html lang="zh-CN"><head><style>',
      '.stagger > * { opacity: 0; transform: translate3d(0,16px,0); }',
      'html.ff-motion-ready .stagger.in > * { opacity: 1; transform: translate3d(0,0,0); }',
      '</style></head><body>',
      '<main><section><div class="bento-grid stagger"><article class="bento-card"><h3>冷托管与多签隔离</h3></article></div></section></main>',
      '<script>',
      "const io = new IntersectionObserver(entries => entries.forEach(e => e.target.classList.toggle('in', e.isIntersecting)), { threshold: 0.15 });",
      "document.querySelectorAll('[data-ff-stagger-group]').forEach(el => io.observe(el));",
      '</script></body></html>',
    ].join('\n');
    const healedVoid = surgicallyHealAgentPrototype(blankVoidProto);
    expect(healedVoid.healedRules).toEqual(
      expect.arrayContaining(['REVEAL_TOGGLE_REHIDE_BUG', 'ORPHAN_STAGGER_CONTAINER'])
    );
    expect(healedVoid.html).toContain('class="bento-grid stagger" data-ff-stagger-group');
    expect(healedVoid.html).toContain("(e.isIntersecting && e.target.classList.add('in'))");
    // Healed expression inside arrow function MUST remain 100% syntactically valid JS
    const integrity = inspectPrototypeStaticIntegrity(healedVoid.html);
    expect(integrity.hasFatalSyntaxOrTagError).toBe(false);
    // Motion kit runtime includes universal `.stagger` observation & stranded opacity:0 rescue
    const motionRuntime = buildMotionKitJs();
    expect(motionRuntime).toContain("querySelectorAll('[data-ff-stagger-group], .stagger')");
    expect(motionRuntime).toContain('rescueStrandedOpacityZero');

    // 4. Rejects LLM max_tokens truncated HTML mid-<script> BEFORE disk overwrite and flags fatal static integrity error
    const truncatedProto = [
      '<!doctype html><html lang="zh-CN"><head><title>Nebula</title></head><body>',
      '<main><section><h2>NEB 代币与网络实时指标</h2><div id="kpiGrid"></div></section></main>',
      '<script type="module">',
      "const metrics = [{ label: '流通量', value: 1",
    ].join('\n');
    const truncIntegrity = inspectPrototypeStaticIntegrity(truncatedProto);
    expect(truncIntegrity.hasFatalSyntaxOrTagError).toBe(true);
    expect(truncIntegrity.violations.some((v) => v.includes('<script>'))).toBe(true);
    expect(truncIntegrity.violations.some((v) => v.includes('</body>'))).toBe(true);

    const truncWriteErr = validateFileWriteIntegrity(currWs, '.pipeline/design-prototype.html', truncatedProto);
    expect(truncWriteErr).toMatch(/TRUNCATED_HTML_FILE/);
    expect(
      hasUnclosedFencedFileBlock('SUMMARY: test\n<<<FILE: .pipeline/design-prototype.html>>>\n<!doctype html><script>const x = 1')
    ).toBe(true);
    expect(
      hasUnclosedFencedFileBlock(
        'SUMMARY: test\n<<<FILE: .pipeline/design-prototype.html>>>\n<!doctype html><html><body></body></html>\n<<<END_FILE>>>'
      )
    ).toBe(false);

    // 5. L1_SECURITY UNSAFE_EVAL ignores strings/comments/regex literals in acceptance tests while still catching real eval/new Function
    const secWs = createTempDir('ff-sec-eval-');
    fs.mkdirSync(path.join(secWs, 'tests'), { recursive: true });
    fs.writeFileSync(
      path.join(secWs, 'tests/acceptance.test.mjs'),
      [
        "import assert from 'node:assert/strict';",
        "// 禁止 eval() 和 new Function()",
        "assert.ok(!/\\beval\\s*\\(/.test('ok'), '禁止 eval()');",
        "assert.ok(!/new\\s+Function\\s*\\(/.test('ok'), '禁止 new Function()');",
      ].join('\n'),
      'utf8'
    );
    const cleanSec = scanWorkspaceSecurity(secWs);
    expect(cleanSec.passed).toBe(true);
    expect(cleanSec.findings).toHaveLength(0);

    // Real executable eval() or template-interpolated `${eval(...)}` MUST still be blocked!
    fs.writeFileSync(path.join(secWs, 'evil.js'), 'const out = `${eval("1+1")}`;\n', 'utf8');
    const evilSec = scanWorkspaceSecurity(secWs);
    expect(evilSec.passed).toBe(false);
    expect(evilSec.findings.some((f) => f.rule === 'UNSAFE_EVAL' && f.file === 'evil.js')).toBe(true);
    expect(stripCommentsStringsAndRegex("const s = 'eval(1)'; eval(2);")).toContain('eval(2)');
    expect(stripCommentsStringsAndRegex("const s = 'eval(1)';")).not.toContain('eval(');

    // 6. Prevents S2 vs S4 3D WebGL shader hijacking, lifts inline styles for strict CSP parity, and polishes native <select>
    const dualWebglHtml = [
      '<!doctype html><html><body>',
      '<canvas id="liquidCanvas" data-ff-webgl="rings"></canvas>',
      '<article class="glass" style="padding:28px"><h2>Trade</h2></article>',
      '<script>const c = document.getElementById("liquidCanvas"); const gl = c.getContext("webgl");</script>',
      '</body></html>',
    ].join('\n');
    const dualCheck = inspectPrototypeStaticIntegrity(dualWebglHtml);
    expect(dualCheck.hasFatalSyntaxOrTagError).toBe(true);
    expect(dualCheck.violations.some((v) => v.includes('liquidCanvas'))).toBe(true);
    expect(buildWebglStageJs()).toContain("Object.defineProperty(canvas, 'getContext'");
    expect(buildGlobe3dJs()).toContain("Object.defineProperty(canvas, 'getContext'");
    expect(buildUiKitCss()).toContain('select:not([multiple]):not([size])');
    expect(buildUiKitCss()).toContain('padding-right: 38px !important');

    const liftWs = createTempDir('ff-lift-inline-style-');
    fs.mkdirSync(path.join(liftWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(liftWs, DESIGN_PROTOTYPE_REL),
      '<!doctype html><html><head><style>.glass{border:1px solid #333}</style></head><body><article class="glass" style="padding:28px"><button style="width:100%">Buy</button></article></body></html>',
      'utf8'
    );
    const liftOut = promoteDesignPrototypeToPublic(liftWs);
    expect(liftOut.promoted).toBe(true);
    const liftedHtml = fs.readFileSync(path.join(liftWs, 'public/index.html'), 'utf8');
    const liftedCss = fs.readFileSync(path.join(liftWs, 'public/styles.css'), 'utf8');
    expect(liftedHtml).not.toContain('style="padding:28px"');
    expect(liftedHtml).toContain('class="glass ff-p-s1"');
    expect(liftedHtml).toContain('class="ff-p-s2"');
    expect(liftedCss).toContain('.ff-p-s1 { padding:28px; }');
    expect(liftedCss).toContain('.ff-p-s2 { width:100%; }');

    // Author <meta http-equiv="Content-Security-Policy" content="... 'nonce-prototype-script'"> MUST be stripped
    // so sandboxed S2 preview kits & S4 production stylesheets/scripts are never silently killed by bogus static nonces!
    const nonceMetaHtml =
      '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="style-src \'nonce-prototype-style\'; script-src \'nonce-prototype-script\'" /></head><body><canvas data-ff-webgl="rings"></canvas></body></html>';
    const sandboxedNonce = prepareSandboxedPrototypeHtml(liftWs, nonceMetaHtml);
    expect(sandboxedNonce).not.toContain('nonce-prototype-script');
    expect(sandboxedNonce).toContain('id="ff-motion-kit-runtime"');

    // 7. Systemic architecture invariants:
    //    (a) S4 with an approved S2 prototype freezes the visual shell and NEVER injects conflicting S2 aesthetic/motion redesign directives
    const s4FrozenWs = createTempDir('ff-s4-frozen-shell-');
    fs.mkdirSync(path.join(s4FrozenWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(s4FrozenWs, '.pipeline/design-spec.json'),
      JSON.stringify({
        mode: 'generate',
        authoredBy: 'ai-art-director',
        prototypeFile: '.pipeline/design-prototype.html',
        references: [],
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(s4FrozenWs, DESIGN_PROTOTYPE_REL),
      '<!doctype html><html><body><canvas data-ff-webgl="rings"></canvas></body></html>',
      'utf8'
    );
    const s4FrozenPrompt = buildStagePrompt({
      role: 'fullstack-coder',
      stageId: 'S4_BUILD_HEAL',
      projectName: 'Voltex',
      slug: 'voltex',
      requirement: '做一个炫酷 3D 动效的虚拟币官网',
      iterationNo: 1,
      profile: webFullstackProfile,
      workspacePath: s4FrozenWs,
    });
    expect(s4FrozenPrompt).toContain('Approved Visual Shell Freeze');
    expect(s4FrozenPrompt).not.toContain('Dynamic Aesthetic, Interaction & Motion Intelligence Profile');
    expect(s4FrozenPrompt).not.toContain('Motion & Visual Richness Directive [showcase-3d');

    //    (b) S2 sandbox preview lifts inline styles via the exact same `.ff-p-sN` pipeline as S4 promotion
    const sandboxedInline = prepareSandboxedPrototypeHtml(
      liftWs,
      '<!doctype html><html><head></head><body><article class="glass" style="padding:28px">Hi</article></body></html>'
    );
    expect(sandboxedInline).toContain('id="ff-lifted-inline-styles"');
    expect(sandboxedInline).toContain('.ff-p-s1 { padding:28px; }');

    //    (c) S5 parity audit flags exact data-ff-webgl preset drift between S2 and S4
    fs.mkdirSync(path.join(s4FrozenWs, 'public'), { recursive: true });
    fs.writeFileSync(
      path.join(s4FrozenWs, 'public/index.html'),
      '<!doctype html><html><body><canvas data-ff-webgl="prism"></canvas></body></html>',
      'utf8'
    );
    const presetDrift = auditPrototypeToProductionParity(s4FrozenWs, { forceCheck: true });
    expect(presetDrift.some((f) => f.title.includes('着色器预设漂移'))).toBe(true);

    //    (d) Hard-blocks blind hand-coded raw GLSL WebGL shaders & innerHTML XSS in S2 prototypes
    const blindGlslProto =
      '<!doctype html><html><body><canvas id="c"></canvas><script>const gl=c.getContext("webgl");gl.createShader(gl.FRAGMENT_SHADER);document.body.innerHTML="<b>x</b>";</script></body></html>';
    const glslCheck = inspectPrototypeStaticIntegrity(blindGlslProto);
    expect(glslCheck.hasFatalSyntaxOrTagError).toBe(true);
    expect(glslCheck.violations.some((v) => v.includes('createShader'))).toBe(true);
    expect(glslCheck.violations.some((v) => v.includes('.innerHTML'))).toBe(true);

    //    (e) Rejects leaked debug prototype state-switcher bars ("正常 / 骨架加载 / 空态 / 离线错误")
    const devbarProto =
      '<!doctype html><html><body><div class="devbar"><button>正常</button><button>骨架加载</button><button>空态</button><button>离线错误</button></div></body></html>';
    const devbarCheck = inspectPrototypeStaticIntegrity(devbarProto);
    expect(devbarCheck.violations.some((v) => v.includes('调试状态切换栏'))).toBe(true);

    //    (f) Terminal-aware routing, S2 design contract, and per-layer engineering & DB/table standards
    const miniPlan = resolveFrameworkPlan({
      requirement: '做一个点餐微信小程序，支持扫码点单与会员积分',
      targetType: 'mobile',
    });
    expect(miniPlan.frontend.id).toBe('taro-miniprogram');
    expect(miniPlan.terminalFormFactor).toBe('miniprogram');
    expect(miniPlan.terminalProfile.hasWechatCapsule).toBe(true);
    expect(miniPlan.terminalProfile.defaultPreviewViewport).toBe('mobile');

    const iosPlan = resolveFrameworkPlan({
      requirement: '做一个原生 iOS SwiftUI 记账应用',
      targetType: 'mobile',
    });
    expect(iosPlan.frontend.id).toBe('ios-swiftui');
    expect(iosPlan.terminalFormFactor).toBe('native-ios');

    const androidPlan = resolveFrameworkPlan({
      requirement: '做一个原生 Android Jetpack Compose 健身追踪应用',
      targetType: 'mobile',
    });
    expect(androidPlan.frontend.id).toBe('android-compose');
    expect(androidPlan.terminalFormFactor).toBe('native-android');

    const miniBrief = compileBespokeDesignBrief({
      projectName: '茶屿点单小程序',
      requirement: '做一个点餐微信小程序',
      workspacePath: liftWs,
      terminalFormFactor: miniPlan.terminalFormFactor,
      usesBuiltinUiKit: false,
      uiLibraryName: '无内置 UI',
      cssLibraryName: 'Open Props',
      cssLibraryShortName: 'Open Props',
    });
    expect(miniBrief.promptBlock).toContain('MINI-PROGRAM TERMINAL FORM FACTOR');
    expect(miniBrief.promptBlock).toContain('padding-right: 104px');
    expect(miniBrief.promptBlock.length).toBeLessThan(8500);

    const miniCharter = buildProjectAgentsCharter(
      {
        projectName: '茶屿点单小程序',
        slug: 'tea-mini',
        requirement: '做一个点餐微信小程序，支持订单与积分表',
      },
      'mobile'
    );
    expect(miniCharter).toContain('主包体积严格 <= 2MB');
    expect(miniCharter).toContain('数据库与表结构设计规范');
    expect(miniCharter).toContain('DECIMAL(18,8)');
  });

  it('exports compilable MiniProgram/iOS/Android/Flutter terminal bundles and guards cross-iteration DB/API drift', async () => {
    const { buildTerminalExportFiles, exportTerminalArchiveBuffer } = await import(
      '../src/core/terminal-exporter.js'
    );
    const { auditIterationArchitectureDrift } = await import('../src/core/iteration-drift.js');

    // 1. Mini-Program (Taro) bundle
    const taroBundle = buildTerminalExportFiles({
      projectName: '茶屿点单',
      slug: 'tea-order',
      requirement: '点餐微信小程序',
      terminalFormFactor: 'miniprogram',
      frontendFramework: 'taro-miniprogram',
      schemaSql: 'CREATE TABLE orders (id TEXT PRIMARY KEY, amount_cents INTEGER NOT NULL, created_at TEXT NOT NULL);',
    });
    expect(taroBundle.files.some((f) => f.path === 'project.config.json')).toBe(true);
    expect(taroBundle.files.some((f) => f.path === 'src/app.config.ts' && f.content.includes('subPackages'))).toBe(true);
    expect(taroBundle.files.some((f) => f.path === 'src/hooks/useCapsuleMetrics.ts')).toBe(true);
    expect(taroBundle.files.some((f) => f.path === 'docs/schema.sql')).toBe(true);

    // 2. Native iOS SwiftUI & Native Android Compose bundles
    const iosBundle = buildTerminalExportFiles({
      projectName: 'Vault iOS',
      slug: 'vault-ios',
      requirement: '原生 iOS 钱包',
      terminalFormFactor: 'native-ios',
      frontendFramework: 'ios-swiftui',
    });
    expect(iosBundle.files.some((f) => f.path === 'Package.swift')).toBe(true);
    expect(iosBundle.files.some((f) => f.path === 'Sources/Data/KeychainStore.swift')).toBe(true);

    const androidBundle = buildTerminalExportFiles({
      projectName: 'Vault Android',
      slug: 'vault-android',
      requirement: '原生 Android 钱包',
      terminalFormFactor: 'native-android',
      frontendFramework: 'android-compose',
    });
    expect(androidBundle.files.some((f) => f.path === 'app/build.gradle.kts')).toBe(true);
    expect(
      androidBundle.files.some(
        (f) => f.path === 'app/src/main/res/xml/network_security_config.xml' && f.content.includes('cleartextTrafficPermitted="false"')
      )
    ).toBe(true);

    // 3. Real .tar.gz archive export
    const exportWs = createTempDir('ff-term-export-ws-');
    fs.mkdirSync(path.join(exportWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(exportWs, '.pipeline/schema.sql'),
      'CREATE TABLE orders (id TEXT PRIMARY KEY, total_cents INTEGER NOT NULL, created_at TEXT NOT NULL);\n',
      'utf8'
    );
    const archived = await exportTerminalArchiveBuffer(exportWs, {
      projectName: '茶屿点单',
      slug: 'tea-order',
      requirement: '点餐微信小程序',
      terminalFormFactor: 'miniprogram',
      frontendFramework: 'taro-miniprogram',
    });
    expect(archived.filename).toBe('tea-order-miniprogram.tar.gz');
    expect(archived.buffer.length).toBeGreaterThan(200);

    // 4. Cross-Iteration DB/API Drift Guard:
    //    (a) Catches FLOAT money violation on v1
    const driftWs = createTempDir('ff-drift-guard-');
    fs.mkdirSync(path.join(driftWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(driftWs, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(driftWs, '.pipeline/schema.sql'),
      'CREATE TABLE orders (id TEXT PRIMARY KEY, total_amount FLOAT NOT NULL, created_at TEXT NOT NULL);\n',
      'utf8'
    );
    const floatFail = auditIterationArchitectureDrift(driftWs, { iterationNo: 1, persistBaselineOnPass: true });
    expect(floatFail.passed).toBe(false);
    expect(floatFail.findings.some((f) => f.rule === 'DB_FLOAT_MONEY_FORBIDDEN')).toBe(true);

    //    (b) Clean v1 passes and persists baseline
    fs.writeFileSync(
      path.join(driftWs, '.pipeline/schema.sql'),
      'CREATE TABLE orders (id TEXT PRIMARY KEY, total_cents INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(driftWs, 'src/server.mjs'),
      "app.get('/api/health', h); app.get('/api/orders', list); app.post('/api/orders', create);\n",
      'utf8'
    );
    const v1Pass = auditIterationArchitectureDrift(driftWs, { iterationNo: 1, persistBaselineOnPass: true });
    expect(v1Pass.passed).toBe(true);
    expect(v1Pass.currentTableCount).toBe(1);
    expect(v1Pass.currentRouteCount).toBe(3);

    //    (c) v2 breaking regression (dropped column + removed route) is hard-blocked!
    fs.writeFileSync(
      path.join(driftWs, '.pipeline/schema.sql'),
      'CREATE TABLE orders (id TEXT PRIMARY KEY, total_cents INTEGER NOT NULL, created_at TEXT NOT NULL);\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(driftWs, 'src/server.mjs'),
      "app.get('/api/health', h); app.post('/api/orders', create);\n",
      'utf8'
    );
    const v2Break = auditIterationArchitectureDrift(driftWs, { iterationNo: 2, persistBaselineOnPass: true });
    expect(v2Break.passed).toBe(false);
    expect(v2Break.findings.some((f) => f.rule === 'SCHEMA_BREAKING_COLUMN_DROPPED')).toBe(true);
    expect(v2Break.findings.some((f) => f.rule === 'API_BREAKING_ROUTE_REMOVED')).toBe(true);
  });

  it('verifies Phase A-D world-class upgrades: Tool-Use agent tools, domain-wired Vite/Native export, hardened Docker sandbox, Postgres DDL, and OTel/Prometheus telemetry', async () => {
    const { executeWorkspaceTool } = await import('../src/core/runners/tool-agent-loop.js');
    const { buildTerminalExportFiles } = await import('../src/core/terminal-exporter.js');
    const { buildHardenedDockerRunArgs } = await import('../src/core/sandbox.js');
    const { buildControlPlanePostgresSchema, resolveControlPlaneStorageConfig } = await import(
      '../src/core/storage-port.js'
    );
    const { formatPrometheusMetrics, startTelemetrySpan } = await import('../src/core/telemetry.js');

    // Phase A: Tool-Use workspace tools (read, search, surgical edit, path-jail & lock enforcement)
    const toolWs = createTempDir('ff-tool-agent-');
    fs.mkdirSync(path.join(toolWs, 'src'), { recursive: true });
    fs.mkdirSync(path.join(toolWs, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(toolWs, 'src/app.mjs'), 'export const VERSION = "v1";\n', 'utf8');
    fs.writeFileSync(path.join(toolWs, 'tests/locked.test.mjs'), '// locked\n', 'utf8');
    const written = new Set<string>();
    const skipped = new Set<string>();
    const ctx = {
      lockedFiles: new Set(['tests/locked.test.mjs']),
      filesWritten: written,
      skippedReadonlyFiles: skipped,
    };
    const listed = await executeWorkspaceTool(toolWs, 'list_files', {}, ctx);
    expect(listed).toContain('src/app.mjs');
    const found = await executeWorkspaceTool(toolWs, 'search_code', { query: 'VERSION' }, ctx);
    expect(found).toContain('src/app.mjs:1');
    const edited = await executeWorkspaceTool(
      toolWs,
      'edit_file',
      { path: 'src/app.mjs', target: '"v1"', replacement: '"v2"' },
      ctx
    );
    expect(edited).toContain('OK:');
    expect(fs.readFileSync(path.join(toolWs, 'src/app.mjs'), 'utf8')).toContain('"v2"');
    const blockedLock = await executeWorkspaceTool(
      toolWs,
      'write_file',
      { path: 'tests/locked.test.mjs', content: '// tampered' },
      ctx
    );
    expect(blockedLock).toContain('BLOCKED:');
    const blockedTraversal = await executeWorkspaceTool(
      toolWs,
      'read_file',
      { path: '../../etc/passwd' },
      ctx
    );
    expect(blockedTraversal).toContain('Path traversal rejected');

    // Phase C: Domain-wired Vite React/Vue + Native Swift/Kotlin models from real SQL tables
    const reactBundle = buildTerminalExportFiles({
      projectName: 'Nova Console',
      slug: 'nova-console',
      requirement: 'React 管理后台',
      terminalFormFactor: 'web',
      frontendFramework: 'react-vite',
      tables: { orders: { columns: { id: 'TEXT', total_cents: 'INTEGER', created_at: 'TEXT' } } },
      apiRoutes: ['GET /api/health', 'GET /api/orders', 'POST /api/orders'],
    });
    expect(reactBundle.files.some((f) => f.path === 'vite.config.ts')).toBe(true);
    expect(
      reactBundle.files.some(
        (f) => f.path === 'src/domain/models.ts' && f.content.includes('export interface OrdersRecord')
      )
    ).toBe(true);
    expect(
      reactBundle.files.some(
        (f) => f.path === 'src/api/client.ts' && f.content.includes('POST /api/orders')
      )
    ).toBe(true);

    // Phase D: Hardened Docker sandbox, PostgreSQL 16 control-plane port, OTel & Prometheus
    const dockerArgs = buildHardenedDockerRunArgs({
      cwd: toolWs,
      command: 'npm test',
      image: 'node:22-alpine',
      env: {},
    });
    expect(dockerArgs).toContain('--network=none');
    expect(dockerArgs).toContain('--read-only');
    expect(dockerArgs).toContain('--cap-drop=ALL');
    expect(dockerArgs).toContain('--security-opt=no-new-privileges:true');

    const pgCfg = resolveControlPlaneStorageConfig({
      FORGEFLOW_DATABASE_URL: 'postgresql://admin:secret@db.internal:5432/forgeflow',
    });
    expect(pgCfg.driver).toBe('postgresql');
    expect(pgCfg.redactedTarget).toBe('postgresql://db.internal:5432/forgeflow');
    expect(pgCfg.redactedTarget).not.toContain('secret');
    expect(buildControlPlanePostgresSchema()).toContain('CREATE TABLE IF NOT EXISTS pipeline_runs');

    const span = startTelemetrySpan('S4_BUILD_HEAL', { project: 'nova' });
    const ended = span.end('ok');
    expect(ended.traceId).toHaveLength(32);
    const metricsText = formatPrometheusMetrics();
    expect(metricsText).toContain('forgeflow_spans_recorded_total');
    expect(metricsText).toContain('forgeflow_storage_driver');

    // Async PostgreSQL Control-Plane Adapter (parameterized cursor pagination, schema bootstrap & readiness)
    const { createPostgresControlPlaneAdapter } = await import('../src/core/postgres-adapter.js');
    const executedSql: { text: string; values?: unknown[] }[] = [];
    const pgAdapter = await createPostgresControlPlaneAdapter({
      env: { FORGEFLOW_DATABASE_URL: 'postgresql://u:p@pg.internal:5432/ff' },
      injectedPool: {
        async query(text, values) {
          executedSql.push({ text, values });
          return { rows: [{ id: 'p-1', name: 'Cloud App' }] as never[] };
        },
        async end() {},
      },
    });
    await pgAdapter.bootstrapSchema();
    const ready = await pgAdapter.checkReadiness();
    expect(ready.driver).toBe('postgresql');
    expect(ready.connected).toBe(true);
    const cursorRows = await pgAdapter.listProjectsCursor({
      limit: 10,
      cursorCreatedAt: '2026-01-01T00:00:00Z',
      cursorId: 'p-9',
    });
    expect(cursorRows).toHaveLength(1);
    expect(executedSql.some((q) => q.text.includes('WHERE (created_at, id) < ($1::timestamptz, $2)'))).toBe(true);
    await pgAdapter.appendAuditEvent({
      runId: 'run-1',
      eventType: 'stage_done',
      actor: 'orchestrator',
      message: 'ok',
      metadata: { stage: 'S5' },
    });
    expect(executedSql.some((q) => q.text.includes('INSERT INTO audit_events'))).toBe(true);
    await pgAdapter.close();

    // Synthesized interactive CRUD screens for Taro Mini-Program, SwiftUI iOS, Compose Android, and React Vite
    const taroInteractive = buildTerminalExportFiles({
      projectName: '茶屿点单',
      slug: 'tea-order',
      requirement: '点餐微信小程序',
      terminalFormFactor: 'miniprogram',
      frontendFramework: 'taro-miniprogram',
      tables: { orders: { columns: { id: 'TEXT', title: 'TEXT', total_cents: 'INTEGER' } } },
      apiRoutes: ['GET /api/orders', 'POST /api/orders'],
      tokensCss: ':root { --color-primary: #10b981; --color-bg: #07130f; }',
    });
    const taroPage = taroInteractive.files.find((f) => f.path === 'src/pages/index/index.tsx')!;
    expect(taroPage.content).toContain('/api/orders');
    expect(taroPage.content).toContain('handleCreate');
    expect(taroPage.content).toContain('#10b981');

    const swiftInteractive = buildTerminalExportFiles({
      projectName: 'Vault iOS',
      slug: 'vault-ios',
      requirement: '原生 iOS',
      terminalFormFactor: 'native-ios',
      frontendFramework: 'ios-swiftui',
      tables: { wallets: { columns: { id: 'TEXT', title: 'TEXT' } } },
      apiRoutes: ['GET /api/wallets'],
    });
    const swiftView = swiftInteractive.files.find((f) => f.path === 'Sources/Presentation/HomeView.swift')!;
    expect(swiftView.content).toContain('.searchable(');
    expect(swiftView.content).toContain('/api/wallets');
  });

  it('strips CORP same-site on sandboxed LivePreviewManager assets and promotes S2 design 1:1 for mobile-expo', async () => {
    const { mobileExpoProfile } = await import('../src/core/profiles/mobile-expo.js');
    const ws = createTempDir('ff-mobile-preview-');
    mobileExpoProfile.scaffold(ws, {
      projectName: 'Obsidian Wallet',
      slug: 'obsidian-wallet',
      requirement: '构建移动端非托管加密钱包 App',
    });

    // 1. Mobile scaffold includes built-in UI/Motion kits & promoteDesignPrototypeToPublic embeds design-tokens.css
    expect(fs.existsSync(path.join(ws, 'public/motion-kit.css'))).toBe(true);
    expect(fs.existsSync(path.join(ws, 'public/ui-kit.css'))).toBe(true);
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.pipeline/design-tokens.css'),
      ':root { --bg: #0b0a09; --primary: #ff4d1c; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, '.pipeline/design-prototype.html'),
      '<!doctype html><html><head><link rel="stylesheet" href="./design-tokens.css"><style>body{background:var(--bg);color:#f4efe9}</style></head><body><main><h1>Obsidian Forge</h1></main></body></html>',
      'utf8'
    );
    const promoted = promoteDesignPrototypeToPublic(ws);
    expect(promoted.promoted).toBe(true);
    const promotedCss = fs.readFileSync(path.join(ws, 'public/styles.css'), 'utf8');
    expect(promotedCss).toContain('--bg: #0b0a09');
    expect(promotedCss).toContain('background:var(--bg)');

    // 2. LivePreviewManager strips upstream CORP: same-site & X-Frame-Options: DENY so sandboxed preview loads CSS/JS cleanly
    const http = await import('node:http');
    const upstream = http.createServer((req, res) => {
      const headers = {
        'cross-origin-resource-policy': 'same-site',
        'cross-origin-opener-policy': 'same-origin',
        'x-frame-options': 'DENY',
      };
      if (req.url === '/styles.css') {
        res.writeHead(200, { ...headers, 'content-type': 'text/css; charset=utf-8' });
        res.end('body { background: #0b0a09; }');
        return;
      }
      if (req.url === '/app.js') {
        res.writeHead(200, { ...headers, 'content-type': 'text/javascript; charset=utf-8' });
        res.end("import '/motion-kit.js'; console.log('ok');");
        return;
      }
      res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><h1>Obsidian</h1><script type="module" src="/app.js"></script></body></html>');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as { port: number }).port;

    const preview = new LivePreviewManager();
    const proxyServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const subPath = url.pathname.replace(/^\/preview\/run-corp/, '') || '/';
      preview.proxyHttpRequest('run-corp', subPath, req, res);
    });
    (preview as unknown as { active: Map<string, unknown> }).active.set('run-corp', {
      info: {
        runId: 'run-corp',
        active: true,
        previewUrl: '/preview/run-corp/',
        port: upstreamPort,
        startedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
      app: { port: upstreamPort, close: async () => {} },
      accessKey: 'test-key',
      expireTimer: setTimeout(() => {}, 60_000).unref(),
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyPort = (proxyServer.address() as { port: number }).port;

    try {
      const cssRes = await fetch(`http://127.0.0.1:${proxyPort}/preview/run-corp/styles.css`, {
        headers: { origin: 'null' },
      });
      expect(cssRes.status).toBe(200);
      expect(cssRes.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
      expect(cssRes.headers.get('access-control-allow-origin')).toBe('null');
      expect(cssRes.headers.get('x-frame-options')).toBeNull();

      const jsRes = await fetch(`http://127.0.0.1:${proxyPort}/preview/run-corp/app.js`, {
        headers: { origin: 'null' },
      });
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
      expect(jsRes.headers.get('access-control-allow-origin')).toBe('null');
      expect(await jsRes.text()).toContain("import '/preview/run-corp/motion-kit.js'");
    } finally {
      await preview.stopAll();
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('breaks repetitive 3D clichés via 6 distinct Apple/Editorial/Linear choreography signatures and auto-inlines Apple motion primitives', () => {
    const parentDir = createTempDir('ff-choreo-root-');
    const ws1 = path.join(parentDir, 'apple-launch');
    const ws2 = path.join(parentDir, 'cafe-editorial');
    const ws3 = path.join(parentDir, 'linear-app');
    const ws4 = path.join(parentDir, 'miniprogram-app');
    const ws5 = path.join(parentDir, 'explicit-3d-art');
    [ws1, ws2, ws3, ws4, ws5].forEach((d) => fs.mkdirSync(path.join(d, '.pipeline'), { recursive: true }));

    // 1. Apple flagship product launch -> apple-keynote, ZERO WebGL shader, Apple Studio Porcelain palette
    const appleBrief = compileBespokeDesignBrief({
      projectName: 'Aura Pro 耳机',
      requirement: '做一个苹果风格的旗舰降噪耳机官网，追求极简高级动画和沉浸浏览体验',
      workspacePath: ws1,
      usesBuiltinUiKit: true,
      uiLibraryName: 'ForgeFlow UI',
      cssLibraryName: 'Vanilla CSS',
      cssLibraryShortName: 'CSS',
    });
    expect(appleBrief.choreographySignature).toBe('apple-keynote');
    expect(appleBrief.recommendedShader).toBe('none');
    expect(appleBrief.inspirationSeed.id).toBe('apple-studio-porcelain');
    expect(appleBrief.promptBlock).toContain('ANTI-CLICHÉ 3D GUARD');
    expect(appleBrief.promptBlock).toContain('[data-ff-scroll-scale]');
    expect(appleBrief.promptBlock).toContain('[data-ff-text-scrub]');

    // 2. Editorial cafe/architecture brand -> editorial-monograph, ZERO WebGL shader
    const cafeBrief = compileBespokeDesignBrief({
      projectName: '山海手冲咖啡馆',
      requirement: '做一个高奢人文美学手冲咖啡品牌官网，支持豆单筛选和在线品鉴预约',
      workspacePath: ws2,
      usesBuiltinUiKit: true,
      uiLibraryName: 'ForgeFlow UI',
      cssLibraryName: 'Vanilla CSS',
      cssLibraryShortName: 'CSS',
    });
    expect(cafeBrief.choreographySignature).toBe('editorial-monograph');
    expect(cafeBrief.recommendedShader).toBe('none');
    expect(cafeBrief.promptBlock).toContain('[data-ff-curtain]');

    // 3. Linear/SaaS workbench -> linear-precision-craft, ZERO WebGL shader
    const linearBrief = compileBespokeDesignBrief({
      projectName: '北辰协作看板',
      requirement: '做一个 Linear 风格的极简敏捷任务看板与协作工作台',
      workspacePath: ws3,
      usesBuiltinUiKit: true,
      uiLibraryName: 'ForgeFlow UI',
      cssLibraryName: 'Vanilla CSS',
      cssLibraryShortName: 'CSS',
    });
    expect(linearBrief.choreographySignature).toBe('linear-precision-craft');
    expect(linearBrief.recommendedShader).toBe('none');
    expect(linearBrief.inspirationSeed.id).toBe('linear-pure-graphite');

    // 4. Mini-Program -> tactile-spring-native, ZERO WebGL shader
    const miniBrief = compileBespokeDesignBrief({
      projectName: '茶屿小程序',
      requirement: '做一个极简茶饮点单微信小程序',
      workspacePath: ws4,
      terminalFormFactor: 'miniprogram',
      usesBuiltinUiKit: true,
      uiLibraryName: 'ForgeFlow UI',
      cssLibraryName: 'Vanilla CSS',
      cssLibraryShortName: 'CSS',
    });
    expect(miniBrief.choreographySignature).toBe('tactile-spring-native');
    expect(miniBrief.recommendedShader).toBe('none');

    // 5. Explicit 3D/WebGL request STILL unlocks spatial-webgl-sculpt cleanly
    const webglBrief = compileBespokeDesignBrief({
      projectName: 'Lumina 3D 展厅',
      requirement: '做一个带交互式 3D WebGL 液态雕塑的创意艺术展厅网站',
      workspacePath: ws5,
      usesBuiltinUiKit: true,
      uiLibraryName: 'ForgeFlow UI',
      cssLibraryName: 'Vanilla CSS',
      cssLibraryShortName: 'CSS',
    });
    expect(webglBrief.choreographySignature).toBe('spatial-webgl-sculpt');
    expect(webglBrief.recommendedShader).not.toBe('none');

    // 6. Auto-inlining motion-kit CSS/JS works for prototypes using ONLY the new Apple/Editorial primitives
    const prepared = prepareSandboxedPrototypeHtml(
      ws1,
      '<!doctype html><html><head><title>Apple Demo</title></head><body><section data-ff-scroll-scale><p data-ff-text-scrub>Crafted with silence and precision.</p><svg data-ff-svg-draw><path d="M0 0 L100 100"/></svg></section></body></html>'
    );
    expect(prepared).toContain('id="ff-motion-kit-css"');
    expect(prepared).toContain('mountEditorialChoreography');
    expect(prepared).toContain('SPRING_PRESETS');
    expect(prepared).toContain('[data-ff-scroll-scale]');
  });

  it('synthesizes bespoke 6D aesthetics when unspecified, flips polarity/hue/hero on [AESTHETIC_PIVOT], and enforces WCAG AA contrast', async () => {
    const parent = createTempDir('ff-dynamic-aesthetic-');
    const wsA = path.join(parent, 'proj-a');
    const wsB = path.join(parent, 'proj-b');
    fs.mkdirSync(path.join(wsA, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(wsB, '.pipeline'), { recursive: true });

    // Seed wsA as a dark cobalt Apple-centered prototype
    fs.writeFileSync(
      path.join(wsA, '.pipeline/design-tokens.css'),
      ':root { --ff-color-bg: #090a0d; --ff-color-text: #f3f5f9; --ff-color-primary: #2563eb; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(wsA, '.pipeline/design-prototype.html'),
      '<!doctype html><html><body><section data-ff-scroll-scale><h1>Demo</h1></section></body></html>',
      'utf8'
    );

    // 1. [AESTHETIC_PIVOT] on wsA flips polarity dark -> light, avoids cobalt hue, and changes hero silhouette
    const pivoted = synthesizeDynamicAestheticDirection({
      projectName: '独立摄影画廊',
      requirement: '做一个独立胶片摄影师作品集与冲印预约网站',
      designNotes: '[AESTHETIC_PIVOT] 请换一套截然不同的世界级审美方向',
      workspacePath: wsA,
      isMobileTerminal: false,
      motionBudgetTier: 'showcase-3d',
    });
    expect(pivoted.constraints.isAestheticPivot).toBe(true);
    expect(pivoted.preferredPolarity).toBe('light');
    expect(pivoted.heroComposition).not.toBe('apple-centered-stage');
    expect(pivoted.avoidHueRangesLabel).toContain('221°');
    expect(pivoted.motionLevel).not.toBe('spatial-3d');

    // 2. Purposeful motion routing: audio/payment -> bespoke-2d-canvas (NOT 3D), explicit no-anim -> none
    const audioDir = synthesizeDynamicAestheticDirection({
      projectName: '深夜黑胶电台',
      requirement: '做一个独立音乐人播客与实时声波试听电台',
      workspacePath: wsB,
      isMobileTerminal: false,
      motionBudgetTier: 'showcase-3d',
      siblingWorkspacePaths: [wsA],
    });
    expect(audioDir.motionLevel).toBe('bespoke-2d-canvas');
    expect(audioDir.preferredPolarity).toBe('dark');

    const staticDir = synthesizeDynamicAestheticDirection({
      projectName: '极简文档库',
      requirement: '做一个文档阅读站，不要动画，纯静态极速加载',
      workspacePath: wsB,
      isMobileTerminal: false,
      motionBudgetTier: 'precision-minimal',
    });
    expect(staticDir.motionLevel).toBe('none');

    // 3. Color math & deterministic WCAG AA contrast guard
    expect(hueDistanceDeg(350, 10)).toBe(20);
    expect(computeContrastRatio('#090a0d', '#f3f5f9')).toBeGreaterThan(15);
    expect(computeContrastRatio('#1a1a1a', '#3a3a3a')).toBeLessThan(2);

    const lowContrastReport = inspectPrototypeStaticIntegrity(
      '<!doctype html><html><head><style>:root{--ff-color-bg:#1a1a1a;--ff-color-text:#3a3a3a;}</style></head><body><h1>Hello</h1></body></html>'
    );
    expect(lowContrastReport.valid).toBe(false);
    expect(lowContrastReport.violations.some((v) => v.includes('WCAG_LOW_CONTRAST'))).toBe(true);

    // 4. @layer ff-kit cascade safety + auto brand token aliasing (prevents ui-kit.css from hijacking author @layer buttons/badges)
    const wsLayered = createTempDir('ff-layered-kit-');
    fs.mkdirSync(path.join(wsLayered, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(wsLayered, '.pipeline/design-tokens.css'),
      '@layer tokens { :root { --nova-color-bg: #f6f4ef; --nova-color-text: #101513; --nova-color-primary: #0b5e53; --nova-color-text-inverse: #ffffff; } }\n',
      'utf8'
    );
    const preparedLayered = prepareSandboxedPrototypeHtml(
      wsLayered,
      '<!doctype html><html><head><style>@layer utilities { .ff-btn-primary { background: var(--nova-color-primary); color: #fff; } }</style></head><body><button class="ff-btn ff-btn-primary">CTA</button></body></html>'
    );
    expect(preparedLayered).toContain('@layer ff-kit;');
    expect(preparedLayered).toContain('--ff-color-primary: #0b5e53;');
    expect(preparedLayered).toContain('--ff-color-text: #101513;');

    // 5. Crypto domain stays dark-harmonious by default (never randomly flipped to discordant light beige)
    const cryptoDir = synthesizeDynamicAestheticDirection({
      projectName: 'Nova 虚拟币官网',
      requirement: '做一个虚拟币官网，展示行情与生态能力',
      workspacePath: wsB,
      isMobileTerminal: false,
      motionBudgetTier: 'showcase-3d',
    });
    expect(cryptoDir.preferredPolarity).toBe('dark');

    // 6. Semantic Aesthetic-to-3D Harmony Matcher + Polarity-Aware Studio PBR Shaders + Causal Bridge
    const { selectHarmonious3dPreset } = await import('../src/core/design/aesthetic-director.js');
    const { buildInlineMotionKitBundleJs, buildMotionKitCss } = await import('../src/core/profiles/motion-kit-template.js');
    const hw3d = selectHarmonious3dPreset({
      domainContext: 'AeroPod 旗舰无线耳机硬件发布页',
      polarity: 'light',
      typographyVoice: 'geometric-precision-sans',
    });
    expect(hw3d.preset).toBe('rings');
    expect(hw3d.framing).toBe('seamless');
    const hw3dRotated = selectHarmonious3dPreset({
      domainContext: 'AeroPod 旗舰无线耳机硬件发布页',
      polarity: 'light',
      typographyVoice: 'geometric-precision-sans',
      usedShaders: new Set(['rings']),
    });
    expect(hw3dRotated.preset).toBe('prism');

    const wealth3d = selectHarmonious3dPreset({
      domainContext: '黑金私行财富管理官网',
      polarity: 'dark',
      typographyVoice: 'editorial-serif-display',
    });
    expect(wealth3d.preset).toBe('silk');
    expect(wealth3d.modality).toBe('ambient-backdrop');

    // 7. Icing-on-the-cake 3D Modality Routing: ambient beams for AI/dev, corner Cobe globe accent for global networks, CSS 3D depth for SaaS
    const aiDev3d = selectHarmonious3dPreset({
      domainContext: 'AI 智能体开发者云平台官网',
      polarity: 'dark',
      typographyVoice: 'geometric-precision-sans',
    });
    expect(aiDev3d.preset).toBe('beams');
    expect(aiDev3d.modality).toBe('ambient-backdrop');
    expect(aiDev3d.placementGuide).toContain('.ff-3d-ambient-bg');

    const edgeNet3d = selectHarmonious3dPreset({
      domainContext: '全球边缘计算 CDN 跨境网络平台',
      polarity: 'dark',
      typographyVoice: 'geometric-precision-sans',
    });
    expect(edgeNet3d.preset).toBe('globe');
    expect(edgeNet3d.modality).toBe('card-accent');
    expect(edgeNet3d.placementGuide).toContain('.ff-3d-card-accent');

    const linearDir = synthesizeDynamicAestheticDirection({
      projectName: 'Linear 风格研发协同平台',
      requirement: '做一个 Linear 风格的极简敏捷任务看板与研发协同产品官网',
      workspacePath: wsB,
      isMobileTerminal: false,
      motionBudgetTier: 'functional-product',
    });
    expect(linearDir.spatial3dModality).toBe('css-3d-depth');
    expect(buildMotionKitCss()).toContain('[data-ff-3d-stage]');
    expect(buildMotionKitCss()).toContain('[data-ff-3d-card]');
    expect(buildMotionKitCss()).toContain('.ff-3d-ambient-bg');
    expect(buildMotionKitCss()).toContain('.ff-3d-card-accent');
    expect(buildInlineMotionKitBundleJs()).toContain('mountSpatialDepthPrimitives');
    expect(buildInlineMotionKitBundleJs()).toContain('snoise2');
    expect(buildInlineMotionKitBundleJs()).toContain('studioEnvDispersed');

    const bundleJs = buildInlineMotionKitBundleJs();
    expect(bundleJs).toContain('acesToneMap');
    expect(bundleJs).toContain('studioEnv');
    expect(bundleJs).toContain('uLightMode');
    expect(bundleJs).toContain('ff:stage-pulse');
    expect(bundleJs).toContain('pulseStage');
    expect(bundleJs).not.toContain('rgba(56, 189, 248, 0.14)');
    expect(buildMotionKitCss()).toContain('.ff-3d-stage-seamless');
  });
});
