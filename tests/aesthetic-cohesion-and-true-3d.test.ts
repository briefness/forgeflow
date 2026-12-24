import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { callLlmProvider } from '../src/core/runners/provider-clients.js';
import { resolveCreativityBand, synthesizeDynamicAestheticDirection } from '../src/core/design/aesthetic-director.js';
import { inspectPrototypeStaticIntegrity } from '../src/core/design/static-integrity.js';
import { buildBespokeVariantPrompt, computeVariantTournamentScore, extractStandaloneHtmlDocument } from '../src/core/design/variant-explorer.js';
import { formatAutoCorrectionWarning, parseStructuredJson } from '../src/core/runners/api-runner.js';
import { buildDeterministicQdCandidates } from '../src/core/design/ideation-sampler.js';
import { buildUiKitCss } from '../src/core/profiles/kits/ui-kit-css.js';
import { buildWebglStageJs } from '../src/core/profiles/kits/webgl-stage-template.js';
import { TRUE_3D_PRESET_NAMES } from '../src/core/profiles/kits/webgl-3d-scene.js';
import { buildMotionKitJs } from '../src/core/profiles/kits/motion-kit-runtime.js';
import { buildSectionPolarityAndCanvasAuditJs } from '../src/core/qa/dom-geometry-checks.js';
import { RunnerRegistry } from '../src/core/runners/registry.js';
import { CliAgentRunner } from '../src/core/runners/cli-runner.js';

describe('Aesthetic Cohesion, True 3D Scene Engine & Unbounded Creativity Funnel', () => {
  it('fixes premultiplied alpha compositing across WebGL runtime and all shader modules', () => {
    const js = buildWebglStageJs();
    expect(js).toContain('premultipliedAlpha: true');
    expect(js).toContain('gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)');
    expect(js).not.toContain('gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)');
    expect(js).toContain('vec4 premultiplyOut(vec3 rgb, float a)');

    for (const file of ['webgl-shaders-sdf.ts', 'webgl-shaders-fields.ts', 'webgl-shaders-extended.ts']) {
      const src = fs.readFileSync(path.resolve('src/core/profiles/kits', file), 'utf8');
      expect(src, `${file} must not emit un-premultiplied gl_FragColor = vec4(...)`).not.toMatch(/gl_FragColor\s*=\s*vec4\(/);
    }
  });

  it('ships zero-dependency true 3D perspective engine with declarative scene graph, bloom, and vitality hook', () => {
    const js = buildWebglStageJs();
    expect(js).toContain('mat4Perspective');
    expect(js).toContain('gl.enable(gl.DEPTH_TEST)');
    expect(js).toContain('gl_PointSize');
    expect(js).toContain('normalizeDeclarativeScene');
    expect(js).toContain('data-ff-scene');
    expect(js).toContain('__ffSampleVitality');
    expect(js).toContain('gl.createFramebuffer');
    expect(js).not.toMatch(/\beval\s*\(|new\s+Function\s*\(/);

    for (const preset of TRUE_3D_PRESET_NAMES) {
      expect(js, `Missing true-3D preset ${preset}`).toContain(`'${preset}'`);
    }
    const motionJs = buildMotionKitJs();
    expect(motionJs).toContain('canvas[data-ff-scene]');
  });

  it('provides universal 4-tier optical surface tokens in ui-kit.css', () => {
    const css = buildUiKitCss();
    expect(css).toContain('--ff-surface-1');
    expect(css).toContain('--ff-surface-2');
    expect(css).toContain('--ff-surface-elevated');
    expect(css).toContain('--ff-rim-light');
    expect(css).toContain('text-wrap: balance');
    expect(css).toContain('font-variant-numeric: tabular-nums');
    expect(css).not.toContain('transition: all');
  });

  it('guards against abrupt inverted dark slabs in light pages while respecting explicit opt-in', () => {
    const html = `<!doctype html><html><head><style>
      :root { --ff-color-bg: #f8f9fb; --ff-color-surface: #ffffff; --ff-color-text: #111318; --ff-color-primary: #2563eb; --ff-color-on-primary: #ffffff; }
      section.dark-band { background: #0d1117; color: #f8fafc; }
    </style></head><body><section class="dark-band"><h1>Contrast</h1></section></body></html>`;

    const blocked = inspectPrototypeStaticIntegrity(html);
    expect(blocked.violations.some((v) => v.includes('SECTION_POLARITY_BREAK'))).toBe(true);

    const allowed = inspectPrototypeStaticIntegrity(html, null, { allowInvertedSections: true });
    expect(allowed.violations.some((v) => v.includes('SECTION_POLARITY_BREAK'))).toBe(false);

    const qaScript = buildSectionPolarityAndCanvasAuditJs({ allowInvertedSections: false });
    expect(qaScript).toContain('SECTION_POLARITY_BREAK');
    expect(qaScript).toContain('__ffSampleVitality');
    expect(qaScript).toContain('CANVAS_3D_LOW_CONTRAST');
  });

  it('distinguishes all 4 creativity bands and unlocks unbounded spatial composition at 85-100', () => {
    expect(resolveCreativityBand(20)).toBe('precision');
    expect(resolveCreativityBand(50)).toBe('balanced');
    expect(resolveCreativityBand(76)).toBe('art-director');
    expect(resolveCreativityBand(95)).toBe('unbounded');

    const unbounded = synthesizeDynamicAestheticDirection({
      projectName: 'PrismCore',
      requirement: '做一个数字资产交易与清结算平台',
      workspacePath: '/tmp/ff-nonexistent-unbounded-test',
      isMobileTerminal: false,
      motionBudgetTier: 'showcase-3d',
      designCreativity: 95,
    });
    expect(unbounded.promptBlock).toContain('UNBOUNDED');
    expect(unbounded.promptBlock).toContain('data-ff-scene');
    expect(unbounded.promptBlock).toContain('4-tier same-polarity surfaces');
  });

  it('scores variants via bottleneck Taste x Novelty tournament (rejects ugly-weird and boring-safe)', () => {
    const uglyWeird = computeVariantTournamentScore(48, 96);
    const boringSafe = computeVariantTournamentScore(92, 42);
    const balancedWinner = computeVariantTournamentScore(88, 86);
    expect(balancedWinner).toBeGreaterThan(uglyWeird);
    expect(balancedWinner).toBeGreaterThan(boringSafe);

    const cand = buildDeterministicQdCandidates({
      projectName: 'Aether',
      requirement: 'AI 开发者工作流引擎',
      isMobile: false,
      creativity: 92,
    })[0]!;
    const prompt = buildBespokeVariantPrompt(cand, 'Aether', 'AI 开发者工作流引擎', 'web', 92);
    expect(prompt).toContain('SINGLE unified polarity');
    expect(prompt).toContain('zero external CDN');
  });

  it('exposes RunnerRegistry.getTextCompleter() for available CLI runners', () => {
    const reg = new RunnerRegistry({ autoProbeOllama: false });
    reg.register(new CliAgentRunner({
      id: 'cli-mock-test',
      name: 'Mock CLI',
      binary: 'echo',
      available: true,
      buildArgs: (p) => [p],
    }));
    expect(typeof reg.getTextCompleter('cli-mock-test')).toBe('function');
  });

  it('rescues Markdown files containing embedded JSON instead of silently returning empty files', () => {
    const rawWithEmbeddedJson = [
      'Here are the S2 deliverables:',
      '',
      '### 1. `.pipeline/design-prototype.html`',
      '```html',
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Demo</title></head>',
      '<body><canvas data-ff-scene=\'{"base":"orbital-sculpture","bloom":true}\'></canvas></body></html>',
      '```',
      '',
      '### 2. `.pipeline/design-tokens.css`',
      '```css',
      ':root { --ff-color-bg: #f6f8f7; --ff-color-primary: #0e9f6e; }',
      '```',
    ].join('\n');
    const parsed = parseStructuredJson(rawWithEmbeddedJson);
    expect(parsed.files.map((f) => f.path)).toEqual([
      '.pipeline/design-prototype.html',
      '.pipeline/design-tokens.css',
    ]);
    expect(parsed.files[0]!.content).toContain('orbital-sculpture');

    // Arbitrary non-file JSON must throw instead of silently returning empty { files: [], patches: [] }
    expect(() => parseStructuredJson('{"status":"thinking","note":"working"}')).toThrow(/未包含任何有效 files\/patches/);

    // Warning message must not blame locked files when no locked filter stripped anything
    expect(formatAutoCorrectionWarning('no blocks', undefined, { hadLockedFilter: false })).not.toContain('锁定');
    expect(formatAutoCorrectionWarning('SUMMARY: tried locked file', undefined)).toContain('锁定');

    // extractStandaloneHtmlDocument strips <think>, prose, and fences cleanly
    const paddedBody = '<p>Interactive stage ready.</p>'.repeat(18);
    const extracted = extractStandaloneHtmlDocument(
      `<think>planning layout</think>\nSure, here it is:\n\`\`\`html\n<!doctype html><html><head><title>X</title></head><body>${paddedBody}</body></html>\n\`\`\`\nDone.`
    );
    expect(extracted).toMatch(/^<!doctype html>/i);
    expect(extracted).toMatch(/<\/html>$/i);
    expect(extracted).not.toContain('<think>');
  });

  it('blocks un-IDd data-ff-webgl hijack and CSS 3D backdrop-filter blur Z-clipping', () => {
    const hijackHtml = `<!doctype html><html><head><title>X</title></head><body>
      <canvas data-ff-webgl="particles" width="1280" height="800"></canvas>
      <script>
        const cv = document.querySelector('[data-ff-webgl="particles"]');
        const ctx = cv.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, 10, 10);
      </script>
    </body></html>`;
    const hijackRes = inspectPrototypeStaticIntegrity(hijackHtml);
    expect(hijackRes.hasFatalSyntaxOrTagError).toBe(true);
    expect(hijackRes.violations.some((v) => v.includes('WEBGL_CANVAS_HIJACK'))).toBe(true);

    const blurClipHtml = `<!doctype html><html><head><style>
      .hero-stage { perspective: 1400px; position: relative; }
      .stage-halo { position: absolute; inset: 0; backdrop-filter: blur(18px); }
      .card-stack { transform-style: preserve-3d; }
    </style></head><body><div class="hero-stage"><div class="stage-halo"></div><div class="card-stack"></div></div></body></html>`;
    const blurClipRes = inspectPrototypeStaticIntegrity(blurClipHtml);
    expect(blurClipRes.violations.some((v) => v.includes('CSS_3D_BACKDROP_BLUR_CLIP'))).toBe(true);

    const qaScript = buildSectionPolarityAndCanvasAuditJs();
    expect(qaScript).toContain('CSS_3D_BACKDROP_BLUR_CLIP');
    expect(qaScript).toContain('/blur\\(/i');
    expect(qaScript).toContain('0.0722 * f(c[2])');
  });

  it('preserves reasoning_effort on 400 fallback and recovers reasoning-exhausted empty SSE turns', async () => {
    const receivedBodies: Array<Record<string, unknown>> = [];
    const logs: string[] = [];
    let attempt = 0;
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += String(c); });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}') as Record<string, unknown>;
        receivedBodies.push(parsed);
        if (parsed.stream_options) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'unsupported stream_options' } }));
          return;
        }
        attempt++;
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        if (attempt === 1) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'thinking deeply... '.repeat(12) } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }] })}\n\n`);
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'SUMMARY: ok\n<<<FILE: .pipeline/design-tokens.css>>>\n:root{}\n<<<END_FILE>>>' }, finish_reason: 'stop' }] })}\n\n`);
        }
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    try {
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const out = await callLlmProvider({
        runnerId: 'api-cn',
        provider: 'openai',
        apiKey: 'sk-test-local',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: 'ark-code-latest',
        system: 'sys',
        user: 'generate design',
        reasoningEffort: 'low',
        onLog: (t) => logs.push(t),
      });
      // Fallback #1 after 400 on stream_options must retain reasoning_effort AND 32768 max_tokens
      expect(receivedBodies[1]?.reasoning_effort).toBe('low');
      expect(receivedBodies[1]?.max_tokens).toBe(32768);
      // Attempt 2 must include CRITICAL OUTPUT BUDGET directive and return real file block (not '{}')
      const lastMsgs = (receivedBodies[receivedBodies.length - 1]?.messages ?? []) as Array<{ content?: string }>;
      expect(String(lastMsgs[lastMsgs.length - 1]?.content ?? '')).toContain('CRITICAL OUTPUT BUDGET');
      expect(out.text).toContain('<<<FILE: .pipeline/design-tokens.css>>>');
      expect(logs.join('')).toContain('全部输出额度耗尽于思考过程');
      expect(formatAutoCorrectionWarning('', 'empty')).toContain('未输出任何正文内容');
    } finally {
      server.close();
    }
  });
});
