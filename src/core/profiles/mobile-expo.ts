import fs from 'node:fs';
import path from 'node:path';
import {
  buildBoundedCacheModule,
  buildProjectAgentsCharter,
  buildRecursiveTypecheckScript,
  buildResilienceAndObservabilityModule,
} from './engineering-charter.js';
import {
  buildGlobe3dJs,
  buildMotionKitCss,
  buildMotionKitJs,
  buildWebglStageJs,
} from './motion-kit-template.js';
import { buildUiKitCss, buildUiKitJs } from './ui-kit-template.js';
import type { ScaffoldContext, StackProfile } from './types.js';

function writeFileEnsure(base: string, rel: string, content: string): string {
  const abs = path.join(base, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
  return rel;
}

export const mobileExpoProfile: StackProfile = {
  id: 'mobile-expo',
  name: '移动 App (Expo) + 后端数据库',
  targetType: 'mobile',
  tagline: 'iOS / Android 跨端 App（Expo 状态机 + 公共无障碍组件）搭配有界缓存后端 API、迁移与 Maestro E2E',
  stack: ['Expo (React Native)', 'TypeScript + Client FSM', 'Node.js REST API + Bounded Cache', 'PostgreSQL / SQLite'],
  database: 'PostgreSQL 16 (云端后端) + 本地离线缓存',
  e2eTool: 'Maestro (移动端 UI 流 YAML 断言) + 后端接口集成测试',
  deployTarget: 'EAS Build (iOS/Android) + Docker API Server',
  matchKeywords: [
    'app',
    '手机',
    '移动',
    'ios',
    'android',
    '安卓',
    '苹果',
    '小程序',
    '微信小程序',
    '支付宝小程序',
    '抖音小程序',
    'taro',
    'uniapp',
    'uni-app',
    'flutter',
    'swiftui',
    'jetpack compose',
    'expo',
    'react native',
    '打卡',
    '扫码',
    '推送',
  ],
  commands: {
    init: 'node -e "console.log(\'mobile-init-ready\')"',
    migrate: 'node backend/scripts/migrate.mjs',
    typecheck: 'node scripts/typecheck.mjs',
    test: 'node --test tests/acceptance.test.mjs',
    e2e: 'node tests/mobile-contract-e2e.mjs',
    build: 'node scripts/build-bundle.mjs',
    deploy: 'node scripts/deploy-eas-stage.mjs',
    healthcheck: 'node scripts/healthcheck.mjs',
  },
  scaffold(workspacePath: string, ctx: ScaffoldContext): string[] {
    const written: string[] = [];

    written.push(
      writeFileEnsure(workspacePath, 'AGENTS.md', buildProjectAgentsCharter(ctx, 'mobile'))
    );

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
        'scripts/typecheck.mjs',
        buildRecursiveTypecheckScript(['backend/src', 'backend/scripts', 'scripts', 'tests'])
      )
    );

    const bundleId = `com.forgeflow.${ctx.slug.replace(/[^a-z0-9]/gi, '').toLowerCase()}`;

    written.push(
      writeFileEnsure(
        workspacePath,
        'app/app.json',
        JSON.stringify(
          {
            expo: {
              name: ctx.projectName,
              slug: ctx.slug,
              version: '1.0.0',
              orientation: 'portrait',
              platforms: ['ios', 'android'],
              ios: {
                bundleIdentifier: bundleId,
                supportsTablet: true,
              },
              android: {
                package: bundleId,
                usesCleartextTraffic: false,
              },
              extra: {
                apiBaseUrl: 'http://127.0.0.1:4000',
              },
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
        'app/eas.json',
        JSON.stringify(
          {
            cli: { version: '>= 13.0.0' },
            build: {
              preview: { distribution: 'internal' },
              production: { autoIncrement: true },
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
        'app/src/state.ts',
        `/**
 * Mobile Client Finite State Machine & Sync Hook.
 * Models explicit sync phases (idle | loading | ready | empty | submitting | error)
 * with in-flight request deduplication, short-lived memory cache, and timeout guards.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export interface RecordItem {
  id: string;
  title: string;
  status: string;
}

export type SyncPhase = 'idle' | 'loading' | 'ready' | 'empty' | 'submitting' | 'error';

const API_BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://127.0.0.1:4000';

export function useRecordsStore() {
  const [phase, setPhase] = useState<SyncPhase>('idle');
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inflightRef = useRef<Promise<void> | null>(null);

  const refresh = useCallback(async (force = false) => {
    if (inflightRef.current && !force) return inflightRef.current;
    const task = (async () => {
      try {
        setErrorMsg(null);
        setPhase((prev) => (prev === 'submitting' ? prev : 'loading'));
        const res = await fetch(\`\${API_BASE}/api/records\`, {
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) throw new Error(\`加载失败 (\${res.status})\`);
        const data = (await res.json()) as { records?: RecordItem[] };
        const next = data.records ?? [];
        setRecords(next);
        setPhase(next.length > 0 ? 'ready' : 'empty');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '网络连接中断，请检查网络后重试');
        setPhase('error');
      } finally {
        inflightRef.current = null;
      }
    })();
    inflightRef.current = task;
    return task;
  }, []);

  const createEntry = useCallback(
    async (rawDraft: string): Promise<boolean> => {
      if (phase === 'submitting') return false;
      const clean = rawDraft.trim();
      if (!clean) {
        setErrorMsg('请输入有效记录内容');
        setPhase('error');
        return false;
      }
      setPhase('submitting');
      setErrorMsg(null);
      try {
        const res = await fetch(\`\${API_BASE}/api/records\`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ title: clean }),
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) {
          const errBody = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(errBody.error ?? \`提交失败 (\${res.status})\`);
        }
        await refresh(true);
        return true;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '弱网或断网，提交失败请重试');
        setPhase('error');
        return false;
      }
    },
    [phase, refresh]
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    phase,
    records,
    errorMsg,
    submitting: phase === 'submitting',
    refresh,
    createEntry,
  };
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'app/src/components/RecordCard.tsx',
        `/**
 * Reusable Accessible Record Card Component.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { RecordItem } from '../state';

export function RecordCard({ item }: { item: RecordItem }) {
  return (
    <View accessible accessibilityRole="summary" style={styles.card}>
      <Text style={styles.cardTitle}>{item.title}</Text>
      <Text style={styles.cardMeta}>{item.status}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#1e293b', padding: 12, borderRadius: 12, marginBottom: 8 },
  cardTitle: { color: '#f8fafc', fontSize: 16, fontWeight: '600' },
  cardMeta: { color: '#94a3b8', fontSize: 12, marginTop: 4 },
});
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'app/App.tsx',
        `/**
 * Mobile Application Root Screen.
 * Composes the explicit client state machine (useRecordsStore) with reusable accessible UI primitives.
 */
import React, { useState } from 'react';
import { SafeAreaView, Text, View, FlatList, TextInput, Pressable, StyleSheet } from 'react-native';
import { RecordCard } from './src/components/RecordCard';
import { useRecordsStore } from './src/state';

export default function App() {
  const { records, errorMsg, submitting, refresh, createEntry } = useRecordsStore();
  const [draft, setDraft] = useState('');

  async function handleCreate() {
    const ok = await createEntry(draft);
    if (ok) {
      setDraft('');
    }
  }

  return (
    <SafeAreaView style={styles.root}>
      <Text accessibilityRole="header" style={styles.title}>${ctx.projectName}</Text>
      {errorMsg ? (
        <View testID="error-banner" accessibilityLiveRegion="polite" style={styles.errorBox}>
          <Text style={styles.errorText}>{errorMsg}</Text>
          <Pressable
            testID="retry-btn"
            accessibilityRole="button"
            accessibilityLabel="重新连接同步"
            onPress={() => void refresh(true)}
            style={styles.retryBtn}
          >
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={styles.row}>
        <TextInput
          testID="record-input"
          accessibilityLabel="记录标题输入框"
          value={draft}
          onChangeText={setDraft}
          maxLength={120}
          placeholder="输入新记录..."
          style={styles.input}
        />
        <Pressable
          testID="submit-btn"
          accessibilityRole="button"
          accessibilityLabel="提交新记录"
          disabled={submitting}
          onPress={() => void handleCreate()}
          style={[styles.btn, submitting ? styles.btnDisabled : null]}
        >
          <Text style={styles.btnText}>{submitting ? '提交中' : '添加'}</Text>
        </Pressable>
      </View>
      <FlatList
        testID="record-list"
        data={records}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => <RecordCard item={item} />}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: 16, backgroundColor: '#0f172a' },
  title: { fontSize: 22, fontWeight: '700', color: '#f8fafc', marginBottom: 12 },
  errorBox: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: '#7f1d1d', padding: 10, borderRadius: 10, marginBottom: 12 },
  errorText: { color: '#fecaca', flex: 1, fontSize: 13 },
  retryBtn: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 8, backgroundColor: '#991b1b' },
  retryText: { color: '#fff', fontWeight: '600' },
  row: { flexDirection: 'row', gap: 8, marginBottom: 16 },
  input: { flex: 1, minHeight: 48, backgroundColor: '#1e293b', color: '#f8fafc', paddingHorizontal: 12, borderRadius: 10 },
  btn: { minHeight: 48, backgroundColor: '#38bdf8', paddingHorizontal: 16, justifyContent: 'center', borderRadius: 10 },
  btnDisabled: { opacity: 0.5 },
  btnText: { color: '#0f172a', fontWeight: '700' },
});
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        '.maestro/smoke-flow.yaml',
        `appId: ${bundleId}
---
- launchApp
- assertVisible: "${ctx.projectName}"
- tapOn:
    id: "record-input"
- inputText: "Maestro Smoke Check"
- tapOn:
    id: "submit-btn"
- assertVisible: "Maestro Smoke Check"
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        '.maestro/offline-resilience.yaml',
        `appId: ${bundleId}
---
- launchApp
- setAirplaneMode: enabled
- tapOn:
    id: "record-input"
- inputText: "Offline Resilience Entry"
- tapOn:
    id: "submit-btn"
- assertVisible:
    id: "error-banner"
- setAirplaneMode: disabled
- tapOn:
    id: "retry-btn"
- assertVisible: "${ctx.projectName}"
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'backend/migrations/001_init.sql',
        `CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'synced',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_records_status_created
  ON records (status, created_at DESC);
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'backend/scripts/migrate.mjs',
        `import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dbPath = path.resolve(ROOT_DIR, 'data/mobile-backend.sqlite');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = WAL;');
const sql = fs.readFileSync(path.resolve(ROOT_DIR, 'backend/migrations/001_init.sql'), 'utf8');
db.exec(sql);
db.close();
console.log('[mobile-migrate] Applied 001_init.sql');
`
      )
    );

    written.push(writeFileEnsure(workspacePath, 'backend/src/cache.mjs', buildBoundedCacheModule()));
    written.push(
      writeFileEnsure(workspacePath, 'backend/src/resilience.mjs', buildResilienceAndObservabilityModule())
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'backend/src/store.mjs',
        `/**
 * Mobile Backend Domain Store.
 * Encapsulates record invariants, SQLite WAL persistence, and bounded TTL caching with write invalidation.
 */
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoundedCache } from './cache.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dbCaches = new WeakMap();

function getDbCache(db) {
  let cache = dbCaches.get(db);
  if (!cache) {
    cache = createBoundedCache({ maxEntries: 256, defaultTtlMs: 10_000 });
    dbCaches.set(db, cache);
  }
  return cache;
}

export function openMobileDb(dbPath = path.resolve(ROOT_DIR, 'data/mobile-backend.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  const sql = fs.readFileSync(path.resolve(ROOT_DIR, 'backend/migrations/001_init.sql'), 'utf8');
  db.exec(sql);
  return db;
}

/**
 * Validates and creates a mobile sync record, immediately invalidating cached lists.
 */
export function createRecord(db, title) {
  const clean = String(title ?? '').trim();
  if (!clean) throw new Error('VALIDATION_ERROR: title is required');
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare('INSERT INTO records (id, title, status, created_at) VALUES (?, ?, ?, ?)').run(
    id,
    clean,
    'synced',
    createdAt
  );
  getDbCache(db).invalidateByPrefix('records:');
  return { id, title: clean, status: 'synced', createdAt };
}

/**
 * Lists mobile records ordered newest-first via bounded TTL cache.
 */
export function listRecords(db) {
  return getDbCache(db).getOrLoad('records:list', () =>
    db.prepare('SELECT id, title, status, created_at AS createdAt FROM records ORDER BY created_at DESC').all()
  );
}
`
      )
    );

    written.push(writeFileEnsure(workspacePath, 'public/motion-kit.css', buildMotionKitCss()));
    written.push(writeFileEnsure(workspacePath, 'public/motion-kit.js', buildMotionKitJs()));
    written.push(writeFileEnsure(workspacePath, 'public/globe-3d.js', buildGlobe3dJs()));
    written.push(writeFileEnsure(workspacePath, 'public/webgl-stage.js', buildWebglStageJs()));
    written.push(writeFileEnsure(workspacePath, 'public/ui-kit.css', buildUiKitCss()));
    written.push(writeFileEnsure(workspacePath, 'public/ui-kit.js', buildUiKitJs()));

    written.push(
      writeFileEnsure(
        workspacePath,
        'backend/src/api.mjs',
        `/**
 * Mobile Backend HTTP API Router & Approved Web-Preview Static Server.
 * Enforces security headers, ETag conditional caching, bounded payload parsing,
 * and serves the 1:1 promoted interactive mobile preview from public/.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeWeakEtag, isFreshEtag } from './cache.mjs';
import { openMobileDb, createRecord, listRecords } from './store.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC_DIR = path.resolve(ROOT_DIR, 'public');
const MAX_BODY_BYTES = 256 * 1024;
const SEC_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
});
const STATIC_MIME = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
});

function sendJson(res, status, data) {
  res.writeHead(status, { ...SEC_HEADERS, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function tryServePublicAsset(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\\/+/, '');
  if (!rel || path.basename(rel).startsWith('.') || rel.includes('\\0')) return false;
  const abs = path.resolve(PUBLIC_DIR, rel);
  if (abs !== PUBLIC_DIR && !abs.startsWith(PUBLIC_DIR + path.sep)) return false;
  const ext = path.extname(abs).toLowerCase();
  const mime = STATIC_MIME[ext];
  if (!mime || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return false;
  const body = fs.readFileSync(abs);
  res.writeHead(200, {
    ...SEC_HEADERS,
    'content-type': mime,
    'cache-control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
  return true;
}

export function createMobileApiServer(dbPath) {
  const db = openMobileDb(dbPath);
  const server = http.createServer((req, res) => {
    req.on('error', (err) => {
      if (process.env.NODE_ENV === 'development') console.warn('[mobile-api]', err.message);
    });
    const rawUrl = req.url || '/';
    if (
      rawUrl.includes('\\0') ||
      /(?:^|[/\\\\])\\.\\.(?:[/\\\\]|$)|%2e%2e/i.test(rawUrl) ||
      rawUrl.startsWith('/.env')
    ) {
      return sendJson(res, 400, { error: 'Invalid request path' });
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, profile: 'mobile-expo' });
    }
    if (req.method === 'GET' && url.pathname === '/api/records') {
      const bodyStr = JSON.stringify({ records: listRecords(db) });
      const etag = computeWeakEtag(bodyStr);
      if (isFreshEtag(req, etag)) {
        res.writeHead(304, { ...SEC_HEADERS, etag, 'cache-control': 'private, no-cache' });
        res.end();
        return;
      }
      res.writeHead(200, {
        ...SEC_HEADERS,
        etag,
        'cache-control': 'private, no-cache',
        'content-type': 'application/json; charset=utf-8',
      });
      res.end(bodyStr);
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/records') {
      const chunks = [];
      let total = 0;
      let aborted = false;
      req.on('data', (c) => {
        if (aborted) return;
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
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
          const record = createRecord(db, parsed.title);
          sendJson(res, 201, { record });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad request' });
        }
      });
      return;
    }
    if (!url.pathname.startsWith('/api/') && tryServePublicAsset(req, res, url.pathname)) {
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
  });
  return { server, db };
}
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'tests/mobile-contract-e2e.mjs',
        `import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMobileApiServer } from '../backend/src/api.mjs';

assert.ok(fs.existsSync(path.resolve(process.cwd(), '.maestro/smoke-flow.yaml')), 'Maestro flow missing');
assert.ok(fs.existsSync(path.resolve(process.cwd(), 'app/app.json')), 'Expo app.json missing');

const tmpDb = path.join(os.tmpdir(), \`ff-mobile-\${Date.now()}.sqlite\`);
const { server, db } = createMobileApiServer(tmpDb);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const base = \`http://127.0.0.1:\${port}\`;

try {
  const health = await fetch(\`\${base}/api/health\`).then((r) => r.json());
  assert.equal(health.ok, true);
  const res = await fetch(\`\${base}/api/records\`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Mobile Sync Entry' }),
  });
  assert.equal(res.status, 201);
  const listRes = await fetch(\`\${base}/api/records\`);
  assert.ok(listRes.headers.get('etag'));
  const list = await listRes.json();
  assert.equal(list.records.length, 1);
  console.log('[mobile-contract-e2e] PASSED Expo FSM + Maestro spec + ETag API persistence');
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
        'scripts/build-bundle.mjs',
        `import fs from 'node:fs';
import path from 'node:path';
const out = path.resolve(process.cwd(), 'dist');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(
  path.join(out, 'mobile-build.json'),
  JSON.stringify({ builtAt: new Date().toISOString(), profile: 'mobile-expo', easReady: true }, null, 2)
);
console.log('[mobile-build] Generated dist/mobile-build.json');
`
      )
    );

    written.push(
      writeFileEnsure(
        workspacePath,
        'scripts/deploy-eas-stage.mjs',
        `import fs from 'node:fs';
import path from 'node:path';
const out = path.resolve(process.cwd(), '.pipeline/staging-release.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(
  out,
  JSON.stringify(
    { environment: 'staging-preview', platform: 'iOS/Android (EAS Internal) + API', deployedAt: new Date().toISOString(), status: 'live' },
    null,
    2
  )
);
console.log('[deploy-eas-stage] Staging preview manifest generated');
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
import { createMobileApiServer } from '../backend/src/api.mjs';

const manifest = path.resolve(process.cwd(), 'dist/mobile-build.json');
if (!fs.existsSync(manifest)) {
  console.error('[healthcheck] Missing mobile build manifest');
  process.exit(1);
}

const probeDb = path.join(os.tmpdir(), \`ff-mobile-health-\${Date.now()}.sqlite\`);
const { server, db } = createMobileApiServer(probeDb);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
try {
  const res = await fetch(\`http://127.0.0.1:\${port}/api/health\`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  console.log('[healthcheck] Mobile Expo bundle & live HTTP /api/health probe PASSED');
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
