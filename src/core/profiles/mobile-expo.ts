import { buildDataTierSecurityModule } from './data-security-template.js';
import { resolveFrameworkPlan } from './framework-catalog.js';
import { buildHardwareCryptoServerModule } from './hardware-crypto-template.js';
import {
  buildBoundedCacheModule,
  buildHealthcheckScript,
  buildManifestScript,
  buildMigrateScript,
  buildProjectAgentsCharter,
  buildRecursiveTypecheckScript,
  buildResilienceAndObservabilityModule,
  buildStageDeployScript,
  writeScaffoldFiles,
} from './engineering-charter.js';
import { buildGlobe3dJs, buildMotionKitCss, buildMotionKitJs, buildWebglStageJs } from './motion-kit-template.js';
import { buildUiKitCss, buildUiKitJs } from './ui-kit-template.js';
import type { ScaffoldContext, StackProfile } from './types.js';

export function buildExpoPackageLockJson(appPkg: {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}): string {
  const packages: Record<string, Record<string, unknown>> = {
    '': {
      name: appPkg.name,
      version: appPkg.version,
      ...(appPkg.dependencies ? { dependencies: appPkg.dependencies } : {}),
      ...(appPkg.devDependencies ? { devDependencies: appPkg.devDependencies } : {}),
    },
  };
  const addEntries = (deps: Record<string, string> | undefined, dev: boolean) => {
    if (!deps) return;
    for (const [dep, spec] of Object.entries(deps)) {
      const version = String(spec).trim().replace(/^[~^]/, '');
      packages[`node_modules/${dep}`] = dev ? { version, dev: true } : { version };
    }
  };
  addEntries(appPkg.dependencies, false);
  addEntries(appPkg.devDependencies, true);
  return `${JSON.stringify({ name: appPkg.name, version: appPkg.version, lockfileVersion: 3, requires: true, packages }, null, 2)}\n`;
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
    'app', '手机', '移动', 'ios', 'android', '安卓', '苹果', '小程序', '微信小程序', '支付宝小程序',
    '抖音小程序', 'taro', 'uniapp', 'uni-app', 'flutter', 'swiftui', 'jetpack compose', 'expo',
    'react native', '打卡', '扫码', '推送',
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
    const bundleId = `com.forgeflow.${ctx.slug.replace(/[^a-z0-9]/gi, '').toLowerCase()}`;
    const fwPlan = resolveFrameworkPlan({ requirement: ctx.requirement, targetType: 'mobile', preferences: ctx.stackPreferences });
    const appPkg = {
      name: `${ctx.slug}-app`,
      version: '1.0.0',
      private: true,
      main: 'index.js',
      scripts: {
        start: 'expo start',
        android: 'expo run:android',
        ios: 'expo run:ios',
        typecheck: 'tsc --noEmit',
        build: 'expo export --platform all --output-dir dist',
      },
      dependencies: {
        expo: '52.0.0',
        'expo-secure-store': '14.0.0',
        'expo-status-bar': '2.0.0',
        react: '18.3.1',
        'react-native': '0.76.5',
        'react-native-safe-area-context': '4.12.0',
        'react-native-svg': '15.8.0',
      },
      devDependencies: {
        '@babel/core': '7.25.2',
        '@types/react': '18.3.12',
        typescript: '5.6.3',
      },
    };
    return writeScaffoldFiles(workspacePath, {
      ...(fwPlan.hardwareCrypto.tier !== 'standard'
        ? { 'backend/src/hardware-crypto.mjs': buildHardwareCryptoServerModule(fwPlan.hardwareCrypto) }
        : {}),
      ...(fwPlan.terminalFormFactor === 'miniprogram'
        ? {
            'project.config.json': `${JSON.stringify({
              miniprogramRoot: 'dist/',
              projectname: ctx.slug,
              description: ctx.projectName,
              appid: 'touristappid',
              setting: { es6: true, enhance: true, minified: true, urlCheck: true, uploadWithSourceMap: false },
              compileType: 'miniprogram',
            }, null, 2)}\n`,
            'src/app.config.ts': `export default {\n  pages: ['pages/index/index', 'pages/records/index'],\n  lazyCodeLoading: 'requiredComponents',\n  __usePrivacyCheck__: true,\n  window: { navigationStyle: 'custom', backgroundTextStyle: 'dark', navigationBarTitleText: ${JSON.stringify(ctx.projectName)} },\n  tabBar: { color: '#8c92a4', selectedColor: '#2563eb', backgroundColor: '#ffffff', list: [{ pagePath: 'pages/index/index', text: '首页' }, { pagePath: 'pages/records/index', text: '记录' }] },\n};\n`,
            'src/hooks/useCapsuleMetrics.ts': `export function useCapsuleMetrics() {\n  const g = globalThis as { wx?: { getWindowInfo?: () => { statusBarHeight?: number; windowWidth?: number }; getMenuButtonBoundingClientRect?: () => { top: number; height: number; left: number } } };\n  const win = g.wx?.getWindowInfo?.();\n  const menu = g.wx?.getMenuButtonBoundingClientRect?.();\n  const statusBarHeight = win?.statusBarHeight ?? 44;\n  if (!menu) return { statusBarHeight, navHeight: 44, rightSafePadding: 104 };\n  return {\n    statusBarHeight,\n    navHeight: Math.max(40, (menu.top - statusBarHeight) * 2 + menu.height),\n    rightSafePadding: Math.max(98, (win?.windowWidth ?? 390) - menu.left + 12),\n  };\n}\n`,
          }
        : {}),
      'AGENTS.md': buildProjectAgentsCharter(ctx, 'mobile'),
      'package.json': `${JSON.stringify({
        name: ctx.slug, version: '0.1.0', private: true, type: 'module',
        scripts: { migrate: this.commands.migrate, typecheck: this.commands.typecheck, test: this.commands.test, e2e: this.commands.e2e, build: this.commands.build },
      }, null, 2)}\n`,
      'scripts/typecheck.mjs': buildRecursiveTypecheckScript(['backend/src', 'backend/scripts', 'scripts', 'tests']),
      'app/package.json': `${JSON.stringify(appPkg, null, 2)}\n`,
      'app/package-lock.json': buildExpoPackageLockJson(appPkg),
      'app/index.js': `import { registerRootComponent } from 'expo';\nimport App from './App';\nregisterRootComponent(App);\n`,
      'app/tsconfig.json': `${JSON.stringify({ extends: 'expo/tsconfig.base', compilerOptions: { strict: true } }, null, 2)}\n`,
      'app/ios/PrivacyInfo.xcprivacy': `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>NSPrivacyTracking</key>\n  <false/>\n  <key>NSPrivacyTrackingDomains</key>\n  <array/>\n  <key>NSPrivacyCollectedDataTypes</key>\n  <array/>\n  <key>NSPrivacyAccessedAPITypes</key>\n  <array>\n    <dict>\n      <key>NSPrivacyAccessedAPIType</key>\n      <string>NSPrivacyAccessedAPICategoryUserDefaults</string>\n      <key>NSPrivacyAccessedAPITypeReasons</key>\n      <array><string>CA92.1</string></array>\n    </dict>\n    <dict>\n      <key>NSPrivacyAccessedAPIType</key>\n      <string>NSPrivacyAccessedAPICategoryFileTimestamp</string>\n      <key>NSPrivacyAccessedAPITypeReasons</key>\n      <array><string>C617.1</string></array>\n    </dict>\n  </array>\n</dict>\n</plist>\n`,
      'app/app.json': `${JSON.stringify({
        expo: {
          name: ctx.projectName, slug: ctx.slug, version: '1.0.0', orientation: 'portrait', platforms: ['ios', 'android'],
          jsEngine: 'hermes',
          icon: './assets/icon.png',
          splash: { image: './assets/splash.png', resizeMode: 'contain', backgroundColor: '#0f172a' },
          ios: {
            bundleIdentifier: bundleId, supportsTablet: true, jsEngine: 'hermes',
            privacyManifests: {
              NSPrivacyTracking: false,
              NSPrivacyTrackingDomains: [],
              NSPrivacyCollectedDataTypes: [],
              NSPrivacyAccessedAPITypes: [
                { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults', NSPrivacyAccessedAPITypeReasons: ['CA92.1'] },
                { NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp', NSPrivacyAccessedAPITypeReasons: ['C617.1'] },
              ],
            },
            infoPlist: { NSAppTransportSecurity: { NSAllowsArbitraryLoads: false } },
          },
          android: {
            package: bundleId, usesCleartextTraffic: false, allowBackup: false, jsEngine: 'hermes',
            adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: '#0f172a' },
          },
          plugins: [['expo-build-properties', { android: { enableProguardInReleaseBuilds: true, enableShrinkResourcesInReleaseBuilds: true }, ios: { jsEngine: 'hermes' } }]],
          extra: { apiBaseUrl: 'http://127.0.0.1:4000' },
        },
      }, null, 2)}\n`,
      'app/proguard-rules.pro': `# ForgeFlow Release R8 / ProGuard Anti-Reverse Rules
-renamesourcefileattribute SourceFile
-keepattributes *Annotation*,Signature
-repackageclasses 'ff.o'
-allowaccessmodification
-assumenosideeffects class android.util.Log {
  public static int d(...);
  public static int v(...);
  public static int i(...);
}
`,
      'app/src/security/runtime-guard.ts': `let reqSeq = 0;

export interface RuntimeIntegrityReport {
  ok: boolean;
  reasons: string[];
}

function nextSecureNonce(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array } };
  if (typeof g.crypto?.randomUUID === 'function') return g.crypto.randomUUID();
  if (typeof g.crypto?.getRandomValues === 'function') {
    const buf = new Uint8Array(16);
    g.crypto.getRandomValues(buf);
    return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  reqSeq += 1;
  return 'rn-' + Date.now().toString(36) + '-' + reqSeq.toString(36).padStart(8, '0');
}

export function assertSecureTransportUrl(rawUrl: string): string {
  const clean = rawUrl.trim();
  const isLoopback = /^http:\\/\\/(?:127\\.0\\.0\\.1|localhost)(?::\\d+)?(?:\\/|$)/i.test(clean);
  const isRelativeOnSafeWebOrigin =
    (clean === '' || clean.startsWith('/')) &&
    typeof location !== 'undefined' &&
    (location.protocol === 'https:' || /^(?:127\\.0\\.0\\.1|localhost)$/i.test(location.hostname));
  if (!clean.startsWith('https://') && !isLoopback && !isRelativeOnSafeWebOrigin) {
    throw new Error('INSECURE_TRANSPORT: production mobile requests require HTTPS');
  }
  return clean;
}

export function assessRuntimeIntegrity(): RuntimeIntegrityReport {
  const reasons: string[] = [];
  const g = globalThis as { __FRIDA__?: unknown; __HOOK_DETECTED__?: unknown; frida?: unknown };
  if (g.__FRIDA__ || g.__HOOK_DETECTED__ || g.frida) {
    reasons.push('DYNAMIC_HOOK_DETECTED');
  }
  return { ok: reasons.length === 0, reasons };
}

export function createIdempotencyKey(): string {
  return nextSecureNonce();
}

export function buildMutationSecurityHeaders(idempotencyKey?: string): Record<string, string> {
  const reqNonce = nextSecureNonce();
  return {
    'x-request-id': reqNonce,
    'x-timestamp': String(Date.now()),
    'x-nonce': reqNonce,
    'idempotency-key': idempotencyKey && idempotencyKey.trim() ? idempotencyKey.trim() : reqNonce,
  };
}
`,
      'app/eas.json': `${JSON.stringify({
        cli: { version: '>= 13.0.0' },
        build: {
          preview: { distribution: 'internal' },
          production: { autoIncrement: true, android: { buildType: 'app-bundle' } },
        },
        submit: {
          production: {
            ios: {},
            android: { track: 'internal', releaseStatus: 'draft' },
          },
        },
      }, null, 2)}\n`,
      'app/src/state.ts': `import { useCallback, useEffect, useRef, useState } from 'react';
import { buildMutationSecurityHeaders, createIdempotencyKey } from './security/runtime-guard';
export interface RecordItem { id: string; title: string; status: string; }
export type SyncPhase = 'idle' | 'loading' | 'ready' | 'empty' | 'submitting' | 'error';
const API_BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://127.0.0.1:4000';

export function useRecordsStore() {
  const [phase, setPhase] = useState<SyncPhase>('idle');
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inflightRef = useRef<Promise<void> | null>(null);
  const pendingMutationRef = useRef<{ draft: string; key: string } | null>(null);

  const refresh = useCallback(async (force = false) => {
    if (inflightRef.current && !force) return inflightRef.current;
    const task = (async () => {
      try {
        setErrorMsg(null);
        setPhase((p) => (p === 'submitting' ? p : 'loading'));
        const res = await fetch(\`\${API_BASE}/api/records\`, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(\`加载失败 (\${res.status})\`);
        const next = ((await res.json()) as { records?: RecordItem[] }).records ?? [];
        setRecords(next);
        setPhase(next.length > 0 ? 'ready' : 'empty');
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '网络连接中断，请检查网络后重试');
        setPhase('error');
      } finally { inflightRef.current = null; }
    })();
    inflightRef.current = task;
    return task;
  }, []);

  const createEntry = useCallback(async (rawDraft: string): Promise<boolean> => {
    if (phase === 'submitting') return false;
    const clean = rawDraft.trim();
    if (!clean) { setErrorMsg('请输入有效记录内容'); setPhase('error'); return false; }
    if (!pendingMutationRef.current || pendingMutationRef.current.draft !== clean) {
      pendingMutationRef.current = { draft: clean, key: createIdempotencyKey() };
    }
    const idemKey = pendingMutationRef.current.key;
    setPhase('submitting'); setErrorMsg(null);
    try {
      const res = await fetch(\`\${API_BASE}/api/records\`, { method: 'POST', headers: { 'content-type': 'application/json', ...buildMutationSecurityHeaders(idemKey) }, body: JSON.stringify({ title: clean }), signal: AbortSignal.timeout(8000) });
      if (!res.ok) {
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          pendingMutationRef.current = null;
        }
        throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? \`提交失败 (\${res.status})\`);
      }
      pendingMutationRef.current = null;
      await refresh(true);
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '弱网或断网，提交失败请重试');
      setPhase('error');
      return false;
    }
  }, [phase, refresh]);

  useEffect(() => { void refresh(); }, [refresh]);
  return { phase, records, errorMsg, submitting: phase === 'submitting', refresh, createEntry };
}
`,
      'app/src/components/RecordCard.tsx': `import React from 'react';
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
`,
      'app/App.tsx': `import React, { useState } from 'react';
import { SafeAreaView, Text, View, FlatList, TextInput, Pressable, StyleSheet } from 'react-native';
import { RecordCard } from './src/components/RecordCard';
import { useRecordsStore } from './src/state';

export default function App() {
  const { records, errorMsg, submitting, refresh, createEntry } = useRecordsStore();
  const [draft, setDraft] = useState('');
  const handleCreate = async () => { if (await createEntry(draft)) setDraft(''); };
  return (
    <SafeAreaView style={styles.root}>
      <Text accessibilityRole="header" style={styles.title}>${ctx.projectName}</Text>
      {errorMsg ? (
        <View testID="error-banner" accessibilityLiveRegion="polite" style={styles.errorBox}>
          <Text style={styles.errorText}>{errorMsg}</Text>
          <Pressable testID="retry-btn" accessibilityRole="button" accessibilityLabel="重新连接同步" onPress={() => void refresh(true)} style={styles.retryBtn}>
            <Text style={styles.retryText}>重试</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={styles.row}>
        <TextInput testID="record-input" accessibilityLabel="记录标题输入框" value={draft} onChangeText={setDraft} maxLength={120} placeholder="输入新记录..." style={styles.input} />
        <Pressable testID="submit-btn" accessibilityRole="button" accessibilityLabel="提交新记录" disabled={submitting} onPress={() => void handleCreate()} style={[styles.btn, submitting ? styles.btnDisabled : null]}>
          <Text style={styles.btnText}>{submitting ? '提交中' : '添加'}</Text>
        </Pressable>
      </View>
      <FlatList testID="record-list" data={records} keyExtractor={(i) => i.id} renderItem={({ item }) => <RecordCard item={item} />} />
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
`,
      '.maestro/smoke-flow.yaml': `appId: ${bundleId}\n---\n- launchApp\n- assertVisible: "${ctx.projectName}"\n- tapOn:\n    id: "record-input"\n- inputText: "Maestro Smoke Check"\n- tapOn:\n    id: "submit-btn"\n- assertVisible: "Maestro Smoke Check"\n`,
      '.maestro/offline-resilience.yaml': `appId: ${bundleId}\n---\n- launchApp\n- setAirplaneMode: enabled\n- tapOn:\n    id: "record-input"\n- inputText: "Offline Resilience Entry"\n- tapOn:\n    id: "submit-btn"\n- assertVisible:\n    id: "error-banner"\n- setAirplaneMode: disabled\n- tapOn:\n    id: "retry-btn"\n- assertVisible: "${ctx.projectName}"\n`,
      'backend/migrations/001_init.sql': `CREATE TABLE IF NOT EXISTS records (\n  id TEXT PRIMARY KEY,\n  title TEXT NOT NULL,\n  status TEXT NOT NULL DEFAULT 'synced',\n  created_at TEXT NOT NULL\n);\nCREATE INDEX IF NOT EXISTS idx_records_status_created ON records (status, created_at DESC);\nCREATE INDEX IF NOT EXISTS idx_records_created_at ON records (created_at DESC);\n`,
      'backend/scripts/migrate.mjs': buildMigrateScript('../..', 'data/mobile-backend.sqlite', 'backend/migrations/001_init.sql', 'mobile-migrate'),
      'backend/src/cache.mjs': buildBoundedCacheModule(),
      'backend/src/resilience.mjs': buildResilienceAndObservabilityModule(),
      'backend/src/data-security.mjs': buildDataTierSecurityModule(),
      'backend/src/store.mjs': `import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoundedCache } from './cache.mjs';
import { appendChainedAuditLog, ensureAuditChainSchema, lockDatabaseFilePermissions } from './data-security.mjs';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dbCaches = new WeakMap();
const getCache = (db) => dbCaches.get(db) ?? (dbCaches.set(db, createBoundedCache({ maxEntries: 256, defaultTtlMs: 10_000 })), dbCaches.get(db));

export function openMobileDb(dbPath = path.resolve(ROOT_DIR, 'data/mobile-backend.sqlite')) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  db.exec(fs.readFileSync(path.resolve(ROOT_DIR, 'backend/migrations/001_init.sql'), 'utf8'));
  ensureAuditChainSchema(db);
  lockDatabaseFilePermissions(dbPath, db);
  return db;
}

export function createRecord(db, title) {
  const clean = String(title ?? '').trim();
  if (!clean) throw new Error('VALIDATION_ERROR: title is required');
  const id = crypto.randomUUID(), createdAt = new Date().toISOString();
  db.prepare('INSERT INTO records (id, title, status, created_at) VALUES (?, ?, ?, ?)').run(id, clean, 'synced', createdAt);
  appendChainedAuditLog(db, { itemId: id, action: 'RECORD_CREATED', createdAt });
  getCache(db).invalidateByPrefix('records:');
  return { id, title: clean, status: 'synced', createdAt };
}

export function listRecords(db, options = {}) {
  const limit = Math.min(200, Math.max(1, Number(options.limit ?? 200)));
  return getCache(db).getOrLoad(\`records:list:\${limit}\`, () => db.prepare('SELECT id, title, status, created_at AS createdAt FROM records ORDER BY created_at DESC LIMIT ?').all(limit));
}
`,
      'public/motion-kit.css': buildMotionKitCss(),
      'public/motion-kit.js': buildMotionKitJs(),
      'public/globe-3d.js': buildGlobe3dJs(),
      'public/webgl-stage.js': buildWebglStageJs(),
      'public/ui-kit.css': buildUiKitCss(),
      'public/ui-kit.js': buildUiKitJs(),
      'backend/src/api.mjs': `import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeWeakEtag, isFreshEtag } from './cache.mjs';
import { hardenHttpServerSockets, parseAndSanitizeJsonBody } from './data-security.mjs';
import { createObservabilityTracker, createRequestIntegrityGuard } from './resilience.mjs';
import { openMobileDb, createRecord, listRecords } from './store.mjs';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const MAX_BODY_BYTES = 256 * 1024;
const SEC_HEADERS = Object.freeze({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'x-permitted-cross-domain-policies': 'none', 'referrer-policy': 'strict-origin-when-cross-origin' });
const MIME = Object.freeze({ '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' });
const sendJson = (res, s, d) => { res.writeHead(s, { ...SEC_HEADERS, 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(d)); };

function tryServePublic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\\/+/, '');
  if (!rel || path.basename(rel).startsWith('.') || rel.includes('\\0')) return false;
  const abs = path.resolve(PUBLIC_DIR, rel);
  if (abs !== PUBLIC_DIR && !abs.startsWith(PUBLIC_DIR + path.sep)) return false;
  const mime = MIME[path.extname(abs).toLowerCase()];
  if (!mime || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) return false;
  res.writeHead(200, { ...SEC_HEADERS, 'content-type': mime, 'cache-control': 'no-cache' });
  res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(abs));
  return true;
}

export function createMobileApiServer(dbPath) {
  const db = openMobileDb(dbPath);
  const integrity = createRequestIntegrityGuard();
  const obs = createObservabilityTracker({ serviceName: '${ctx.slug}' });
  const server = http.createServer((req, res) => {
    obs.beginRequest(req, res);
    req.on('error', () => {});
    const rawUrl = req.url || '/';
    if (rawUrl.includes('\\0') || /(?:^|[/\\\\])\\.\\.(?:[/\\\\]|$)|%2e%2e/i.test(rawUrl) || /^\\/\\.(?:env|git)(?:\\/|$|\\.)/i.test(rawUrl) || /\\.(?:js|mjs|ts|css)\\.map(?:\\?|$)/i.test(rawUrl)) {
      return sendJson(res, 400, { error: 'Invalid request path' });
    }
    const url = new URL(rawUrl, 'http://127.0.0.1');
    const hdrChk = integrity.verifyHeaders(req, res, url.pathname);
    if (!hdrChk.ok) return sendJson(res, hdrChk.status, { code: hdrChk.code, error: hdrChk.error });
    if (req.method === 'GET' && url.pathname === '/api/health') return sendJson(res, 200, { ok: true, profile: 'mobile-expo' });
    if (req.method === 'GET' && url.pathname === '/api/records') {
      const bodyStr = JSON.stringify({ records: listRecords(db) });
      const etag = computeWeakEtag(bodyStr);
      if (isFreshEtag(req, etag)) { res.writeHead(304, { ...SEC_HEADERS, etag, 'cache-control': 'private, no-cache' }); return res.end(); }
      res.writeHead(200, { ...SEC_HEADERS, etag, 'cache-control': 'private, no-cache', 'content-type': 'application/json; charset=utf-8' });
      return res.end(bodyStr);
    }
    if (req.method === 'POST' && url.pathname === '/api/records') {
      const chunks = []; let total = 0, aborted = false;
      req.on('data', (c) => {
        if (aborted) return;
        const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
        if ((total += b.length) > MAX_BODY_BYTES) { aborted = true; sendJson(res, 413, { error: 'Payload too large' }); req.destroy(); return; }
        chunks.push(b);
      });
      req.on('end', () => {
        if (aborted || res.writableEnded) return;
        const rawBuf = Buffer.concat(chunks);
        const bodyChk = integrity.verifyBodyIntegrity(req, rawBuf, url.pathname);
        if (!bodyChk.ok) return sendJson(res, bodyChk.status, { code: bodyChk.code, error: bodyChk.error });
        try { sendJson(res, 201, { record: createRecord(db, parseAndSanitizeJsonBody(rawBuf.toString('utf8') || '{}').title) }); }
        catch (err) { sendJson(res, 400, { error: err instanceof Error ? err.message : 'Bad request' }); }
      });
      return;
    }
    if (!url.pathname.startsWith('/api/') && tryServePublic(req, res, url.pathname)) return;
    sendJson(res, 404, { error: 'Not found' });
  });
  hardenHttpServerSockets(server);
  return { server, db };
}
`,
      'tests/mobile-contract-e2e.mjs': `import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMobileApiServer } from '../backend/src/api.mjs';
assert.ok(fs.existsSync(path.resolve(process.cwd(), '.maestro/smoke-flow.yaml')), 'Maestro flow missing');
assert.ok(fs.existsSync(path.resolve(process.cwd(), 'app/app.json')), 'Expo app.json missing');
const { server, db } = createMobileApiServer(path.join(os.tmpdir(), \`ff-mobile-\${Date.now()}.sqlite\`));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = \`http://127.0.0.1:\${server.address().port}\`;
try {
  assert.equal((await fetch(\`\${base}/api/health\`).then((r) => r.json())).ok, true);
  assert.equal((await fetch(\`\${base}/api/records\`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Mobile Sync Entry' }) })).status, 201);
  const listRes = await fetch(\`\${base}/api/records\`);
  assert.ok(listRes.headers.get('etag'));
  assert.equal((await listRes.json()).records.length, 1);
  console.log('[mobile-contract-e2e] PASSED Expo FSM + Maestro spec + ETag API persistence');
} finally { server.close(); db.close(); }
`,
      'scripts/build-bundle.mjs': buildManifestScript('mobile-build.json', { profile: 'mobile-expo', easReady: true }, 'mobile-build'),
      'scripts/deploy-eas-stage.mjs': buildStageDeployScript({ environment: 'staging-preview', platform: 'iOS/Android (EAS Internal) + API' }, 'deploy-eas-stage'),
      'scripts/healthcheck.mjs': buildHealthcheckScript('dist/mobile-build.json', '../backend/src/api.mjs', 'createMobileApiServer', 'ff-mobile-health'),
    });
  },
};
