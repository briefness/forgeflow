import fs from 'node:fs';
import path from 'node:path';
import type { ScaffoldContext, StackProfile } from './types.js';

function writeFileEnsure(base: string, rel: string, content: string): string {
  const abs = path.join(base, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return rel;
}

export const webFullstackProfile: StackProfile = {
  id: 'web-fullstack',
  name: 'Web 全栈 + 数据库',
  targetType: 'web',
  tagline: '前后端一体化 Web 应用，内置数据库迁移、REST API、Playwright E2E 与 Docker 发布契约',
  stack: ['TypeScript', 'Node.js API', 'Vue 3 + Tailwind CSS', 'PostgreSQL / SQLite'],
  database: 'PostgreSQL 16 (生产) / SQLite (本地沙箱)',
  e2eTool: 'Playwright (无头浏览器 + 控制台/5xx 断言 + 截图)',
  deployTarget: 'Docker Compose / Cloud Container',
  matchKeywords: [
    '网站',
    'web',
    '后台',
    '管理',
    'saas',
    '看板',
    '商城',
    '博客',
    '门户',
    'dashboard',
    'crm',
    'erp',
    '系统',
  ],
  commands: {
    init: 'node -e "console.log(\'init-ready\')"',
    migrate: 'node scripts/migrate.mjs',
    typecheck: 'node --check src/server.mjs && node --check src/domain.mjs',
    test: 'node --test tests/acceptance.test.mjs',
    e2e: 'node tests/e2e-smoke.mjs',
    build: 'node scripts/build.mjs',
    deploy: 'node scripts/deploy-stage.mjs',
    healthcheck: 'node scripts/healthcheck.mjs',
  },
  scaffold(workspacePath: string, ctx: ScaffoldContext): string[] {
    const written: string[] = [];

    written.push(
      writeFileEnsure(
        workspacePath,
        'package.json',
        JSON.stringify(
          {
            name: ctx.slug,
            version: '0.1.0',
            private: true,
            type: 'module',
            scripts: {
              migrate: this.commands.migrate,
              typecheck: this.commands.typecheck,
              test: this.commands.test,
              e2e: this.commands.e2e,
              build: this.commands.build,
              start: 'node src/server.mjs',
            },
          },
          null,
          2
        ) + '\n'
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'docker-compose.yml',
        `services:
  db:
    image: postgres:16-alpine
    environment:
      POSTGRES_DB: ${ctx.slug.replace(/-/g, '_')}
      POSTGRES_USER: app
      POSTGRES_PASSWORD: app_dev_password
    ports:
      - "5432:5432"
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U app"]
      interval: 5s
      timeout: 5s
      retries: 5
  app:
    build: .
    environment:
      PORT: 3000
      DATABASE_URL: postgres://app:app_dev_password@db:5432/${ctx.slug.replace(/-/g, '_')}
    ports:
      - "3000:3000"
    depends_on:
      db:
        condition: service_healthy
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'migrations/001_init.sql',
        `-- Initial database schema generated for ${ctx.projectName}
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  item_id TEXT,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/migrate.mjs',
        `import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const dbPath = path.resolve(process.cwd(), 'data/app.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
const sql = fs.readFileSync(path.resolve(process.cwd(), 'migrations/001_init.sql'), 'utf8');
db.exec(sql);
db.close();
console.log('[migrate] Applied 001_init.sql to', dbPath);
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'src/domain.mjs',
        `import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function openAppDb(dbPath = path.resolve(process.cwd(), 'data/app.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
  const sql = fs.readFileSync(path.resolve(process.cwd(), 'migrations/001_init.sql'), 'utf8');
  db.exec(sql);
  return db;
}

export function createItem(db, title, payload = {}) {
  const cleanTitle = String(title ?? '').trim();
  if (!cleanTitle) {
    throw new Error('VALIDATION_ERROR: title is required');
  }
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  db.prepare(
    'INSERT INTO items (id, title, status, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, cleanTitle, 'active', JSON.stringify(payload), now, now);
  db.prepare('INSERT INTO audit_logs (id, item_id, action, created_at) VALUES (?, ?, ?, ?)').run(
    crypto.randomUUID(),
    id,
    'ITEM_CREATED',
    now
  );
  return { id, title: cleanTitle, status: 'active', payload, createdAt: now, updatedAt: now };
}

export function listItems(db) {
  return db
    .prepare('SELECT id, title, status, payload_json, created_at, updated_at FROM items ORDER BY created_at DESC')
    .all()
    .map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      payload: JSON.parse(row.payload_json || '{}'),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
}

export function getItem(db, id) {
  const row = db
    .prepare('SELECT id, title, status, payload_json, created_at, updated_at FROM items WHERE id = ?')
    .get(String(id ?? ''));
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    payload: JSON.parse(row.payload_json || '{}'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const ALLOWED_STATUSES = new Set(['active', 'in_progress', 'completed']);

export function updateItemStatus(db, id, status) {
  const nextStatus = String(status ?? '').trim();
  if (!ALLOWED_STATUSES.has(nextStatus)) {
    throw new Error('VALIDATION_ERROR: invalid status transition');
  }
  const existing = getItem(db, id);
  if (!existing) {
    throw new Error('NOT_FOUND: item does not exist');
  }
  const now = new Date().toISOString();
  db.prepare('UPDATE items SET status = ?, updated_at = ? WHERE id = ?').run(nextStatus, now, existing.id);
  db.prepare('INSERT INTO audit_logs (id, item_id, action, created_at) VALUES (?, ?, ?, ?)').run(
    crypto.randomUUID(),
    existing.id,
    \`STATUS_\${nextStatus.toUpperCase()}\`,
    now
  );
  return { ...existing, status: nextStatus, updatedAt: now };
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'src/server.mjs',
        `import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { openAppDb, createItem, listItems, getItem, updateItemStatus } from './domain.mjs';

const MAX_BODY_BYTES = 256 * 1024;
const SEC_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

function loadDesignStyles() {
  const tokenPath = path.resolve(process.cwd(), '.pipeline/design-tokens.css');
  const tokensCss = fs.existsSync(tokenPath)
    ? fs.readFileSync(tokenPath, 'utf8')
    : \`:root {
  --ff-color-primary: #1e3a5f;
  --ff-color-on-primary: #ffffff;
  --ff-color-accent: #0d9488;
  --ff-color-bg: #f6f6f4;
  --ff-color-surface: #ffffff;
  --ff-color-border: #e2e2dd;
  --ff-color-text: #18181b;
  --ff-color-text-muted: #52525b;
  --ff-radius: 10px;
  --ff-radius-inner: 6px;
  --ff-shadow: 0 1px 3px rgba(24,24,27,0.06);
  --ff-font-body: -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif;
  --ff-font-heading: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  --ff-duration-fast: 120ms;
  --ff-duration-base: 180ms;
  --ff-ease: cubic-bezier(0.2, 0, 0, 1);
  --ff-press-scale: 0.97;
}\`;
  return \`\${tokensCss}
*{box-sizing:border-box}
body{margin:0;font-family:var(--ff-font-body);background:var(--ff-color-bg);color:var(--ff-color-text);line-height:1.55;-webkit-font-smoothing:antialiased}
main{max-width:760px;margin:28px auto;padding:22px;background:var(--ff-color-surface);border:1px solid var(--ff-color-border);border-radius:var(--ff-radius);box-shadow:var(--ff-shadow)}
h1{font-family:var(--ff-font-heading);letter-spacing:-0.02em;margin:0 0 14px;font-size:22px}
form{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin:14px 0 18px}
label{font-size:12px;font-weight:600;color:var(--ff-color-text-muted);display:block;width:100%}
input{flex:1;min-width:200px;padding:9px 12px;border:1px solid var(--ff-color-border);border-radius:var(--ff-radius-inner);background:var(--ff-color-bg);color:var(--ff-color-text);font-size:14px}
button{padding:9px 16px;border:1px solid var(--ff-color-primary);border-radius:var(--ff-radius-inner);background:var(--ff-color-primary);color:var(--ff-color-on-primary);font-weight:600;font-size:14px;cursor:pointer;transition:transform var(--ff-duration-fast) var(--ff-ease),opacity var(--ff-duration-fast) var(--ff-ease)}
button:active{transform:scale(var(--ff-press-scale))}
input:focus-visible,button:focus-visible,a:focus-visible{outline:2px solid var(--ff-color-primary);outline-offset:2px}
ul{list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:8px}
li{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 14px;border:1px solid var(--ff-color-border);border-radius:var(--ff-radius-inner);background:var(--ff-color-bg);transition:border-color var(--ff-duration-fast) var(--ff-ease)}
li:hover{border-color:var(--ff-color-primary)}
.item-link,#back-link{color:var(--ff-color-text);font-weight:600;text-decoration:none}
.item-link:hover,#back-link:hover{color:var(--ff-color-primary);text-decoration:underline}
.item-status,#detail-status{font-size:12px;color:var(--ff-color-accent);font-weight:600;font-variant-numeric:tabular-nums}
#net-status,#detail-feedback{font-size:13px;color:var(--ff-color-accent);min-height:18px;margin-bottom:6px}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition-duration:0.01ms !important}}\`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendJson(res, status, data) {
  res.writeHead(status, { ...SEC_HEADERS, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

export function createAppServer(dbPath) {
  const db = openAppDb(dbPath);
  const safeTitle = escapeHtml(${JSON.stringify(ctx.projectName)});

  const server = http.createServer((req, res) => {
    req.on('error', () => {});
    const rawUrl = req.url || '/';
    if (rawUrl.includes('\\0') || /(?:^|[/\\\\])\\.\\.(?:[/\\\\]|$)|%2e%2e/i.test(rawUrl) || rawUrl.startsWith('/.env')) {
      return sendJson(res, 400, { error: 'Invalid request path' });
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');

    if (req.method === 'GET' && url.pathname === '/favicon.ico') {
      res.writeHead(204, SEC_HEADERS);
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: '${ctx.slug}' });
    }
    if (req.method === 'GET' && url.pathname === '/api/items') {
      return sendJson(res, 200, { items: listItems(db) });
    }
    const itemGetMatch = url.pathname.match(/^\\/api\\/items\\/([^/]+)$/);
    if (req.method === 'GET' && itemGetMatch) {
      const found = getItem(db, decodeURIComponent(itemGetMatch[1]));
      if (!found) return sendJson(res, 404, { error: 'Item not found' });
      return sendJson(res, 200, { item: found });
    }
    const itemStatusMatch = url.pathname.match(/^\\/api\\/items\\/([^/]+)\\/status$/);
    if (req.method === 'PATCH' && itemStatusMatch) {
      const chunks = [];
      let total = 0;
      let aborted = false;
      req.on('data', (chunk) => {
        if (aborted) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > MAX_BODY_BYTES) {
          aborted = true;
          sendJson(res, 413, { error: 'Payload too large' });
          req.destroy();
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (aborted || res.writableEnded) return;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          const updated = updateItemStatus(db, decodeURIComponent(itemStatusMatch[1]), parsed.status);
          sendJson(res, 200, { item: updated });
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Bad request';
          sendJson(res, msg.startsWith('NOT_FOUND') ? 404 : 400, { error: msg });
        }
      });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/items') {
      const chunks = [];
      let total = 0;
      let aborted = false;
      req.on('data', (chunk) => {
        if (aborted) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > MAX_BODY_BYTES) {
          aborted = true;
          sendJson(res, 413, { error: 'Payload too large' });
          req.destroy();
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (aborted || res.writableEnded) return;
        try {
          const raw = Buffer.concat(chunks).toString('utf8');
          const parsed = JSON.parse(raw || '{}');
          const item = createItem(db, parsed.title, parsed.payload);
          sendJson(res, 201, { item });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad request' });
        }
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const css = loadDesignStyles();
      res.writeHead(200, { ...SEC_HEADERS, 'content-type': 'text/html; charset=utf-8' });
      res.end(\`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>\${safeTitle}</title>
  <style>\${css}</style>
</head>
<body>
  <main>
    <h1>\${safeTitle}</h1>
    <div id="net-status" role="status" aria-live="polite"></div>
    <form id="item-form" action="/api/items" method="POST">
      <label for="item-title">标题</label>
      <input id="item-title" name="title" type="text" required maxlength="120" placeholder="输入记录标题" />
      <button id="submit-btn" type="submit">创建记录</button>
    </form>
    <ul id="item-list"></ul>
  </main>
  <script type="module">
    const form = document.getElementById('item-form');
    const input = document.getElementById('item-title');
    const btn = document.getElementById('submit-btn');
    const statusEl = document.getElementById('net-status');
    const listEl = document.getElementById('item-list');

    let loadSeq = 0;
    async function loadItems() {
      const seq = ++loadSeq;
      const res = await fetch('/api/items', { signal: AbortSignal.timeout(8000) });
      const data = await res.json();
      if (seq !== loadSeq) return;
      const nodes = (data.items || []).map((it) => {
        const li = document.createElement('li');
        const link = document.createElement('a');
        link.className = 'item-link';
        link.href = '/items/' + encodeURIComponent(it.id);
        link.textContent = it.title;
        const badge = document.createElement('span');
        badge.className = 'item-status';
        badge.textContent = ' [' + it.status + ']';
        li.append(link, badge);
        return li;
      });
      listEl.replaceChildren(...nodes);
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (btn.disabled) return;
      btn.disabled = true;
      statusEl.textContent = '';
      try {
        const res = await fetch('/api/items', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: input.value }),
          signal: AbortSignal.timeout(8000),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '提交失败');
        input.value = '';
        await loadItems();
      } catch (err) {
        statusEl.textContent = err instanceof Error ? err.message : '网络异常';
      } finally {
        btn.disabled = false;
      }
    });

    window.addEventListener('offline', () => { statusEl.textContent = '网络连接已断开'; });
    window.addEventListener('online', () => { statusEl.textContent = ''; loadItems(); });
    loadItems().catch(() => {});
  </script>
</body>
</html>\`);
      return;
    }

    const detailPageMatch = url.pathname.match(/^\\/items\\/([^/]+)$/);
    if (req.method === 'GET' && detailPageMatch) {
      const found = getItem(db, decodeURIComponent(detailPageMatch[1]));
      if (!found) {
        res.writeHead(404, { ...SEC_HEADERS, 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html lang="zh-CN"><body><main><h1>记录不存在</h1><a id="back-link" href="/">返回列表</a></main></body></html>');
        return;
      }
      const css = loadDesignStyles();
      res.writeHead(200, { ...SEC_HEADERS, 'content-type': 'text/html; charset=utf-8' });
      res.end(\`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>\${escapeHtml(found.title)} - \${safeTitle}</title>
  <style>\${css}</style>
</head>
<body>
  <main>
    <a id="back-link" href="/">返回列表</a>
    <h1 id="detail-title">\${escapeHtml(found.title)}</h1>
    <p>状态：<span id="detail-status">\${escapeHtml(found.status)}</span></p>
    <div id="detail-feedback" role="status" aria-live="polite"></div>
    <button id="btn-complete" type="button" data-item-id="\${escapeHtml(found.id)}">标记完成</button>
  </main>
  <script type="module">
    const btn = document.getElementById('btn-complete');
    const statusEl = document.getElementById('detail-status');
    const feedbackEl = document.getElementById('detail-feedback');
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      btn.disabled = true;
      try {
        const res = await fetch('/api/items/' + encodeURIComponent(btn.dataset.itemId) + '/status', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: 'completed' }),
          signal: AbortSignal.timeout(8000),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '更新状态失败');
        statusEl.textContent = data.item.status;
        feedbackEl.textContent = '状态已更新';
      } catch (err) {
        feedbackEl.textContent = err instanceof Error ? err.message : '网络异常';
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>\`);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });
  return { server, db };
}

if (import.meta.url === \`file://\${process.argv[1]}\`) {
  const port = Number(process.env.PORT || 3000);
  const { server } = createAppServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(\`[${ctx.slug}] listening on http://127.0.0.1:\${port}\`);
  });
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        '.pipeline/acceptance-scenarios.json',
        JSON.stringify(
          {
            version: 1,
            scenarios: [
              {
                id: 'web-business-journey',
                title: '端到端交互旅程：创建 → 路由跳转详情 → 点击状态流转 → 刷新持久化 → 返回列表',
                kind: 'browser',
                steps: [
                  { action: 'goto', path: '/', note: '打开应用首页' },
                  { action: 'fill', selector: '#item-title', value: '业务验收工单-{{uid}}', note: '填写新业务记录标题' },
                  { action: 'click', selector: '#submit-btn', note: '点击提交创建记录' },
                  { action: 'wait_for', selector: '#item-list', text: '业务验收工单-{{uid}}', note: '验证新记录渲染在列表' },
                  { action: 'click', selector: '#item-list a.item-link', note: '点击记录链接跳转详情页' },
                  { action: 'assert_url', includes: '/items/', note: '断言浏览器路由跳转到 /items/:id' },
                  { action: 'assert_text', selector: '#detail-title', text: '业务验收工单-{{uid}}', note: '断言详情页标题一致' },
                  { action: 'assert_text', selector: '#detail-status', text: 'active', note: '断言初始业务状态为 active' },
                  { action: 'click', selector: 'role=button[name="标记完成"]', note: '通过语义角色定位点击「标记完成」触发业务状态流转' },
                  { action: 'assert_text', selector: '#detail-status', text: 'completed', note: '断言状态流转为 completed' },
                  { action: 'screenshot', name: 'business-detail-completed', note: '留存状态流转完成截图' },
                  { action: 'reload', note: '强制刷新页面验证 SQLite 持久化' },
                  { action: 'assert_text', selector: '#detail-status', text: 'completed', note: '刷新后状态仍为 completed' },
                  { action: 'click', selector: 'role=link[name="返回列表"]', note: '通过语义角色定位点击返回列表链接' },
                  { action: 'assert_text', selector: '#item-list', text: 'completed', note: '返回列表后状态同步展示为 completed' },
                ],
              },
              {
                id: 'web-business-rules-api',
                title: '核心业务规则与边界约束：状态流转、非法状态拦截、空标题校验与 404 处理',
                kind: 'api',
                steps: [
                  {
                    action: 'api_assert',
                    method: 'POST',
                    path: '/api/items',
                    body: { title: '接口规则测试-{{uid}}' },
                    expectStatus: 201,
                    expectJsonContains: { 'item.status': 'active' },
                    saveJsonPath: { from: 'item.id', as: 'orderId' },
                    note: '创建业务记录并提取 ID',
                  },
                  {
                    action: 'api_assert',
                    method: 'PATCH',
                    path: '/api/items/{{orderId}}/status',
                    body: { status: 'completed' },
                    expectStatus: 200,
                    expectJsonContains: { 'item.status': 'completed' },
                    note: '合法状态流转 active -> completed',
                  },
                  {
                    action: 'api_assert',
                    method: 'GET',
                    path: '/api/items/{{orderId}}',
                    expectStatus: 200,
                    expectJsonContains: { 'item.status': 'completed' },
                    note: '回查持久化后的最新状态',
                  },
                  {
                    action: 'api_assert',
                    method: 'PATCH',
                    path: '/api/items/{{orderId}}/status',
                    body: { status: 'invalid_state' },
                    expectStatus: 400,
                    note: '拦截非法业务状态流转 (400)',
                  },
                  {
                    action: 'api_assert',
                    method: 'POST',
                    path: '/api/items',
                    body: { title: '   ' },
                    expectStatus: 400,
                    note: '拦截空白标题提交 (400)',
                  },
                  {
                    action: 'api_assert',
                    method: 'GET',
                    path: '/api/items/non-existent-record',
                    expectStatus: 404,
                    note: '不存在的资源返回 404',
                  },
                ],
              },
            ],
          },
          null,
          2
        ) + '\n'
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'tests/e2e-smoke.mjs',
        `import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.mjs';

const tmpDb = path.join(os.tmpdir(), \`ff-e2e-\${Date.now()}.sqlite\`);
const { server, db } = createAppServer(tmpDb);

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const base = \`http://127.0.0.1:\${port}\`;

try {
  const health = await fetch(\`\${base}/api/health\`).then((r) => r.json());
  assert.equal(health.ok, true);

  const createRes = await fetch(\`\${base}/api/items\`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Smoke Item' }),
  });
  assert.equal(createRes.status, 201);

  const list = await fetch(\`\${base}/api/items\`).then((r) => r.json());
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].title, 'Smoke Item');
  console.log('[e2e-smoke] PASSED health + create + list flow');
} finally {
  server.close();
  db.close();
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/build.mjs',
        `import fs from 'node:fs';
import path from 'node:path';
const out = path.resolve(process.cwd(), 'dist');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'build-manifest.json'), JSON.stringify({ builtAt: new Date().toISOString(), profile: 'web-fullstack' }, null, 2));
console.log('[build] Generated dist/build-manifest.json');
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/deploy-stage.mjs',
        `import fs from 'node:fs';
import path from 'node:path';
const out = path.resolve(process.cwd(), '.pipeline/staging-release.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ environment: 'staging', deployedAt: new Date().toISOString(), url: 'http://127.0.0.1:3000', status: 'live' }, null, 2));
console.log('[deploy-stage] Staged release artifact written');
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/healthcheck.mjs',
        `import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.mjs';

const manifest = path.resolve(process.cwd(), 'dist/build-manifest.json');
if (!fs.existsSync(manifest)) {
  console.error('[healthcheck] Missing build manifest');
  process.exit(1);
}

const probeDb = path.join(os.tmpdir(), \`ff-health-\${Date.now()}.sqlite\`);
const { server, db } = createAppServer(probeDb);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
try {
  const res = await fetch(\`http://127.0.0.1:\${port}/api/health\`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  console.log('[healthcheck] Live HTTP /api/health probe PASSED (200 OK)');
} finally {
  server.close();
  db.close();
  fs.rmSync(probeDb, { force: true });
}
`
      )
    );

    return written;
  },
};
