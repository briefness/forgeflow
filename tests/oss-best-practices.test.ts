import { execFileSync } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RepairLoopGuard } from '../src/core/anti-loop.js';
import { buildCodeReviewReport, runDeterministicAdversarialAudit } from '../src/core/code-reviewer.js';
import { evaluateWorkspaceQuality } from '../src/core/quality-gate.js';
import { executeDeployAdapter } from '../src/core/deploy-adapter.js';
import {
  createIsolatedWorktree,
  parseGitHubRepoSlug,
  pushBranchAndCreatePr,
  removeIsolatedWorktree,
} from '../src/core/git.js';
import {
  applySearchReplacePatches,
  buildRepoMap,
  parseSearchReplaceBlocks,
} from '../src/core/repo-map.js';
import {
  buildAnthropicMessagesUrl,
  isAnthropicProtocolUrl,
  normalizeOpenAiCompatibleBaseUrl,
  parseStructuredJson,
} from '../src/core/runners/api-runner.js';
import {
  buildWorkspaceContextSnapshot,
  CliAgentRunner,
  detectCliFailureFromOutput,
} from '../src/core/runners/cli-runner.js';
import { getProfileById } from '../src/core/profiles/registry.js';
import { runRuntimeVerification } from '../src/core/runtime-verifier.js';
import type { ProjectRecord, RunRecord } from '../src/core/types.js';
import { runVisualQa } from '../src/core/visual-qa.js';
import { detectBrowserToolchain } from '../src/core/web-browser-verifier.js';
import { createForgeFlowServer } from '../src/server/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  delete process.env.FORGEFLOW_VISUAL_QA_BASE_URL;
  delete process.env.FORGEFLOW_VISUAL_QA_API_KEY;
  delete process.env.FORGEFLOW_VISUAL_QA;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

describe('GitHub OSS Best Practices: Aider Patches/RepoMap, Worktree+PR, Adversarial Review, Playwright Locators/Trace & Canary Rollout', () => {
  it('builds Repo Map with AGENTS.md harness and applies exact Aider SEARCH/REPLACE patches safely', () => {
    const ws = makeTempDir('ff-aider-');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'migrations'), { recursive: true });

    fs.writeFileSync(path.join(ws, 'AGENTS.md'), '# Team Rules\nAlways use integer cents for money.\n');
    fs.writeFileSync(
      path.join(ws, 'migrations/001.sql'),
      'CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, total_cents INTEGER NOT NULL);\n'
    );
    fs.writeFileSync(
      path.join(ws, 'src/billing.ts'),
      `export function calculateTotal(price: number, qty: number): number {\n  return price * qty;\n}\n\nexport const TAX_RATE = 0.08;\n`
    );

    const map = buildRepoMap(ws);
    expect(map).toContain('AGENTS.md');
    expect(map).toContain('Always use integer cents');
    expect(map).toContain('export function calculateTotal');
    expect(map).toContain('TABLE orders');

    // Parse fenced Aider SEARCH/REPLACE blocks & apply
    const llmRaw = `Here is the minimal fix:
src/billing.ts
<<<<<<< SEARCH
export function calculateTotal(price: number, qty: number): number {
  return price * qty;
}
=======
export function calculateTotal(price: number, qty: number): number {
  return Math.round(price * qty);
}
>>>>>>> REPLACE`;

    const parsed = parseStructuredJson(llmRaw);
    expect(parsed.patches).toHaveLength(1);
    const blockPatches = parseSearchReplaceBlocks(llmRaw);
    expect(blockPatches).toHaveLength(1);

    const modified = applySearchReplacePatches(ws, parsed.patches, new Set(['tests/locked.test.ts']));
    expect(modified).toEqual(['src/billing.ts']);
    const updated = fs.readFileSync(path.join(ws, 'src/billing.ts'), 'utf8');
    expect(updated).toContain('Math.round(price * qty)');
    expect(updated).toContain('export const TAX_RATE = 0.08;');

    // Locked file & non-matching search must be strictly rejected
    expect(() =>
      applySearchReplacePatches(
        ws,
        [{ path: 'tests/locked.test.ts', edits: [{ search: 'a', replace: 'b' }] }],
        new Set(['tests/locked.test.ts'])
      )
    ).toThrow(/SECURITY_VIOLATION/);

    expect(() =>
      applySearchReplacePatches(ws, [
        { path: 'src/billing.ts', edits: [{ search: 'non_existent_snippet', replace: 'x' }] },
      ])
    ).toThrow(/PATCH_SEARCH_NOT_FOUND/);
  });

  it('isolates edits in git worktrees and pushes feature branch + opens PR via GitHub REST API', async () => {
    const root = makeTempDir('ff-wt-pr-');
    const bareRepo = path.join(root, 'remote.git');
    const localRepo = path.join(root, 'repo');
    const wtDir = path.join(root, 'worktree-hotfix');

    execFileSync('git', ['init', '--bare', '-b', 'main', bareRepo], { stdio: 'ignore' });
    execFileSync('git', ['init', '-b', 'main', localRepo], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Dev'], { cwd: localRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'dev@example.com'], { cwd: localRepo, stdio: 'ignore' });
    fs.writeFileSync(path.join(localRepo, 'index.js'), 'console.log("v1");\n');
    execFileSync('git', ['add', '-A'], { cwd: localRepo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: localRepo, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', bareRepo], { cwd: localRepo, stdio: 'ignore' });
    execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: localRepo, stdio: 'ignore' });

    // Create isolated worktree on hotfix branch without touching main checkout
    const wt = createIsolatedWorktree(localRepo, 'forgeflow/v2-hotfix', wtDir);
    fs.writeFileSync(path.join(wt.worktreePath, 'index.js'), 'console.log("v2-hotfix");\n');
    execFileSync('git', ['add', '-A'], { cwd: wt.worktreePath, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'fix: hotfix'], { cwd: wt.worktreePath, stdio: 'ignore' });

    // Main checkout remains completely untouched
    expect(fs.readFileSync(path.join(localRepo, 'index.js'), 'utf8')).toContain('v1');

    // Push feature branch to bare remote (main untouched)
    const prRes = await pushBranchAndCreatePr({
      workspacePath: wt.worktreePath,
      repoUrl: `file://${bareRepo}`,
      branchName: 'forgeflow/v2-hotfix',
      title: '[ForgeFlow v2] Hotfix',
      body: 'Audit summary',
    });
    expect(prRes.pushed).toBe(true);
    const remoteBranches = execFileSync('git', ['branch', '--list'], {
      cwd: bareRepo,
      encoding: 'utf8',
    });
    expect(remoteBranches).toContain('forgeflow/v2-hotfix');

    removeIsolatedWorktree(localRepo, wt.worktreePath);
    expect(fs.existsSync(wt.worktreePath)).toBe(false);

    // Verify GitHub repo slug parsing for both HTTPS & SSH URLs
    expect(parseGitHubRepoSlug('https://github.com/briefness/forgeflow.git')).toEqual({
      owner: 'briefness',
      repo: 'forgeflow',
    });
    expect(parseGitHubRepoSlug('git@github.com:briefness/forgeflow.git')).toEqual({
      owner: 'briefness',
      repo: 'forgeflow',
    });
  });

  it('blocks critical SQL interpolation, shell injection, and DOM XSS via independent Adversarial Code Reviewer', () => {
    const ws = makeTempDir('ff-review-');
    fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'src/unsafe.mjs'),
      `import { execSync } from 'node:child_process';
export function badQuery(db, id, cmd, el, html) {
  db.prepare(\`SELECT * FROM items WHERE id = '\${id}'\`).get();
  execSync(\`ls \${cmd}\`);
  el.innerHTML = html;
}
`
    );

    const blocked = buildCodeReviewReport({
      workspacePath: ws,
      reviewerName: 'adversarial-reviewer',
      aiReviewRaw: JSON.stringify({
        approved: false,
        summary: 'Found missing idempotency key on payment handler',
        findings: [
          {
            severity: 'critical',
            category: 'idempotency',
            file: 'src/unsafe.mjs',
            title: '支付接口缺少幂等键校验',
            detail: '重复重试请求会导致重复扣款',
          },
        ],
      }),
    });

    expect(blocked.approved).toBe(false);
    expect(blocked.findings.filter((f) => f.severity === 'critical').length).toBeGreaterThanOrEqual(4);
    expect(blocked.findings.some((f) => f.category === 'idempotency')).toBe(true);
    expect(blocked.findings.some((f) => f.title.includes('SQL'))).toBe(true);
    expect(blocked.findings.some((f) => f.title.includes('命令注入'))).toBe(true);
    expect(blocked.findings.some((f) => f.title.includes('XSS'))).toBe(true);
  });

  it('resolves Playwright-style semantic locators (role/text/testid) and captures API responseBody in failure trace', async () => {
    if (!detectBrowserToolchain(true).available) return;

    const ws = makeTempDir('ff-pw-loc-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, 'app.mjs'),
      `import http from 'node:http';
const port = Number(process.env.PORT || 3000);
const server = http.createServer((req, res) => {
  const rawUrl = req.url || '/';
  if (rawUrl.includes('..') || /%2e%2e/i.test(rawUrl) || rawUrl.startsWith('/.env')) {
    res.writeHead(400, { 'x-content-type-options': 'nosniff' });
    return res.end('bad');
  }
  const url = new URL(rawUrl, 'http://127.0.0.1');
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'x-content-type-options': 'nosniff', 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (url.pathname === '/api/order' && req.method === 'POST') {
    res.writeHead(500, { 'x-content-type-options': 'nosniff', 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: 'INVENTORY_LOCK_TIMEOUT' }));
  }
  res.writeHead(200, { 'x-content-type-options': 'nosniff', 'content-type': 'text/html; charset=utf-8' });
  res.end(\`<!doctype html><html><body><main>
    <h1>语义定位测试</h1>
    <div id="net-status" role="status"></div>
    <form><label for="q">搜索框</label><input id="q" data-testid="order-input" type="text" /><button type="submit">创建</button></form>
    <button type="button" id="btn-order">确认下单</button>
    <ul id="items"></ul>
    <script type="module">
      const f = document.querySelector('form');
      const inp = document.getElementById('q');
      const btn = f.querySelector('button');
      const st = document.getElementById('net-status');
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        btn.disabled = true;
        try {
          await fetch('/healthz');
          const li = document.createElement('li');
          li.textContent = inp.value;
          document.getElementById('items').appendChild(li);
        } catch { st.textContent = 'offline'; }
        finally { btn.disabled = false; }
      });
      document.getElementById('btn-order').addEventListener('click', async () => {
        const r = await fetch('/api/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sku: 'SKU-1' }) });
        await r.text();
        st.textContent = '已发起下单';
      });
    </script>
  </main></body></html>\`);
});
server.listen(port, '127.0.0.1');
`
    );

    fs.writeFileSync(
      path.join(ws, '.pipeline/acceptance-scenarios.json'),
      JSON.stringify(
        {
          version: 1,
          scenarios: [
            {
              id: 'semantic-trace-check',
              title: '使用 testid 与 role 语义定位并捕获 500 响应体 Trace',
              kind: 'browser',
              steps: [
                { action: 'goto', path: '/' },
                { action: 'fill', selector: 'testid=order-input', value: '语义测试商品' },
                { action: 'click', selector: 'role=button[name="确认下单"]' },
                { action: 'assert_text', text: '已发起下单' },
              ],
            },
          ],
        },
        null,
        2
      )
    );

    const report = await runRuntimeVerification(ws, 'web', {
      boot: { startCommand: 'node app.mjs', healthPath: '/healthz' },
    });
    expect(report.passed).toBe(false);
    const sc = report.scenarioResults[0]!;
    expect(sc.forensics?.failedNetworkRequests[0]?.status).toBe(500);
    expect(sc.forensics?.failedNetworkRequests[0]?.responseBody).toContain('INVENTORY_LOCK_TIMEOUT');
    expect(fs.existsSync(path.join(ws, '.pipeline/acceptance-trace.json'))).toBe(true);
  });

  it('executes Argo-Rollouts-style Canary 10% -> promote 100% when healthy, and aborts to 0% when Canary fails', async () => {
    const phases: { phase?: string; trafficPercent?: number }[] = [];
    let canaryHealthy = true;

    const canaryTarget = http.createServer((_req, res) => {
      res.writeHead(canaryHealthy ? 200 : 500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: canaryHealthy }));
    });
    await new Promise<void>((resolve) => canaryTarget.listen(0, '127.0.0.1', resolve));
    const canaryPort = (canaryTarget.address() as { port: number }).port;

    const cdHook = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
          phase?: string;
          trafficPercent?: number;
        };
        phases.push(body);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            canaryUrl: `http://127.0.0.1:${canaryPort}/health`,
            deployedUrl: `http://127.0.0.1:${canaryPort}/health`,
          })
        );
      });
    });
    await new Promise<void>((resolve) => cdHook.listen(0, '127.0.0.1', resolve));
    const cdPort = (cdHook.address() as { port: number }).port;

    const baseProject: ProjectRecord = {
      id: 'p-canary',
      name: 'Canary Demo',
      slug: 'canary-demo',
      requirement: 'canary test',
      requestedProfileId: 'api-service',
      resolvedProfileId: 'api-service',
      workspacePath: makeTempDir('ff-canary-'),
      runnerId: 'builtin-sandbox',
      sandboxMode: 'host',
      sandboxImage: null,
      customCommands: null,
      designMode: 'auto',
      designCreativity: 50,
      webhookUrl: null,
      repoUrl: null,
      gitDeliveryMode: 'direct-push',
      canaryEnabled: true,
      freezeWindows: null,
      mobileTestTarget: 'auto',
      mobileDeviceEndpoint: null,
      mobileStrictRealDevice: false,
      deployTarget: 'webhook-cd',
      deployEndpoint: `http://127.0.0.1:${cdPort}/deploy`,
      appStartCommand: null,
      appHealthPath: null,
      productionUrl: null,
      autoRollbackOnIncident: true,
      autoHotfixOnIncident: false,
      createdBy: 'ops',
      maxRepairAttempts: 3,
      maxBudgetUsd: 5,
      requirePrdGate: false,
      requireGate1: false,
      requireTestGate: false,
      requireGate2: false,
      status: 'running',
      latestRunId: 'r-1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const baseRun: RunRecord = {
      id: 'r-1',
      projectId: 'p-canary',
      iterationNo: 1,
      changeRequest: null,
      triggeredBy: 'ops',
      status: 'running',
      currentStage: 'S6_DEPLOY_VERIFY',
      maxRepairAttempts: 3,
      maxBudgetUsd: 5,
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      durationMs: 0,
      releaseTag: 'release/v1-canary',
      branchName: null,
      prUrl: null,
      errorMessage: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };

    try {
      // 1. Healthy canary: 10% canary -> 2 probes OK -> 100% promote
      const promoted = await executeDeployAdapter({
        project: baseProject,
        run: baseRun,
        environment: 'production',
        releaseTag: 'release/v1-canary',
      });
      expect(promoted.ok).toBe(true);
      expect(phases.map((p) => `${p.phase}:${p.trafficPercent}`)).toEqual([
        'canary:10',
        'promote:100',
      ]);

      // 2. Unhealthy canary: 10% canary -> 500 detected -> abort:0 (never promotes!)
      phases.length = 0;
      canaryHealthy = false;
      const aborted = await executeDeployAdapter({
        project: baseProject,
        run: baseRun,
        environment: 'production',
        releaseTag: 'release/v2-bad',
      });
      expect(aborted.ok).toBe(false);
      expect(aborted.detail).toContain('自动中止灰度');
      expect(phases.map((p) => `${p.phase}:${p.trafficPercent}`)).toEqual([
        'canary:10',
        'abort:0',
      ]);
    } finally {
      canaryTarget.close();
      cdHook.close();
    }
  });

  it('runs Multimodal VLM Visual QA against real PNG screenshots (detects corrupted PNG, sends base64 image to VLM, blocks critical layout overlap, and degrades cleanly without key)', async () => {
    const ws = makeTempDir('ff-vqa-');
    const pipeDir = path.join(ws, '.pipeline');
    fs.mkdirSync(pipeDir, { recursive: true });
    fs.writeFileSync(path.join(pipeDir, '01-prd.md'), '# 工单系统\n需要顶部导航与表单按钮。');

    // Minimal valid 1x1 PNG buffer (exact PNG signature + IHDR width=1280, height=800)
    const fakePng = Buffer.alloc(32);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(fakePng, 0);
    fakePng.writeUInt32BE(13, 8);
    fakePng.write('IHDR', 12, 'ascii');
    fakePng.writeUInt32BE(1280, 16);
    fakePng.writeUInt32BE(800, 20);
    fs.writeFileSync(path.join(pipeDir, 'web-desktop-screenshot.png'), fakePng);

    // 1. Without VLM key -> clean deterministic PNG fallback passes
    const fallback = await runVisualQa(ws);
    expect(fallback.report?.mode).toBe('deterministic_fallback');
    expect(fallback.report?.passed).toBe(true);
    expect(fallback.check?.passed).toBe(true);

    // 2. With VLM endpoint -> transmits base64 data:image/png and enforces critical visual defects
    let receivedImageUrl = '';
    let mockMode: 'pass' | 'fail' = 'pass';
    const vlmServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: { content?: unknown }[];
        };
        const userParts = (body.messages?.[1]?.content as { type?: string; image_url?: { url?: string } }[]) ?? [];
        const imgPart = userParts.find((p) => p.type === 'image_url');
        receivedImageUrl = imgPart?.image_url?.url ?? '';

        const content =
          mockMode === 'pass'
            ? JSON.stringify({
                passed: true,
                score: 96,
                summary: '桌面视口布局清晰，无白屏或重叠遮挡',
                findings: [],
              })
            : JSON.stringify({
                passed: false,
                score: 35,
                summary: '提交按钮被悬浮弹窗严重遮挡',
                findings: [
                  {
                    screenshot: 'web-desktop-screenshot.png',
                    severity: 'critical',
                    category: 'layout_overlap',
                    title: '主提交按钮被重叠遮挡',
                    detail: '顶部 Banner 与表单提交按钮重叠导致用户无法点击',
                  },
                ],
              });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    await new Promise<void>((resolve) => vlmServer.listen(0, '127.0.0.1', resolve));
    const vlmPort = (vlmServer.address() as { port: number }).port;

    try {
      process.env.FORGEFLOW_VISUAL_QA_BASE_URL = `http://127.0.0.1:${vlmPort}/v1`;
      process.env.FORGEFLOW_VISUAL_QA_API_KEY = 'test-vlm-key';

      const passedVlm = await runVisualQa(ws);
      expect(passedVlm.report?.mode).toBe('vlm');
      expect(passedVlm.report?.passed).toBe(true);
      expect(passedVlm.report?.score).toBe(96);
      expect(receivedImageUrl).toMatch(/^data:image\/png;base64,/);

      mockMode = 'fail';
      const failedVlm = await runVisualQa(ws);
      expect(failedVlm.report?.mode).toBe('vlm');
      expect(failedVlm.report?.passed).toBe(false);
      expect(failedVlm.check?.passed).toBe(false);
      expect(failedVlm.report?.findings[0]?.category).toBe('layout_overlap');
    } finally {
      vlmServer.close();
    }

    // 3. Corrupted PNG file must always be caught even in deterministic mode
    delete process.env.FORGEFLOW_VISUAL_QA_BASE_URL;
    delete process.env.FORGEFLOW_VISUAL_QA_API_KEY;
    fs.writeFileSync(path.join(pipeDir, 'web-desktop-screenshot.png'), 'not-a-png');
    const broken = await runVisualQa(ws);
    expect(broken.report?.passed).toBe(false);
    expect(broken.check?.passed).toBe(false);
  });

  it('supports zero-restart Web UI LLM & local Ollama configuration with SSRF protection and real-time SSE token streaming', async () => {
    // 1. Spin up a mock local Ollama + OpenAI SSE streaming HTTP server
    const sseServer = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/api/tags') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            models: [{ name: 'qwen2.5-coder:14b' }, { name: 'deepseek-r1:14b' }],
          })
        );
        return;
      }

      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
        });
        const finalJson = JSON.stringify({
          summary: 'Streamed PRD via live SSE chunks',
          files: [{ path: '.pipeline/01-prd.md', content: '# Streamed PRD\n- Scope verified\n' }],
          patches: [],
        });
        // Stream reasoning_content first (must go to live log ONLY, never corrupt JSON!), then split JSON across 3 SSE chunks
        const p1 = finalJson.slice(0, 28);
        const p2 = finalJson.slice(28, 72);
        const p3 = finalJson.slice(72);

        res.write(
          `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Analyzing scope...\n' } }] })}\n\n`
        );
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p1 } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p2 } }] })}\n\n`);
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: p3 } }],
            usage: { prompt_tokens: 120, completion_tokens: 45 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => sseServer.listen(0, '127.0.0.1', resolve));
    const ssePort = (sseServer.address() as { port: number }).port;

    const dataDir = makeTempDir('ff-live-llm-cfg-');
    const app = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'ws'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const apiPort = (app.server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${apiPort}`;

    try {
      // 2. Cloud metadata SSRF baseUrl must be rejected
      const ssrfRes = await fetch(`${base}/api/settings/runners`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({
          runnerId: 'api-openai',
          apiKey: 'sk-live-secret-1234567890',
          baseUrl: 'http://169.254.169.254/latest/meta-data',
          model: 'deepseek-chat',
        }),
      });
      expect(ssrfRes.status).toBe(400);

      // 3. Probe local Ollama via Web UI endpoint -> discovers local models without API key
      const probeRes = await fetch(`${base}/api/settings/runners/ollama-probe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({ baseUrl: `http://127.0.0.1:${ssePort}/v1` }),
      });
      expect(probeRes.status).toBe(200);
      const probeJson = (await probeRes.json()) as {
        probe: { reachable: boolean; models: string[] };
      };
      expect(probeJson.probe.reachable).toBe(true);
      expect(probeJson.probe.models).toContain('qwen2.5-coder:14b');

      // 4. Configure api-ollama live via PUT /api/settings/runners (zero server restart)
      const saveRes = await fetch(`${base}/api/settings/runners`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({
          runnerId: 'api-ollama',
          baseUrl: `http://127.0.0.1:${ssePort}/v1`,
          model: 'qwen2.5-coder:14b',
          enabled: true,
        }),
      });
      expect(saveRes.status).toBe(200);
      const saveJson = (await saveRes.json()) as {
        runners: { id: string; available: boolean; activeModel?: string }[];
      };
      const ollamaRunnerInfo = saveJson.runners.find((r) => r.id === 'api-ollama');
      expect(ollamaRunnerInfo?.available).toBe(true);
      expect(ollamaRunnerInfo?.activeModel).toBe('qwen2.5-coder:14b');

      // 5. Execute runner task directly and verify real-time SSE token streaming + $0 cost + file output
      const taskWs = makeTempDir('ff-sse-ws-');
      const streamedLogs: string[] = [];
      const ollamaRunner = app.runners.get('api-ollama');
      const result = await ollamaRunner.runTask({
        role: 'product-analyst',
        stageId: 'S1_PRD_STACK',
        projectName: 'Stream Test App',
        slug: 'stream-test-app',
        requirement: 'Build a real-time inventory dashboard',
        iterationNo: 1,
        profile: getProfileById('web-fullstack')!,
        workspacePath: taskWs,
        onLog: (chunk) => streamedLogs.push(chunk),
      });

      const combinedLog = streamedLogs.join('');
      expect(combinedLog).toContain('💭 思考：Analyzing scope...');
      expect(combinedLog).not.toContain('模型持续推理中');
      expect(combinedLog).toContain('Streamed PRD via live SSE chunks');
      expect(combinedLog).toContain('.pipeline/01-prd.md');
      // Raw file body must NEVER be dumped into operational execution logs
      expect(combinedLog).not.toContain('# Streamed PRD');
      expect(result.filesWritten).toContain('.pipeline/01-prd.md');
      expect(result.usage?.estimatedCostUsd).toBe(0);
      expect(fs.readFileSync(path.join(taskWs, '.pipeline/01-prd.md'), 'utf8')).toContain(
        '# Streamed PRD'
      );
    } finally {
      sseServer.close();
      await app.gracefulShutdown('test-done');
    }
  });

  it('rejects silent exit-0 CLI hook blocks & auth errors, strips <think> blocks in JSON, and marks failed stage status cleanly', async () => {
    // 1. detectCliFailureFromOutput catches silent exit-code-0 hook blocks & logged-out outputs
    expect(
      detectCliFailureFromOutput(
        'Claude Code CLI',
        0,
        "UserPromptSubmit operation blocked by hook:\n[python3 '/Users/test/.claude/hooks/island.py']: No such file"
      )
    ).toContain('Hook 拦截');
    expect(
      detectCliFailureFromOutput('Claude Code CLI', 1, 'Not logged in · Please run /login')
    ).toContain('尚未登录');

    // 2. parseStructuredJson safely strips <think>{...}</think> and accepts object-map files
    const parsedFromThink = parseStructuredJson(
      '<think>Reasoning about { "draft": 1 } before outputting JSON</think>\n```json\n{"summary":"ok","files":{".pipeline/01-prd.md":"# Crypto Landing PRD"}}\n```'
    );
    expect(parsedFromThink.summary).toBe('ok');
    expect(parsedFromThink.files).toEqual([
      { path: '.pipeline/01-prd.md', content: '# Crypto Landing PRD' },
    ]);

    // 3. When S1 fails on a broken CLI runner, stage S1_PRD_STACK transitions to "failed" (never stuck in "running")
    const dataRoot = makeTempDir('ff-stage-fail-');
    const app = createForgeFlowServer({
      dbPath: path.join(dataRoot, 'test.sqlite'),
      workspacesRoot: path.join(dataRoot, 'workspaces'),
    });
    app.runners.register(
      new CliAgentRunner({
        id: 'cli-mock-hook-blocked',
        name: 'Mock Blocked CLI',
        binary: process.execPath,
        available: true,
        buildArgs: () => [
          '-e',
          'process.stdout.write("UserPromptSubmit operation blocked by hook: missing hook script\\n"); process.exit(0);',
        ],
      })
    );

    try {
      const project = app.orchestrator.createProject({
        name: '虚拟币交易官网',
        requirement: '虚拟币交易官网，web端，纯页面即可，我只是看样式和效果',
        requestedProfileId: 'auto',
        runnerId: 'cli-mock-hook-blocked',
      });
      const run = app.orchestrator.startRun(project.id);
      await app.orchestrator.waitForRunIdle(run.id);

      const detail = app.orchestrator.getRunDetail(run.id)!;
      expect(detail.run.status).toBe('failed');
      expect(detail.run.errorMessage).toContain('Hook 拦截');
      expect(detail.run.estimatedCostUsd).toBe(0);

      const s1 = detail.stages.find((s) => s.stageId === 'S1_PRD_STACK')!;
      expect(s1.status).toBe('failed');
      expect(s1.finishedAt).toBeTruthy();
    } finally {
      await app.gracefulShutdown('test-done');
    }
  });

  it('registers first-class domestic LLM runners (api-deepseek & api-cn) and auto-falls back when strict domestic gateways reject response_format/stream_options', async () => {
    let requestCount = 0;
    const strictDomesticGateway = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => {
        body += c.toString('utf8');
      });
      req.on('end', () => {
        requestCount += 1;
        const parsed = JSON.parse(body) as {
          response_format?: unknown;
          stream_options?: unknown;
        };
        if (parsed.response_format || parsed.stream_options) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Unsupported stream_options/response_format' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: '国内大模型直连成功生成 PRD',
                    files: [{ path: '.pipeline/01-prd.md', content: '# 国内大模型 PRD\n' }],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 60 },
          })
        );
      });
    });

    await new Promise<void>((resolve) => strictDomesticGateway.listen(0, '127.0.0.1', resolve));
    const gwPort = (strictDomesticGateway.address() as { port: number }).port;

    const dataRoot = makeTempDir('ff-cn-llm-');
    const app = createForgeFlowServer({
      dbPath: path.join(dataRoot, 'ff.sqlite'),
      workspacesRoot: path.join(dataRoot, 'ws'),
    });

    try {
      const summaries = app.runners.listConfigurableSummaries();
      expect(summaries.map((s) => s.runnerId)).toEqual(
        expect.arrayContaining(['api-deepseek', 'api-cn', 'api-openai', 'api-ollama'])
      );

      app.db.upsertRunnerConfig({
        runnerId: 'api-cn',
        apiKey: 'sk-cn-domestic-test-key',
        baseUrl: `http://127.0.0.1:${gwPort}/v1`,
        model: 'qwen-plus',
        enabled: true,
      });

      const taskWs = makeTempDir('ff-cn-ws-');
      const cnRunner = app.runners.get('api-cn');
      expect(cnRunner.info.available).toBe(true);

      const res = await cnRunner.runTask({
        role: 'product-analyst',
        stageId: 'S1_PRD_STACK',
        projectName: '通义千问测试项目',
        slug: 'qwen-test',
        requirement: '做一个极简企业官网展示页',
        iterationNo: 1,
        profile: getProfileById('web-fullstack')!,
        workspacePath: taskWs,
      });

      expect(requestCount).toBe(2);
      expect(res.filesWritten).toContain('.pipeline/01-prd.md');
      expect(fs.readFileSync(path.join(taskWs, '.pipeline/01-prd.md'), 'utf8')).toContain(
        '# 国内大模型 PRD'
      );
    } finally {
      strictDomesticGateway.close();
      await app.gracefulShutdown('test-done');
    }
  });

  it('keeps active reasoning SSE streams alive past initial first-byte timeout, normalizes Agent/Coding Plan URLs, and supports /api/settings/runners/test', async () => {
    // 1. URL & protocol auto-normalization for domestic Agent/Coding Plans
    expect(normalizeOpenAiCompatibleBaseUrl('https://api.deepseek.com')).toBe(
      'https://api.deepseek.com/v1'
    );
    expect(
      normalizeOpenAiCompatibleBaseUrl(
        'https://ark.cn-beijing.volces.com/api/plan/v3/chat/completions'
      )
    ).toBe('https://ark.cn-beijing.volces.com/api/plan/v3');
    expect(isAnthropicProtocolUrl('https://ark.cn-beijing.volces.com/api/plan')).toBe(true);
    expect(buildAnthropicMessagesUrl('https://ark.cn-beijing.volces.com/api/plan')).toBe(
      'https://ark.cn-beijing.volces.com/api/plan/v1/messages'
    );

    // 2. Slow-thinking SSE server (streams chunks for 1.6s total while FORGEFLOW_LLM_TIMEOUT_MS is 1.05s)
    const thinkingSseServer = http.createServer((_req, res) => {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
      });
      const frames = [
        { choices: [{ delta: { reasoning_content: 'Thinking step 1... ' } }] },
        { choices: [{ delta: { reasoning_content: 'Thinking step 2... ' } }] },
        { choices: [{ delta: { reasoning_content: 'Thinking step 3... ' } }] },
        {
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  summary: 'ark-code-latest long stream succeeded',
                  files: [{ path: '.pipeline/01-prd.md', content: '# Volcengine Agent Plan PRD\n' }],
                }),
              },
            },
          ],
        },
      ];
      let idx = 0;
      const timer = setInterval(() => {
        if (idx < frames.length) {
          res.write(`data: ${JSON.stringify(frames[idx])}\n\n`);
          idx += 1;
        } else {
          clearInterval(timer);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 380);
    });

    await new Promise<void>((resolve) => thinkingSseServer.listen(0, '127.0.0.1', resolve));
    const ssePort = (thinkingSseServer.address() as { port: number }).port;

    const prevTimeout = process.env.FORGEFLOW_LLM_TIMEOUT_MS;
    process.env.FORGEFLOW_LLM_TIMEOUT_MS = '1050';

    const dataRoot = makeTempDir('ff-ark-stream-');
    const app = createForgeFlowServer({
      dbPath: path.join(dataRoot, 'ff.sqlite'),
      workspacesRoot: path.join(dataRoot, 'ws'),
      enforceTeamAuth: false,
    });
    await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const apiPort = (app.server.address() as { port: number }).port;

    try {
      app.db.upsertRunnerConfig({
        runnerId: 'api-cn',
        apiKey: 'ark-plan-test-key',
        baseUrl: `http://127.0.0.1:${ssePort}/api/plan/v3`,
        model: 'ark-code-latest',
        enabled: true,
      });

      // Live connectivity test endpoint returns fast upon first reasoning token (~380ms)
      const pingRes = await fetch(`http://127.0.0.1:${apiPort}/api/settings/runners/test`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forgeflow-request': '1' },
        body: JSON.stringify({ runnerId: 'api-cn' }),
      });
      expect(pingRes.status).toBe(200);
      const pingJson = (await pingRes.json()) as {
        result: { ok: boolean; model: string; replySnippet?: string };
      };
      expect(pingJson.result.ok).toBe(true);
      expect(pingJson.result.model).toBe('ark-code-latest');

      // Full streaming task (>1.5s total > 1.05s first-byte timeout) completes without timeout abort!
      const ws = makeTempDir('ff-ark-ws-');
      const out = await app.runners.get('api-cn').runTask({
        role: 'product-analyst',
        stageId: 'S1_PRD_STACK',
        projectName: '虚拟币官网',
        slug: 'crypto-site',
        requirement: '虚拟币官网，web端，纯页面即可',
        iterationNo: 1,
        profile: getProfileById('web-fullstack')!,
        workspacePath: ws,
      });
      expect(out.filesWritten).toContain('.pipeline/01-prd.md');
    } finally {
      if (prevTimeout === undefined) delete process.env.FORGEFLOW_LLM_TIMEOUT_MS;
      else process.env.FORGEFLOW_LLM_TIMEOUT_MS = prevTimeout;
      thinkingSseServer.close();
      await app.gracefulShutdown('test-done');
    }
  });

  it('parses zero-escape <<<FILE>>> blocks, salvages truncated JSON streams, and auto-continues on finish_reason=length', async () => {
    // 1. Zero-escape fenced file blocks with raw HTML quotes & JS template literals
    const rawFenced = [
      'SUMMARY: 输出 S2 架构契约与赛博交易原型',
      '<<<FILE: .pipeline/02-spec.md>>>',
      '# 虚拟币官网 S2 架构规格',
      '- AC-1: 首屏展示 BTC/USDT 行情与K线',
      '<<<END_FILE>>>',
      '<<<FILE: .pipeline/design-prototype.html>>>',
      '<!DOCTYPE html><html><body><h1 data-pair="BTC/USDT">Crypto "Pro"</h1></body></html>',
      '<<<END_FILE>>>',
    ].join('\n');
    const parsedFenced = parseStructuredJson(rawFenced);
    expect(parsedFenced.summary).toBe('输出 S2 架构契约与赛博交易原型');
    expect(parsedFenced.files).toHaveLength(2);
    expect(parsedFenced.files[1]!.content).toContain('data-pair="BTC/USDT"');

    // 2. Salvage partial/truncated JSON when an upstream model ran out of max_tokens mid-string
    const truncatedJson =
      '{\n  "summary": "S2 Spec",\n  "files": [\n    {\n      "path": ".pipeline/02-spec.md",\n      "content": "# 虚拟币交易官网 S2 架构与数据库规格\\n\\n## 1. 核心架构概览\\n采用前后端一体轻量架构，内置 5 个热门币种与实时 K 线展示，满足 AC-1..AC-6 全部验收标准。\\n\\n### 7.5 K线接口：`openTime`、`high`、';
    const salvaged = parseStructuredJson(truncatedJson);
    expect(salvaged.files).toHaveLength(1);
    expect(salvaged.files[0]!.path).toBe('.pipeline/02-spec.md');
    expect(salvaged.files[0]!.content).toContain('AC-1..AC-6');

    // 3. Auto-continuation when SSE returns finish_reason="length" on turn 1
    let turnNo = 0;
    const seenPayloads: { max_tokens?: number; reasoning_effort?: string }[] = [];
    const continuationServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => {
        body += c.toString('utf8');
      });
      req.on('end', () => {
        turnNo += 1;
        seenPayloads.push(JSON.parse(body) as { max_tokens?: number; reasoning_effort?: string });
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        if (turnNo === 1) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content:
                      'SUMMARY: Auto-stitched S2 spec\n<<<FILE: .pipeline/02-spec.md>>>\n# Part 1 Architecture\n',
                  },
                  finish_reason: null,
                },
              ],
            })}\n\n`
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: {}, finish_reason: 'length' }],
              usage: { prompt_tokens: 100, completion_tokens: 4096 },
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: { content: '## Part 2 Acceptance Criteria\n- AC-1: Ready\n<<<END_FILE>>>\n' },
                finish_reason: 'stop',
              },
            ],
            usage: { prompt_tokens: 200, completion_tokens: 120 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    await new Promise<void>((resolve) => continuationServer.listen(0, '127.0.0.1', resolve));
    const port = (continuationServer.address() as { port: number }).port;

    const dataRoot = makeTempDir('ff-cont-');
    const app = createForgeFlowServer({
      dbPath: path.join(dataRoot, 'ff.sqlite'),
      workspacesRoot: path.join(dataRoot, 'ws'),
    });

    try {
      app.db.upsertRunnerConfig({
        runnerId: 'api-cn',
        apiKey: 'ark-cont-key',
        baseUrl: `http://127.0.0.1:${port}/api/plan/v3`,
        model: 'ark-code-latest',
        enabled: true,
      });

      const ws = makeTempDir('ff-cont-ws-');
      const res = await app.runners.get('api-cn').runTask({
        role: 'solution-architect',
        stageId: 'S2_ARCH_DB',
        projectName: '虚拟币官网',
        slug: 'crypto-site',
        requirement: '虚拟币官网，web端，纯页面即可，我只是看样式和效果',
        iterationNo: 1,
        profile: getProfileById('web-fullstack')!,
        workspacePath: ws,
      });

      expect(turnNo).toBe(2);
      expect(seenPayloads[0]?.max_tokens).toBe(32768);
      expect(seenPayloads[0]?.reasoning_effort).toBe('low');
      expect(res.filesWritten).toContain('.pipeline/02-spec.md');
      const specText = fs.readFileSync(path.join(ws, '.pipeline/02-spec.md'), 'utf8');
      expect(specText).toContain('# Part 1 Architecture');
      expect(specText).toContain('## Part 2 Acceptance Criteria');
    } finally {
      continuationServer.close();
      await app.gracefulShutdown('test-done');
    }
  });

  it('prevents S4 context starvation, embedded SEARCH/REPLACE corruption, <read/> stubs, and <seed:tool_call> crashes via self-correction', async () => {
    // 1. Verify S4 context snapshot prioritizes tests/ & src/ over bulky .pipeline docs and deduplicates .pipeline/DESIGN.md
    const ctxWs = makeTempDir('ff-s4-ctx-');
    fs.mkdirSync(path.join(ctxWs, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ctxWs, 'src'), { recursive: true });
    fs.mkdirSync(path.join(ctxWs, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(ctxWs, 'DESIGN.md'), `# Root Design\n${'A'.repeat(7000)}\n`);
    fs.writeFileSync(path.join(ctxWs, '.pipeline/DESIGN.md'), `# Duplicate Design\n${'B'.repeat(7000)}\n`);
    fs.writeFileSync(path.join(ctxWs, '.pipeline/design-spec.json'), JSON.stringify({ noise: 'C'.repeat(9000) }));
    fs.writeFileSync(path.join(ctxWs, '.pipeline/01-prd.md'), `# PRD\n${'D'.repeat(8000)}\n`);
    fs.writeFileSync(path.join(ctxWs, '.pipeline/02-spec.md'), `# Spec\n${'E'.repeat(8000)}\n`);
    fs.writeFileSync(path.join(ctxWs, '.pipeline/design-prototype.html'), `<html>${'F'.repeat(25000)}</html>`);
    fs.writeFileSync(path.join(ctxWs, 'src/server.mjs'), 'export function createAppServer() { return 42; }\n');
    fs.writeFileSync(path.join(ctxWs, 'tests/acceptance.test.mjs'), 'import assert from "node:assert";\nassert.ok(true);\n');

    const snap = buildWorkspaceContextSnapshot(ctxWs, 36_000, {
      stageId: 'S4_BUILD_HEAL',
      role: 'repair-engineer',
    });
    expect(snap).toContain('--- FILE: tests/acceptance.test.mjs ---');
    expect(snap).toContain('--- FILE: src/server.mjs ---');
    expect(snap).toContain('export function createAppServer()');
    expect(snap).not.toContain('--- FILE: .pipeline/DESIGN.md ---');
    expect(snap).not.toContain('--- FILE: .pipeline/design-spec.json ---');

    // 2. Verify parseStructuredJson converts embedded <<<<<<< SEARCH inside <<<FILE>>> into patches and drops <read/> stubs
    const mixedFenced = [
      'SUMMARY: Patched server catch block cleanly',
      'ROOT_CAUSE: Empty catch swallowed errors',
      '<<<FILE: src/domain.mjs>>>',
      '<read/>',
      '<<<END_FILE>>>',
      '<<<FILE: src/server.mjs>>>',
      '<<<<<<< SEARCH',
      '  } catch {}',
      '=======',
      '  } catch (err) { console.error(err); }',
      '>>>>>>> REPLACE',
      '<<<END_FILE>>>',
    ].join('\n');
    const parsedMixed = parseStructuredJson(mixedFenced);
    expect(parsedMixed.files).toHaveLength(0);
    expect(parsedMixed.patches).toHaveLength(1);
    expect(parsedMixed.patches[0]?.path).toBe('src/server.mjs');
    expect(parsedMixed.patches[0]?.edits[0]?.replace).toContain('console.error(err)');

    // 3. Verify DirectApiAgentRunner self-corrects <seed:tool_call> on turn 1, uses medium reasoning_effort in S4, and skips locked test echoes
    let callCount = 0;
    const seenEfforts: unknown[] = [];
    const selfHealServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += String(c);
      });
      req.on('end', () => {
        callCount += 1;
        const parsedReq = JSON.parse(body) as { reasoning_effort?: string };
        seenEfforts.push(parsedReq.reasoning_effort);
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
        if (callCount === 1) {
          res.write(
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    content:
                      '<seed:tool_call><function name="file_view"><parameter name="path">tests/acceptance.test.mjs</parameter></function></seed:tool_call>',
                  },
                  finish_reason: 'stop',
                },
              ],
            })}\n\n`
          );
          res.write('data: [DONE]\n\n');
          res.end();
          return;
        }
        const validTurn2 = [
          'SUMMARY: Implemented full crypto landing server',
          '<<<FILE: tests/acceptance.test.mjs>>>',
          '// accidental locked test echo that must be safely ignored',
          '<<<END_FILE>>>',
          '<<<FILE: src/server.mjs>>>',
          'export function createAppServer() { return "crypto-portal-ok"; }\n',
          '<<<END_FILE>>>',
        ].join('\n');
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: validTurn2 }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 180, completion_tokens: 95 },
          })}\n\n`
        );
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    await new Promise<void>((resolve) => selfHealServer.listen(0, '127.0.0.1', resolve));
    const port = (selfHealServer.address() as { port: number }).port;
    const dataRoot = makeTempDir('ff-s4-heal-');
    const app = createForgeFlowServer({
      dbPath: path.join(dataRoot, 'ff.sqlite'),
      workspacesRoot: path.join(dataRoot, 'ws'),
    });

    try {
      app.db.upsertRunnerConfig({
        runnerId: 'api-cn',
        apiKey: 'ark-s4-key',
        baseUrl: `http://127.0.0.1:${port}/api/plan/v3`,
        model: 'ark-code-latest',
        enabled: true,
      });

      const lockedOriginal = fs.readFileSync(path.join(ctxWs, 'tests/acceptance.test.mjs'), 'utf8');
      const taskRes = await app.runners.get('api-cn').runTask({
        role: 'fullstack-coder',
        stageId: 'S4_BUILD_HEAL',
        projectName: '虚拟币官网',
        slug: 'crypto-site',
        requirement: '虚拟币官网',
        iterationNo: 1,
        profile: getProfileById('web-fullstack')!,
        workspacePath: ctxWs,
        lockedTestFiles: ['tests/acceptance.test.mjs'],
      });

      expect(callCount).toBe(2);
      expect(seenEfforts[0]).toBe('medium');
      expect(taskRes.filesWritten).toEqual(['src/server.mjs']);
      expect(fs.readFileSync(path.join(ctxWs, 'src/server.mjs'), 'utf8')).toContain(
        'crypto-portal-ok'
      );
      // Locked acceptance test must remain 100% untouched!
      expect(fs.readFileSync(path.join(ctxWs, 'tests/acceptance.test.mjs'), 'utf8')).toBe(
        lockedOriginal
      );
    } finally {
      selfHealServer.close();
      await app.gracefulShutdown('test-done');
    }
  });

  it('enforces modular file split, bounded caching + ETag, client FSM, function abstraction, intent JSDoc, and blocks >550-line God files', async () => {
    const modWs = makeTempDir('ff-modular-arch-');
    const webProfile = getProfileById('web-fullstack')!;
    const filesWritten = webProfile.scaffold(modWs, {
      projectName: '模块化金融看板',
      slug: 'modular-fin-board',
      requirement: '构建一个结构清晰、带缓存与状态机的金融数据看板',
    });

    // 1. Scaffold provides clean multi-file modular decomposition + AGENTS.md + recursive typecheck
    expect(filesWritten).toEqual(
      expect.arrayContaining([
        'AGENTS.md',
        'scripts/typecheck.mjs',
        'src/cache.mjs',
        'src/http-utils.mjs',
        'src/domain.mjs',
        'src/server.mjs',
        'public/styles.css',
        'public/state.js',
        'public/components.js',
        'public/app.js',
        'public/index.html',
      ])
    );

    // Recursive typecheck passes across all modules in src/, public/, scripts/, tests/
    execFileSync(process.execPath, ['scripts/typecheck.mjs'], { cwd: modWs, stdio: 'pipe' });
    // E2E smoke verifies live HTTP ETag 304 conditional cache + write-through invalidation
    execFileSync(process.execPath, ['tests/e2e-smoke.mjs'], { cwd: modWs, stdio: 'pipe' });

    const cleanScore = evaluateWorkspaceQuality(modWs, 'web');
    expect(cleanScore.passed).toBe(true);
    expect(cleanScore.blockers).toHaveLength(0);
    expect(cleanScore.codeQualityScore).toBe(100);

    // 2. Injecting a >550-line uncommented God file with an oversized function, unbounded cache, and N+1 SQL is caught
    const godLines = [
      'const queryCache = new Map();',
      'export function monolithicHandler(db, ids) {',
      '  queryCache.set("last", ids);',
      '  for (const id of ids) {',
      '    db.prepare("SELECT * FROM items WHERE id = ?").get(id);',
      '  }',
      ...Array.from({ length: 560 }, (_, idx) => `  const step_${idx} = ${idx};`),
      '  return step_0;',
      '}',
    ].join('\n');
    fs.writeFileSync(path.join(modWs, 'src/god-monolith.mjs'), `${godLines}\n`, 'utf8');

    const godScore = evaluateWorkspaceQuality(modWs, 'web');
    expect(godScore.passed).toBe(false);
    expect(godScore.blockers.some((b) => b.rule === 'GOD_FILE_MONOLITH' && b.file === 'src/god-monolith.mjs')).toBe(
      true
    );
    expect(godScore.warnings.some((w) => w.rule === 'OVERSIZED_FUNCTION' && w.file === 'src/god-monolith.mjs')).toBe(
      true
    );
    expect(
      godScore.warnings.some((w) => w.rule === 'MISSING_INTENT_COMMENTS' && w.file === 'src/god-monolith.mjs')
    ).toBe(true);

    const advFindings = runDeterministicAdversarialAudit(modWs);
    expect(advFindings.some((f) => f.file === 'src/god-monolith.mjs' && f.title.includes('内存缓存'))).toBe(true);
    expect(advFindings.some((f) => f.file === 'src/god-monolith.mjs' && f.title.includes('N+1'))).toBe(true);

    // 3. RepairLoopGuard permits large multi-file diffs ONLY when splitting a GOD_FILE_MONOLITH
    const guard = new RepairLoopGuard('init-hash');
    guard.recordInitialFailure('L1_STATIC', '[GOD_FILE_MONOLITH] src/god-monolith.mjs');
    const splitDiff = [
      'diff --git a/src/god-monolith.mjs b/src/god-monolith.mjs',
      ...Array.from({ length: 500 }, (_, i) => `-const old_${i} = ${i};`),
      'diff --git a/src/feature-a.mjs b/src/feature-a.mjs',
      ...Array.from({ length: 240 }, (_, i) => `+export const a_${i} = ${i};`),
      'diff --git a/src/feature-b.mjs b/src/feature-b.mjs',
      ...Array.from({ length: 240 }, (_, i) => `+export const b_${i} = ${i};`),
    ].join('\n');
    const evalNormal = guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L1_STATIC',
      nextLayer: null,
      nextError: null,
      rootCause: 'Unrelated giant rewrite',
      gitDiff: splitDiff,
      postStateHash: 'split-hash-1',
    });
    expect(evalNormal.verdict).toBe('stop_blast_radius');

    const evalModularSplit = guard.evaluateAttempt({
      attemptNo: 1,
      previousLayer: 'L1_STATIC',
      nextLayer: null,
      nextError: null,
      rootCause: 'Split God file into feature-a and feature-b modules',
      gitDiff: splitDiff,
      postStateHash: 'split-hash-2',
      allowModularRefactorSplit: true,
    });
    expect(evalModularSplit.verdict).toBe('continue');
  });

  it('verifies Singleflight anti-stampede cache, ACID transactions, Idempotency-Key replay, circuit breaker, outbox DLQ, X-Request-Id observability, and middleware/dependency audits', async () => {
    const haWs = makeTempDir('ff-ha-arch-');
    getProfileById('web-fullstack')!.scaffold(haWs, {
      projectName: '高并发撮合网关',
      slug: 'ha-gateway',
      requirement: '高并发、强一致、高可用网关服务',
    });

    // 1. Execute generated Singleflight cache, resilience, outbox DLQ & live HTTP Idempotency-Key + X-Request-Id in native Node ESM
    const haVerifyScript = `
import assert from 'node:assert/strict';
import path from 'node:path';
import { createBoundedCache } from '../src/cache.mjs';
import { createCircuitBreaker, createOutboxBus } from '../src/resilience.mjs';
import { createAppServer } from '../src/server.mjs';

// Singleflight: 25 concurrent cache misses execute underlying DB/Redis loader only ONCE
let dbLoadCount = 0;
const sfCache = createBoundedCache({ maxEntries: 64, defaultTtlMs: 5000 });
const concurrentResults = await Promise.all(
  Array.from({ length: 25 }, () =>
    sfCache.getOrLoadAsync('ticker:BTCUSDT', async () => {
      dbLoadCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { symbol: 'BTCUSDT', price: '98500.00' };
    })
  )
);
assert.equal(dbLoadCount, 1);
assert.equal(sfCache.stats().coalesced, 24);
assert.equal(concurrentResults.length, 25);

// Negative caching prevents Cache Penetration on missing keys
let missingQueries = 0;
const n1 = await sfCache.getOrLoadAsync('user:ghost', async () => { missingQueries += 1; return null; });
const n2 = await sfCache.getOrLoadAsync('user:ghost', async () => { missingQueries += 1; return null; });
assert.equal(n1, null);
assert.equal(n2, null);
assert.equal(missingQueries, 1);

// Circuit Breaker trips OPEN after threshold and executes graceful fallback
const breaker = createCircuitBreaker({ name: 'redis-l2', failureThreshold: 2, resetTimeoutMs: 5000, timeoutMs: 200 });
await breaker.execute(async () => { throw new Error('ECONNREFUSED'); }, () => 'degraded-ok');
const fallbackVal = await breaker.execute(async () => { throw new Error('ECONNREFUSED'); }, () => 'degraded-ok');
assert.equal(fallbackVal, 'degraded-ok');
assert.equal(breaker.getState().state, 'OPEN');

// Outbox Bus retries and isolates poison messages into Dead-Letter Queue (DLQ)
const bus = createOutboxBus({ maxRetries: 1, baseDelayMs: 5 });
bus.subscribe('order.settled', async () => { throw new Error('MQ_DOWNSTREAM_REJECTED'); });
await bus.dispatchLocal({ id: 'evt-1', topic: 'order.settled', payload: { orderId: 'o1' } });
assert.equal(bus.getDeadLetters().length, 1);

// Live HTTP server verifies X-Request-Id propagation, Idempotency-Key deduplication & cursor pagination
const { server, db } = createAppServer(path.resolve(process.cwd(), 'data/test-ha.sqlite'));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const base = \`http://127.0.0.1:\${port}\`;
try {
  const p1 = await fetch(\`\${base}/api/items\`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-request-id': 'trace-abc-123',
      'idempotency-key': 'idem-order-001',
    },
    body: JSON.stringify({ title: 'Idempotent Spot Order' }),
  });
  assert.equal(p1.status, 201);
  assert.equal(p1.headers.get('x-request-id'), 'trace-abc-123');
  const b1 = await p1.json();

  const p2 = await fetch(\`\${base}/api/items\`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': 'idem-order-001',
    },
    body: JSON.stringify({ title: 'Idempotent Spot Order' }),
  });
  assert.equal(p2.status, 201);
  assert.equal(p2.headers.get('x-idempotent-replay'), '1');
  const b2 = await p2.json();
  assert.equal(b2.item.id, b1.item.id);

  const list = await fetch(\`\${base}/api/items?limit=10\`).then((r) => r.json());
  assert.equal(list.items.length, 1);
} finally {
  server.close();
  db.close();
}
`;
    fs.writeFileSync(path.join(haWs, 'tests/verify-ha.mjs'), haVerifyScript, 'utf8');
    execFileSync(process.execPath, ['tests/verify-ha.mjs'], { cwd: haWs, stdio: 'pipe' });

    // 3. Adversarial auditor catches O(N^2) nested .find, non-transactional multi-writes, 0.0.0.0 middleware ports & bad dependencies
    fs.writeFileSync(
      path.join(haWs, 'src/anti-patterns.mjs'),
      [
        'export function slowJoin(orders, users, db) {',
        '  db.prepare("INSERT INTO items (id, title, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run("1","a","active","{}","t","t");',
        '  db.prepare("UPDATE items SET status = ? WHERE id = ?").run("completed", "1");',
        '  return orders.map((o) => users.find((u) => u.id === o.userId));',
        '}',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(haWs, 'docker-compose.yml'),
      'services:\n  redis:\n    image: redis:7\n    ports:\n      - "6379:6379"\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(haWs, 'package.json'),
      JSON.stringify({ name: 'bad-deps', type: 'module', dependencies: { moment: '*', request: 'latest' } }),
      'utf8'
    );

    const findings = runDeterministicAdversarialAudit(haWs);
    expect(findings.some((f) => f.title.includes('O(N²)'))).toBe(true);
    expect(findings.some((f) => f.title.includes('ACID 事务'))).toBe(true);
    expect(findings.some((f) => f.file === 'docker-compose.yml' && f.title.includes('0.0.0.0'))).toBe(true);
    expect(findings.some((f) => f.file === 'package.json' && f.title.includes('moment'))).toBe(true);
    expect(findings.some((f) => f.file === 'package.json' && f.title.includes('通配符版本'))).toBe(true);
  });

  it('prevents src/server.mjs snapshot starvation, tolerates CRLF/indent drift in multi-hunk patches, and auto-heals PATCH_SEARCH_NOT_FOUND with on-disk file recovery', async () => {
    const patchWs = makeTempDir('ff-patch-heal-');
    fs.mkdirSync(path.join(patchWs, 'src'), { recursive: true });
    fs.mkdirSync(path.join(patchWs, 'public/js'), { recursive: true });
    fs.mkdirSync(path.join(patchWs, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(patchWs, '.pipeline'), { recursive: true });

    // 1. Simulate a 100KB+ multi-file workspace where public/ and DESIGN.md previously starved src/server.mjs
    fs.writeFileSync(path.join(patchWs, 'DESIGN.md'), `# Design\n${'A'.repeat(12_000)}\n`, 'utf8');
    fs.writeFileSync(path.join(patchWs, 'public/styles.css'), `body { color: #111; }\n${'/* css */\n'.repeat(2500)}`, 'utf8');
    for (let i = 0; i < 8; i += 1) {
      fs.writeFileSync(
        path.join(patchWs, `public/js/view-${i}.mjs`),
        `/** Frontend view ${i} */\nexport const viewName${i} = '${'v'.repeat(5000)}';\n`,
        'utf8'
      );
    }
    fs.writeFileSync(
      path.join(patchWs, 'src/server.mjs'),
      [
        '/** Core HTTP router */',
        'export function handleApiRequest(req, res) {',
        "  if (req.url === '/api/health') {",
        '    res.writeHead(200);   ',
        "    res.end('ok');",
        '    return true;',
        '  }',
        '  return false;',
        '}',
      ].join('\r\n'),
      'utf8'
    );
    fs.writeFileSync(path.join(patchWs, 'tests/acceptance.test.mjs'), '// locked test\n', 'utf8');

    // Even under a tight 72KB cap, src/server.mjs MUST be prioritized ahead of public/styles.css & DESIGN.md!
    const tightSnap = buildWorkspaceContextSnapshot(patchWs, 72_000, {
      stageId: 'S4_BUILD_HEAL',
      role: 'fullstack-coder',
    });
    expect(tightSnap).toContain('--- FILE: src/server.mjs ---');

    // Default 160KB snapshot includes both src/server.mjs and all public/js/* modules
    const fullSnap = buildWorkspaceContextSnapshot(patchWs, 160_000, {
      stageId: 'S4_BUILD_HEAL',
      role: 'fullstack-coder',
    });
    expect(fullSnap).toContain('--- FILE: src/server.mjs ---');
    expect(fullSnap).toContain('--- FILE: public/js/view-7.mjs ---');

    // 2. Multi-hunk under single FILE header + CRLF/trailing-space + 2-vs-4 space uniform indentation tolerance
    const multiHunkRaw = [
      'FILE: src/server.mjs',
      '<<<<<<< SEARCH',
      "    if (req.url === '/api/health') {",
      '      res.writeHead(200);',
      "      res.end('ok');",
      '      return true;',
      '    }',
      '=======',
      "    if (req.url === '/api/health') {",
      '      res.writeHead(200);',
      "      res.end('healthy');",
      '      return true;',
      '    }',
      '>>>>>>> REPLACE',
      '<<<<<<< SEARCH',
      '  return false;',
      '=======',
      "  if (req.url === '/api/ping') { res.end('pong'); return true; }",
      '  return false;',
      '>>>>>>> REPLACE',
    ].join('\n');

    const parsedMulti = parseSearchReplaceBlocks(multiHunkRaw);
    expect(parsedMulti).toHaveLength(1);
    expect(parsedMulti[0]!.edits).toHaveLength(2);
    applySearchReplacePatches(patchWs, parsedMulti, new Set(['tests/acceptance.test.mjs']));
    const patchedServer = fs.readFileSync(path.join(patchWs, 'src/server.mjs'), 'utf8');
    expect(patchedServer).toContain("res.end('healthy');");
    expect(patchedServer).toContain("req.url === '/api/ping'");

    // 3. End-to-end DirectApiAgentRunner self-correction when LLM still emits a non-matching SEARCH block
    let llmCalls = 0;
    let secondPromptSawExactOnDiskFile = false;
    const mockLlm = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += String(c);
      });
      req.on('end', () => {
        llmCalls += 1;
        const payload = JSON.parse(body) as { messages: { role: string; content: string }[] };
        const userMsg = payload.messages.find((m) => m.role === 'user')?.content ?? '';
        let replyText: string;
        if (llmCalls === 1) {
          // Valid new file + broken SEARCH patch against hallucinated line in src/server.mjs
          replyText = [
            'SUMMARY: Add market order endpoint',
            '<<<FILE: src/orders.mjs>>>',
            '/** Market order service */\nexport function submitMarketOrder() { return { ok: true }; }\n',
            '<<<END_FILE>>>',
            'FILE: src/server.mjs',
            '<<<<<<< SEARCH',
            '  // THIS LINE DOES NOT EXIST IN src/server.mjs',
            '  legacyRouter.dispatch(req, res);',
            '=======',
            '  submitMarketOrder();',
            '>>>>>>> REPLACE',
          ].join('\n');
        } else {
          secondPromptSawExactOnDiskFile =
            userMsg.includes('CURRENT ON-DISK FILE: src/server.mjs') &&
            userMsg.includes("res.end('healthy');");
          replyText = [
            'SUMMARY: Updated src/server.mjs against exact on-disk source',
            '<<<FILE: src/server.mjs>>>',
            [
              '/** Core HTTP router with orders */',
              "import { submitMarketOrder } from './orders.mjs';",
              'export function handleApiRequest(req, res) {',
              "  if (req.url === '/api/orders') { res.end(JSON.stringify(submitMarketOrder())); return true; }",
              "  if (req.url === '/api/health') { res.writeHead(200); res.end('healthy'); return true; }",
              '  return false;',
              '}',
            ].join('\n'),
            '<<<END_FILE>>>',
          ].join('\n');
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: replyText }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 200, completion_tokens: 120 },
          })
        );
      });
    });

    await new Promise<void>((resolve) => mockLlm.listen(0, '127.0.0.1', () => resolve()));
    const port = (mockLlm.address() as { port: number }).port;
    const dataDir = makeTempDir('ff-patch-srv-');
    const app = createForgeFlowServer({
      dbPath: path.join(dataDir, 'ff.sqlite'),
      workspacesRoot: path.join(dataDir, 'ws'),
    });

    try {
      app.db.upsertRunnerConfig({
        runnerId: 'api-cn',
        apiKey: 'ark-patch-heal-key',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: 'ark-code-latest',
        enabled: true,
      });

      const res = await app.runners.get('api-cn').runTask({
        role: 'fullstack-coder',
        stageId: 'S4_BUILD_HEAL',
        projectName: '虚拟币官网',
        slug: 'crypto-portal',
        requirement: '支持市价单与健康检查',
        iterationNo: 1,
        profile: getProfileById('web-fullstack')!,
        workspacePath: patchWs,
        lockedTestFiles: ['tests/acceptance.test.mjs'],
      });

      expect(llmCalls).toBe(2);
      expect(secondPromptSawExactOnDiskFile).toBe(true);
      expect(res.filesWritten).toEqual(expect.arrayContaining(['src/orders.mjs', 'src/server.mjs']));
      expect(fs.readFileSync(path.join(patchWs, 'src/server.mjs'), 'utf8')).toContain(
        "req.url === '/api/orders'"
      );
      expect(fs.readFileSync(path.join(patchWs, 'src/orders.mjs'), 'utf8')).toContain(
        'submitMarketOrder'
      );
    } finally {
      mockLlm.close();
      await app.gracefulShutdown('test-done');
    }
  });

  it('catches runaway 134px typography, below-fold CTAs, and stuck opacity:0 sections in S4/S5 while rewriting script src & ESM imports in LivePreviewManager', async () => {
    const { runRealWebBrowserChecks } = await import('../src/core/web-browser-verifier.js');
    const { LivePreviewManager } = await import('../src/core/preview-manager.js');

    // 1. S4 L1 Static Quality Gate catches runaway clamp(3.3rem, 9vw, 8.4rem) / 5rem CSS typography
    const badCssWs = makeTempDir('ff-bad-typo-');
    getProfileById('web-fullstack')!.scaffold(badCssWs, {
      projectName: '失控字号测试',
      slug: 'bad-typo',
      requirement: '虚拟币展示官网',
    });
    fs.appendFileSync(
      path.join(badCssWs, 'public/styles.css'),
      '\n.hero h1 { font-size: clamp(3.3rem, 9vw, 8.4rem); }\nh2 { font-size: clamp(2.25rem, 5vw, 5rem); }\n',
      'utf8'
    );
    const qc = evaluateWorkspaceQuality(badCssWs, 'web');
    expect(qc.blockers.some((b) => b.rule === 'RUNAWAY_DISPLAY_TYPOGRAPHY')).toBe(true);

    // 2. LivePreviewManager rewrites <script src="/app.js">, strips inline <meta CSP>, and rewrites ESM imports in JS
    const previewWs = makeTempDir('ff-preview-esm-');
    fs.mkdirSync(path.join(previewWs, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(previewWs, 'src/server.mjs'),
      [
        "import http from 'node:http';",
        'const port = Number(process.env.PORT || 3000);',
        'http.createServer((req, res) => {',
        "  if (req.url === '/api/health') { res.writeHead(200, {'content-type':'application/json'}); res.end('{\"ok\":true}'); return; }",
        "  if (req.url === '/app.js') { res.writeHead(200, {'content-type':'text/javascript; charset=utf-8'}); res.end(\"import { boot } from '/web/fsm.mjs'; boot();\"); return; }",
        "  res.writeHead(200, {'content-type':'text/html; charset=utf-8'});",
        '  res.end(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'"><link rel="stylesheet" href="/styles.css"></head><body><script type="module" src="/app.js"></script></body></html>`);',
        "}).listen(port, '127.0.0.1');",
      ].join('\n'),
      'utf8'
    );

    const pm = new LivePreviewManager({ ttlMs: 30_000 });
    const proxyHost = http.createServer((req, res) => {
      const m = (req.url || '').match(/^\/preview\/([^/]+)(\/.*)$/);
      if (m) pm.proxyHttpRequest(m[1]!, m[2]!, req, res);
      else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((resolve) => proxyHost.listen(0, '127.0.0.1', () => resolve()));
    const proxyPort = (proxyHost.address() as { port: number }).port;

    try {
      await pm.startPreview({
        runId: 'run-esm-preview',
        workspacePath: previewWs,
        targetType: 'web',
        boot: { startCommand: 'node src/server.mjs', healthPath: '/api/health' },
      });
      const proxiedHtml = await fetch(`http://127.0.0.1:${proxyPort}/preview/run-esm-preview/`).then(
        (r) => r.text()
      );
      expect(proxiedHtml).not.toContain('http-equiv="Content-Security-Policy"');
      expect(proxiedHtml).toContain('src="/preview/run-esm-preview/app.js"');
      expect(proxiedHtml).toContain('href="/preview/run-esm-preview/styles.css"');

      const proxiedJs = await fetch(
        `http://127.0.0.1:${proxyPort}/preview/run-esm-preview/app.js`
      ).then((r) => r.text());
      expect(proxiedJs).toContain("from '/preview/run-esm-preview/web/fsm.mjs'");
    } finally {
      await pm.stopAll();
      proxyHost.close();
    }

    // 3. S5 Headless Chrome CDP WEB_LAYOUT_TYPOGRAPHY_AUDIT rejects 134px H1 + 80px H2 + stuck opacity:0 cards,
    //    and passes clean 42px H1 / 28px H2 / email-subscribe UI
    const browser = detectBrowserToolchain(true);
    if (!browser.available) return;

    let serveCleanLayout = false;
    const uiServer = http.createServer((req, res) => {
      if (req.url === '/missing.css') {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (!serveCleanLayout) {
        res.end(`<!doctype html><html lang="zh-CN"><head><style>
          body { margin: 0; background: #05080a; color: #e8f4ef; font-family: sans-serif; }
          h1 { font-size: 134px; line-height: 1.02; letter-spacing: -0.05em; margin: 40px 0; }
          h2 { font-size: 80px; }
          .stuck-card { opacity: 0; min-height: 200px; }
        </style></head><body><main>
          <section style="min-height: 1100px;">
            <h1>在深空校准链上信号与星历轨道观测网络系统</h1>
            <div style="margin-top: 760px;"><a class="btn" href="#m">开始探索</a></div>
          </section>
          <section class="stuck-card"><h2>五星历表</h2><p>行情卡片由于未渐进增强而透明不可见。</p></section>
          <form><input type="text" /><button type="submit">Go</button></form>
        </main></body></html>`);
      } else {
        res.end(`<!doctype html><html lang="zh-CN"><head><style>
          body { margin: 0; background: #0b1114; color: #e8f4ef; font-family: -apple-system, "PingFang SC", sans-serif; }
          main { max-width: 1080px; margin: 0 auto; padding: 32px 24px; }
          h1 { font-size: 42px; line-height: 1.2; letter-spacing: -0.02em; margin: 0 0 16px; }
          h2 { font-size: 28px; line-height: 1.3; margin: 0 0 12px; }
          p { font-size: 16px; line-height: 1.65; color: #b6c8c1; }
          .btn, button { min-height: 42px; padding: 0 18px; background: #5eead4; color: #00201c; border: 0; border-radius: 10px; font-size: 15px; font-weight: 600; }
          input { min-height: 42px; padding: 0 12px; font-size: 15px; border-radius: 10px; border: 1px solid #283a40; background: #05080a; color: #e8f4ef; }
        </style></head><body><main>
          <section>
            <h1>Nebula Chain 链上观测台</h1>
            <p>提供清晰克制的行情概览、协议特性与代币分布演示。</p>
            <form id="sub"><input id="em" type="email" /><button id="sub-btn" type="submit">订阅更新</button></form>
            <div id="msg" role="status" aria-live="polite"></div>
          </section>
          <section><h2>核心行情</h2><p>全部卡片首屏默认可见，无静态透明隐藏漏洞。</p></section>
          <script>
            const f = document.getElementById('sub'), m = document.getElementById('msg');
            f.addEventListener('submit', (e) => { e.preventDefault(); m.textContent = navigator.onLine ? '已订阅：' + document.getElementById('em').value : '当前处于离线状态'; });
            window.addEventListener('offline', () => { m.textContent = '网络连接已断开'; });
          </script>
        </main></body></html>`);
      }
    });
    await new Promise<void>((resolve) => uiServer.listen(0, '127.0.0.1', () => resolve()));
    const uiPort = (uiServer.address() as { port: number }).port;
    const shotWs = makeTempDir('ff-cdp-layout-');

    try {
      const brokenChecks = await runRealWebBrowserChecks(shotWs, `http://127.0.0.1:${uiPort}`);
      const brokenLayout = brokenChecks.find((c) => c.id === 'WEB_LAYOUT_TYPOGRAPHY_AUDIT')!;
      expect(brokenLayout).toBeDefined();
      expect(brokenLayout.passed).toBe(false);
      expect(brokenLayout.detail).toContain('H1 字号比例失衡');
      expect(brokenLayout.detail).toContain('H2 章节标题字号失衡');
      expect(brokenLayout.detail).toContain('opacity:0');

      serveCleanLayout = true;
      const cleanChecks = await runRealWebBrowserChecks(shotWs, `http://127.0.0.1:${uiPort}`);
      expect(cleanChecks.every((c) => c.passed)).toBe(true);
    } finally {
      uiServer.close();
    }
  });

  it('scaffolds and executes built-in Motion & Interactive UI Kit (spring physics, FLIP, spotlight, magnetic, number ticker, and 3D globe) in real Chrome', async () => {
    const {
      runRealWebBrowserChecks,
      withPlaywrightPage,
    } = await import('../src/core/web-browser-verifier.js');

    const motionWs = makeTempDir('ff-motion-kit-');
    const written = getProfileById('web-fullstack')!.scaffold(motionWs, {
      projectName: '量子星链官网',
      slug: 'quantum-chain',
      requirement: '带 3D 星球、聚光灯卡片、数字跳动与弹簧物理交互的 Web3 官网',
    });

    expect(written).toEqual(
      expect.arrayContaining(['public/motion-kit.css', 'public/motion-kit.js', 'public/webgl-stage.js'])
    );
    expect(fs.readFileSync(path.join(motionWs, 'AGENTS.md'), 'utf8')).toContain('public/webgl-stage.js');

    // Domain Motion Restraint Budget & Anti-Slop Motion Abuse Detection
    const { deriveMotionBudgetGuide, runAntiSlopAudit } = await import('../src/core/design-system.js');
    expect(deriveMotionBudgetGuide('做一个虚拟币 Web3 品牌官网').tier).toBe('showcase-3d');
    expect(deriveMotionBudgetGuide('开发一个团队任务看板').tier).toBe('functional-product');
    expect(deriveMotionBudgetGuide('开发一个企业财务报销与账单管理后台').tier).toBe('precision-minimal');

    const abusedWs = makeTempDir('ff-motion-abuse-');
    fs.mkdirSync(path.join(abusedWs, 'public'), { recursive: true });
    fs.writeFileSync(
      path.join(abusedWs, 'public/index.html'),
      [
        '<main>',
        '  <div data-ff-beam>1</div><div data-ff-beam>2</div><div data-ff-beam>3</div><div data-ff-beam>4</div>',
        '  <form data-ff-tilt><input type="text" /><button data-ff-magnetic>删除记录</button></form>',
        '</main>',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(abusedWs, 'public/jank.css'),
      [
        '* { will-change: all; }',
        '.drawer { transition: width 0.3s ease, left 0.25s linear; }',
        '@keyframes growBox { from { height: 20px; } to { height: 280px; } }',
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(abusedWs, 'public/jank.js'),
      [
        'setInterval(() => { window.__tick = (window.__tick || 0) + 1; }, 16);',
        'renderer.setPixelRatio(window.devicePixelRatio);',
      ].join('\n'),
      'utf8'
    );
    const abuseFindings = runAntiSlopAudit(abusedWs);
    expect(abuseFindings.some((f) => f.rule === 'SLOP_HOSTILE_CONTROL_MOTION')).toBe(true);
    expect(abuseFindings.some((f) => f.rule === 'SLOP_EXCESSIVE_MOTION_OVERLOAD')).toBe(true);
    expect(abuseFindings.some((f) => f.rule === 'PERF_NON_COMPOSITED_ANIMATION')).toBe(true);
    expect(abuseFindings.some((f) => f.rule === 'PERF_WILL_CHANGE_ABUSE')).toBe(true);
    const jankCodeFindings = runDeterministicAdversarialAudit(abusedWs);
    expect(jankCodeFindings.some((f) => f.title.includes('setInterval'))).toBe(true);
    expect(jankCodeFindings.some((f) => f.title.includes('devicePixelRatio'))).toBe(true);

    // Verify typecheck + quality gate + adversarial audit all pass with 0 blockers/warnings on clean scaffold
    execFileSync(process.execPath, ['scripts/typecheck.mjs'], { cwd: motionWs, stdio: 'pipe' });
    execFileSync(process.execPath, ['scripts/migrate.mjs'], { cwd: motionWs, stdio: 'pipe' });
    const score = evaluateWorkspaceQuality(motionWs, 'web');
    expect(score.passed).toBe(true);
    expect(score.codeQualityScore).toBe(100);
    expect(score.blockers).toHaveLength(0);
    expect(runDeterministicAdversarialAudit(motionWs)).toHaveLength(0);

    // Binary .glb 3D asset & nested public/js/*.js module served safely without UTF-8 corruption
    fs.mkdirSync(path.join(motionWs, 'public/models'), { recursive: true });
    const sampleGlbBytes = Buffer.from([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00, 0xff, 0xfe]);
    fs.writeFileSync(path.join(motionWs, 'public/models/prism.glb'), sampleGlbBytes);

    fs.mkdirSync(path.join(motionWs, 'public/js'), { recursive: true });
    fs.writeFileSync(
      path.join(motionWs, 'public/js/hero-globe.js'),
      [
        "import { initMotionKit, mountWebglStage, animateSpring } from '/motion-kit.js';",
        'initMotionKit();',
        "const canvas = document.getElementById('globe-canvas');",
        "if (canvas) window.__disposeStage = mountWebglStage(canvas, { preset: 'prism' });",
        'animateSpring(0, 100, (v) => { window.__springSettled = Math.round(v); });',
      ].join('\n'),
      'utf8'
    );

    const richHtml = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{{APP_TITLE}}</title>
  <link rel="stylesheet" href="/styles.css">
  <link rel="stylesheet" href="/motion-kit.css">
</head>
<body>
  <main data-ff-spotlight data-ff-beam>
    <section>
      <h1>{{APP_TITLE}}</h1>
      <p>实时链上观测指标：<strong id="price-ticker" data-ff-ticker="67240.5" data-ff-decimals="2" data-ff-prefix="$" data-ff-duration="120">$67,240.50</strong> · 成交量 <strong id="compact-ticker" data-ff-ticker="" data-ff-decimals="0" data-ff-duration="120">$28.4B</strong> · 延迟 <strong id="latency-ticker" data-ff-ticker="" data-ff-suffix="ms" data-ff-duration="120">86ms</strong></p>
      <canvas id="globe-canvas" width="260" height="260" style="width:260px;height:260px;display:block;"></canvas>
      <div id="net-status" role="status" aria-live="polite"></div>
      <form id="item-form" action="/api/items" method="POST">
        <label for="item-title">标题</label>
        <input id="item-title" name="title" type="text" required maxlength="120" placeholder="输入提案或节点名称" />
        <button id="submit-btn" type="submit" data-ff-magnetic>创建记录</button>
      </form>
    </section>
    <section data-ff-reveal data-ff-spotlight data-ff-tilt>
      <h2>链上提案列表</h2>
      <ul id="item-list"></ul>
    </section>
  </main>
  <script type="module" src="/app.js"></script>
  <script type="module" src="/js/hero-globe.js"></script>
</body>
</html>`;
    fs.writeFileSync(path.join(motionWs, 'public/index.html'), richHtml, 'utf8');

    const { bootWorkspaceServer } = await import('../src/core/runtime-verifier.js');
    const booted = (await bootWorkspaceServer(motionWs, 'web'))!;
    expect(booted).toBeDefined();
    const baseUrl = booted.baseUrl;

    try {
      const cssRes = await fetch(`${baseUrl}/motion-kit.css`);
      expect(cssRes.status).toBe(200);
      const jsRes = await fetch(`${baseUrl}/motion-kit.js`, {
        headers: { 'accept-encoding': 'gzip' },
      });
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get('content-encoding')).toBe('gzip');
      expect(jsRes.headers.get('vary')).toBe('Accept-Encoding');
      const jsEtag = jsRes.headers.get('etag');
      expect(jsEtag).toBeTruthy();
      const cached304Res = await fetch(`${baseUrl}/motion-kit.js`, {
        headers: { 'if-none-match': jsEtag! },
      });
      expect(cached304Res.status).toBe(304);
      const webglRes = await fetch(`${baseUrl}/webgl-stage.js`);
      expect(webglRes.status).toBe(200);
      const glbRes = await fetch(`${baseUrl}/models/prism.glb`);
      expect(glbRes.status).toBe(200);
      expect(glbRes.headers.get('content-type')).toBe('model/gltf-binary');
      expect(Buffer.from(await glbRes.arrayBuffer()).equals(sampleGlbBytes)).toBe(true);
      const subJsRes = await fetch(`${baseUrl}/js/hero-globe.js`);
      expect(subJsRes.status).toBe(200);
      const traversalRes = await fetch(`${baseUrl}/%2e%2e/package.json`);
      expect([400, 404]).toContain(traversalRes.status);

      const browser = detectBrowserToolchain(true);
      if (browser.available && browser.executablePath) {
        const checks = await runRealWebBrowserChecks(motionWs, baseUrl);
        expect(checks.every((c) => c.passed)).toBe(true);
        const perfCheck = checks.find((c) => c.id === 'WEB_FRONTEND_PERF_BUDGET');
        expect(perfCheck?.passed).toBe(true);

        const runtimeMotionState = await withPlaywrightPage(
          { executablePath: browser.executablePath, viewport: { width: 1280, height: 800 } },
          async (page) => {
            await page.goto(`${baseUrl}/`, { waitUntil: 'load', timeout: 15_000 });
            await page.waitForFunction(
              () =>
                Number((window as unknown as { __springSettled?: number }).__springSettled ?? 0) >= 80 &&
                Boolean(document.querySelector('[data-ff-reveal]')?.classList.contains('is-revealed')) &&
                (document.getElementById('price-ticker')?.textContent ?? '').includes('$67,240.50'),
              { timeout: 3000 }
            ).catch(() => {});
            return page.evaluate(() => ({
              motionReady: document.documentElement.classList.contains('ff-motion-ready'),
              revealed: document.querySelector('[data-ff-reveal]')?.classList.contains('is-revealed') ?? false,
              globeRendered: ((document.getElementById('globe-canvas') as HTMLCanvasElement | null)?.width ?? 0) >= 260,
              rendererMode: document.getElementById('globe-canvas')?.dataset?.ffRenderer ?? '',
              springVal: Number((window as unknown as { __springSettled?: number }).__springSettled ?? 0),
              tickerText: document.getElementById('price-ticker')?.textContent ?? '',
              compactTickerText: document.getElementById('compact-ticker')?.textContent ?? '',
              latencyTickerText: document.getElementById('latency-ticker')?.textContent ?? '',
            }));
          }
        );

        expect(runtimeMotionState.globeRendered).toBe(true);
        expect(['webgl', 'canvas2d-fallback']).toContain(runtimeMotionState.rendererMode);
        expect(runtimeMotionState.revealed).toBe(true);
        expect(runtimeMotionState.springVal).toBeGreaterThanOrEqual(80);
        expect(runtimeMotionState.tickerText).toContain('$67,240.50');
        expect(runtimeMotionState.compactTickerText).toBe('$28.4B');
        expect(runtimeMotionState.latencyTickerText).toBe('86ms');
      }
    } finally {
      await booted.close();
    }
  });

  it('routes diverse domain requirements dynamically across curated style families, 3 quantitative design dials, and SSRF-safe reference URL extraction', async () => {
    const { selectDesignCandidates } = await import('../src/core/design-system.js');
    const {
      findFirstPublicHttpsReferenceUrl,
      resolveDynamicAestheticBlueprint,
    } = await import('../src/core/aesthetic-intelligence.js');

    const cryptoCands = selectDesignCandidates('纯web页面虚拟币官网，主要是官网风格、炫酷和动画效果', '虚拟币官网');
    expect(cryptoCands[0]!.id).toBe('obsidian-spatial');

    const erpCands = selectDesignCandidates('企业财务报销与账单对账统计报表台账系统', '财务对账后台');
    expect(erpCands[0]!.id).toBe('swiss-precision');

    const web3Bp = resolveDynamicAestheticBlueprint('虚拟币 Web3 品牌官网，炫酷 3D 动效');
    expect(web3Bp.family.id).toBe('obsidian-web3-liquidity');
    expect(web3Bp.dials.variance).toBeGreaterThanOrEqual(8);
    expect(web3Bp.dials.motion).toBeGreaterThanOrEqual(9);
    expect(web3Bp.promptBlock).toContain('Concentric Border Radius');

    const luxuryBp = resolveDynamicAestheticBlueprint('高奢香氛与建筑空间画册官网，极简留白');
    expect(luxuryBp.family.id).toBe('luxury-editorial-atelier');
    expect(luxuryBp.dials.density).toBeLessThanOrEqual(4);
    expect(luxuryBp.dials.motion).toBeLessThanOrEqual(6);

    const adminBp = resolveDynamicAestheticBlueprint('企业财务报销对账管理后台');
    expect(adminBp.family.id).toBe('swiss-precision-terminal');
    expect(adminBp.dials.variance).toBeLessThanOrEqual(3);
    expect(adminBp.dials.motion).toBeLessThanOrEqual(3);
    expect(adminBp.dials.density).toBeGreaterThanOrEqual(8);

    expect(findFirstPublicHttpsReferenceUrl('参考 https://linear.app/features 的视觉气质')).toBe(
      'https://linear.app/features'
    );
    expect(findFirstPublicHttpsReferenceUrl('内网地址 https://127.0.0.1:8443/admin')).toBeNull();
    expect(findFirstPublicHttpsReferenceUrl('局域网 https://192.168.1.10/ui')).toBeNull();
    expect(findFirstPublicHttpsReferenceUrl('本地 https://localhost:3000/')).toBeNull();
  });

  it('recovers from S5 revert_regression across rounds with salient episodic memory, exposes committed code to S5 reviewer, and verifies form-free showcase SPAs', async () => {
    const { buildAdversarialReviewPrompt } = await import('../src/core/code-reviewer.js');
    const { commitAll } = await import('../src/core/git.js');
    const { bootWorkspaceServer } = await import('../src/core/runtime-verifier.js');
    const { runRealWebBrowserChecks } = await import('../src/core/web-browser-verifier.js');

    // 1. S5 revert_regression rolls back bad Attempt #1 (including untracked file), injects salient L2_TEST failure, and succeeds on Attempt #2
    const root = makeTempDir('ff-s5-revert-heal-');
    const app = createForgeFlowServer({
      dbPath: path.join(root, 'ff.sqlite'),
      workspacesRoot: path.join(root, 'workspaces'),
    });
    const builtin = app.runners.get('builtin-sandbox');
    let seenS5Round2Memory = '';
    let leakedUntrackedExistsInRound2 = true;

    app.runners.register({
      info: {
        id: 's5-regress-then-heal',
        name: 'S5 Regress Then Heal Sim',
        kind: 'builtin',
        available: true,
        description: 'Regresses L2_TEST on S5 attempt 1, then fixes L3_E2E cleanly on attempt 2',
        detail: 'test',
      },
      async runTask(ctx) {
        const svcPath = path.join(ctx.workspacePath, 'src/service.mjs');
        const repoPath = path.join(ctx.workspacePath, 'src/repository.mjs');
        const leakedFile = path.join(ctx.workspacePath, 'src/untracked-bad-helper.mjs');
        if (
          ctx.stageId === 'S5_STAGE_VERIFY' &&
          ctx.role === 'repair-engineer' &&
          ctx.repairContext?.gateLayer === 'L3_E2E'
        ) {
          if (ctx.repairContext.attemptNo === 1) {
            // Break L2_TEST (repository createJob invariant tested in tests/acceptance.test.mjs) + create an untracked file
            const brokenL2 = fs
              .readFileSync(repoPath, 'utf8')
              .replace("status: 'queued'", "status: 'broken_l2'");
            fs.writeFileSync(repoPath, brokenL2, 'utf8');
            fs.writeFileSync(leakedFile, 'export const leaked = true;\n', 'utf8');
            return {
              summary: 'ROOT_CAUSE: Bad S5 patch #1 that accidentally broke L2 repository unit test',
              rootCause: 'Accidentally broke createJob status in repository.mjs',
              filesWritten: ['src/repository.mjs', 'src/untracked-bad-helper.mjs'],
              rawOutput: 'bad patch 1',
            };
          }
          seenS5Round2Memory = ctx.repairContext.previousAttemptsDigest ?? '';
          leakedUntrackedExistsInRound2 = fs.existsSync(leakedFile);
          const healed = fs
            .readFileSync(svcPath, 'utf8')
            .replace("'x-custom-tag': 'missing-nosniff',", "'x-content-type-options': 'nosniff',");
          fs.writeFileSync(svcPath, healed, 'utf8');
          return {
            summary: 'ROOT_CAUSE: Restored nosniff security header without touching L2 contracts',
            rootCause: 'Restored X-Content-Type-Options: nosniff cleanly',
            filesWritten: ['src/service.mjs'],
            rawOutput: 'clean patch 2',
          };
        }

        const res = await builtin.runTask(ctx);
        if (ctx.stageId === 'S4_BUILD_HEAL' && ctx.role === 'fullstack-coder' && fs.existsSync(svcPath)) {
          // Inject an S5-only DAST header defect that passes S4 unit tests
          const missingHeader = fs
            .readFileSync(svcPath, 'utf8')
            .replace("'x-content-type-options': 'nosniff',", "'x-custom-tag': 'missing-nosniff',");
          fs.writeFileSync(svcPath, missingHeader, 'utf8');
        }
        return res;
      },
    });

    try {
      const proj = app.orchestrator.createProject({
        name: 'S5 回滚续跑闭环测试',
        requirement: '测试 S5 门禁倒退自动回滚并进入第 2 轮根因修复成功',
        requestedProfileId: 'api-service',
        runnerId: 's5-regress-then-heal',
        maxRepairAttempts: 3,
        requireGate1: false,
        requireGate2: false,
      });
      const run = app.orchestrator.startRun(proj.id);
      await app.orchestrator.waitForRunIdle(run.id);

      const detail = app.orchestrator.getRunDetail(run.id)!;
      expect(detail.run.status, detail.run.errorMessage ?? '').toBe('completed');
      const s5Repairs = detail.repairs.filter((r) => r.sliceId === 'S5_VERIFY');
      expect(s5Repairs.length).toBe(2);
      expect(s5Repairs[0]!.loopVerdict).toBe('revert_regression');
      expect(s5Repairs[0]!.errorSummary).toContain('REVERTED revert_regression');
      expect(s5Repairs[1]!.passed).toBe(true);
      expect(leakedUntrackedExistsInRound2).toBe(false);
      expect(seenS5Round2Memory).toContain('REVERTED because patch regressed L2_TEST');

      // 2. Clean committed workspace still exposes real implementation source to S5 adversarial reviewer
      commitAll(proj.workspacePath, 'test: ensure clean tree');
      const reviewPrompt = buildAdversarialReviewPrompt(proj.workspacePath);
      expect(reviewPrompt).toContain('COMMITTED IMPLEMENTATION SNAPSHOT');
      expect(reviewPrompt).toContain('--- FILE: src/service.mjs ---');
    } finally {
      app.server.close();
      app.db.close();
    }

    // 3. Task-bound AC traceability + form-free brand showcase SPA with staggered [data-ff-reveal] cards
    const showcaseWs = makeTempDir('ff-showcase-spa-');
    const webProfile = getProfileById('web-fullstack')!;
    webProfile.scaffold(showcaseWs, {
      projectName: 'NovaChain Showcase',
      slug: 'novachain-showcase',
      requirement: '纯web页面即可，数据可以mock，主要是官网的风格，炫酷和动画效果',
    });
    fs.mkdirSync(path.join(showcaseWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(showcaseWs, '.pipeline/02-spec.md'),
      '# Spec\n- **AC-1**: build\n- **AC-2**: responsive\n- **AC-3**: bento\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(showcaseWs, '.pipeline/03-tasks.json'),
      JSON.stringify({
        tasks: [
          {
            id: 'slice-1',
            title: 'Brand showcase',
            acceptanceCriteria: ['AC-1: build', 'AC-2: responsive', 'AC-3: bento'],
            testFiles: ['tests/acceptance.test.mjs'],
          },
        ],
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(showcaseWs, 'tests/acceptance.test.mjs'),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('纯中文标题验收测试但已在 03-tasks.json 绑定 AC', () => { assert.equal(1, 1); });\n",
      'utf8'
    );
    // Replace homepage with a form-free showcase SPA containing 6 staggered [data-ff-reveal] Bento cards
    fs.writeFileSync(
      path.join(showcaseWs, 'public/index.html'),
      `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>NovaChain Showcase</title>
  <link rel="stylesheet" href="/styles.css">
  <link rel="stylesheet" href="/motion-kit.css">
</head>
<body>
  <main id="main" style="max-width:1120px;margin:0 auto;padding:32px 20px;">
    <section id="hero" data-ff-reveal style="padding:24px 0;">
      <h1 style="font-size:clamp(2rem,3.4vw,3rem);line-height:1.2;">在无光机房中，校准每一笔链上价格</h1>
      <p style="font-size:16px;line-height:1.65;">全息清算玻璃与零风险链上流动性模拟终端。</p>
      <div style="display:flex;gap:12px;margin-top:18px;">
        <input id="market-search" type="search" placeholder="搜索 NOVA / BTC" aria-label="搜索币种" style="min-height:44px;padding:0 12px;" />
        <button id="open-swap" type="button" data-ff-magnetic style="min-height:44px;padding:0 18px;">启动模拟兑换</button>
      </div>
    </section>
    <section id="bento" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px;margin-top:420px;">
      <article data-ff-reveal style="min-height:140px;padding:20px;border:1px solid #ccc;"><h2>零知识回执</h2><p>亚秒级批量结算管道验证签名。</p></article>
      <article data-ff-reveal style="min-height:140px;padding:20px;border:1px solid #ccc;"><h2>跨链清算桥</h2><p>十二条主流网络原子流动性路由。</p></article>
      <article data-ff-reveal style="min-height:140px;padding:20px;border:1px solid #ccc;"><h2>高频深度流</h2><p>实时聚合链上订单簿与滑点推演。</p></article>
      <article data-ff-reveal style="min-height:140px;padding:20px;border:1px solid #ccc;"><h2>节点质押池</h2><p>按季度合约节奏线性释放激励。</p></article>
      <article data-ff-reveal style="min-height:140px;padding:20px;border:1px solid #ccc;"><h2>风险隔离舱</h2><p>五秒内支持无损撤销模拟成交单。</p></article>
      <article data-ff-reveal style="min-height:140px;padding:20px;border:1px solid #ccc;"><h2>审计回溯链</h2><p>全链路保留可验证哈希状态快照。</p></article>
    </section>
  </main>
  <script type="module">
    import { initMotionKit } from '/motion-kit.js';
    initMotionKit();
  </script>
</body>
</html>`,
      'utf8'
    );

    const showcaseScore = evaluateWorkspaceQuality(showcaseWs, 'web');
    expect(showcaseScore.acCoveragePercent).toBe(100);
    expect(showcaseScore.missingAcIds).toEqual([]);

    const bootedShowcase = (await bootWorkspaceServer(showcaseWs, 'web'))!;
    try {
      const browser = detectBrowserToolchain(true);
      if (browser.available && browser.executablePath) {
        const checks = await runRealWebBrowserChecks(showcaseWs, bootedShowcase.baseUrl);
        for (const c of checks) {
          expect(c.passed, `${c.id}: ${c.detail}`).toBe(true);
        }
      }
    } finally {
      await bootedShowcase.close();
    }
  });

  it('parses AI thinking, live file-writing progress, file diffs, and folded retry notices cleanly without mid-word truncation', async () => {
    const { LiveStreamLogBuffer } = await import('../src/core/runners/llm-transport.js');
    const { parseActivityLog, isTransientRetryChunk, summarizeParsedActivity } = await import('../web/src/lib/log-parser.js');

    const chunks: string[] = [];
    const buf = new LiveStreamLogBuffer((chunk) => chunks.push(chunk));
    const longThought =
      'Work on the market panel toolbar is now in progress, covering search, tab-based filtering, sorting, and watch-only toggle functionality while keeping keyboard focus accessible across responsive breakpoints and avoiding any horizontal layout overflow on mobile screens.';
    buf.pushReasoning(`${longThought}\n`);
    buf.pushContent('<<<FILE: .pipeline/design-prototype.html>>>\n');
    buf.pushContent(`${'<div>line</div>\n'.repeat(160)}<<<END_FILE>>>\n`);
    buf.flush();

    const streamed = chunks.join('');
    expect(streamed).toContain('💭 思考：');
    expect(streamed).not.toContain('toggle funct…');
    expect(streamed).toContain('📄 正在编写文件：.pipeline/design-prototype.html');
    expect(streamed).toMatch(/📄 编写进度：\.pipeline\/design-prototype\.html（已生成 \d+ 行）/);

    expect(isTransientRetryChunk('[api-cn] Network/timeout error (fetch failed) — retrying (1/3) in 625ms...\n')).toBe(true);
    expect(isTransientRetryChunk('↻ 网络连接短暂波动 (fetch failed)，约 0.6s 后自动重连 (1/3)…\n')).toBe(true);
    expect(isTransientRetryChunk('Fatal: syntax error in src/app.ts\n')).toBe(false);

    const sampleLog = [
      '▶ 任务目标：构思定制视觉风格并生成原型',
      '  ↳ 模型引擎：ark-code-latest（火山方舟）',
      '🛠 启动多轮 Tool-Use Coding Agent 模式（按需读取文件、精准编辑与自检）',
      '[api-cn] Network/timeout error (fetch failed) — retrying (1/3) in 625ms...',
      '[api-cn] 单轮输出达到 max_tokens 上限，正在自动无缝续写 (1/2)...',
      '↻ 内容较长，已触发自动无缝续写 (2/2)…',
      '💭 思考：设计顶部导航栏与资产行情筛选区布局',
      '📄 正在编写文件：.pipeline/design-prototype.html',
      '📄 编写进度：.pipeline/design-prototype.html（已生成 300 行）',
      '✎ 已修改文件：.pipeline/design-prototype.html（+48 / -12 行 · 共 520 行 · 18.2 KB）',
      '✓ 阶段生成完成（耗时 24.3s · Token 1000 in / 800 out · $0.0150）',
    ].join('\n');

    const parsed = parseActivityLog(sampleLog);
    expect(parsed.hasStructured).toBe(true);
    expect(parsed.objective).toContain('构思定制视觉风格');
    expect(parsed.thoughts).toEqual(['设计顶部导航栏与资产行情筛选区布局']);
    expect(parsed.notices).toHaveLength(4);
    expect(parsed.notices[0]).toBe('启动多轮 Tool-Use Coding Agent 模式（按需读取文件、精准编辑与自检）');
    expect(/[\uD800-\uDFFF\uFFFD]/.test(parsed.notices[0]!)).toBe(false);
    expect(parsed.notices[1]).toContain('自动重试 (1/3)');
    expect(parsed.notices[2]).toContain('自动无缝续写 (1/2)');
    expect(parsed.notices[3]).toContain('自动无缝续写 (2/2)');

    // Verify tool-agent-loop run_check supports kind="syntax" without shell metacharacter rejections
    const { executeWorkspaceTool } = await import('../src/core/runners/tool-agent-loop.js');
    const toolWs = makeTempDir('ff-tool-check-');
    fs.writeFileSync(path.join(toolWs, 'ok.mjs'), 'export const x = 1;\n', 'utf8');
    const syntaxOut = await executeWorkspaceTool(toolWs, 'run_check', { kind: 'syntax', path: 'ok.mjs' }, {
      lockedFiles: new Set(), filesWritten: new Set(), skippedReadonlyFiles: new Set(),
    });
    expect(syntaxOut).toContain('OK (exit 0)');
    const blockedOut = await executeWorkspaceTool(toolWs, 'run_check', { command: 'node --check ok.mjs && echo hi' }, {
      lockedFiles: new Set(), filesWritten: new Set(), skippedReadonlyFiles: new Set(),
    });
    expect(blockedOut).toContain('BLOCKED:');
    expect(parsed.fileChanges).toHaveLength(1);
    expect(parsed.fileChanges[0]).toMatchObject({
      path: '.pipeline/design-prototype.html',
      kind: 'modified',
      added: 48,
      removed: 12,
    });
    expect(parsed.terminalLines).toHaveLength(0);
    expect(summarizeParsedActivity(parsed, false)).toBe('已修改 .pipeline/design-prototype.html (+48 / -12)');

    // Verify S2 visual polish prompt injects existing design-prototype.html for surgical SEARCH/REPLACE patching
    const { buildStagePrompt } = await import('../src/core/runners/cli-runner.js');
    const polishWs = makeTempDir('ff-s2-polish-prompt-');
    fs.mkdirSync(path.join(polishWs, '.pipeline'), { recursive: true });
    const existingHtml = `<!doctype html><html><head><title>NOVA</title></head><body><h1>NOVA</h1>${'<div>section</div>\n'.repeat(80)}</body></html>`;
    fs.writeFileSync(path.join(polishWs, '.pipeline/design-prototype.html'), existingHtml, 'utf8');
    const polishPrompt = buildStagePrompt({
      role: 'creative-director',
      stageId: 'S2_ARCH_DB',
      projectName: 'NOVA',
      slug: 'nova',
      requirement: '虚拟币官网',
      iterationNo: 1,
      profile: getProfileById('web-fullstack')!,
      workspacePath: polishWs,
      visualCritique: 'Fix 390px horizontal overflow in .market-row',
    });
    expect(polishPrompt).toContain('SURGICAL VISUAL POLISH PASS');
    expect(polishPrompt).toContain('SEARCH/REPLACE');
    expect(polishPrompt).toContain('Fix 390px horizontal overflow in .market-row');
    expect(polishPrompt).toContain('--- CURRENT ON-DISK FILE: .pipeline/design-prototype.html ---');
    expect(polishPrompt).toContain('<h1>NOVA</h1>');
  });

  it('normalizes snake_case / missing-testFiles 03-tasks.json, hardens computeTestLock, and preserves S3/S4 prompt contracts', async () => {
    const { loadNormalizedTaskSlices } = await import('../src/core/orchestration/task-slices.js');
    const { computeTestLock } = await import('../src/core/git.js');
    const { buildStagePrompt } = await import('../src/core/runners/cli-runner.js');

    const ws = makeTempDir('ff-s3-task-norm-');
    fs.mkdirSync(path.join(ws, '.pipeline'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'tests/acceptance'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'tests/acceptance.test.mjs'), 'import test from "node:test"; test("AC-1", () => {});\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'tests/acceptance/helpers.mjs'), 'export const ok = true;\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'tests/e2e-smoke.mjs'), 'console.log("smoke");\n', 'utf8');
    fs.writeFileSync(
      path.join(ws, '.pipeline/03-tasks.json'),
      JSON.stringify({
        test_command: 'node --test tests/acceptance.test.mjs',
        tasks: [
          {
            id: 'T01',
            title: 'Semantic Shell & Tokens',
            description: 'Build semantic page shell',
            files: ['public/index.html', 'public/styles.css'],
            acceptance_criteria: ['AC-1: single H1 and skip link', 'AC-2: zero CDN'],
          },
          {
            id: 'T02',
            title: 'Domain & API',
            description: 'Pure domain rules',
            files: ['src/domain.mjs'],
            acceptance_criteria: ['AC-3: filterMarkets works'],
          },
        ],
      }),
      'utf8'
    );

    const slices = loadNormalizedTaskSlices(ws);
    expect(slices).toHaveLength(2);
    expect(slices[0]!.scope).toBe('frontend');
    expect(slices[1]!.scope).toBe('backend');
    expect(slices[0]!.acceptanceCriteria).toEqual(['AC-1: single H1 and skip link', 'AC-2: zero CDN']);
    expect(slices[0]!.testFiles).toContain('tests/acceptance.test.mjs');
    expect(slices[0]!.testFiles).toContain('tests/acceptance/helpers.mjs');
    expect(slices[0]!.testFiles).not.toContain('tests/e2e-smoke.mjs');

    // computeTestLock must safely ignore undefined/empty values and block path traversal
    const lock = computeTestLock(ws, [undefined as unknown as string, '', ...slices[0]!.testFiles]);
    expect(Object.keys(lock.files).sort()).toEqual(['tests/acceptance.test.mjs', 'tests/acceptance/helpers.mjs']);
    expect(() => computeTestLock(ws, ['../outside.mjs'])).toThrow(/Invalid locked test file path/);

    // S3 prompt must specify the exact 03-tasks.json schema; S4 repair prompt must declare locked test files & ROOT_CAUSE
    const s3Prompt = buildStagePrompt({
      role: 'qa-engineer',
      stageId: 'S3_TASKS_TESTS',
      projectName: 'NEXA',
      slug: 'nexa',
      requirement: '虚拟币官网',
      iterationNo: 1,
      profile: getProfileById('web-fullstack')!,
      workspacePath: ws,
    });
    expect(s3Prompt).toContain('"testFiles": ["tests/acceptance.test.mjs"]');
    expect(s3Prompt).toContain('"acceptanceCriteria"');

    const repairPrompt = buildStagePrompt({
      role: 'repair-engineer',
      stageId: 'S4_BUILD_HEAL',
      projectName: 'NEXA',
      slug: 'nexa',
      requirement: '虚拟币官网',
      iterationNo: 1,
      profile: getProfileById('web-fullstack')!,
      workspacePath: ws,
      repairContext: {
        attemptNo: 1,
        gateLayer: 'L2_TEST',
        errorFingerprint: 'err-1',
        errorOutput: 'AssertionError: expected 200',
        lockedTestFiles: ['tests/acceptance.test.mjs'],
      },
    });
    expect(repairPrompt).toContain('LOCKED TEST FILES (DO NOT EDIT): tests/acceptance.test.mjs');
    expect(repairPrompt).toContain('ROOT_CAUSE:');
  });

  it('enforces S3 stage deliverable contracts, guides tool-loop completion, detects truncated tool args, seamlessly completes missing files, and salvages plain markdown reports', async () => {
    const { inspectMissingStageDeliverables, salvagePlainMarkdownReportForStage } = await import(
      '../src/core/orchestration/stage-contracts.js'
    );
    const { runToolUseCodingLoop } = await import('../src/core/runners/tool-agent-loop.js');
    const { DirectApiAgentRunner } = await import('../src/core/runners/api-runner.js');
    const { buildStagePrompt } = await import('../src/core/runners/cli-runner.js');

    const profile = getProfileById('web-fullstack')!;

    // 1. inspectMissingStageDeliverables detects missing tests/acceptance.test.mjs (matching app-13d7)
    const s3Ws = makeTempDir('ff-s3-contract-');
    fs.mkdirSync(path.join(s3Ws, '.pipeline'), { recursive: true });
    fs.writeFileSync(path.join(s3Ws, '.pipeline/02-spec.md'), '# Spec\n- AC-1: Works cleanly\n', 'utf8');
    fs.mkdirSync(path.join(s3Ws, 'public'), { recursive: true });
    fs.mkdirSync(path.join(s3Ws, 'src'), { recursive: true });
    fs.writeFileSync(path.join(s3Ws, 'public/index.html'), '<!doctype html><html><body><h1 id="hero-title">ORBIT</h1></body></html>', 'utf8');
    fs.writeFileSync(path.join(s3Ws, 'src/domain.mjs'), 'export function listAssets() { return []; }\n', 'utf8');
    fs.writeFileSync(
      path.join(s3Ws, '.pipeline/03-tasks.json'),
      JSON.stringify({
        tasks: [
          {
            id: 'SLICE-1',
            title: 'Core UI',
            scope: 'frontend',
            description: 'Build UI',
            acceptanceCriteria: ['AC-1: hero visible'],
            testFiles: ['tests/acceptance.test.mjs'],
          },
        ],
      }),
      'utf8'
    );

    expect(
      inspectMissingStageDeliverables({
        stageId: 'S3_TASKS_TESTS',
        role: 'qa-engineer',
        workspacePath: s3Ws,
        profile,
      })
    ).toEqual(['tests/acceptance.test.mjs']);

    // Compact S3 prompt includes core spec + DOM anchor + repoMap
    const compactPrompt = buildStagePrompt(
      {
        role: 'qa-engineer',
        stageId: 'S3_TASKS_TESTS',
        projectName: 'ORBIT',
        slug: 'orbit',
        requirement: '虚拟币官网',
        iterationNo: 1,
        profile,
        workspacePath: s3Ws,
      },
      { includeWorkspaceSnapshot: 'compact' }
    );
    expect(compactPrompt).toContain('hero-title');
    expect(compactPrompt).toContain('AC-1: Works cleanly');
    expect(compactPrompt).toContain('REPO MAP:');

    fs.mkdirSync(path.join(s3Ws, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(s3Ws, 'tests/acceptance.test.mjs'), 'import test from "node:test"; test("AC-1", () => {});\n', 'utf8');
    expect(
      inspectMissingStageDeliverables({
        stageId: 'S3_TASKS_TESTS',
        role: 'qa-engineer',
        workspacePath: s3Ws,
        profile,
      })
    ).toEqual([]);

    // Brownfield repo permits testFiles: [] when no legacy tests exist
    const bfWs = makeTempDir('ff-s3-brownfield-');
    fs.mkdirSync(path.join(bfWs, '.pipeline'), { recursive: true });
    fs.writeFileSync(
      path.join(bfWs, '.pipeline/brownfield-baseline.json'),
      JSON.stringify({ isBrownfield: true, baseCommitSha: 'abc', detectedStack: 'node', detectedCommands: {}, recordedAt: new Date().toISOString() }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(bfWs, '.pipeline/03-tasks.json'),
      JSON.stringify({
        tasks: [{ id: 'BF-1', title: 'Update', scope: 'backend', description: 'Patch', acceptanceCriteria: ['AC-1'], testFiles: [] }],
      }),
      'utf8'
    );
    expect(
      inspectMissingStageDeliverables({
        stageId: 'S3_TASKS_TESTS',
        role: 'qa-engineer',
        workspacePath: bfWs,
        profile,
      })
    ).toEqual([]);

    // 2. runToolUseCodingLoop enforces checkMissingDeliverables & handles truncated tool arguments
    const loopWs = makeTempDir('ff-tool-contract-loop-');
    let loopTurn = 0;
    const seenToolBodies: string[] = [];
    const contractServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      seenToolBodies.push(bodyStr);
      loopTurn += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (loopTurn === 1) {
        // Return truncated JSON args for write_file
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'write_file', arguments: '{"path":"tests/acceptance.test.mjs","content":"cut off' } }],
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 40 },
          })
        );
      } else if (loopTurn === 2) {
        // Write only 03-tasks.json declaring tests/acceptance.test.mjs
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      id: 'tc2',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          path: '.pipeline/03-tasks.json',
                          content: JSON.stringify({
                            tasks: [{ id: 'S1', title: 'UI', scope: 'frontend', description: 'UI', acceptanceCriteria: ['AC-1'], testFiles: ['tests/acceptance.test.mjs'] }],
                          }),
                        }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 50 },
          })
        );
      } else if (loopTurn === 3) {
        // Try to finish early WITHOUT creating tests/acceptance.test.mjs
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'SUMMARY: Done with tasks.' } }],
            usage: { prompt_tokens: 130, completion_tokens: 20 },
          })
        );
      } else {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      id: 'tc3',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          path: 'tests/acceptance.test.mjs',
                          content: 'import test from "node:test"; test("AC-1", () => {});\n',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 140, completion_tokens: 30 },
          })
        );
      }
    });
    await new Promise<void>((r) => contractServer.listen(0, '127.0.0.1', r));
    try {
      const addr = contractServer.address() as { port: number };
      const loopRes = await runToolUseCodingLoop({
        protocol: 'openai',
        apiKey: 'test-key',
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        model: 'mock-model',
        systemPrompt: '',
        userPrompt: 'Create tasks and tests',
        workspacePath: loopWs,
        lockedFiles: new Set(),
        maxTurns: 4,
        checkMissingDeliverables: () =>
          inspectMissingStageDeliverables({
            stageId: 'S3_TASKS_TESTS',
            role: 'qa-engineer',
            workspacePath: loopWs,
            profile,
          }),
      });
      expect(seenToolBodies[1]).toContain('truncated or invalid');
      expect(seenToolBodies[3]).toContain('[SYSTEM CONTRACT CHECK]');
      expect(loopRes.completed).toBe(true);
      expect(loopRes.filesWritten).toContain('.pipeline/03-tasks.json');
      expect(loopRes.filesWritten).toContain('tests/acceptance.test.mjs');
    } finally {
      await new Promise<void>((r) => contractServer.close(() => r()));
    }

    // 3. DirectApiAgentRunner seamlessly falls through to targeted single-shot completion when tool loop hits maxTurns with missing deliverables
    const runnerWs = makeTempDir('ff-api-targeted-completion-');
    fs.mkdirSync(path.join(runnerWs, '.pipeline'), { recursive: true });
    let reqCount = 0;
    const prevMaxTurns = process.env.FORGEFLOW_TOOL_LOOP_MAX_TURNS;
    process.env.FORGEFLOW_TOOL_LOOP_MAX_TURNS = '2';
    const fallbackServer = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const ch of req) chunks.push(ch as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { tools?: unknown[]; messages?: Array<{ content?: string }> };
      reqCount += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (reqCount === 1 && Array.isArray(body.tools)) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  tool_calls: [
                    {
                      id: 't1',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          path: '.pipeline/03-tasks.json',
                          content: JSON.stringify({
                            tasks: [{ id: 'S1', title: 'UI', scope: 'frontend', description: 'UI', acceptanceCriteria: ['AC-1'], testFiles: ['tests/acceptance.test.mjs'] }],
                          }),
                        }),
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 50 },
          })
        );
      } else if (reqCount === 2 && Array.isArray(body.tools)) {
        // Still reading on turn 2 -> hits maxTurns=2 with tests/acceptance.test.mjs still missing!
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', tool_calls: [{ id: 't2', type: 'function', function: { name: 'list_files', arguments: '{}' } }] } }],
            usage: { prompt_tokens: 120, completion_tokens: 20 },
          })
        );
      } else {
        // Targeted single-shot completion request (must mention missing tests/acceptance.test.mjs)
        const promptText = JSON.stringify(body.messages ?? []);
        expect(promptText).toContain('[SYSTEM TARGETED COMPLETION]');
        expect(promptText).toContain('tests/acceptance.test.mjs');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'SUMMARY: Completed missing test\n<<<FILE: tests/acceptance.test.mjs>>>\nimport test from "node:test"; test("AC-1", () => {});\n<<<END_FILE>>>',
                },
              },
            ],
            usage: { prompt_tokens: 200, completion_tokens: 60 },
          })
        );
      }
    });
    await new Promise<void>((r) => fallbackServer.listen(0, '127.0.0.1', r));
    try {
      const addr = fallbackServer.address() as { port: number };
      const runner = new DirectApiAgentRunner({
        id: 'mock-openai',
        name: 'Mock OpenAI',
        provider: 'openai',
        envKey: '',
        defaultModel: 'mock-model',
        defaultBaseUrl: `http://127.0.0.1:${addr.port}/v1`,
        requiresApiKey: false,
      });
      const result = await runner.runTask({
        role: 'qa-engineer',
        stageId: 'S3_TASKS_TESTS',
        projectName: 'ORBIT',
        slug: 'orbit',
        requirement: '虚拟币官网',
        iterationNo: 1,
        profile,
        workspacePath: runnerWs,
      });
      expect(result.filesWritten).toContain('.pipeline/03-tasks.json');
      expect(result.filesWritten).toContain('tests/acceptance.test.mjs');
      expect(result.usage?.inputTokens).toBe(420);
      expect(result.usage?.outputTokens).toBe(130);
      expect(fs.existsSync(path.join(runnerWs, 'tests/acceptance.test.mjs'))).toBe(true);
    } finally {
      if (prevMaxTurns === undefined) delete process.env.FORGEFLOW_TOOL_LOOP_MAX_TURNS;
      else process.env.FORGEFLOW_TOOL_LOOP_MAX_TURNS = prevMaxTurns;
      await new Promise<void>((r) => fallbackServer.close(() => r()));
    }

    // 4. salvagePlainMarkdownReportForStage handles unwrapped Markdown in S5/S6
    const mdVerify = '# 预发验收报告\n\n- 全部 L1/L2/L3 自动化门禁、静态安全扫描、依赖审计与对抗式代码审查均已通过。\n- 性能实测 P95 < 120ms，首屏核心渲染与四态交互正常，安全头与 CSP 校验完整，允许上线放行。\n- 已核对 SHA-256 测试锁与端到端业务剧本一致性。';
    expect(salvagePlainMarkdownReportForStage('S5_STAGE_VERIFY', 'release-verifier', mdVerify)).toEqual({
      path: '.pipeline/04-verify.md',
      content: `${mdVerify}\n`,
    });
    expect(salvagePlainMarkdownReportForStage('S6_DEPLOY_VERIFY', 'release-verifier', mdVerify)).toEqual({
      path: '.pipeline/05-production.md',
      content: `${mdVerify}\n`,
    });
    expect(salvagePlainMarkdownReportForStage('S5_STAGE_VERIFY', 'release-verifier', '<<<FILE: x.js>>>code<<<END_FILE>>>')).toBeNull();
  });
});
