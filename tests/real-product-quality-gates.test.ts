import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectBloatedDependencies,
  detectCircularAndLayerViolations,
  detectFakeFrontendSubmit,
  evaluateWorkspaceQuality,
} from '../src/core/quality-gate.js';
import {
  detectApiRequestStorm,
  detectBrowserToolchain,
  runRealWebBrowserChecks,
} from '../src/core/web-browser-verifier.js';

function makeTmpDir(prefix = 'ff-real-prod-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function collectFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.isFile()) out.push(abs);
    }
  };
  walk(dir);
  return out;
}

describe('Zero-False-Positive Real Product Quality Gates', () => {
  it('detectFakeFrontendSubmit blocks setTimeout fake submit without network calls and skips static/demo apps', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'public'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'public/fake.js'),
        `document.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); setTimeout(() => showToast('ok'), 300); });`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(ws, 'public/real.js'),
        `document.querySelector('form').addEventListener('submit', async (e) => { e.preventDefault(); await fetch('/api/items', { method: 'POST' }); setTimeout(() => clearToast(), 300); });`,
        'utf8'
      );

      const files = collectFiles(ws);
      const blocked = detectFakeFrontendSubmit(ws, files, false);
      expect(blocked.map((i) => i.file)).toEqual(['public/fake.js']);
      expect(blocked[0]?.rule).toBe('FAKE_FRONTEND_SUBMIT');
      expect(detectFakeFrontendSubmit(ws, files, true)).toEqual([]);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('detectBloatedDependencies blocks moment/lodash on greenfield and downgrades on brownfield', () => {
    const ws = makeTmpDir();
    try {
      fs.writeFileSync(
        path.join(ws, 'package.json'),
        JSON.stringify({ name: 'demo', dependencies: { moment: '^2.30.0', lodash: '^4.17.21', zod: '^3.24.0' } }),
        'utf8'
      );
      const gf = detectBloatedDependencies(ws, false);
      expect(gf.filter((i) => i.severity === 'blocker')).toHaveLength(2);
      expect(gf.every((i) => i.rule === 'BLOATED_LEGACY_DEPENDENCY')).toBe(true);

      const bf = detectBloatedDependencies(ws, true);
      expect(bf.every((i) => i.severity === 'warning')).toBe(true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('detectCircularAndLayerViolations catches cycles and UI->DB imports while allowing clean layers', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'public'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'src/a.ts'), `import { b } from './b.js';\nexport const a = () => b();\n`, 'utf8');
      fs.writeFileSync(path.join(ws, 'src/b.ts'), `import { a } from './a.js';\nexport const b = () => a();\n`, 'utf8');
      fs.writeFileSync(path.join(ws, 'src/db.ts'), `export const db = {};\n`, 'utf8');
      fs.writeFileSync(path.join(ws, 'src/clean.ts'), `export const clean = 1;\n`, 'utf8');
      fs.writeFileSync(path.join(ws, 'public/app.js'), `import { db } from '../src/db.js';\nconsole.info(db);\n`, 'utf8');

      const issues = detectCircularAndLayerViolations(ws, collectFiles(ws), false);
      expect(issues.some((i) => i.rule === 'CIRCULAR_DEPENDENCY')).toBe(true);
      expect(issues.some((i) => i.rule === 'LAYER_BOUNDARY_VIOLATION' && i.file === 'public/app.js')).toBe(true);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('evaluateWorkspaceQuality applies graded explicit-any and frontend console.log rules', () => {
    const ws = makeTmpDir();
    try {
      fs.mkdirSync(path.join(ws, 'src/components'), { recursive: true });
      fs.writeFileSync(
        path.join(ws, 'src/bad-any.ts'),
        'export const f = (a: any, b: any, c: any) => [a, b, c];\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(ws, 'src/one-any.ts'),
        'export const g = (a: any) => a;\nconsole.log("server listening");\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(ws, 'src/components/view.ts'),
        'export function render() { console.log("debug"); }\n',
        'utf8'
      );

      const card = evaluateWorkspaceQuality(ws, 'api');
      expect(card.blockers.some((b) => b.rule === 'EXCESSIVE_EXPLICIT_ANY' && b.file === 'src/bad-any.ts')).toBe(true);
      expect(card.blockers.some((b) => b.file === 'src/one-any.ts')).toBe(false);
      expect(card.warnings.some((w) => w.rule === 'AVOID_EXPLICIT_ANY' && w.file === 'src/one-any.ts')).toBe(true);
      expect(card.warnings.some((w) => w.rule === 'RESIDUAL_FRONTEND_CONSOLE_LOG' && w.file === 'src/components/view.ts')).toBe(true);
      expect(card.warnings.some((w) => w.rule === 'RESIDUAL_FRONTEND_CONSOLE_LOG' && w.file === 'src/one-any.ts')).toBe(false);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });

  it('detectApiRequestStorm catches >=8 identical /api/* requests in 2s and ignores health/spread calls', () => {
    const base = 1000;
    const storm = Array.from({ length: 8 }, (_, i) => ({ method: 'GET', path: '/api/items', ts: base + i * 200 }));
    expect(detectApiRequestStorm(storm)).toHaveLength(1);
    expect(detectApiRequestStorm(storm.slice(0, 7))).toEqual([]);

    const health = Array.from({ length: 12 }, (_, i) => ({ method: 'GET', path: '/api/health', ts: base + i * 50 }));
    expect(detectApiRequestStorm(health)).toEqual([]);

    const spread = Array.from({ length: 8 }, (_, i) => ({ method: 'GET', path: '/api/items', ts: base + i * 400 }));
    expect(detectApiRequestStorm(spread)).toEqual([]);
  });

  it('Real Chrome S5: fails WEB_RELOAD_STATE_PERSISTENCE on in-memory fake array and passes on persisted backend', async () => {
    if (!detectBrowserToolchain(true).available) return;

    const serveHtml = (html: string, store?: string[]) =>
      new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
        const server = http.createServer((req, res) => {
          const url = req.url || '/';
          if (url === '/api/health') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end('{"ok":true}');
            return;
          }
          if (store && url === '/api/items' && req.method === 'GET') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ items: store }));
            return;
          }
          if (store && url === '/api/items' && req.method === 'POST') {
            let body = '';
            req.on('data', (c) => { body += c; });
            req.on('end', () => {
              const parsed = JSON.parse(body || '{}') as { name?: string };
              const existed = Boolean(parsed.name && store.includes(parsed.name));
              if (parsed.name && !existed) store.push(parsed.name);
              res.writeHead(existed ? 200 : 201, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ ok: true, idempotent: existed }));
            });
            return;
          }
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
          res.end(html);
        });
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          const port = typeof addr === 'object' && addr ? addr.port : 0;
          resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
        });
      });

    const ws = makeTmpDir();
    fs.mkdirSync(path.join(ws, 'migrations'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'migrations/001_init.sql'), 'CREATE TABLE items (id TEXT PRIMARY KEY, name TEXT NOT NULL);\n', 'utf8');
    let fakeSrv: http.Server | null = null;
    let realSrv: http.Server | null = null;
    try {
      const fakeHtml = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fake</title></head><body><main><h1>Fake Demo</h1><form id="f"><input type="text" required aria-label="name"><button type="submit">Add</button></form><ul id="l"></ul></main><script>
        const mem=[]; const f=document.getElementById('f'), i=f.querySelector('input'), l=document.getElementById('l');
        f.addEventListener('submit',(e)=>{e.preventDefault();mem.push(i.value);const li=document.createElement('li');li.textContent=i.value;l.appendChild(li);});
      </script></body></html>`;
      const f = await serveHtml(fakeHtml);
      fakeSrv = f.server;
      const fakeChecks = await runRealWebBrowserChecks(ws, f.baseUrl);
      const reloadFake = fakeChecks.find((c) => c.id === 'WEB_RELOAD_STATE_PERSISTENCE');
      expect(reloadFake?.passed).toBe(false);

      const store: string[] = [];
      const realHtml = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Real</title></head><body><main><h1>Real App</h1><form id="f"><input type="text" required aria-label="name"><button type="submit">Add</button></form><ul id="l"></ul></main><script>
        const f=document.getElementById('f'), i=f.querySelector('input'), b=f.querySelector('button'), l=document.getElementById('l');
        async function load(){const r=await fetch('/api/items');const d=await r.json();l.replaceChildren(...d.items.map((x)=>{const li=document.createElement('li');li.textContent=x;return li;}));}
        load();
        f.addEventListener('submit',async(e)=>{e.preventDefault();if(b.disabled)return;b.disabled=true;try{await fetch('/api/items',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:i.value})});await load();}finally{b.disabled=false;}});
      </script></body></html>`;
      const r = await serveHtml(realHtml, store);
      realSrv = r.server;
      const realChecks = await runRealWebBrowserChecks(ws, r.baseUrl);
      expect(realChecks.find((c) => c.id === 'WEB_RELOAD_STATE_PERSISTENCE')?.passed).toBe(true);
      expect(realChecks.find((c) => c.id === 'WEB_API_REQUEST_STORM_GUARD')?.passed).toBe(true);
      expect(realChecks.find((c) => c.id === 'WEB_BLACKBOX_BOUNDARY_QA')?.passed).toBe(true);
    } finally {
      fakeSrv?.close();
      realSrv?.close();
      fs.rmSync(ws, { recursive: true, force: true });
    }
  }, 30_000);
});
